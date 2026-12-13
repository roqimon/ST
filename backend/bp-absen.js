/**
 * Modul Absen (Clock In / Clock Out) BP NET via REST Bitrix24.
 *
 * Kenapa lewat REST, bukan aplikasi BP NET:
 * - Aplikasi mobile memvalidasi mock location di sisi klien, lalu menolak absen.
 * - Endpoint REST /rest/timeman.* tidak peduli asal koordinat; LAT/LON yang kita
 *   kirim langsung tersimpan sebagai LAT_OPEN/LON_OPEN pada record timecontrol.
 *
 * Catatan penting soal sesi:
 * Portal memutar PHPSESSID pada setiap respons, jadi cookie harus disimpan dalam
 * "jar" dan Set-Cookie tiap respons WAJIB digabung. Kalau tidak, sessid hasil
 * baca halaman berbeda dengan cookie yang dikirim dan Bitrix menjawab
 * session_failed. Jar akhir dikembalikan ke pemanggil supaya bisa dipersist.
 */

import { authenticateBP, extractAuthenticatedBitrixUserId } from './bp-sync.js';

const BASE_URL = 'https://apps.binapertiwi.co.id';
const TIMEMAN_PAGE = `${BASE_URL}/timeman/timeman.php`;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36';

export const ABSEN_ACTIONS = new Set(['open', 'close', 'pause', 'reopen']);

