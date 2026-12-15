// Bantuan untuk fitur "Kunci API Provider" di halaman Pengaturan.
// Modul ini tidak menyentuh jaringan; semua pengujian key dilakukan oleh
// /home/ubuntu/bin/oni-key-apply.py supaya logika apply tetap satu tempat.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

// Provider yang bisa diganti dari aplikasi. `kind` menentukan cara menerapkan:
//  - proxy : tulis ONI_API_KEYS di drop-in oni-queue-proxy lalu restart antrean
//  - env   : tulis satu variabel di ~/.hermes/.env lalu restart gateway Hermes
export const API_KEY_PROVIDERS = {
  fenrir: {
    id: 'fenrir',
    label: 'Fenrir',
    kind: 'proxy',
    baseUrl: 'https://oni.lio.id',
    hint: 'Key Fenrir (tg-personal-…). Boleh lebih dari satu, dipisah koma/spasi.',
    multiple: true,
  },
  sumopod: {
    id: 'sumopod',
    label: 'Sumopod',
    kind: 'env',
    baseUrl: 'https://ai.sumopod.com',
    envVar: 'HERMES_CUSTOM_AI_SUMOPOD_COM_FEDEBA75_API_KEY',
    hint: 'Satu key Sumopod (ai.sumopod.com).',
    multiple: false,
  },
  appverse: {
    id: 'appverse',
    label: 'Appverse',
    kind: 'env',
    baseUrl: 'https://ai.appverse.id',
    envVar: 'HERMES_PROVIDER_APPVERSE_API_KEY',
    hint: 'Satu key Appverse (ai.appverse.id).',
    multiple: false,
  },
  custom: {
    id: 'custom',
    label: 'Custom',
    kind: 'custom',
    baseUrl: '',
    hint: 'Isi base URL, endpoint, dan model sendiri. Tersimpan sebagai provider custom Hermes.',
    multiple: false,
  },
};

export const API_KEY_RE = /^[A-Za-z0-9._-]{20,200}$/;

export function parseApiKeys(raw, multiple = true) {
  const text = Array.isArray(raw) ? raw.join(',') : String(raw || '');
  const parts = text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  const keys = [];
  const invalid = [];
  for (const part of parts) {
    if (!API_KEY_RE.test(part)) { invalid.push(part); continue; }
    if (!keys.includes(part)) keys.push(part);
  }
  const limited = multiple ? keys.slice(0, 5) : keys.slice(0, 1);
  return { keys: limited, invalid, truncated: keys.length > limited.length };
}

export function maskApiKey(key) {
  const value = String(key || '');
  return value.length > 24 ? `${value.slice(0, 16)}…${value.slice(-6)}` : value;
}

export function fingerprintApiKey(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 8);
}

export function readEnvKeys(file, varName) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    const re = new RegExp(`^${varName}=(.*)$`, 'm');
    const m = text.match(re);
    if (!m) return [];
    const value = m[1].trim().replace(/^["']|["']$/g, '');
    return value ? value.split(',').map((s) => s.trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function readDropinKeys(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    const m = text.match(/^Environment="?ONI_API_KEYS=(.*?)"?$/m);
    if (!m) return [];
    return m[1].split(',').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
  } catch {
    return [];
  }
}

export function providerKeys(provider, { dropin, envFile }) {
  if (provider.kind === 'proxy') return readDropinKeys(dropin);
  return readEnvKeys(envFile, provider.envVar);
}

// Base URL custom dipakai apa adanya. Kalau user hanya menulis host tanpa path
// (https://api.contoh.id), tambahkan /v1 supaya endpoint models/chat ketemu.
export function normalizeCustomBase(raw) {
  const value = String(raw || '').trim();
  if (!/^https?:\/\/\S+$/i.test(value)) {
    throw new Error('Base URL harus diawali http:// atau https://');
  }
  const url = new URL(value);
  url.hash = '';
  url.search = '';
  let href = url.href.replace(/\/+$/, '');
  if (!url.pathname || url.pathname === '/' || url.pathname === '') {
    href = `${url.origin}/v1`;
  }
  return href;
}

// Konfirmasi ringan di form kunci API: "z" atau titik-titik (.., ..., dst).
// Password akun BP tetap diterima terpisah supaya bisa dikembalikan ke cara lama.
export function isConfirmAccepted(input, phrase) {
  const value = String(input ?? '').trim();
  if (!value) return false;
  if (value.toLowerCase() === String(phrase ?? '').trim().toLowerCase()) return true;
  return /^\.{2,}$/.test(value);
}

// Provider OpenAI-compatible menjawab /models dengan beberapa bentuk berbeda.
export function parseModelList(payload) {
  const raw = Array.isArray(payload)
    ? payload
    : (payload?.data || payload?.models || []);
  const ids = [];
  for (const item of raw) {
    const id = typeof item === 'string' ? item : (item?.id || item?.name || item?.model);
    if (typeof id === 'string' && id.trim() && !ids.includes(id.trim())) ids.push(id.trim());
  }
  return ids.slice(0, 200);
}

export function requestPath(dir) {
  return path.join(dir, 'pending-key.json');
}

export function resultPath(dir) {
  return path.join(dir, 'pending-key.result.json');
}

// Tulis permintaan secara atomik (file sementara + rename) supaya path unit
// systemd tidak pernah membaca JSON setengah jadi.
export function writeRequest(dir, payload) {
  const target = requestPath(dir);
  const tmp = path.join(dir, `.pending-key.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, target);
  return target;
}

export function readResult(dir, requestId) {
  try {
    const raw = JSON.parse(fs.readFileSync(resultPath(dir), 'utf8'));
    if (requestId && raw?.id !== requestId) return null;
    return raw;
  } catch {
    return null;
  }
}

export function ensureApiKeyTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS api_key_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      username TEXT,
      provider TEXT,
      result TEXT,
      detail TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);
}
