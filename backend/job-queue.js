import path from 'path';
import { fileURLToPath } from 'url';
import { db } from './db.js';
import { runBitrixAutofill } from './bitrix-autofill.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_UPLOADS_DIR = path.resolve(__dirname, '..', 'uploads');

let isProcessing = false;
const jobOptions = new Map();

export function enqueueDeclarationJob(stId, userId, autoSubmit = false) {
  const result = db.prepare(`
    INSERT INTO deklarasi_jobs (st_id, user_id, status, progress)
    VALUES (?, ?, 'pending', ?)
  `).run(stId, userId, autoSubmit ? 'Menunggu antrean submit...' : 'Menunggu antrean preview...');

  const jobId = result.lastInsertRowid;
  jobOptions.set(Number(jobId), { autoSubmit: Boolean(autoSubmit) });
  setImmediate(() => processQueue());
  return jobId;
}

export function getJobStatus(jobId) {
  return db.prepare('SELECT * FROM deklarasi_jobs WHERE id = ?').get(jobId);
}

async function processQueue(uploadsDir = DEFAULT_UPLOADS_DIR) {
  if (isProcessing) return;
  isProcessing = true;

  try {
    while (true) {
      const job = db.prepare(`
        SELECT * FROM deklarasi_jobs
        WHERE status = 'pending'
        ORDER BY id ASC
        LIMIT 1
      `).get();

      if (!job) break;

      db.prepare(`
        UPDATE deklarasi_jobs
        SET status = 'running', progress = 'Memulai proses deklarasi...', updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(job.id);

      try {
        const st = db.prepare('SELECT * FROM surat_tugas WHERE id = ?').get(job.st_id);
        const user = db.prepare('SELECT * FROM users WHERE id = ?').get(job.user_id);
        const dailyPlans = db.prepare('SELECT * FROM daily_plans WHERE st_id = ? ORDER BY date ASC').all(job.st_id);
        const expenses = db.prepare(`
          SELECT e.*, wo.job_description AS wo_job_description, wo.unit_model AS wo_unit_model,
                 wo.serial_number AS wo_serial_number, wo.customer AS wo_customer
          FROM expenses e
          LEFT JOIN work_orders wo ON wo.wo_number = e.wo_number
          WHERE e.st_id = ?
          ORDER BY e.date ASC, e.id ASC
        `).all(job.st_id);

        const opts = jobOptions.get(Number(job.id)) || { autoSubmit: false };
        jobOptions.delete(Number(job.id));

        const result = await runBitrixAutofill({
          st,
          dailyPlans,
          expenses,
          cookies: user?.bp_cookies,
          userDept: user?.dept || '',
          uploadsDir,
          autoSubmit: opts.autoSubmit,
          onProgress: (msg) => {
            db.prepare(`
              UPDATE deklarasi_jobs
              SET progress = ?, updated_at = CURRENT_TIMESTAMP
              WHERE id = ?
            `).run(msg, job.id);
          },
        });

        if (opts.autoSubmit) {
          db.prepare("UPDATE surat_tugas SET status = 'ON_PROGRESS' WHERE id = ?").run(job.st_id);
        }

        db.prepare(`
          UPDATE deklarasi_jobs
          SET status = 'completed', progress = 'Deklarasi selesai diproses.', screenshot_path = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(result.screenshotUrl, job.id);
      } catch (err) {
        db.prepare(`
          UPDATE deklarasi_jobs
          SET status = 'failed', progress = 'Gagal memproses deklarasi.', error_message = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(err.message, job.id);
      }
    }
  } finally {
    isProcessing = false;
  }
}
