// Regresi keandalan (Paket C): batas SSE, OCR/upload, file yatim, write-ahead.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const serverSource = read('backend/server.js');
const appSource = read('public/app.js');
const offlineSource = read('public/offline-expenses.js');
const realtimeSource = read('backend/realtime-sync.js');
const maintenanceSource = read('backend/maintenance.js');

test('koneksi SSE dibatasi per user (tutup yang paling lama)', () => {
  assert.ok(realtimeSource.includes('MAX_SSE_PER_USER'), 'batas SSE tidak ada');
  assert.ok(/clients\.size >= MAX_SSE_PER_USER/.test(realtimeSource), 'cek batas tidak dipakai');
  assert.ok(realtimeSource.includes('clients.delete(oldestRes)'), 'koneksi lama tidak ditutup');
});

test('tampilan /uploads dibatasi per user (OCR tidak bisa di-loop)', () => {
  assert.ok(serverSource.includes('function uploadViewLimiter'), 'limiter /uploads tidak ada');
  assert.ok(serverSource.includes("app.use('/uploads', uploadViewLimiter"), 'limiter tidak dipasang');
});

test('upload ditolak saat disk hampir penuh', () => {
  assert.ok(serverSource.includes('function hasUploadCapacity'), 'cek kapasitas disk tidak ada');
  assert.ok(serverSource.includes('res.status(507)'), 'upload tidak ditolak saat disk penuh');
  assert.ok(serverSource.includes('fs.statfsSync(UPLOAD_DIR)'), 'statfs tidak dipakai');
});

test('berkas yatim dibersihkan maintenance', () => {
  assert.ok(maintenanceSource.includes('export function cleanupOrphanUploads'), 'fungsi sapu file yatim tidak ada');
  assert.ok(maintenanceSource.includes('cleanupOrphanUploads(uploadsDir)'), 'sapu file yatim tidak dijadwalkan');
  assert.ok(maintenanceSource.includes("FROM expenses"), 'referensi expenses tidak dicek');
});

test('outbox nota: write-ahead sebelum kompresi', () => {
  const put = offlineSource.indexOf('await putOutboxRecord(item, session);');
  const compress = offlineSource.indexOf('await window.compressReceiptImage(receiptFile)');
  assert.ok(put > 0 && compress > put, 'kompresi masih berjalan sebelum item tersimpan');
  assert.ok(offlineSource.includes('let processedBlob = receiptFile || null'), 'berkas asli tidak dipakai sebagai write-ahead');
});

test('penyimpanan persisten diminta saat login dan saat app dibuka', () => {
  assert.ok(appSource.includes('async function requestPersistentStorage'), 'fungsi persist tidak ada');
  assert.ok(appSource.includes('navigator.storage.persist()'), 'persist() tidak dipanggil');
  const calls = appSource.split('void requestPersistentStorage();').length - 1;
  assert.ok(calls >= 2, `pemanggilan persist kurang (${calls})`);
});
