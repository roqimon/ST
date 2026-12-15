/**
 * Absen BP NET lewat API aplikasi mobile BPEasy (com.binapertiwi.bpeasyapp).
 *
 * Kenapa lewat API ini, bukan REST Bitrix `timeman.open/close`:
 * - REST v2 tidak punya parameter POSITION; kalau dikirim pun diabaikan, jadi
 *   record punch dari ST selalu ber-Position kosong dan tidak memicu alur
 *   approval Out Site.
 * - Aplikasi BPEasy di HP mengirim absen ke `/custom/mobile/exec.php`
 *   (komponen `askarasoftbpeasy:home`, act `get_attendance` / `do_attendance`)
 *   dan server BPEasy-lah yang menulis Position (On Site/Out Site) + Reason ke
 *   record timeman Bitrix.
 *
 * Alur yang ditiru dari APK (assets/www, HTML komponen home):
 * 1. `get_attendance` + lat/long -> status hari ini (STATUS OPENED, TIME_START, ...).
 * 2. `do_attendance` + mode=In|Out + lat/long -> kirim absen.
 *    Kalau titik di luar area kantor, respons berisi `data.reason` (belum
 *    tercatat); aplikasi lalu bertanya alasan dan mengirim ulang dengan
 *    `outsite=true&reason=<teks>`.
 */

const BASE_URL = String(process.env.BP_MOBILE_API_BASE || 'https://apps.binapertiwi.co.id').replace(/\/+$/, '');
const MOBILE_API_KEY = process.env.BP_MOBILE_API_KEY
  || 'QwFn/qI6eQ1cwo7n2lLO88mFtXFu0hK+LqUcQnYmiHo=';
const COMPONENT = 'askarasoftbpeasy:home';
const USER_AGENT = 'okhttp/4.12.0';
const MAX_REASON_LENGTH = 500;

export const MOBILE_ABSEN_ACTIONS = new Set(['open', 'close']);

function apiError(message, statusCode = 502, code = '') {
  const err = new Error(message);
  if (statusCode) err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function requireCreds(username, password) {
  if (!username || !password) {
    throw apiError('Kredensial BP NET belum diatur untuk akun ini.', 400, 'BP_CREDENTIALS_MISSING');
  }
}

function normalizeCoordinates(lat, lon) {
  const latitude = Number(lat);
  const longitude = Number(lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw apiError('Koordinat LAT/LON tidak valid.', 400, 'UNKNOWN_COORDINATES');
  }
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    throw apiError('Koordinat LAT/LON di luar rentang bumi.', 400, 'UNKNOWN_COORDINATES');
  }
  return { lat: latitude.toFixed(7), lon: longitude.toFixed(7) };
}

async function callMobile(act, params, fetchImpl = fetch) {
  const body = new URLSearchParams({
    component: COMPONENT,
    apikey: MOBILE_API_KEY,
    key: MOBILE_API_KEY,
    act,
    ...params,
  });
  let res;
  try {
    res = await fetchImpl(`${BASE_URL}/custom/mobile/exec.php`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT,
      },
      body,
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    throw apiError(`Gagal menghubungi API absen BP NET: ${err.message}`, 502, 'BP_MOBILE_UNREACHABLE');
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* ditangani di bawah */ }
  if (!json) {
    throw apiError(`Respons ${act} bukan JSON (HTTP ${res.status}).`, 502, 'BP_MOBILE_NOT_JSON');
  }
  if (json.status !== 'success') {
    const message = String(json.message || `Permintaan ${act} ditolak BP NET.`);
    const statusCode = /login|password|credential|auth/i.test(message) ? 401 : 409;
    throw apiError(`BP menolak ${act}: ${message}`, statusCode, 'BP_MOBILE_REJECTED');
  }
  return json.data && typeof json.data === 'object' ? json.data : {};
}

/** Status workday hari ini (read-only). */
export async function getMobileAttendance({ username, password, lat, lon, fetchImpl = fetch }) {
  requireCreds(username, password);
  const coords = normalizeCoordinates(lat, lon);
  return callMobile('get_attendance', {
    username,
    password,
    lat: coords.lat,
    long: coords.lon,
  }, fetchImpl);
}

