import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReportDetailHtml } from '../backend/bp-fast-lembur.js';

function reportHtml({ cinLatLon, coutLatLon, cinReason, coutReason }) {
  return `
    <div>To</div>
    <div>SUPERVISOR SATU</div>
    <div>Clocked in</div>
    <div>07:58</div>
    <div>${cinLatLon}</div>
    <div>Position : On Site</div>
    <div>${cinReason}</div>
    <div>Clocked out</div>
    <div>17:05</div>
    <div>${coutLatLon}</div>
    <div>Position : Out Site</div>
    <div>${coutReason}</div>
  `;
}

test('parseReportDetailHtml membaca Lat,Lon tanpa spasi (format BP asli)', () => {
  const d = parseReportDetailHtml(reportHtml({
    cinLatLon: 'Lat,Lon : -3.12345,104.45678',
    coutLatLon: 'Lat,Lon : -3.124,104.457',
    cinReason: 'Reason :',
    coutReason: 'Reason :',
  }));
  assert.equal(d.supervisor_name, 'SUPERVISOR SATU');
  assert.equal(d.clock_in_lat, '-3.12345');
  assert.equal(d.clock_in_lon, '104.45678');
  assert.equal(d.clock_out_lat, '-3.124');
  assert.equal(d.clock_out_lon, '104.457');
  // "Reason :" kosong tidak boleh menelan baris bagian berikutnya
  assert.equal(d.clock_in_reason, '');
  assert.equal(d.clock_out_reason, '');
});

test('parseReportDetailHtml tetap menerima variasi spasi & Reason (inline / baris berikut)', () => {
  const d = parseReportDetailHtml(reportHtml({
    cinLatLon: 'Lat, Lon : -6.2, 106.8',
    coutLatLon: 'Lat,Lon: -6.21,106.81',
    cinReason: 'Reason : kunjungan pelanggan',
    coutReason: 'Reason :',
  }));
  assert.equal(d.clock_in_lat, '-6.2');
  assert.equal(d.clock_in_lon, '106.8');
  assert.equal(d.clock_in_reason, 'kunjungan pelanggan');
  assert.equal(d.clock_out_lat, '-6.21');
  assert.equal(d.clock_out_lon, '106.81');
});

test('parseReportDetailHtml membiarkan kosong bila baris Lat/Lon tidak ada', () => {
  const html = '<div>Clocked in</div><div>08:00</div><div>Position : On Site</div><div>Clocked out</div><div>17:00</div>';
  const d = parseReportDetailHtml(html);
  assert.equal(d.clock_in_lat, '');
  assert.equal(d.clock_out_lat, '');
  assert.equal(d.clock_in_reason, '');
  assert.equal(d.clock_out_reason, '');
});
