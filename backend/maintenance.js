import fs from 'fs';
import path from 'path';
import { db, checkpointWal } from './db.js';

const SCREENSHOT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // 30 hari
const MAINTENANCE_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 jam

/**
 * Bersihkan file screenshot yang sudah melewati masa retensi dan tidak direferensikan job terbaru.
 */
export function cleanupOldScreenshots(uploadsDir, maxAgeMs = SCREENSHOT_RETENTION_MS) {
  const screenshotDir = path.join(uploadsDir, 'screenshots');
  if (!fs.existsSync(screenshotDir)) return { deletedFiles: 0, freedBytes: 0 };

  const cutoffMs = Date.now() - maxAgeMs;
  let deletedFiles = 0;
  let freedBytes = 0;

  let entries = [];
  try {
    entries = fs.readdirSync(screenshotDir, { withFileTypes: true });
  } catch (err) {
    console.warn('[Maintenance] Gagal membaca folder screenshots:', err.message);
    return { deletedFiles: 0, freedBytes: 0 };
  }

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fullPath = path.join(screenshotDir, entry.name);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.mtimeMs < cutoffMs) {
        fs.unlinkSync(fullPath);
        deletedFiles++;
        freedBytes += stat.size;
        const relUrl = `/uploads/screenshots/${entry.name}`;
        db.prepare('UPDATE deklarasi_jobs SET screenshot_path = NULL WHERE screenshot_path = ?').run(relUrl);
        db.prepare('UPDATE pengajuan_jobs SET screenshot_path = NULL WHERE screenshot_path = ?').run(relUrl);
        db.prepare('UPDATE lembur_jobs SET screenshot_path = NULL WHERE screenshot_path = ?').run(relUrl);
      }
    } catch (err) {
      console.warn(`[Maintenance] Gagal menghapus screenshot ${entry.name}:`, err.message);
    }
  }

  if (deletedFiles > 0) {
    const mb = (freedBytes / (1024 * 1024)).toFixed(2);
    console.log(`[Maintenance] Menghapus ${deletedFiles} screenshot lama (${mb} MB dibebaskan).`);
  }
  return { deletedFiles, freedBytes };
}

/**
 * Hapus berkas nota yang tidak dirujuk baris mana pun (sisa upload gagal / edit
 * yang mengganti berkas) dan sudah lebih tua dari masa tenggang.
 * Screenshot punya pembersih sendiri karena punya kolom referensi berbeda.
 */
export function cleanupOrphanUploads(uploadsDir, maxAgeMs = 30 * 24 * 60 * 60 * 1000) {
  const cutoffMs = Date.now() - maxAgeMs;
  let entries = [];
  try {
    entries = fs.readdirSync(uploadsDir, { withFileTypes: true });
  } catch {
    return { deletedFiles: 0, freedBytes: 0 };
  }

  const referenced = db.prepare(`
    SELECT 1 FROM expenses
    WHERE receipt_path = ? OR receipt_path = ? OR receipt_path = ?
    LIMIT 1
  `);

  let deletedFiles = 0;
  let freedBytes = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fullPath = path.join(uploadsDir, entry.name);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.mtimeMs >= cutoffMs) continue;
      const rel = `/uploads/${entry.name}`;
      if (referenced.get(rel, `uploads/${entry.name}`, entry.name)) continue;
      fs.unlinkSync(fullPath);
      deletedFiles += 1;
      freedBytes += stat.size;
    } catch (err) {
      console.warn(`[Maintenance] Gagal memeriksa berkas ${entry.name}:`, err.message);
    }
  }
  if (deletedFiles > 0) {
    const mb = (freedBytes / (1024 * 1024)).toFixed(2);
    console.log(`[Maintenance] Menghapus ${deletedFiles} berkas yatim (${mb} MB dibebaskan).`);
  }
  return { deletedFiles, freedBytes };
}

/**
 * Jalankan pemeliharaan rutin (WAL checkpoint + cleanup screenshot lama).
 * Mengembalikan fungsi stop() untuk membersihkan timer saat graceful shutdown.
 */
export function startMaintenanceScheduler(uploadsDir) {
  const run = () => {
    db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(Date.now());
    checkpointWal('TRUNCATE');
    cleanupOldScreenshots(uploadsDir);
    cleanupOrphanUploads(uploadsDir);
  };

  run();
  const timer = setInterval(run, MAINTENANCE_INTERVAL_MS);
  if (typeof timer.unref === 'function') timer.unref();

  return () => clearInterval(timer);
}
