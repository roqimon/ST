import { db } from './db.js';
import { decryptSecret } from './crypto-utils.js';

// Sumber kebenaran tarif UPD untuk pengajuan ST adalah portal BP Net (apps.binapertiwi.co.id).
// calcUpd() di form portal memanggil ajax.php mode=getUpd (wilayah + activity) dan mengisi
// #updharga dengan tarif PER HARI. Tarif berbeda per wilayah dan per akun BP, jadi modul ini
// mereplikasi panggilan tersebut memakai cookie sesi user yang tersimpan.

const PORTAL = 'https://apps.binapertiwi.co.id';
const FORM_URL = `${PORTAL}/ess/form_pengajuandinas.php?id=0`;
const AJAX_URL = `${PORTAL}/bitrix/components/askarasoft/ess.form_pengajuandinas/ajax.php`;

export const ACTIVITY_LABELS = {
  A: 'Bermalam di Hotel',
  B: 'Bermalam di Mess',
  C: 'Bermalam di Mess/Htl+Mkn.',
  D: 'Tidak Bermalam',
};

// Label harus persis sama dengan teks <option> di portal, karena getUpd memakai teks itu.
export const WILAYAH_LABELS = {
  L1: 'Wilayah 1 (Jawa, Bali)',
  L2: 'Wilayah 2 (Sumatera)',
  L3: 'Wilayah 3 (Sulawesi)',
  L4: 'Wilayah 4 (Kalimantan)',
  L5: 'Wilayah 5 (Maluku, NTT, NTB)',
  L6: 'Wilayah 6 (Papua)',
  L7: 'Asia & Timor Leste',
  L8: 'China',
  L9: 'India',
  L10: 'Jepang',
  L11: 'Australia',
  L12: 'USA & Afrika',
  L13: 'Eropa',
  L14: 'Negara selain yang disebutkan',
};

export const UPD_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 jam
const FETCH_TIMEOUT_MS = 12000;