/** Satu panggilan tulis: do_attendance (mode 'In' atau 'Out'). */
export async function punchMobileAttendance({
  mode,
  lat,
  lon,
  outsite = false,
  reason = '',
  username,
  password,
  fetchImpl = fetch,
}) {
  requireCreds(username, password);
  const normalized = String(mode || '').trim().toLowerCase();
  const apiMode = normalized === 'in' ? 'In' : normalized === 'out' ? 'Out' : null;
  if (!apiMode) {
    throw apiError('Mode absen harus In atau Out.', 400, 'UNKNOWN_ABSEN_MODE');
  }
  const coords = normalizeCoordinates(lat, lon);
  const params = {
    username,
    password,
    mode: apiMode,
    lat: coords.lat,
    long: coords.lon,
  };
  const text = normalizeReason(reason).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').slice(0, MAX_REASON_LENGTH);
  if (outsite) {
    if (!text) {
      throw apiError('Alasan wajib diisi untuk absen di luar area kantor.', 400, 'OUTSITE_REASON_REQUIRED');
    }
    params.outsite = 'true';
    params.reason = text;
  } else if (text) {
    // Keterangan juga dikirim untuk absen On Site (sama-sama membawa reason).
    params.reason = text;
  }
  return callMobile('do_attendance', params, fetchImpl);
}

function normalizeReason(value) {
  return String(value === null || value === undefined ? '' : value).trim();
}

/**
 * Pastikan BP NET benar-benar mencatat punch: bandingkan status setelah kirim.
 * - Clock In sukses: STATUS OPENED (atau IN_PROGRESS untuk outsite yang menunggu approval).
 * - Clock Out sukses: STATUS bukan OPENED lagi (atau IN_PROGRESS bila menunggu approval).
 * Kalau status tidak berubah, lempar 409 supaya UI tidak menampilkan "berhasil" palsu.
 */
export function assertPunchConfirmed({ action, after, resultText = '' }) {
  const status = String(after?.STATUS || '').toUpperCase();
  const inProgress = after?.IN_PROGRESS === true;
  if (inProgress) return { confirmed: true, pendingApproval: true };
  const ok = action === 'open' ? status === 'OPENED' : status !== 'OPENED';
  if (!ok) {
    const detail = resultText ? ` (${String(resultText).slice(0, 160)})` : '';
    throw apiError(
      `BP NET belum mencatat ${action === 'open' ? 'Clock In' : 'Clock Out'}; status masih ${status || 'kosong'}${detail}.`,
      409,
      'PUNCH_NOT_CONFIRMED',
    );
  }
  return { confirmed: true, pendingApproval: false };
}

/**
 * Kirim absen mengikuti alur aplikasi BPEasy:
 * 1) do_attendance tanpa outsite;
 * 2) bila balasan berisi `reason` (lokasi di luar kantor), kirim ulang dengan
 *    `outsite=true` + reason dari rencana absen ST;
 * 3) bila reason kosong dari klien, lempar 409 OUTSITE_REASON_REQUIRED supaya
 *    UI meminta keterangan.
 * @returns {{data: object, outsiteUsed: boolean, firstResponse: object}}
 */
export async function punchMobileAttendanceWithOutsite({
  mode,
  lat,
  lon,
  report = '',
  username,
  password,
  fetchImpl = fetch,
}) {
  const base = { mode, lat, lon, username, password, fetchImpl };
  const first = await punchMobileAttendance({ ...base, reason: report });
  if (!normalizeReason(first.reason)) {
    return { data: first, outsiteUsed: false, firstResponse: first };
  }
  const reason = normalizeReason(report);
  if (!reason) {
    throw apiError(
      `Lokasi Anda di luar area kantor (${normalizeReason(first.reason).slice(0, 120)}). Keterangan wajib diisi.`,
      409,
      'OUTSITE_REASON_REQUIRED',
    );
  }
  const data = await punchMobileAttendance({ ...base, outsite: true, reason });
  if (normalizeReason(data.reason)) {
    throw apiError(`BP NET menolak absen di luar kantor: ${normalizeReason(data.reason)}`, 409, 'OUTSITE_REJECTED');
  }
  return { data, outsiteUsed: true, firstResponse: first };
}
