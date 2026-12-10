import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SECRET_FILE_PATH = path.join(__dirname, '..', '.app-secret');
const LEGACY_SECRET = 'bp-st-deklarasi-default-secret-2026';
const LEGACY_SECRET_KEY = crypto
  .createHash('sha256')
  .update(LEGACY_SECRET)
  .digest();

function resolveAppSecret() {
  let secret = process.env.APP_SECRET?.trim();
  if (process.env.APP_SECRET === undefined) {
    try {
      secret = fs.readFileSync(SECRET_FILE_PATH, 'utf8').trim();
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      const tempPath = `${SECRET_FILE_PATH}.${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(tempPath, `${crypto.randomBytes(32).toString('hex')}\n`, { mode: 0o600, flag: 'wx' });
      try {
        fs.linkSync(tempPath, SECRET_FILE_PATH);
      } catch (linkErr) {
        if (linkErr.code !== 'EEXIST') throw linkErr;
      } finally {
        fs.unlinkSync(tempPath);
      }
      secret = fs.readFileSync(SECRET_FILE_PATH, 'utf8').trim();
    }
  }
  if (!secret || Buffer.byteLength(secret) < 32 || secret === LEGACY_SECRET) {
    throw new Error('APP_SECRET atau .app-secret harus berisi kunci acak minimal 32 byte.');
  }
  return secret;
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
