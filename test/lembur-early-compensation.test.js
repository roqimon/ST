import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { evaluateAttendanceOvertime, timeToMinutes } from '../backend/lembur-rules.js';

const root = fileURLToPath(new URL('..', import.meta.url));

function att(workDate, clockIn, clockOut, clockOutStatus = '') {
  return {
    work_date: workDate,
    clock_in: clockIn,
    clock_out: clockOut,
    clock_in_status: 'On Site',
    clock_out_status: clockOutStatus,
  };
}

test('lupa clock out + masuk >1 jam lebih awal: kompensasi pagi tetap bisa diajukan', () => {
  // Selasa: masuk 05:00, BP auto-close 17:00 tanpa status check out.
  const res = evaluateAttendanceOvertime(att('2026-12-08', '05:00', '17:00', ''));
  assert.equal(res.eligible, true);
  assert.equal(res.is_auto_close_early, true);
  assert.equal(res.start_time, '17:00', 'default jam mulai tetap standar 17:00');
  assert.equal(res.min_start_time, '14:00', 'boleh diturunkan 3 jam (kompensasi masuk 05:00)');
  assert.equal(res.end_time, '17:00');
  assert.equal(res.duration_minutes, 0, 'belum ada durasi sampai jam mulai diedit manual');

  // Item yang dikirim setelah jam mulai diturunkan lolos batas absen (14:00-17:00 = 3 jam).
  const startMin = timeToMinutes('14:00');
  const endMin = timeToMinutes('17:00');
  assert.ok(startMin >= timeToMinutes(res.min_start_time));
  assert.ok(endMin <= timeToMinutes(res.end_time));
  assert.equal(endMin - startMin, 180);
});

test('Jumat: batas standar 17:30, kompensasi ikut bergeser', () => {
  const res = evaluateAttendanceOvertime(att('2026-12-11', '05:00', '17:30', ''));
  assert.equal(res.eligible, true);
  assert.equal(res.start_time, '17:30');
  assert.equal(res.min_start_time, '14:30');
  assert.equal(res.end_time, '17:30');
});

test('lupa clock out tanpa masuk pagi: tetap tidak memenuhi', () => {
  const res = evaluateAttendanceOvertime(att('2026-12-09', '07:47', '17:00', ''));
  assert.equal(res.eligible, false);
  assert.equal(res.is_forgotten_checkout, true);
  assert.match(res.reason, /Auto-close 17:00/);
});

test('hari normal tanpa lupa: jam mulai standar, kompensasi hanya saat masuk >1 jam lebih awal', () => {
  const res = evaluateAttendanceOvertime(att('2026-12-07', '05:24', '21:13', 'Out Site'));
  assert.equal(res.eligible, true);
  assert.equal(res.is_auto_close_early, false);
  assert.equal(res.start_time, '17:00');
  assert.equal(res.min_start_time, '14:24');
  assert.equal(res.end_time, '21:13');

  const late = evaluateAttendanceOvertime(att('2026-12-10', '07:36', '17:02', 'On Site'));
  assert.equal(late.min_start_time, '17:00', 'masuk 07:36 belum lewat 1 jam, tanpa kompensasi');
});

test('clock out kosong total tetap diblokir (tidak ada jam selesai)', () => {
  const res = evaluateAttendanceOvertime(att('2026-12-11', '05:00', ''));
  assert.equal(res.eligible, false);
  assert.equal(res.is_forgotten_checkout, true);
});

test('hari libur auto-close tidak berubah', () => {
  const res = evaluateAttendanceOvertime(att('2026-11-21', '10:04', '17:00', ''));
  assert.equal(res.eligible, true);
  assert.equal(res.min_start_time, '10:04');
  assert.equal(res.end_time, '17:00');
  assert.ok(res.duration_minutes >= 60);
});

test('UI: Semua Absen urut terbaru, badge Tidak Memenuhi, nudge Atur jam mulai', async () => {
  const source = await fs.readFile(path.join(root, 'public', 'app.js'), 'utf8');
  assert.ok(!source.includes('Lupa C/Out'), 'teks Lupa C/Out harus sudah diganti Tidak Memenuhi');
  assert.ok(source.includes('Tidak Memenuhi'));

  const start = source.indexOf('function renderLemburAllAbsenList()');
  assert.ok(start > 0);
  const block = source.slice(start, source.indexOf('function renderLemburRequestsList()', start));
  assert.ok(
    block.includes("localeCompare(String(a.work_date || ''))"),
    'daftar Semua Absen harus diurutkan dari tanggal terbaru',
  );
  assert.ok(block.includes('Bisa diajukan'), 'hari yang bisa diajukan harus ditandai');
  assert.ok(!block.includes('lembur-att-reason'), 'keterangan durasi/alasan tidak boleh tampil di daftar');
  assert.ok(!block.includes('Siap ${'), 'badge tidak boleh memuat keterangan durasi');

  const validateStart = source.indexOf('function validateLemburRowAttendance(row)');
  const validateBlock = source.slice(validateStart, source.indexOf('function isLemburDateHoliday', validateStart));
  assert.ok(validateBlock.includes('Atur jam mulai'));
});

test('Riwayat hanya menampilkan pengajuan pada bulan yang dipilih', async () => {
  const source = await fs.readFile(path.join(root, 'public', 'app.js'), 'utf8');
  const start = source.indexOf('function getLemburRequestsForMonth(');
  assert.ok(start > 0, 'helper filter riwayat per bulan harus ada');
  const end = source.indexOf('function renderLemburRequestsList(', start);
  const fnSource = source.slice(start, end);
  const getLemburRequestsForMonth = new Function(`${fnSource}; return getLemburRequestsForMonth;`)();

  const requests = [
    { id: 1, items: [{ work_date: '2026-11-05' }, { work_date: '2026-11-21' }] },
    { id: 2, items: [{ work_date: '2026-12-03' }] },
    { id: 3, items: [] },
  ];
  assert.deepEqual(getLemburRequestsForMonth(requests, '2026-11').map((r) => r.id), [1]);
  assert.deepEqual(getLemburRequestsForMonth(requests, '2026-12').map((r) => r.id), [2]);
  assert.deepEqual(getLemburRequestsForMonth(requests, '2026-10'), []);
  assert.deepEqual(getLemburRequestsForMonth(null, '2026-12'), []);

  // Renderer + penghitung tab memakai filter yang sama.
  const renderBlock = source.slice(end, source.indexOf('async function loadLemburPageData'));
  assert.ok(renderBlock.includes('getLemburRequestsForMonth(lemburRequests, lemburMonth)'));
  assert.ok(!renderBlock.includes('lemburRequests.map('), 'daftar riwayat tidak boleh memakai semua bulan');
  const counters = source.slice(source.indexOf('function updateLemburTabCounters'), source.indexOf('function syncEditorRowsFromMonthCandidates'));
  assert.ok(counters.includes('getLemburRequestsForMonth(lemburRequests, lemburMonth).length'));
});

test('lembur-rules dipakai server (aturan tidak di-duplikasi di frontend)', async () => {
  const server = await fs.readFile(path.join(root, 'backend', 'server.js'), 'utf8');
  assert.ok(server.includes("from './lembur-rules.js'"));
  assert.ok(server.includes('validateLemburItemsAgainstAttendance'));
  // Modul tetap bisa diimpor langsung (dipakai test ini & route /api/lembur).
  const mod = await import(pathToFileURL(path.join(root, 'backend', 'lembur-rules.js')).href);
  assert.equal(typeof mod.evaluateAttendanceOvertime, 'function');
});
