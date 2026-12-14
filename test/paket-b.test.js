// Regresi Paket B: proteksi data (upsert absen, job terputus, optimistic lock, OCR antre).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const server = read('backend/server.js');
const queue = read('backend/job-queue.js');
const dbSource = read('backend/db.js');
const app = read('public/app.js');

test('sync absen tidak menimpa jam bagus dengan nilai kosong', () => {
  const start = server.indexOf('ON CONFLICT(user_id, bp_employee_id, employee_name, work_date) DO UPDATE SET');
  const block = server.slice(start, start + 1200);
  for (const col of ['duration', 'clock_in', 'clock_out', 'clock_in_status', 'clock_out_status']) {
    assert.ok(
      new RegExp(`${col} = COALESCE\\(NULLIF\\(excluded\\.${col}, ''\\), bp_attendance\\.${col}\\)`).test(block),
      `${col} masih ditimpa langsung`,
    );
  }
});

test('job terputus ditandai needs_check, bukan failed', () => {
  assert.ok(queue.includes("SET status = 'needs_check'"), 'status needs_check tidak dipakai');
  assert.ok(!/SET status = 'failed',\s*\n\s*progress = 'Proses terhenti/.test(queue), 'masih menandai failed');
  assert.ok(queue.includes('function assertNoUnverifiedInterrupted'), 'guard needs_check tidak ada');
  assert.ok(queue.includes("err.code = 'NEEDS_CHECK'"), 'kode NEEDS_CHECK tidak dikirim');
});

test('enqueue menolak job baru sampai user konfirmasi (force)', () => {
  for (const call of [
    "assertNoUnverifiedInterrupted('deklarasi_jobs', 'st_id', stId, userId, force)",
    "assertNoUnverifiedInterrupted('pengajuan_jobs', 'pengajuan_id', pengajuanId, userId, force)",
    "assertNoUnverifiedInterrupted('lembur_jobs', 'lembur_id', lemburId, userId, force)",
  ]) {
    assert.ok(queue.includes(call), `guard tidak dipasang: ${call}`);
  }
  const routes = server.split('force_retry').length - 1;
  assert.ok(routes >= 3, `route belum meneruskan force_retry (${routes})`);
});

test('klien minta konfirmasi lalu kirim ulang dengan force_retry', () => {
  assert.ok(app.includes('async function startAutofillJobPost'), 'helper klien tidak ada');
  assert.ok(app.includes("data.code === 'NEEDS_CHECK'"), 'klien tidak mendeteksi NEEDS_CHECK');
  assert.ok(app.includes('force_retry: true'), 'klien tidak mengirim force_retry');
  assert.ok(app.includes("job.status === 'failed' || job.status === 'needs_check'"), 'polling tidak menangani needs_check');
});

test('optimistic locking pada edit nota', () => {
  assert.ok(dbSource.includes('ADD COLUMN updated_at DATETIME'), 'kolom updated_at belum dimigrasi');
  assert.ok(server.includes("code: 'VERSION_CONFLICT'"), 'server tidak menolak versi basi');
  assert.ok(server.includes('is_manual_non_st = ?, updated_at = CURRENT_TIMESTAMP'), 'updated_at tidak diperbarui');
  assert.ok(app.includes("formData.append('expected_updated_at'"), 'klien tidak mengirim versi');
  assert.ok(app.includes("errJson.code === 'VERSION_CONFLICT'"), 'klien tidak menangani konflik');
});

test('OCR nota dipindah ke antrean latar', () => {
  assert.ok(server.includes('function enqueueReceiptUpright'), 'antrean OCR tidak ada');
  assert.ok(server.includes('enqueueReceiptUpright(targetPath)'), 'route masih memanggil OCR langsung');
  assert.ok(!server.includes('await Promise.race([\n      ensureReceiptUpright'), 'OCR masih di jalur request');
});
