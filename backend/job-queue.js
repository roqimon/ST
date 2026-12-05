import path from 'path';
import { fileURLToPath } from 'url';
import { db } from './db.js';
import { runBitrixAutofill } from './bitrix-autofill.js';
import { broadcastUserEvent } from './realtime-sync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_UPLOADS_DIR = path.resolve(__dirname, '..', 'uploads');

const MAX_CONCURRENT_JOBS = 2;
let activeJobCount = 0;

/**
 * Pulihkan job yang tertinggal saat server restart/crash.
 * Job 'running' ditandai gagal agar tidak dieksekusi ulang tanpa konfirmasi (mencegah double-submit),
 * sedangkan job 'pending' akan diproses ulang oleh antrean.
 */
export function recoverStaleJobs() {
  const staleRunning = db.prepare(`
    UPDATE deklarasi_jobs
    SET status = 'failed',
        progress = 'Proses terhenti karena server restart.',
        error_message = 'Proses deklarasi terputus karena server restart. Silakan jalankan ulang.',
        updated_at = CURRENT_TIMESTAMP
    WHERE status = 'running'
  `).run();

  if (staleRunning.changes > 0) {
    console.warn(`[JobQueue] Menandai ${staleRunning.changes} job 'running' yang tertinggal sebagai 'failed'.`);
  }

  const pendingCount = db.prepare("SELECT COUNT(*) as cnt FROM deklarasi_jobs WHERE status = 'pending'").get();
  if (pendingCount && pendingCount.cnt > 0) {
    console.log(`[JobQueue] Melanjutkan ${pendingCount.cnt} job 'pending' dari antrean.`);
    setImmediate(() => processQueue());
  }
}

export function enqueueDeclarationJob(stId, userId, autoSubmit = false) {
  const autoSubmitInt = autoSubmit ? 1 : 0;

  // Cegah duplikasi antrean untuk ST yang sama saat masih pending/running
  const existing = db.prepare(`
    SELECT id, status, auto_submit
    FROM deklarasi_jobs
    WHERE st_id = ? AND status IN ('pending', 'running')
    ORDER BY id DESC
    LIMIT 1
  `).get(stId);

  if (existing) {
    if (Number(existing.auto_submit || 0) !== autoSubmitInt) {
      const err = new Error('Deklarasi untuk Surat Tugas ini sedang diproses. Tunggu hingga selesai sebelum memulai mode lain.');
      err.statusCode = 409;
      throw err;
    }
    return {
      jobId: Number(existing.id),
      status: existing.status,
      autoSubmit: Boolean(existing.auto_submit),
      deduplicated: true,
    };
  }

  const aheadRow = db.prepare("SELECT COUNT(*) AS cnt FROM deklarasi_jobs WHERE status IN ('pending', 'running')").get();
  const queuePosition = Number(aheadRow?.cnt || 0) + 1;
  const initialProgress = queuePosition > 1
    ? `Menunggu antrean (urutan ke-${queuePosition})...`
    : (autoSubmit ? 'Menunggu antrean submit...' : 'Menunggu antrean preview...');

  const result = db.prepare(`
    INSERT INTO deklarasi_jobs (st_id, user_id, status, progress, auto_submit)
    VALUES (?, ?, 'pending', ?, ?)
  `).run(stId, userId, initialProgress, autoSubmitInt);

  const jobId = Number(result.lastInsertRowid);
  setImmediate(() => processQueue());
  return {
    jobId,
    status: 'pending',
    autoSubmit: Boolean(autoSubmitInt),
    queuePosition,
    deduplicated: false,
  };
}

export function getJobStatus(jobId, userId = null) {
  const job = (userId !== null && userId !== undefined)
    ? db.prepare('SELECT * FROM deklarasi_jobs WHERE id = ? AND user_id = ?').get(jobId, userId)
    : db.prepare('SELECT * FROM deklarasi_jobs WHERE id = ?').get(jobId);

  if (job && job.status === 'pending') {
    const aheadRow = db.prepare("SELECT COUNT(*) AS cnt FROM deklarasi_jobs WHERE status IN ('pending', 'running') AND id < ?").get(job.id);
    const pos = Number(aheadRow?.cnt || 0) + 1;
    return {
      ...job,
      queue_position: pos,
      progress: pos > 1 ? `Menunggu antrean (urutan ke-${pos})...` : job.progress,
    };
  }
  return job;
}

async function runSingleJob(job, uploadsDir) {
  try {
    const st = db.prepare('SELECT * FROM surat_tugas WHERE id = ?').get(job.st_id);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(job.user_id);
    const dailyPlans = db.prepare('SELECT * FROM daily_plans WHERE st_id = ? ORDER BY date ASC').all(job.st_id);
    const expenses = db.prepare(`
      SELECT e.*, wo.job_description AS wo_job_description, wo.unit_model AS wo_unit_model,
             wo.serial_number AS wo_serial_number, wo.customer AS wo_customer
      FROM expenses e
      LEFT JOIN work_orders wo ON wo.wo_number = e.wo_number AND wo.user_id = ?
      WHERE e.st_id = ?
      ORDER BY e.date ASC, e.id ASC
    `).all(job.user_id, job.st_id);

    const autoSubmit = Boolean(job.auto_submit);

    const result = await runBitrixAutofill({
      st,
      dailyPlans,
      expenses,
      cookies: user?.bp_cookies,
      userDept: user?.dept || '',
      uploadsDir,
      autoSubmit,
      onProgress: (msg) => {
        db.prepare(`
          UPDATE deklarasi_jobs
          SET progress = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(msg, job.id);
      },
    });

    if (autoSubmit) {
      db.prepare("UPDATE surat_tugas SET status = 'ON_PROGRESS' WHERE id = ?").run(job.st_id);
    }

    db.prepare(`
      UPDATE deklarasi_jobs
      SET status = 'completed', progress = 'Deklarasi selesai diproses.', screenshot_path = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(result.screenshotUrl, job.id);
    broadcastUserEvent(job.user_id, 'job_update', {
      jobId: Number(job.id),
      stId: Number(job.st_id),
      status: 'completed',
      autoSubmit,
    });
  } catch (err) {
    db.prepare(`
      UPDATE deklarasi_jobs
      SET status = 'failed', progress = 'Gagal memproses deklarasi.', error_message = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(err.message, job.id);
    broadcastUserEvent(job.user_id, 'job_update', {
      jobId: Number(job.id),
      stId: Number(job.st_id),
      status: 'failed',
      error: err.message,
    });
  }
}

function processQueue(uploadsDir = DEFAULT_UPLOADS_DIR) {
  while (activeJobCount < MAX_CONCURRENT_JOBS) {
    const job = db.prepare(`
      SELECT * FROM deklarasi_jobs
      WHERE status = 'pending'
      ORDER BY id ASC
      LIMIT 1
    `).get();

    if (!job) break;

    const claimed = db.prepare(`
      UPDATE deklarasi_jobs
      SET status = 'running', progress = 'Memulai proses deklarasi...', updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'pending'
    `).run(job.id);
    if (claimed.changes === 0) continue;

    activeJobCount++;
    runSingleJob(job, uploadsDir).finally(() => {
      activeJobCount--;
      setImmediate(() => processQueue(uploadsDir));
    });
  }
}
