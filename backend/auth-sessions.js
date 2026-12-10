import crypto from 'node:crypto';
import { db } from './db.js';

const COOKIE_NAME = 'st_session';
const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function readSession(req) {
  const prefix = `${COOKIE_NAME}=`;
  const cookie = req.headers.cookie?.split(';').find(value => value.trimStart().startsWith(prefix));
  const token = cookie?.trim().slice(prefix.length);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return db.prepare(`
    SELECT s.session_id, s.user_id, s.expires_at FROM auth_sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).get(hashToken(token), Date.now()) || null;
}

export function createSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const sessionId = crypto.randomUUID();
  const expiresAt = Date.now() + SESSION_LIFETIME_MS;
  db.prepare('INSERT INTO auth_sessions (token_hash, session_id, user_id, expires_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), sessionId, userId, expiresAt);
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure: req.secure || process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: SESSION_LIFETIME_MS,
  });
  return { id: sessionId, expiresAt };
}

export function revokeSession(sessionId) {
  db.prepare('DELETE FROM auth_sessions WHERE session_id = ?').run(sessionId);
}

export function isSessionActive(sessionId) {
  return Boolean(db.prepare('SELECT 1 FROM auth_sessions WHERE session_id = ? AND expires_at > ?').get(sessionId, Date.now()));
}

export function getOfflineKey(userId) {
  const candidate = crypto.randomBytes(32).toString('base64url');
  db.prepare('UPDATE users SET offline_key = ? WHERE id = ? AND offline_key IS NULL').run(candidate, userId);
  return db.prepare('SELECT offline_key FROM users WHERE id = ?').get(userId).offline_key;
}

// Wrap an existing browser queue key without receiving any receipt or expense data.
export function wrapLegacyOutboxKey(userId, itemId, key) {
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId)) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(getOfflineKey(userId), 'base64url'), iv);
  cipher.setAAD(Buffer.from(`outbox-wrap:${userId}:${itemId}`));
  const sealed = Buffer.concat([cipher.update(key, 'base64url'), cipher.final(), cipher.getAuthTag()]);
  return { iv: iv.toString('base64url'), sealed: sealed.toString('base64url') };
}