function isLoginHtml(html) {
  return Boolean(
    html
    && html.includes('USER_LOGIN')
    && html.includes('USER_PASSWORD')
    && (html.includes('form_auth') || /name=["']AUTH_FORM["']/i.test(html))
  );
}

function extractSessid(html) {
  const patterns = [
    /'bitrix_sessid'\s*:\s*'([a-f0-9]{16,40})'/i,
    /"bitrix_sessid"\s*:\s*"([a-f0-9]{16,40})"/i,
    /id=["']sessid["'][^>]*value=["']([a-f0-9]{16,40})["']/i,
    /"sessid"\s*:\s*"([a-f0-9]{16,40})"/i,
  ];
  for (const re of patterns) {
    const m = String(html || '').match(re);
    if (m) return m[1];
  }
  return '';
}

function cookieHeaderToJar(header) {
  const jar = new Map();
  for (const part of String(header || '').split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf('=');
    if (idx < 0) continue;
    const name = trimmed.slice(0, idx).trim();
    if (name) jar.set(name, trimmed.slice(idx + 1).trim());
  }
  return jar;
}

function jarToHeader(jar) {
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

function absorbSetCookie(jar, res) {
  const list = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie') || ''];
  for (const raw of list) {
    if (!raw) continue;
    const pair = String(raw).split(';')[0];
    const idx = pair.indexOf('=');
    if (idx < 0) continue;
    const name = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    if (name) jar.set(name, value);
  }
}

async function fetchRaw(url, jar, init = {}, timeoutMs = 20000) {
  const res = await fetch(url, {
    ...init,
    headers: {
      Cookie: jarToHeader(jar),
      'User-Agent': UA,
      'X-Requested-With': 'XMLHttpRequest',
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  absorbSetCookie(jar, res);
  return res;
}

/**
 * Ambil sessid dari halaman portal terautentikasi, login ulang bila cookie mati.
 * @returns {{sessid: string, cookies: string, jar: Map<string,string>}}
 */
async function resolveSessid({ cookies, username, password, accountId }) {
  const jar = cookieHeaderToJar(cookies);

  const load = async () => {
    const res = await fetchRaw(TIMEMAN_PAGE, jar);
    const html = await res.text();
    const identityOk = !accountId || extractAuthenticatedBitrixUserId(html) === accountId;
    return { html, identityOk };
  };

  let attempt = await load();
  if (jar.size === 0 || isLoginHtml(attempt.html) || !attempt.identityOk) {
    if (!username || !password) {
      const err = new Error('AUTH_EXPIRED: Sesi BP NET berakhir dan kredensial login BP belum diatur.');
      err.statusCode = 401;
      throw err;
    }
    const fresh = await authenticateBP(username, password, accountId);
    for (const [name, value] of cookieHeaderToJar(fresh).entries()) jar.set(name, value);
    attempt = await load();
    if (isLoginHtml(attempt.html) || !attempt.identityOk) {
      const err = new Error('AUTH_FAILED: Gagal login ke portal BP NET dengan kredensial tersimpan.');
      err.statusCode = 401;
      throw err;
    }
  }

  const sessid = extractSessid(attempt.html);
  if (!sessid) {
    const err = new Error('SESSID_NOT_FOUND: Tidak bisa mengambil token sesi Bitrix dari halaman Worktime.');
    err.statusCode = 502;
    throw err;
  }
  return { sessid, cookies: jarToHeader(jar), jar };
}

function isSessionFailure(err) {
  return /SESSID|session_failed/i.test(err?.message || '');
}

async function callRest(method, params, { sessid, jar }) {
  const body = new URLSearchParams({ sessid, ...params });
  const res = await fetchRaw(`${BASE_URL}/rest/${method}.json`, jar, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* biarkan null */ }
  if (!json) {
    const err = new Error(`Respons ${method} bukan JSON (HTTP ${res.status}). Sesi kemungkinan kedaluwarsa.`);
    err.statusCode = 502;
    throw err;
  }
  if (json.error) {
    const msg = typeof json.error === 'string' ? json.error : (json.error_description || json.error.message || 'Penolakan Bitrix');
    const err = new Error(`BP menolak ${method}: ${msg}`);
    err.statusCode = /AUTH|SESSID/i.test(msg) ? 401 : 409;
    throw err;
  }
  return json.result;
}

/** Panggil REST; sekali ulang dengan sesi baru bila Bitrix menolak sessid. */
async function callRestWithSession(method, params, creds) {
  const session = await resolveSessid(creds);
  try {
    const result = await callRest(method, params, session);
    return { result, cookies: jarToHeader(session.jar) };
  } catch (err) {
    if (!isSessionFailure(err)) throw err;
    const retry = await resolveSessid({ ...creds, cookies: jarToHeader(session.jar) });
    const result = await callRest(method, params, retry);
    return { result, cookies: jarToHeader(retry.jar) };
  }
}

export async function getWorkdayStatus({ cookies, username, password, accountId }) {
  const creds = { cookies, username, password, accountId };
  const first = await callRestWithSession('timeman.status', {}, creds);
  return { status: first.result, cookies: first.cookies };
}

/**
 * Jalankan aksi absen. Koordinat wajib (LAT/LON) supaya timecontrol mencatat
 * lokasi, bukan 0,0 seperti kalau clock in lewat web biasa.
 */
export async function punchWorkday({
  action,
  lat,
  lon,
  report = '',
  position = '',
  device = 'mobile',
  cookies,
  username,
  password,
  accountId,
}) {
  if (!ABSEN_ACTIONS.has(action)) {
    const err = new Error(`Aksi tidak dikenal: ${action}. Pilihan: ${[...ABSEN_ACTIONS].join(', ')}.`);
    err.statusCode = 400;
    throw err;
  }
  const latitude = Number(lat);
  const longitude = Number(lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    const err = new Error('Koordinat LAT/LON tidak valid.');
    err.statusCode = 400;
    throw err;
  }
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    const err = new Error('Koordinat LAT/LON di luar rentang bumi.');
    err.statusCode = 400;
    throw err;
  }

  const creds = { cookies, username, password, accountId };
  const params = {
    LAT: latitude.toFixed(7),
    LON: longitude.toFixed(7),
    DEVICE: device,
  };
  if (report) params.REPORT = String(report).slice(0, 500);
  if (position) params.POSITION = String(position).slice(0, 50);
  if (action === 'reopen') params.NEW_ACTION_NAME = 'reopen';

  const punched = await callRestWithSession(`timeman.${action}`, params, creds);
  const afterSession = await resolveSessid({ ...creds, cookies: punched.cookies });
  const after = await callRest('timeman.status', {}, afterSession);
  return { result: punched.result, status: after, cookies: afterSession.cookies };
}