let tableReady = false;
function ensureTable() {
  if (tableReady) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS bp_upd_rates (
      account_key TEXT NOT NULL,
      wilayah TEXT NOT NULL,
      activity TEXT NOT NULL,
      rate INTEGER NOT NULL,
      fetched_at INTEGER NOT NULL,
      PRIMARY KEY (account_key, wilayah, activity)
    )
  `);
  tableReady = true;
}

function accountKeyOf(userRow) {
  return String(userRow?.bp_account_id || userRow?.bp_login || userRow?.username || userRow?.id || '').trim();
}

async function timedFetch(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

async function readPortalMeta(cookieStr) {
  const res = await timedFetch(FORM_URL, {
    headers: { cookie: cookieStr, 'user-agent': 'Mozilla/5.0', accept: 'text/html' },
    redirect: 'manual',
  });
  if (res.status !== 200) {
    const err = new Error(`portal form HTTP ${res.status}`);
    err.code = res.status === 302 || res.status === 303 ? 'bp_session_expired' : 'bp_form_failed';
    throw err;
  }
  const html = await res.text();
  if (/USER_PASSWORD|USER_LOGIN/.test(html) && /<form[^>]+login/i.test(html)) {
    const err = new Error('portal meminta login ulang');
    err.code = 'bp_session_expired';
    throw err;
  }
  const sessid = (html.match(/bitrix_sessid['"]?\s*[:=]\s*['"]([a-f0-9]{32})['"]/i) || [])[1]
    || (html.match(/name="sessid"\s+value="([a-f0-9]{32})"/i) || [])[1]
    || '';
  const userId = (html.match(/userId:\s*(\d+)/) || [])[1] || '';
  if (!sessid || !userId) {
    const err = new Error('sessid/userId portal tidak ditemukan');
    err.code = 'bp_meta_failed';
    throw err;
  }
  return { sessid, userId };
}

async function fetchOneRate(cookieStr, meta, wilayahLabel, activityCode) {
  const body = new URLSearchParams({
    SITE_ID: 's1',
    mode: 'getUpd',
    userId: meta.userId,
    sessid: meta.sessid,
    region: wilayahLabel,
    activity: ACTIVITY_LABELS[activityCode],
  });
  const res = await timedFetch(AJAX_URL, {
    method: 'POST',
    headers: {
      cookie: cookieStr,
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': 'Mozilla/5.0',
      'x-requested-with': 'XMLHttpRequest',
    },
    body,
  });
  if (res.status !== 200) throw Object.assign(new Error(`portal ajax HTTP ${res.status}`), { code: 'bp_ajax_failed' });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch {
    throw Object.assign(new Error('respons getUpd bukan JSON'), { code: 'bp_ajax_failed' });
  }
  const rate = Number(json?.DATA?.upd);
  if (!json?.SUCCESS || !Number.isFinite(rate) || rate <= 0) {
    const msg = json?.ERROR?.[0]?.MESSAGE || 'getUpd gagal';
    throw Object.assign(new Error(String(msg).slice(0, 160)), { code: 'bp_rate_rejected' });
  }
  return Math.round(rate);
}

function readCache(accountKey, wilayah) {
  ensureTable();
  const rows = db.prepare(
    'SELECT activity, rate, fetched_at FROM bp_upd_rates WHERE account_key = ? AND wilayah = ?'
  ).all(accountKey, wilayah);
  if (!rows.length) return null;
  const rates = {};
  let fetchedAt = 0;
  for (const r of rows) {
    rates[r.activity] = Number(r.rate);
    fetchedAt = Math.max(fetchedAt, Number(r.fetched_at) || 0);
  }
  for (const code of Object.keys(ACTIVITY_LABELS)) if (!rates[code]) return null;
  return { rates, fetchedAt };
}

function writeCache(accountKey, wilayah, rates, fetchedAt) {
  ensureTable();
  const stmt = db.prepare(
    `INSERT INTO bp_upd_rates (account_key, wilayah, activity, rate, fetched_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(account_key, wilayah, activity) DO UPDATE SET rate = excluded.rate, fetched_at = excluded.fetched_at`
  );
  for (const [activity, rate] of Object.entries(rates)) stmt.run(accountKey, wilayah, activity, rate, fetchedAt);
}

/**
 * Tarif UPD resmi BP Net untuk satu wilayah (A–D), per hari.
 * @returns {Promise<{rates: object, source: 'portal'|'cache'|'stale', fetchedAt: number, warning?: string}>}
 */
export async function getBpUpdRates(userRow, wilayahCode, { force = false } = {}) {
  const wilayah = String(wilayahCode || '').trim().toUpperCase();
  if (!WILAYAH_LABELS[wilayah]) throw Object.assign(new Error('Wilayah tidak dikenal'), { code: 'bad_wilayah' });

  const accountKey = accountKeyOf(userRow);
  if (!accountKey) throw Object.assign(new Error('Akun BP user tidak tersedia'), { code: 'no_bp_account' });

  const cached = readCache(accountKey, wilayah);
  const fresh = cached && Date.now() - cached.fetchedAt < UPD_CACHE_TTL_MS;
  if (fresh && !force) return { rates: cached.rates, source: 'cache', fetchedAt: cached.fetchedAt };

  let cookieStr = '';
  try { cookieStr = decryptSecret(userRow?.bp_cookies) || ''; } catch { /* cookie rusak */ }
  if (!cookieStr) {
    if (cached) return { rates: cached.rates, source: 'stale', fetchedAt: cached.fetchedAt, warning: 'cookie BP tidak ada' };
    throw Object.assign(new Error('Cookie BP tidak tersimpan, silakan login ulang ke BP Net'), { code: 'no_bp_cookies' });
  }

  try {
    const meta = await readPortalMeta(cookieStr);
    const rates = {};
    await Promise.all(Object.keys(ACTIVITY_LABELS).map(async (code) => {
      rates[code] = await fetchOneRate(cookieStr, meta, WILAYAH_LABELS[wilayah], code);
    }));
    const fetchedAt = Date.now();
    writeCache(accountKey, wilayah, rates, fetchedAt);
    return { rates, source: 'portal', fetchedAt };
  } catch (err) {
    if (cached) {
      return { rates: cached.rates, source: 'stale', fetchedAt: cached.fetchedAt, warning: err.message };
    }
    throw err;
  }
}
