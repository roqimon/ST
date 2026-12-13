// Regresi rencana absen: mode Area Kantor vs Jobsite, wajib titik + keterangan.
// Modul murni — tidak memanggil BP NET.
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildAbsenPlan, normalizeAbsenReport } from '../backend/absen-plan.js';

const OFFICE = { lat: -2.9341389, lon: 104.7170278 };

test('mode kosong / On Site memakai titik kantor tanpa keterangan', () => {
  for (const position of [undefined, '', 'On Site', 'onsite', 'office', 'kantor']) {
    const plan = buildAbsenPlan({ position, lat: -6.1, lon: 106.8, report: 'diabaikan', office: OFFICE });
    assert.equal(plan.mode, 'office', `position=${position}`);
    assert.equal(plan.position, 'On Site');
    assert.equal(plan.report, '');
    assert.equal(plan.lat, undefined, 'titik manual harus diabaikan pada mode kantor');
  }
});

test('mode Jobsite butuh titik dan keterangan', () => {
  const plan = buildAbsenPlan({
    position: 'Out Site',
    lat: '-3,277473',
    lon: '102,896960',
    report: '  Jobsite PT Sumber\nIndah Perkasa, kunjungan pelanggan  ',
    office: OFFICE,
  });
  assert.equal(plan.mode, 'jobsite');
  assert.equal(plan.position, 'Out Site');
  assert.equal(plan.lat, -3.277473);
  assert.equal(plan.lon, 102.89696);
  assert.equal(plan.report, 'Jobsite PT Sumber Indah Perkasa, kunjungan pelanggan');
  // 205,7 km Palembang -> Lubuklinggau (toleransi 1 km)
  assert.ok(Math.abs(plan.distance_m - 205660) < 1500, String(plan.distance_m));
});

test('variasi label mode jobsite diterima', () => {
  for (const position of ['jobsite', 'Job Site', 'outside', 'outsite', 'luar']) {
    const plan = buildAbsenPlan({ position, lat: -3.2, lon: 102.8, report: 'kunjungan pelanggan' });
    assert.equal(plan.mode, 'jobsite', `position=${position}`);
  }
});

test('jobsite tanpa titik ditolak', () => {
  const plan = buildAbsenPlan({ position: 'Out Site', report: 'kunjungan pelanggan' });
  assert.equal(plan.code, 'JOB_SITE_POINT_REQUIRED');
});

test('jobsite dengan keterangan terlalu pendek ditolak', () => {
  const base = { position: 'Out Site', lat: -3.2, lon: 102.8 };
  assert.equal(buildAbsenPlan({ ...base, report: '' }).code, 'JOB_SITE_REASON_REQUIRED');
  assert.equal(buildAbsenPlan({ ...base, report: '   ' }).code, 'JOB_SITE_REASON_REQUIRED');
  assert.equal(buildAbsenPlan({ ...base, report: 'abc' }).code, 'JOB_SITE_REASON_REQUIRED');
  assert.equal(buildAbsenPlan({ ...base, report: 'abcde' }).mode, 'jobsite');
});

test('mode tidak dikenal ditolak', () => {
  const plan = buildAbsenPlan({ position: 'wfh' });
  assert.equal(plan.code, 'UNKNOWN_POSITION');
});

test('keterangan dirapikan dan dipotong 500 karakter', () => {
  assert.equal(normalizeAbsenReport('  a\r\nb\tc   d  '), 'a b c d');
  const long = 'x'.repeat(800);
  assert.equal(normalizeAbsenReport(long).length, 500);
  assert.equal(normalizeAbsenReport(null), '');
});
