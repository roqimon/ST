/**
 * Rencana absen (Clock In / Clock Out) dari permintaan klien.
 *
 * Aturan yang dipakai aplikasi ST:
 * - Mode "Area Kantor" (On Site): memakai titik kantor + sebaran acak 5-20 m,
 *   tidak butuh keterangan.
 * - Mode "Jobsite" (Out Site): titik lokasi dan keterangan wajib; keterangan
 *   ditulis karyawan sesuai kondisi nyata di lapangan dan dikirim ke BP NET
 *   sebagai REPORT (BP menampilkannya sebagai "Reason").
 *
 * Modul murni supaya bisa diuji tanpa memanggil BP NET.
 */

import { coerceCoordinatePair } from './location-parse.js';

const MAX_REPORT_LENGTH = 500;
const MIN_REPORT_LENGTH = 5;

function normalizeMode(position) {
  const value = String(position === null || position === undefined ? '' : position).trim().toLowerCase();
  if (['out site', 'outside', 'outsite', 'jobsite', 'job site', 'luar'].includes(value)) return 'jobsite';
  if (['on site', 'onsite', 'office', 'kantor', 'area kantor', ''].includes(value)) return 'office';
  return null;
}

/** Rapikan keterangan: baris baru jadi spasi, spasi ganda diringkas, dipotong 500 char. */
export function normalizeAbsenReport(raw) {
  return String(raw === null || raw === undefined ? '' : raw)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_REPORT_LENGTH);
}

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function distanceMeters(aLat, aLon, bLat, bLon) {
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * @param {{position?:string, lat?:any, lon?:any, report?:string, office?:{lat:number, lon:number}}} input
 * @returns {{mode:'office', position:'On Site', report:''} |
 *           {mode:'jobsite', position:'Out Site', lat:number, lon:number, report:string, distance_m:number|null} |
 *           {error:string, code:string}}
 */
export function buildAbsenPlan({ position, lat, lon, report, office } = {}) {
  const mode = normalizeMode(position);
  if (!mode) {
    return { error: 'Mode absen tidak dikenal. Pilih Area Kantor atau Jobsite.', code: 'UNKNOWN_POSITION' };
  }

  if (mode === 'office') {
    // Titik kantor ditentukan server (acak 5-20 m); titik manual diabaikan supaya
    // absen "On Site" tidak pernah membawa koordinat jauh.
    return { mode: 'office', position: 'On Site', report: '' };
  }

  const point = coerceCoordinatePair(lat, lon);
  if (!point) {
    return { error: 'Titik lokasi wajib diisi untuk absen jobsite.', code: 'JOB_SITE_POINT_REQUIRED' };
  }
  const reason = normalizeAbsenReport(report);
  if (reason.length < MIN_REPORT_LENGTH) {
    return {
      error: `Keterangan wajib diisi minimal ${MIN_REPORT_LENGTH} karakter untuk absen jobsite.`,
      code: 'JOB_SITE_REASON_REQUIRED',
    };
  }
  const officePoint = office && Number.isFinite(office.lat) && Number.isFinite(office.lon) ? office : null;
  return {
    mode: 'jobsite',
    position: 'Out Site',
    lat: point.lat,
    lon: point.lon,
    report: reason,
    distance_m: officePoint ? Math.round(distanceMeters(officePoint.lat, officePoint.lon, point.lat, point.lon)) : null,
  };
}
