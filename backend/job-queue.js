import path from 'path';
import { fileURLToPath } from 'url';
import { db } from './db.js';
import { decryptSecret } from './crypto-utils.js';
import { runBitrixAutofill, runBitrixPengajuanAutofill, runBitrixLemburAutofill } from './bitrix-autofill.js';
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

  const stalePengRunning = db.prepare(`
    UPDATE pengajuan_jobs
    SET status = 'failed',
        progress = 'Proses terhenti karena server restart.',
        error_message = 'Proses pengajuan terputus karena server restart. Silakan jalankan ulang.',
        updated_at = CURRENT_TIMESTAMP
    WHERE status = 'running'
  `).run();

  if (stalePengRunning.changes > 0) {
    console.warn(`[JobQueue] Menandai ${stalePengRunning.changes} job pengajuan 'running' yang tertinggal sebagai 'failed'.`);
  }

  const staleLemburRunning = db.prepare(`
    UPDATE lembur_jobs
    SET status = 'failed',
        progress = 'Proses terhenti karena server restart.',
        error_message = 'Proses lembur terputus karena server restart. Silakan jalankan ulang.',
        updated_at = CURRENT_TIMESTAMP
    WHERE status = 'running'
  `).run();

  if (staleLemburRunning.changes > 0) {
    console.warn(`[JobQueue] Menandai ${staleLemburRunning.changes} job lembur 'running' yang tertinggal sebagai 'failed'.`);
  }

  const pendingCount = db.prepare("SELECT COUNT(*) as cnt FROM deklarasi_jobs WHERE status = 'pending'").get();
  const pendingPengCount = db.prepare("SELECT COUNT(*) as cnt FROM pengajuan_jobs WHERE status = 'pending'").get();
  const pendingLemburCount = db.prepare("SELECT COUNT(*) as cnt FROM lembur_jobs WHERE status = 'pending'").get();
  const totalPending = (pendingCount?.cnt || 0) + (pendingPengCount?.cnt || 0) + (pendingLemburCount?.cnt || 0);
  if (totalPending > 0) {
    console.log(`[JobQueue] Melanjutkan ${totalPending} job 'pending' dari antrean.`);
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
      SET status = 'failed', progress = 'Gagal memproses deklarasi.', error_message = ?, screenshot_path = COALESCE(?, screenshot_path), updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(err.message, err.screenshotUrl || null, job.id);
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

    if (job) {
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
      continue;
    }

    const pengJob = db.prepare(`
      SELECT * FROM pengajuan_jobs
      WHERE status = 'pending'
      ORDER BY id ASC
      LIMIT 1
    `).get();

    if (pengJob) {
      const claimedPeng = db.prepare(`
        UPDATE pengajuan_jobs
        SET status = 'running', progress = 'Memulai proses pengajuan ST...', updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'pending'
      `).run(pengJob.id);
      if (claimedPeng.changes === 0) continue;

      activeJobCount++;
      runSinglePengajuanJob(pengJob, uploadsDir).finally(() => {
        activeJobCount--;
        setImmediate(() => processQueue(uploadsDir));
      });
      continue;
    }

    const lemburJob = db.prepare(`
      SELECT * FROM lembur_jobs
      WHERE status = 'pending'
      ORDER BY id ASC
      LIMIT 1
    `).get();

    if (!lemburJob) break;

    const claimedLembur = db.prepare(`
      UPDATE lembur_jobs
      SET status = 'running', progress = 'Memulai proses pengisian form lembur...', updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'pending'
    `).run(lemburJob.id);
    if (claimedLembur.changes === 0) continue;

    activeJobCount++;
    runSingleLemburJob(lemburJob, uploadsDir).finally(() => {
      activeJobCount--;
      setImmediate(() => processQueue(uploadsDir));
    });
  }
}

