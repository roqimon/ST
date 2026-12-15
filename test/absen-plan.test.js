// Regresi rencana absen otomatis: jarak menentukan On Site vs Out Site.
// Modul murni — tidak memanggil BP NET.
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildAbsenPlan, normalizeAbsenReport } from '../backend/absen-plan.js';

const OFFICE = { lat: -2.9341389, lon: 104.7170278 };
// ~30 m di utara titik kantor.
const NEAR = { lat: OFFICE.lat + 30 / 111320, lon: OFFICE.lon };
// Titik clock out 14/12 (record 603129): 1,81 km dari kantor.
const FAR = { lat: -2.9187823, lon: 104.711726 };

test('titik dalam radius 100 m otomatis On Site, walau klien mengirim label Out Site', () => {
  const plan = buildAbsenPlan({
    position: 'Out Site',
    lat: NEAR.lat,
    lon: NEAR.lon,
    report: 'Parkir kantor',
    office: OFFICE,
  });
  assert.equal(plan.mode, 'office');
  assert.equal(plan.position, 'On Site');
  assert.equal(plan.report, 'Parkir kantor');
  assert.equal(plan.lat, undefined, 'titik manual harus dibuang pada mode kantor');
  assert.ok(plan.distance_m <= 100, String(plan.distance_m));
});

test('On Site (dalam area kantor) tidak butuh keterangan', () => {
  const near = buildAbsenPlan({ position: 'On Site', lat: NEAR.lat, lon: NEAR.lon, report: '', office: OFFICE });
  assert.equal(near.mode, 'office');
  assert.equal(near.position, 'On Site');
  assert.equal(near.report, '');
  assert.ok(near.distance_m <= 100, String(near.distance_m));
  const noPoint = buildAbsenPlan({ position: 'On Site', report: '  ', office: OFFICE });
  assert.equal(noPoint.mode, 'office');
  assert.equal(noPoint.position, 'On Site');
  assert.equal(noPoint.report, '');
});

test('titik di luar radius tanpa keterangan ditolak', () => {
  const plan = buildAbsenPlan({ position: 'On Site', lat: FAR.lat, lon: FAR.lon, report: '', office: OFFICE });
  assert.equal(plan.code, 'JOB_SITE_REASON_REQUIRED');
  assert.ok(plan.distance_m > 1700 && plan.distance_m < 1900, String(plan.distance_m));
});

test('titik di luar radius dengan keterangan jadi Out Site + jarak', () => {
  const plan = buildAbsenPlan({
    position: 'On Site',
    lat: '-2,9187823',
    lon: '104,7117260',
    report: '  Jobsite PT Sumber\nIndah Perkasa  ',
    office: OFFICE,
  });
  assert.equal(plan.mode, 'jobsite');
  assert.equal(plan.position, 'Out Site');
  assert.equal(plan.lat, -2.9187823);
  assert.equal(plan.lon, 104.711726);
  assert.equal(plan.report, 'Jobsite PT Sumber Indah Perkasa');
  assert.ok(Math.abs(plan.distance_m - 1806) < 40, String(plan.distance_m));
});

test('radius bisa diatur lewat env (radiusM)', () => {
  const plan = buildAbsenPlan({ lat: FAR.lat, lon: FAR.lon, report: 'Kunjungan lapangan', office: OFFICE, radiusM: 2000 });
  assert.equal(plan.mode, 'office');
  assert.equal(plan.report, 'Kunjungan lapangan');
});

test('tanpa titik: label office tetap On Site (fallback GPS mati)', () => {
  for (const position of [undefined, '', 'On Site', 'onsite', 'office', 'kantor']) {
    const plan = buildAbsenPlan({ position, report: 'Aktivitas kantor', office: OFFICE });
    assert.equal(plan.mode, 'office', `position=${position}`);
    assert.equal(plan.position, 'On Site');
    assert.equal(plan.report, 'Aktivitas kantor');
  }
});

test('tanpa titik + label jobsite ditolak', () => {
  const plan = buildAbsenPlan({ position: 'Out Site', report: 'kunjungan pelanggan', office: OFFICE });
  assert.equal(plan.code, 'JOB_SITE_POINT_REQUIRED');
});

test('label mode tidak dikenal tetap ditolak', () => {
  const plan = buildAbsenPlan({ position: 'wfh' });
  assert.equal(plan.code, 'UNKNOWN_POSITION');
});

test('keterangan dirapikan dan dipotong 500 karakter', () => {
  assert.equal(normalizeAbsenReport('  a\r\nb\tc   d  '), 'a b c d');
  const long = 'x'.repeat(800);
  assert.equal(normalizeAbsenReport(long).length, 500);
  assert.equal(normalizeAbsenReport(null), '');
});
