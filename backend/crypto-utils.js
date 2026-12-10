import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SECRET_FILE_PATH = path.join(__dirname, '..', '.app-secret');
const LEGACY_SECRET_KEY = crypto
  .createHash('sha256')
  .update('bp-st-deklarasi-default-secret-2026')
  .digest();

function resolveAppSecret() {
  if (process.env.APP_SECRET && process.env.APP_SECRET.trim()) {
    return process.env.APP_SECRET.trim();
  }
  try {
    if (fs.existsSync(SECRET_FILE_PATH)) {
      const existing = fs.readFileSync(SECRET_FILE_PATH, 'utf8').trim();
      if (existing) return existing;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SECRET_FILE_PATH, generated + '\n', { mode: 0o600 });
    return generated;
  } catch (err) {
    console.warn('[Crypto] Gagal membaca/membuat .app-secret, memakai fallback:', err.message);
    return 'bp-st-deklarasi-default-secret-2026';
  }
}

const SECRET_KEY = crypto
  .createHash('sha256')
  .update(resolveAppSecret())
  .digest();

/**
 * Encrypt a plaintext string using AES-256-GCM.
 */
export function encryptSecret(plaintext) {
  if (!plaintext || typeof plaintext !== 'string') return plaintext;
  if (plaintext.startsWith('enc:')) return plaintext;

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', SECRET_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function tryDecryptWithKey(stored, key) {
  const [, ivHex, tagHex, dataHex] = stored.split(':');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final()
  ]);
  return decrypted.toString('utf8');
}

/**
 * Decrypt an AES-256-GCM encrypted string, or return as-is if legacy plaintext.
 */
export function decryptSecret(stored) {
  if (!stored || typeof stored !== 'string') return stored;
  if (!stored.startsWith('enc:')) return stored;

  try {
    return tryDecryptWithKey(stored, SECRET_KEY);
  } catch {
    try {
      // Fallback kompatibilitas untuk data terenkripsi sebelum .app-secret digenerate
      return tryDecryptWithKey(stored, LEGACY_SECRET_KEY);
    } catch {
      return null;
    }
  }
}

/**
 * Sign a compact HMAC-SHA256 token (JWT-like, zero external deps).
 */
export function signToken(payload, expiresInSeconds = 7 * 24 * 3600) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(
    JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + expiresInSeconds })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SECRET_KEY)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

/**
 * Verify and decode an HMAC-SHA256 token. Returns payload or null.
 */
export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [header, body, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SECRET_KEY)
    .update(`${header}.${body}`)
    .digest('base64url');

  if (sig.length !== expectedSig.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}