export function enqueuePengajuanJob(pengajuanId, userId, autoSubmit = false) {
  const autoSubmitInt = autoSubmit ? 1 : 0;

  const existing = db.prepare(`
    SELECT id, status, auto_submit
    FROM pengajuan_jobs
    WHERE pengajuan_id = ? AND status IN ('pending', 'running')
    ORDER BY id DESC
    LIMIT 1
  `).get(pengajuanId);

  if (existing) {
    if (Number(existing.auto_submit || 0) !== autoSubmitInt) {
      const err = new Error('Pengajuan ST ini sedang diproses. Tunggu hingga selesai sebelum memulai mode lain.');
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

  const aheadRow = db.prepare("SELECT COUNT(*) AS cnt FROM pengajuan_jobs WHERE status IN ('pending', 'running')").get();
  const queuePosition = Number(aheadRow?.cnt || 0) + 1;
  const initialProgress = queuePosition > 1
    ? `Menunggu antrean (urutan ke-${queuePosition})...`
    : (autoSubmit ? 'Menunggu antrean submit pengajuan...' : 'Menunggu antrean preview pengajuan...');

  const result = db.prepare(`
    INSERT INTO pengajuan_jobs (pengajuan_id, user_id, status, progress, auto_submit)
    VALUES (?, ?, 'pending', ?, ?)
  `).run(pengajuanId, userId, initialProgress, autoSubmitInt);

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

export function getPengajuanJobStatus(jobId, userId = null) {
  const job = (userId !== null && userId !== undefined)
    ? db.prepare('SELECT * FROM pengajuan_jobs WHERE id = ? AND user_id = ?').get(jobId, userId)
    : db.prepare('SELECT * FROM pengajuan_jobs WHERE id = ?').get(jobId);

  if (job && job.status === 'pending') {
    const aheadRow = db.prepare("SELECT COUNT(*) AS cnt FROM pengajuan_jobs WHERE status IN ('pending', 'running') AND id < ?").get(job.id);
    const pos = Number(aheadRow?.cnt || 0) + 1;
    return {
      ...job,
      queue_position: pos,
      progress: pos > 1 ? `Menunggu antrean (urutan ke-${pos})...` : job.progress,
    };
  }
  return job;
}

async function runSinglePengajuanJob(job, uploadsDir) {
  try {
    const pengajuan = db.prepare('SELECT * FROM pengajuan_st WHERE id = ?').get(job.pengajuan_id);
    if (!pengajuan) throw new Error('Data pengajuan ST tidak ditemukan.');
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(job.user_id);
    const autoSubmit = Boolean(job.auto_submit);

    const result = await runBitrixPengajuanAutofill({
      pengajuan,
      cookies: user?.bp_cookies,
      uploadsDir,
      autoSubmit,
      onProgress: (msg) => {
        db.prepare(`
          UPDATE pengajuan_jobs
          SET progress = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(msg, job.id);
      },
    });

    if (autoSubmit) {
      db.prepare(`
        UPDATE pengajuan_st
        SET status = 'PENDING', raw_status = 'Submitted ke Bitrix (Menunggu Approval)', updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(job.pengajuan_id);
    }

    db.prepare(`
      UPDATE pengajuan_jobs
      SET status = 'completed', progress = ?, screenshot_path = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      result.message || (autoSubmit ? 'Pengajuan ST berhasil dikirim ke Bitrix24.' : 'Preview pengajuan selesai. Periksa screenshot di bawah.'),
      result.screenshotUrl,
      job.id
    );

    broadcastUserEvent(job.user_id, 'job_update', {
      type: 'pengajuan',
      jobId: Number(job.id),
      pengajuanId: Number(job.pengajuan_id),
      status: 'completed',
      autoSubmit,
    });
  } catch (err) {
    db.prepare(`
      UPDATE pengajuan_jobs
      SET status = 'failed', progress = 'Gagal memproses pengajuan ST.', error_message = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(err.message, job.id);

    broadcastUserEvent(job.user_id, 'job_update', {
      type: 'pengajuan',
      jobId: Number(job.id),
      pengajuanId: Number(job.pengajuan_id),
      status: 'failed',
      error: err.message,
    });
  }
}

export function enqueueLemburJob(lemburId, userId, autoSubmit = false) {
  const autoSubmitInt = autoSubmit ? 1 : 0;

  const existing = db.prepare(`
    SELECT id, status, auto_submit
    FROM lembur_jobs
    WHERE lembur_id = ? AND status IN ('pending', 'running')
    ORDER BY id DESC
    LIMIT 1
  `).get(lemburId);

  if (existing) {
    if (Number(existing.auto_submit || 0) !== autoSubmitInt) {
      const err = new Error('Pengajuan lembur ini sedang diproses. Tunggu hingga selesai sebelum memulai mode lain.');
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

  const aheadRow = db.prepare("SELECT COUNT(*) AS cnt FROM lembur_jobs WHERE status IN ('pending', 'running')").get();
  const queuePosition = Number(aheadRow?.cnt || 0) + 1;
  const initialProgress = queuePosition > 1
    ? `Menunggu antrean (urutan ke-${queuePosition})...`
    : (autoSubmit ? 'Menunggu antrean submit lembur...' : 'Menunggu antrean preview lembur...');

  const result = db.prepare(`
    INSERT INTO lembur_jobs (lembur_id, user_id, status, progress, auto_submit)
    VALUES (?, ?, 'pending', ?, ?)
  `).run(lemburId, userId, initialProgress, autoSubmitInt);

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

export function getLemburJobStatus(jobId, userId = null) {
  const job = (userId !== null && userId !== undefined)
    ? db.prepare('SELECT * FROM lembur_jobs WHERE id = ? AND user_id = ?').get(jobId, userId)
    : db.prepare('SELECT * FROM lembur_jobs WHERE id = ?').get(jobId);

  if (job && job.status === 'pending') {
    const aheadRow = db.prepare("SELECT COUNT(*) AS cnt FROM lembur_jobs WHERE status IN ('pending', 'running') AND id < ?").get(job.id);
    const pos = Number(aheadRow?.cnt || 0) + 1;
    return {
      ...job,
      queue_position: pos,
      progress: pos > 1 ? `Menunggu antrean (urutan ke-${pos})...` : job.progress,
    };
  }
  return job;
}

async function runSingleLemburJob(job, uploadsDir) {
  try {
    const lembur = db.prepare('SELECT * FROM lembur_requests WHERE id = ?').get(job.lembur_id);
    if (!lembur) throw new Error('Data pengajuan lembur tidak ditemukan.');
    if (lembur.status !== 'DRAFT') throw new Error('Pengajuan lembur yang sudah disubmit atau disetujui tidak dapat diajukan lagi.');
    const items = db.prepare('SELECT * FROM lembur_items WHERE lembur_id = ? ORDER BY work_date ASC, id ASC').all(job.lembur_id);
    if (items.length === 0) throw new Error('Baris detail lembur kosong.');

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(job.user_id);
    const autoSubmit = Boolean(job.auto_submit);

    const result = await runBitrixLemburAutofill({
      lembur,
      items,
      cookies: user?.bp_cookies || '',
      username: user?.bp_login || '',
      password: user?.bp_password ? decryptSecret(user.bp_password) : '',
      uploadsDir,
      autoSubmit,
      onProgress: (msg) => {
        db.prepare(`
          UPDATE lembur_jobs
          SET progress = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(msg, job.id);
      },
    });

    if (result.refreshedCookies) {
      db.prepare(`
        UPDATE users
        SET bp_cookies = ?, bp_cookies_updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(result.refreshedCookies, job.user_id);
    }

    if (autoSubmit) {
      db.prepare(`
        UPDATE lembur_requests
        SET status = 'PENDING',
            raw_status = 'Submitted ke BP NET (Menunggu Approval)',
            no_registrasi = COALESCE(NULLIF(?, ''), no_registrasi),
            total_jam = COALESCE(?, total_jam),
            total_faktor = COALESCE(?, total_faktor),
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        result.noRegistrasi || '',
        Number(result.totalLembur) || lembur.total_jam || 0,
        Number(result.totalFaktor) || lembur.total_faktor || 0,
        job.lembur_id
      );
    }

    db.prepare(`
      UPDATE lembur_jobs
      SET status = 'completed', progress = ?, screenshot_path = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      autoSubmit ? 'Form Lembur berhasil dikirim ke BP NET.' : 'Preview form lembur selesai. Silakan periksa screenshot di bawah.',
      result.screenshotUrl,
      job.id
    );

    broadcastUserEvent(job.user_id, 'job_update', {
      type: 'lembur',
      jobId: Number(job.id),
      lemburId: Number(job.lembur_id),
      status: 'completed',
      autoSubmit,
    });
  } catch (err) {
    db.prepare(`
      UPDATE lembur_jobs
      SET status = 'failed', progress = 'Gagal memproses form lembur.', error_message = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(err.message, job.id);

    broadcastUserEvent(job.user_id, 'job_update', {
      type: 'lembur',
      jobId: Number(job.id),
      lemburId: Number(job.lembur_id),
      status: 'failed',
      error: err.message,
    });
  }
}
