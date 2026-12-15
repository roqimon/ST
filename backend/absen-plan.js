/**
 * Rencana absen (Clock In / Clock Out) dari permintaan klien.
 *
 * Aturan yang dipakai aplikasi ST (otomatis, bukan pilih manual):
 * - Server menghitung jarak titik yang dikirim klien ke titik kantor.
 * - Jarak <= radius (default 100 m) -> "Area Kantor" (On Site): memakai titik
 *   kantor + sebaran acak 5-20 m, tidak butuh keterangan. Titik kiriman klien
 *   sengaja dibuang supaya label On Site tidak pernah membawa koordinat jauh.
 * - Jarak > radius -> "Jobsite" (Out Site): titik kiriman dipakai apa adanya dan
 *   keterangan wajib (dikirim ke BP NET sebagai REPORT / "Reason").
 * - Klien tanpa titik (GPS mati/ditolak) jatuh ke perilaku lama: `position`
 *   menentukan mode, dan jobsite tetap wajib titik + keterangan.
 *
 * Modul murni supaya bisa diuji tanpa memanggil BP NET.
 */

import { coerceCoordinatePair } from './location-parse.js';

const MAX_REPORT_LENGTH = 500;
const MIN_REPORT_LENGTH = 5;
export const DEFAULT_SITE_RADIUS_M = 100;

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

function officeModePlan(distanceM = null, report = '') {
  return {
    mode: 'office',
    position: 'On Site',
    report,
    distance_m: distanceM === null ? null : Math.round(distanceM),
  };
}

function requireReason(reason, code) {
  if (reason.length < MIN_REPORT_LENGTH) {
    return {
      error: `Keterangan wajib diisi minimal ${MIN_REPORT_LENGTH} karakter.`,
      code,
    };
  }
  return null;
}

/**
 * @param {{position?:string, lat?:any, lon?:any, report?:string,
 *          office?:{lat:number, lon:number}, radiusM?:number}} input
 * @returns {{mode:'office', position:'On Site', report:string, distance_m:number|null} |
 *           {mode:'jobsite', position:'Out Site', lat:number, lon:number, report:string, distance_m:number|null} |
 *           {error:string, code:string, distance_m?:number}}
 */
export function buildAbsenPlan({ position, lat, lon, report, office, radiusM } = {}) {
  const mode = normalizeMode(position);
  const radius = Number.isFinite(Number(radiusM)) && Number(radiusM) > 0
    ? Number(radiusM)
    : DEFAULT_SITE_RADIUS_M;
  const point = coerceCoordinatePair(lat, lon);
  const officePoint = office && Number.isFinite(office.lat) && Number.isFinite(office.lon) ? office : null;
  const reason = normalizeAbsenReport(report);

  // Jalur utama: keputusan On Site / Out Site diambil dari JARAK, bukan label
  // mode klien. Keterangan wajib di KEDUA mode (On Site maupun Out Site).
  if (point && officePoint) {
    const distance = distanceMeters(officePoint.lat, officePoint.lon, point.lat, point.lon);
    if (distance <= radius) {
      const missing = requireReason(reason, 'OFFICE_REASON_REQUIRED');
      if (missing) return { ...missing, distance_m: Math.round(distance) };
      return officeModePlan(distance, reason);
    }
    if (reason.length < MIN_REPORT_LENGTH) {
      return {
        error: `Titik ${Math.round(distance)} m dari kantor (di luar ${radius} m). Keterangan wajib diisi minimal ${MIN_REPORT_LENGTH} karakter.`,
        code: 'JOB_SITE_REASON_REQUIRED',
        distance_m: Math.round(distance),
      };
    }
    return {
      mode: 'jobsite',
      position: 'Out Site',
      lat: point.lat,
      lon: point.lon,
      report: reason,
      distance_m: Math.round(distance),
    };
  }

  if (mode === 'office') {
    const missing = requireReason(reason, 'OFFICE_REASON_REQUIRED');
    if (missing) return missing;
    return officeModePlan(null, reason);
  }
  if (mode === 'jobsite') {
    if (!point) {
      return { error: 'Titik lokasi wajib diisi untuk absen di luar area kantor.', code: 'JOB_SITE_POINT_REQUIRED' };
    }
    if (reason.length < MIN_REPORT_LENGTH) {
      return {
        error: `Keterangan wajib diisi minimal ${MIN_REPORT_LENGTH} karakter untuk absen di luar area kantor.`,
        code: 'JOB_SITE_REASON_REQUIRED',
      };
    }
    return { mode: 'jobsite', position: 'Out Site', lat: point.lat, lon: point.lon, report: reason, distance_m: null };
  }
  return { error: 'Mode absen tidak dikenal. Pilih Area Kantor atau Jobsite.', code: 'UNKNOWN_POSITION' };
}
