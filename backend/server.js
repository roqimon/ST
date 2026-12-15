import express from 'express';
import cors from 'cors';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import { db, initDatabase, checkpointWal } from './db.js';
import { encryptSecret, decryptSecret } from './crypto-utils.js';
import { resolveUpdRates, saveUserRates, clearUserRates, saveRates, clearRates, parseRatePair } from './upd-rates.js';
import { getBpUpdRates, WILAYAH_LABELS, ACTIVITY_LABELS } from './bp-upd-rates.js';
import { readSession, createSession, revokeSession, isSessionActive, getOfflineKey, wrapLegacyOutboxKey } from './auth-sessions.js';
import { syncBitrixData, authenticateBPAccount, checkPengajuanStEligibility, fetchPengajuanDetailFast, isBpOwner } from './bp-sync.js';
import { fetchLemburFormWithPlaywright } from './bp-playwright.js';
import { fetchAttendanceFast, fetchLemburHistoryFast } from './bp-fast-lembur.js';
import { detectReceiptOrientation, ensureReceiptUpright } from './receipt-orientation.js';
import { getWorkdayStatus, punchWorkday, ABSEN_ACTIONS } from './bp-absen.js';
import { parseLocationInput, extractPlusCode, decodePlusCode } from './location-parse.js';
import { buildAbsenPlan } from './absen-plan.js';
import { handleExportSummary, handleExportZip } from './st-export.js';
import { isBlockedHost } from './net-guard.js';
import {
  API_KEY_PROVIDERS,
  parseApiKeys,
  maskApiKey,
  fingerprintApiKey,
  providerKeys,
  writeRequest,
  readResult,
  ensureApiKeyTable,
  normalizeCustomBase,
  parseModelList,
  isConfirmAccepted,
} from './api-key.js';
import {
  enqueueDeclarationJob,
  getJobStatus,
  enqueuePengajuanJob,
  getPengajuanJobStatus,
  enqueueLemburJob,
  getLemburJobStatus,
  recoverStaleJobs,
} from './job-queue.js';
import {
  evaluateAttendanceOvertime,
  computeOvertimeMetrics,
  formatPeriodeFromIso,
  timeToMinutes,
} from './lembur-rules.js';
import {
  getOccupiedRanges,
  checkDateOverlap,
  formatDateDMY,
  getDeclaredDatesList,
  findDeclaredDateConflict,
} from './date-lock.js';
import { closeSharedBrowser } from './bitrix-autofill.js';
import { startMaintenanceScheduler } from './maintenance.js';
import { httpCompression } from './http-compression.js';
import {
  registerSseClient,
  closeSessionSseClients,
  broadcastUserEvent,
  clearUserAuthError,
  runWithManualPriority,
  enqueueBackgroundSync,
  startSyncSchedulers,
} from './realtime-sync.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.join(__dirname, '..');
const UPLOAD_DIR = path.join(ROOT_DIR, 'uploads');

if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

const MIME_TO_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf'
};

// Multer storage
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = MIME_TO_EXT[file.mimetype] || '.bin';
    const unique = `${Date.now()}_${Math.round(Math.random() * 1e5)}${ext}`;
    cb(null, unique);
  }
});
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf'
]);

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // Maksimal 5 MB
  fileFilter: (req, file, cb) => {
    if (ALLOWED_MIME_TYPES.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Tipe file tidak diizinkan. Gunakan JPG, PNG, WEBP, atau PDF.'));
    }
  }
});

initDatabase();
// Enkripsi ulang bp_cookies plaintext yang mungkin tersisa dari versi sebelumnya
for (const row of db.prepare("SELECT id, bp_cookies FROM users WHERE bp_cookies IS NOT NULL AND bp_cookies != '' AND bp_cookies NOT LIKE 'enc:%'").all()) {
  db.prepare('UPDATE users SET bp_cookies = ? WHERE id = ?').run(encryptSecret(row.bp_cookies), row.id);
}
recoverStaleJobs();
const stopMaintenance = process.env.DISABLE_SCHEDULERS === '1' ? () => {} : startMaintenanceScheduler(UPLOAD_DIR);

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self)');
  if (!req.path.startsWith('/uploads') && !req.path.startsWith('/api')) {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    );
  }
  next();
});
const PORT = Number(process.env.PORT || 3005);

const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'http://localhost:3005,http://127.0.0.1:3005,https://st.bpservice.web.id')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

app.use(httpCompression());
app.use(cors((req, cb) => {
  const origin = req.get('Origin');
  if (!origin || origin === `${req.protocol}://${req.get('Host')}` || allowedOrigins.includes(origin)) {
    cb(null, { origin: true });
  } else {
    const err = new Error('Origin tidak diizinkan oleh CORS');
    err.statusCode = 403;
    cb(err);
  }
}));
app.use(express.json({ limit: '4mb' }));
app.use(express.static(path.join(ROOT_DIR, 'public'), {
  maxAge: '1h',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html') || filePath.endsWith('.js') || filePath.endsWith('.css') || filePath.endsWith('sw.js') || filePath.endsWith('manifest.json')) {
      res.setHeader('Cache-Control', 'no-cache');
    } else if (/\.(png|jpg|jpeg|webp|ico|svg)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=604800');
    }
  }
}));
function userOwnsUploadFile(userId, relPath, normalizedUrl) {
  if (!userId || !relPath) return false;
  if (relPath.startsWith('screenshots/')) {
    const dJob = db.prepare(`SELECT 1 FROM deklarasi_jobs j JOIN visible_surat_tugas st ON st.id = j.st_id AND st.user_id = j.user_id
      WHERE j.user_id = ? AND j.screenshot_path = ? LIMIT 1`).get(userId, normalizedUrl);
    if (dJob) return true;
    const pJob = db.prepare(`SELECT 1 FROM pengajuan_jobs j JOIN visible_pengajuan_st p ON p.id = j.pengajuan_id AND p.user_id = j.user_id
      WHERE j.user_id = ? AND j.screenshot_path = ? LIMIT 1`).get(userId, normalizedUrl);
    if (pJob) return true;
    const lJob = db.prepare(`SELECT 1 FROM lembur_jobs j JOIN visible_lembur_requests l ON l.id = j.lembur_id AND l.user_id = j.user_id
      WHERE j.user_id = ? AND j.screenshot_path = ? LIMIT 1`).get(userId, normalizedUrl);
    if (lJob) return true;
    return false;
  }
  const baseName = path.basename(relPath);
  const exp = db.prepare(
    'SELECT 1 FROM visible_expenses WHERE user_id = ? AND (receipt_path = ? OR receipt_path = ? OR receipt_path = ?) LIMIT 1'
  ).get(userId, normalizedUrl, relPath, baseName);
  return Boolean(exp);
}

// Batasi tampilan berkas per user: tiap view nota bisa memicu OCR (tesseract).
const uploadViewBuckets = new Map();
function uploadViewLimiter(req, res, next) {
  const key = `uploads:${req.authUserId || req.ip}`;
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const max = 120;
  if (uploadViewBuckets.size > 5000) {
    for (const [k, v] of uploadViewBuckets.entries()) {
      if (now > v.resetAt) uploadViewBuckets.delete(k);
    }
  }
  const entry = uploadViewBuckets.get(key);
  if (!entry || now > entry.resetAt) {
    uploadViewBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return next();
  }
  entry.count += 1;
  if (entry.count > max) {
    return res.status(429).json({ error: 'Terlalu banyak membuka berkas. Coba lagi beberapa menit lagi.' });
  }
  return next();
}

// Antrean orientasi nota: satu pekerja, agar OCR tidak menumpuk di CPU.
const receiptUprightQueue = [];
const receiptUprightPending = new Set();
let receiptUprightWorker = false;

function enqueueReceiptUpright(targetPath) {
  if (receiptUprightPending.has(targetPath)) return;
  receiptUprightPending.add(targetPath);
  receiptUprightQueue.push(targetPath);
  if (receiptUprightQueue.length > 200) {
    const dropped = receiptUprightQueue.shift();
    receiptUprightPending.delete(dropped);
  }
  void runReceiptUprightWorker();
}

async function runReceiptUprightWorker() {
  if (receiptUprightWorker) return;
  receiptUprightWorker = true;
  try {
    while (receiptUprightQueue.length > 0) {
      const next = receiptUprightQueue.shift();
      try {
        await ensureReceiptUpright(next);
      } catch {
        /* berkas rusak / OCR gagal: biarkan apa adanya */
      } finally {
        receiptUprightPending.delete(next);
      }
    }
  } finally {
    receiptUprightWorker = false;
  }
}

app.use('/uploads', uploadViewLimiter, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const session = readSession(req);
  if (!session) {
    return res.status(401).json({ error: 'Akses file ditolak. Silakan login ulang.' });
  }
  let relPath;
  try { relPath = decodeURIComponent(req.path.replace(/^\/+/, '')); } catch {}
  if (!relPath || !/^(?:screenshots\/)?[^/\\\x00]+$/.test(relPath) || relPath.includes('..')) {
    return res.status(400).json({ error: 'Path file tidak valid.' });
  }
  const baseDir = path.resolve(UPLOAD_DIR);
  const targetPath = path.resolve(baseDir, relPath);
  if (!targetPath.startsWith(baseDir + path.sep)) {
    return res.status(403).json({ error: 'Akses ditolak.' });
  }
  const normalizedUrl = `/uploads/${relPath}`;
  const isOwner = userOwnsUploadFile(session.user_id, relPath, normalizedUrl);
  if (!isOwner) {
    return res.status(403).json({ error: 'Akses ditolak. Anda tidak memiliki izin melihat file ini.' });
  }
  // Nota dilihat: ratakan orientasi di ANTREAN latar (bukan di jalur request),
  // supaya membuka banyak nota tidak membebani CPU. View pertama menyajikan
  // berkas apa adanya; view berikutnya sudah tegak.
  if (!relPath.startsWith('screenshots/')) {
    enqueueReceiptUpright(targetPath);
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "sandbox");
  return res.sendFile(targetPath, (err) => {
    if (err && !res.headersSent) {
      res.status(err.statusCode === 404 ? 404 : 500).json({ error: 'File tidak ditemukan.' });
    }
  });
});

app.get('/api/health', (req, res) => {
  try {
    db.prepare('SELECT 1').get();
    res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
  } catch (err) {
    console.error('[Health] DB check gagal:', err.message);
    res.status(500).json({ status: 'error' });
  }
});

// Auth middleware for all /api/* routes except /api/auth/login and /api/health
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.path === '/auth/login' || req.path === '/health') return next();
  const session = readSession(req);
  if (!session || req.get('X-ST-Session') !== session.session_id) {
    return res.status(401).json({ error: 'Sesi tidak valid atau telah berakhir. Silakan login ulang.' });
  }
  req.authSession = session;
  req.authUserId = session.user_id;
  next();
});

// Pembatas untuk endpoint mahal (buka Chromium / login ulang ke BP NET).
// Tanpa ini satu akun bisa memicu puluhan browser dan mematikan server.
const heavyActionBuckets = new Map();
function createHeavyActionLimiter({ scope, max, windowMs }) {
  return (req, res, next) => {
    const key = `${scope}:${req.authUserId || req.ip}`;
    const now = Date.now();
    if (heavyActionBuckets.size > 5000) {
      for (const [k, v] of heavyActionBuckets.entries()) {
        if (now > v.resetAt) heavyActionBuckets.delete(k);
      }
    }
    const entry = heavyActionBuckets.get(key);
    if (!entry || now > entry.resetAt) {
      heavyActionBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      const waitMs = Math.max(1000, entry.resetAt - now);
      res.setHeader('Retry-After', String(Math.ceil(waitMs / 1000)));
      return res.status(429).json({
        error: `Terlalu sering memuat data dari BP NET. Coba lagi dalam ${Math.ceil(waitMs / 60000)} menit.`,
      });
    }
    return next();
  };
}

const bpHeavyLimiter = createHeavyActionLimiter({ scope: 'bp-heavy', max: 20, windowMs: 10 * 60 * 1000 });
app.use([
  '/api/sync',
  '/api/wo/sync',
  '/api/bp/lembur-form',
  '/api/bp/absen/sync',
  '/api/bp/lembur-history/sync',
], bpHeavyLimiter);

// Tolak upload baru bila disk hampir penuh (sisakan ruang untuk DB + WAL + backup lokal).
function hasUploadCapacity(minFreeMb = Number(process.env.UPLOAD_MIN_FREE_MB || 800)) {
  try {
    const stat = fs.statfsSync(UPLOAD_DIR);
    const freeMb = (Number(stat.bavail) * Number(stat.bsize)) / (1024 * 1024);
    return freeMb >= minFreeMb;
  } catch {
    return true;
  }
}
app.use('/api', (req, res, next) => {
  const isMultipart = /^multipart\/form-data/i.test(req.get('content-type') || '');
  if (isMultipart && !hasUploadCapacity()) {
    return res.status(507).json({ error: 'Penyimpanan server hampir penuh. Hubungi admin sebelum mengunggah lagi.' });
  }
  next();
});

// Server-Sent Events stream untuk push update real-time saat aplikasi dibuka
app.get('/api/events', (req, res) => {
  const id = req.authSession.session_id;
  registerSseClient(req.authUserId, id, () => isSessionActive(id), res);
});

app.get('/api/auth/session', (req, res) => {
  const devRow = db.prepare('SELECT bp_login FROM users WHERE id = ?').get(req.authUserId);
  res.json({
    offlineKey: getOfflineKey(req.authUserId),
    aiEnabled: isExternalAiEnabled(),
    absenDev: userOwnsAbsenDev(devRow?.bp_login),
  });
});

function createRateLimiter({ windowMs, max, keyFn, message }) {
  const store = new Map();
  return (req, res, next) => {
    const now = Date.now();
    if (store.size > 1000) {
      for (const [k, v] of store.entries()) {
        if (now > v.resetAt) store.delete(k);
      }
    }
    const keys = [].concat(keyFn(req)).filter(Boolean);
    for (const key of keys) {
      const entry = store.get(key);
      if (!entry || now > entry.resetAt) {
        store.set(key, { count: 1, resetAt: now + windowMs });
      } else {
        entry.count += 1;
        if (entry.count > max) {
          return res.status(429).json({ error: message || 'Terlalu banyak permintaan. Coba lagi nanti.' });
        }
      }
    }
    return next();
  };
}

const legacyOutboxLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyFn: (req) => `legacy:${req.authUserId}:${req.ip || 'unknown'}`,
  message: 'Terlalu banyak permintaan pemulihan outbox.',
});

const aiEndpointLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  // 150 = menahan spam/bot, tapi mode "banyak nota" (5–10 nota sekali unggah)
  // tidak akan pernah terasa. Sebelumnya 30 — terlalu ketat untuk multi-nota.
  max: 150,
  keyFn: (req) => `ai:${req.authUserId}`,
  message: 'Batas pemindaian tercapai sementara. Coba lagi dalam beberapa menit.',
});

const jobSubmitLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyFn: (req) => `job:${req.authUserId}`,
  message: 'Terlalu banyak antrean submit otomatis dalam waktu singkat.',
});

const clientErrorLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 25,
  keyFn: (req) => `cerr:${req.authUserId}:${req.ip || 'unknown'}`,
  message: 'Terlalu banyak laporan error.',
});

app.post('/api/auth/legacy-outbox-key', legacyOutboxLimiter, (req, res) => {
  const { itemId, key } = req.body || {};
  // userId selalu dari sesi — jangan pernah percaya userId kiriman klien (IDOR).
  const userId = req.authUserId;
  if (!Number.isSafeInteger(userId) || userId <= 0 || typeof itemId !== 'string' || !/^[A-Za-z0-9-]{8,128}$/.test(itemId)
    || typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) {
    return res.sendStatus(400);
  }
  const wrappedKey = wrapLegacyOutboxKey(userId, itemId, key);
  if (!wrappedKey) return res.sendStatus(404);
  res.json(wrappedKey);
});
function endSession(session) {
  revokeSession(session.session_id);
  closeSessionSseClients(session.user_id, session.session_id);
}

app.post('/api/auth/logout', (req, res) => {
  endSession(req.authSession);
  res.clearCookie('st_session', { path: '/' });
  res.sendStatus(204);
});

function getIdempotencyKey(req) {
  const raw = req.get('x-idempotency-key');
  if (!raw || typeof raw !== 'string') return '';
  const key = raw.trim();
  if (key.length < 8 || key.length > 128) return '';
  return key;
}

function findIdempotentResponse(userId, idemKey, method, reqPath) {
  if (!idemKey) return null;
  const row = db.prepare(
    'SELECT method, path, status_code, response_json FROM idempotency_keys WHERE user_id = ? AND idem_key = ?'
  ).get(userId, idemKey);
  if (!row || row.method !== method || row.path !== reqPath) return null;
  try {
    return { statusCode: row.status_code || 200, body: JSON.parse(row.response_json) };
  } catch {
    return { statusCode: row.status_code || 200, body: { success: true } };
  }
}

function saveIdempotentResponse(userId, idemKey, method, reqPath, statusCode, body) {
  if (!idemKey) return;
  db.prepare(`
    INSERT OR IGNORE INTO idempotency_keys (user_id, idem_key, method, path, status_code, response_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(userId, idemKey, method, reqPath, statusCode, JSON.stringify(body));
}

app.post('/api/client-errors', clientErrorLimiter, (req, res) => {
  const { message, source, line, col, kind } = req.body || {};
  const cleanMsg = String(message || '').slice(0, 300);
  const cleanSrc = String(source || '').slice(0, 200);
  if (cleanMsg) {
    console.warn(JSON.stringify({
      type: 'client_error',
      userId: req.authUserId,
      kind: String(kind || 'error').slice(0, 40),
      message: cleanMsg,
      source: cleanSrc,
      line: Number.isFinite(Number(line)) ? Number(line) : undefined,
      col: Number.isFinite(Number(col)) ? Number(col) : undefined,
      ts: new Date().toISOString(),
    }));
  }
  res.sendStatus(204);
});

// ==================== SURAT TUGAS API ====================
app.get('/api/st', (req, res) => {
  const rawLimit = req.query.limit !== undefined ? parseInt(String(req.query.limit), 10) : null;
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : null;
  const rawOffset = req.query.offset !== undefined ? parseInt(String(req.query.offset), 10) : 0;
  const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
  let q = `
    SELECT st.*, 
      COALESCE((SELECT SUM(amount) FROM visible_expenses WHERE st_id = st.id AND user_id = st.user_id), 0) as total_expenses,
      (SELECT COUNT(*) FROM daily_plans WHERE st_id = st.id) as total_days
    FROM visible_surat_tugas st
    WHERE user_id = ?
    ORDER BY start_date DESC
  `;
  const userId = req.authUserId;
  if (limit !== null) {
    q += ' LIMIT ? OFFSET ?';
    return res.json(db.prepare(q).all(userId, limit, offset));
  }
  const stList = db.prepare(q).all(userId);
  res.json(stList);
});

// Ekspor deklarasi (ZIP: Excel + semua nota). Didaftarkan SEBELUM /api/st/:id
// supaya "export-zip"/"export-summary" tidak tertangkap sebagai id ST.
const exportOptions = () => ({
  uploadDir: UPLOAD_DIR,
  isStFinished: isStFinishedBackend,
});
app.get('/api/st/export-summary', (req, res) => handleExportSummary(req, res, db, exportOptions()));
app.get('/api/st/export-zip', (req, res) => handleExportZip(req, res, db, exportOptions()));

app.get('/api/st/occupied-dates', (req, res) => {
  const userId = req.authUserId;
  const excludeStId = req.query.exclude_st_id || null;
  const ranges = getOccupiedRanges(userId, excludeStId);
  res.json({ occupied: ranges });
});

app.get('/api/st/declared-dates', (req, res) => {
  const userId = req.authUserId;
  const excludeStId = req.query.exclude_st_id || null;
  const declaredDates = getDeclaredDatesList(userId, excludeStId);
  res.json({ declaredDates });
});

app.post('/api/st', (req, res) => {
  const userId = req.authUserId;
  const { st_number, title, advance_money, start_date, end_date } = req.body || {};
  if (!st_number || !isValidIsoDate(start_date) || !isValidIsoDate(end_date)) {
    return res.status(400).json({ error: 'Data Surat Tugas atau format tanggal tidak valid.' });
  }
  if (end_date < start_date) {
    return res.status(400).json({ error: 'Tanggal selesai tidak boleh lebih awal dari tanggal mulai.' });
  }

  const overlap = checkDateOverlap(userId, start_date, end_date);
  if (overlap) {
    return res.status(409).json({
      error: `Rentang tanggal bertabrakan dengan ST ${overlap.st_number} (${formatDateDMY(overlap.start_date)} s/d ${formatDateDMY(overlap.end_date)}, Status: ${overlap.status}).`,
      overlap,
    });
  }

  let stId = null;
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = db.prepare(`
      INSERT INTO surat_tugas (user_id, st_number, title, advance_money, start_date, end_date, official_end_date)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(userId, String(st_number).trim(), String(title || '').trim() || `Dinas ${st_number}`, Math.max(0, Math.round(Number(advance_money) || 0)), start_date, end_date, end_date);

    stId = Number(result.lastInsertRowid);

    const curr = new Date(`${start_date}T00:00:00Z`);
    const end = new Date(`${end_date}T00:00:00Z`);
    const insertDaily = db.prepare(`
      INSERT OR IGNORE INTO daily_plans (st_id, date, upd_amount)
      VALUES (?, ?, ?)
    `);

    while (curr <= end) {
      const dStr = curr.toISOString().slice(0, 10);
      insertDaily.run(stId, dStr, 0);
      curr.setUTCDate(curr.getUTCDate() + 1);
    }
    db.exec('COMMIT;');
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch {}
    return res.status(500).json({ error: 'Gagal menyimpan Surat Tugas.' });
  }

  // Otomatis tautkan transaksi non-ST yang masuk dalam rentang ST ini
  const autoLink = autoLinkUnassignedExpensesToSt(stId);

  res.json({
    success: true,
    st_id: stId,
    auto_linked_count: autoLink.linked,
    auto_link_skipped: autoLink.skipped,
  });
});

// ===== Periode ST: tanggal resmi (BP) vs perpanjangan lokal =====
// end_date        = periode efektif (dipakai semua query lama)
// official_end_date = tanggal akhir resmi dari BP, tidak boleh dilewati saat revert
// extend_end_date = tanggal akhir hasil perpanjangan lokal (NULL jika tidak diperpanjang)
function getStPeriodInfo(st) {
  const officialEnd = st.official_end_date || st.end_date;
  return {
    officialEnd,
    effectiveEnd: st.end_date,
    extended: Boolean(st.extend_end_date && st.extend_end_date > officialEnd),
  };
}

// Dampak bila periode ST diubah ke targetEnd: pengeluaran & hari rencana yang berada di luar target
function buildStPeriodImpact(st, targetEnd) {
  const expenses = db.prepare(`
    SELECT id, date, category, amount, keterangan
    FROM visible_expenses
    WHERE st_id = ? AND date > ?
    ORDER BY date ASC, id ASC
  `).all(st.id, targetEnd);

  const planRows = db.prepare(`
    SELECT date, wo_number, job_description, upd_amount
    FROM daily_plans
    WHERE st_id = ? AND date > ?
    ORDER BY date ASC
  `).all(st.id, targetEnd);

  const daysWithContent = planRows.filter((p) =>
    (Number(p.upd_amount) || 0) > 0 ||
    (p.wo_number && String(p.wo_number).trim()) ||
    (p.job_description && String(p.job_description).trim())
  );

  return {
    expenses,
    expense_count: expenses.length,
    expense_total: expenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0),
    removed_plan_days: planRows.length,
    plan_days_with_content: daysWithContent.length,
    plan_content_dates: daysWithContent.map((p) => p.date),
  };
}

function validateStPeriodTarget(st, newEndDate) {
  const { officialEnd } = getStPeriodInfo(st);
  if (newEndDate < officialEnd) {
    return {
      status: 400,
      body: {
        error: `Tanggal tidak boleh lebih awal dari tanggal resmi ST (${formatDateDMY(officialEnd)}).`,
        code: 'BEFORE_OFFICIAL',
        official_end_date: officialEnd,
      },
    };
  }
  if (newEndDate < st.start_date) {
    return {
      status: 400,
      body: {
        error: `Tanggal akhir baru (${formatDateDMY(newEndDate)}) tidak boleh lebih awal dari tanggal mulai (${formatDateDMY(st.start_date)}).`,
        code: 'BEFORE_START',
      },
    };
  }
  return null;
}

// Satu sumber kebenaran untuk batas periode ST.
// Dipakai POST/PUT/split/assign-to-st supaya tidak ada pintu yang lolos.
function stPeriodViolation(st, date) {
  if (!st || !date) return null;
  const period = {
    id: st.id,
    st_number: st.st_number,
    start_date: st.start_date,
    end_date: st.end_date,
  };
  const periodText = `${formatDateDMY(st.start_date)} s/d ${formatDateDMY(st.end_date)}`;
  if (st.start_date && date < st.start_date) {
    return {
      status: 409,
      body: {
        error: `Tanggal ${formatDateDMY(date)} berada sebelum tanggal mulai ST ${st.st_number} (${periodText}).`,
        code: 'BEFORE_START',
        date,
        st: period,
      },
    };
  }
  if (st.end_date && date > st.end_date) {
    return {
      status: 409,
      body: {
        error: `Tanggal ${formatDateDMY(date)} di luar periode ST ${st.st_number} (${periodText}).`,
        code: 'OUT_OF_PERIOD',
        needs_extend: true,
        max_out_date: date,
        date,
        st: period,
      },
    };
  }
  return null;
}

// Pratinjau dampak sebelum periode ST diubah (dipakai sheet konfirmasi)
app.post('/api/st/:id/extend/preview', (req, res) => {
  const userId = req.authUserId;
  const stId = Number(req.params.id);
  const { new_end_date } = req.body || {};
  if (!isValidIsoDate(new_end_date)) {
    return res.status(400).json({ error: 'Tanggal akhir baru (new_end_date) tidak valid (gunakan YYYY-MM-DD).' });
  }

  const st = db.prepare('SELECT * FROM visible_surat_tugas WHERE id = ? AND user_id = ?').get(stId, userId);
  if (!st) return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });
  if (isStFinishedBackend(st)) {
    return res.status(400).json({ error: 'Surat Tugas sudah selesai dan rentang tanggal tidak dapat diubah.' });
  }

  const invalid = validateStPeriodTarget(st, new_end_date);
  if (invalid) return res.status(invalid.status).json(invalid.body);

  const { officialEnd } = getStPeriodInfo(st);
  const impact = buildStPeriodImpact(st, new_end_date);
  const mode = new_end_date > st.end_date ? 'extend' : (new_end_date < st.end_date ? 'revert' : 'keep');

  res.json({
    success: true,
    mode,
    official_end_date: officialEnd,
    current_end_date: st.end_date,
    new_end_date,
    ...impact,
  });
});

// Extend / kembalikan (revert) tanggal akhir ST, auto-generate daily_plans,
// dan lepas pengeluaran di luar periode baru menjadi Non-ST secara atomik.
app.post('/api/st/:id/extend', (req, res) => {
  const userId = req.authUserId;
  const stId = Number(req.params.id);
  const { new_end_date } = req.body || {};
  if (!isValidIsoDate(new_end_date)) {
    return res.status(400).json({ error: 'Tanggal akhir baru (new_end_date) tidak valid (gunakan YYYY-MM-DD).' });
  }

  const st = db.prepare('SELECT * FROM visible_surat_tugas WHERE id = ? AND user_id = ?').get(stId, userId);
  if (!st) {
    return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });
  }
  if (isStFinishedBackend(st)) {
    return res.status(400).json({ error: 'Surat Tugas sudah selesai dan rentang tanggal tidak dapat diubah.' });
  }

  const invalid = validateStPeriodTarget(st, new_end_date);
  if (invalid) return res.status(invalid.status).json(invalid.body);

  const { officialEnd } = getStPeriodInfo(st);
  const growing = new_end_date > st.end_date;

  if (growing) {
    const overlap = checkDateOverlap(st.user_id, st.start_date, new_end_date, st.id);
    if (overlap) {
      return res.status(409).json({
        error: `Tidak dapat extend ke ${formatDateDMY(new_end_date)} karena bertabrakan dengan ST ${overlap.st_number} (${formatDateDMY(overlap.start_date)} s/d ${formatDateDMY(overlap.end_date)}, Status: ${overlap.status}).`,
        overlap,
      });
    }
  }

  // Hitung dampak SEBELUM transaksi: pengeluaran & hari rencana di luar periode baru
  const impact = buildStPeriodImpact(st, new_end_date);
  const extendEnd = new_end_date > officialEnd ? new_end_date : null;
  let addedDays = 0;

  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare(`
      UPDATE surat_tugas
      SET official_end_date = ?, extend_end_date = ?, end_date = ?
      WHERE id = ? AND user_id = ?
    `).run(officialEnd, extendEnd, new_end_date, st.id, userId);

    // Pengeluaran di luar periode baru dilepas ke Non-ST (data tetap utuh)
    if (impact.expense_count > 0) {
      db.prepare('UPDATE expenses SET st_id = NULL, daily_plan_id = NULL WHERE st_id = ? AND date > ?')
        .run(st.id, new_end_date);
    }

    // Hapus hari rencana di luar periode baru (pengeluaran sudah dilepas di atas)
    db.prepare('DELETE FROM daily_plans WHERE st_id = ? AND date > ?').run(st.id, new_end_date);

    // Auto-generate daily_plans untuk tanggal-tanggal baru dengan UTC penuh agar tidak bergeser timezone
    const curr = new Date(`${st.start_date}T00:00:00Z`);
    const end = new Date(`${new_end_date}T00:00:00Z`);
    const insertDaily = db.prepare(`
      INSERT OR IGNORE INTO daily_plans (st_id, date, upd_amount)
      VALUES (?, ?, 0)
    `);
    while (curr <= end) {
      const iso = curr.toISOString().slice(0, 10);
      const info = insertDaily.run(st.id, iso);
      if (info.changes > 0) addedDays++;
      curr.setUTCDate(curr.getUTCDate() + 1);
    }
    db.exec('COMMIT;');
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch {}
    return res.status(500).json({ error: 'Gagal memperbarui rentang tanggal Surat Tugas.' });
  }

  const autoLink = autoLinkUnassignedExpensesToSt(st.id);
  const updatedSt = db.prepare('SELECT * FROM visible_surat_tugas WHERE id = ? AND user_id = ?').get(st.id, userId);

  res.json({
    success: true,
    st: updatedSt,
    mode: new_end_date > st.end_date ? 'extend' : (new_end_date < st.end_date ? 'revert' : 'keep'),
    added_days: addedDays,
    moved_to_non_st: impact.expense_count,
    moved_total: impact.expense_total,
    removed_plan_days: impact.removed_plan_days,
    auto_linked_count: autoLink.linked,
    auto_link_skipped: autoLink.skipped,
  });
});

app.get('/api/st/:id', (req, res) => {
  const userId = req.authUserId;
  const st = db.prepare('SELECT * FROM visible_surat_tugas WHERE id = ? AND user_id = ?').get(req.params.id, userId);
  if (!st) return res.status(404).json({ error: 'ST tidak ditemukan' });

  const days = db.prepare(`
    SELECT dp.*, 
      COALESCE((SELECT SUM(amount) FROM visible_expenses WHERE daily_plan_id = dp.id AND st_id = dp.st_id AND user_id = ?), 0) as day_expenses
    FROM daily_plans dp
    WHERE dp.st_id = ?
    ORDER BY dp.date DESC
  `).all(userId, st.id);

  const totalExpense = db.prepare('SELECT SUM(amount) as total FROM visible_expenses WHERE st_id = ? AND user_id = ?').get(st.id, userId)?.total || 0;

  res.json({ st, days, total_expenses: totalExpense });
});

// ==================== PENGAJUAN SURAT TUGAS API ====================
function parseJsonSafe(raw, fallback = null) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

app.get('/api/pengajuan-st', (req, res) => {
  const userId = req.authUserId;
  const items = db.prepare(`
    SELECT * FROM visible_pengajuan_st
    WHERE user_id = ?
    ORDER BY
      CASE WHEN source = 'LOCAL' THEN 0 ELSE 1 END ASC,
      start_date DESC,
      id DESC
  `).all(userId);
  const profile = db.prepare('SELECT id, username, fullname, nrp, dept FROM users WHERE id = ?').get(userId) || null;
  const schemaRow = db.prepare("SELECT action_url, fields_json, updated_at FROM ess_form_schemas WHERE user_id = ? AND form_key = 'pengajuan_dinas'").get(userId);
  const formSchema = schemaRow
    ? {
        action_url: schemaRow.action_url,
        fields: parseJsonSafe(schemaRow.fields_json, []),
        updated_at: schemaRow.updated_at,
      }
    : null;
  res.json({ items, profile, form_schema: formSchema });
});

app.get('/api/pengajuan-st/:id/detail', async (req, res) => {
  try {
    const userId = req.authUserId;
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: 'ID pengajuan tidak valid.' });

    const row = db.prepare('SELECT * FROM visible_pengajuan_st WHERE id = ? AND user_id = ?').get(id, userId);
    if (!row) return res.status(404).json({ error: 'Pengajuan ST tidak ditemukan.' });

    const forceRefresh = req.query.refresh === '1';
    if (!forceRefresh && row.detail_json) {
      const cached = parseJsonSafe(row.detail_json, null);
      if (cached) return res.json({ success: true, cached: true, detail: cached });
    }

    if (!row.detail_path) {
      return res.json({ success: true, cached: false, detail: null });
    }

    const { bpLogin, bpPassword, bpCookies, accountId } = resolveUserBpCredentials(userId);
    const fetched = await fetchPengajuanDetailFast(bpLogin, bpPassword, bpCookies, row.detail_path, accountId);
    if (fetched.refreshedCookies) {
      persistRefreshedBpCookies(userId, fetched.refreshedCookies);
    }

    db.prepare('UPDATE pengajuan_st SET detail_json = ? WHERE id = ? AND user_id = ?')
      .run(JSON.stringify(fetched.detail), id, userId);

    res.json({ success: true, cached: false, detail: fetched.detail });
  } catch (err) {
    console.error('[Pengajuan Detail Error]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message || 'Gagal mengambil detail pengajuan ST.' });
  }
});

async function checkUserPengajuanEligibility(userId) {
  const row = db.prepare('SELECT bp_login, bp_password, bp_cookies, bp_account_id FROM users WHERE id = ?').get(userId);
  if (!row?.bp_account_id) return { allowed: true, checked: false };
  let bpPass = '';
  let bpCookies = '';
  if (row.bp_password) {
    try { bpPass = decryptSecret(row.bp_password); } catch {}
  }
  if (row.bp_cookies) {
    try { bpCookies = decryptSecret(row.bp_cookies) || ''; } catch {}
  }
  const result = await checkPengajuanStEligibility(row.bp_login, bpPass, bpCookies, row.bp_account_id);
  if (result.cookies && result.cookies !== bpCookies) {
    persistRefreshedBpCookies(userId, result.cookies);
  }
  return {
    allowed: result.allowed !== false,
    checked: !!result.checked,
    reason: result.reason || '',
    detailUrl: result.detailUrl || '',
  };
}

// Cek apakah user diblokir di BP Net (>= 2 ST belum clear by SAP) saat mau Ajukan ST
app.get('/api/pengajuan-st/check-eligibility', async (req, res) => {
  try {
    const userId = req.authUserId;
    const elig = await checkUserPengajuanEligibility(userId);
    res.json(elig);
  } catch (err) {
    res.json({ allowed: true, checked: false, reason: err?.message || 'Gagal memeriksa status BP Net' });
  }
});

app.post('/api/pengajuan-st', (req, res) => {
  const userId = req.authUserId;
  const { start_date, end_date, keperluan, customer, lokasi, wo_number, advance_money, notes, extra_fields } = req.body || {};
  if (!isValidIsoDate(start_date) || !isValidIsoDate(end_date) || !String(keperluan || '').trim()) {
    return res.status(400).json({ error: 'Tanggal mulai, tanggal selesai (YYYY-MM-DD), dan keperluan dinas wajib diisi.' });
  }
  if (end_date < start_date) {
    return res.status(400).json({ error: 'Tanggal selesai tidak boleh lebih awal dari tanggal mulai.' });
  }

  const overlap = checkDateOverlap(userId, start_date, end_date);
  if (overlap) {
    return res.status(409).json({
      error: `Rentang tanggal bertabrakan dengan ST ${overlap.st_number} (${formatDateDMY(overlap.start_date)} s/d ${formatDateDMY(overlap.end_date)}, Status: ${overlap.status}).`,
      overlap,
    });
  }

  const profile = db.prepare('SELECT fullname, nrp, dept, username FROM users WHERE id = ?').get(userId);
  const extraJson = extra_fields && typeof extra_fields === 'object' ? JSON.stringify(extra_fields) : null;

  // Baris DRAFT hanya dipakai sebagai wadah sementara saat submit ke Bitrix (tidak lagi
  // ditampilkan ke user), jadi bersihkan sisa draft lama milik user ini agar tidak menumpuk.
  // Yang masih baru dibiarkan supaya job submit yang sedang jalan tidak kehilangan barisnya.
  db.prepare(`
    DELETE FROM pengajuan_st
    WHERE user_id = ? AND source = 'LOCAL' AND status = 'DRAFT'
      AND COALESCE(updated_at, created_at) < datetime('now', '-1 day')
  `).run(userId);

  const info = db.prepare(`
    INSERT INTO pengajuan_st (
      user_id, st_number, pemohon, nrp, dept, start_date, end_date,
      keperluan, customer, lokasi, wo_number, advance_money, notes, extra_fields_json,
      raw_status, status, source
    ) VALUES (?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft Lokal', 'DRAFT', 'LOCAL')
  `).run(
    userId,
    profile?.fullname || profile?.username || '',
    profile?.nrp || '',
    profile?.dept || '',
    start_date,
    end_date,
    String(keperluan).trim(),
    String(customer || '').trim(),
    String(lokasi || '').trim(),
    String(wo_number || '').trim(),
    Math.max(0, parseInt(advance_money, 10) || 0),
    String(notes || '').trim(),
    extraJson
  );

  const created = db.prepare('SELECT * FROM visible_pengajuan_st WHERE id = ?').get(info.lastInsertRowid);
  res.json({ success: true, item: created });
});

app.put('/api/pengajuan-st/:id', (req, res) => {
  const userId = req.authUserId;
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM visible_pengajuan_st WHERE id = ? AND user_id = ?').get(id, userId);
  if (!existing) return res.status(404).json({ error: 'Draft pengajuan ST tidak ditemukan.' });
  if (existing.source !== 'LOCAL' || existing.status !== 'DRAFT') {
    return res.status(400).json({ error: 'Hanya draft lokal berstatus DRAFT yang dapat diubah.' });
  }

  const { start_date, end_date, keperluan, customer, lokasi, wo_number, advance_money, notes, extra_fields } = req.body || {};
  if (!isValidIsoDate(start_date) || !isValidIsoDate(end_date) || !String(keperluan || '').trim()) {
    return res.status(400).json({ error: 'Tanggal mulai, tanggal selesai (YYYY-MM-DD), dan keperluan dinas wajib diisi.' });
  }
  if (end_date < start_date) {
    return res.status(400).json({ error: 'Tanggal selesai tidak boleh lebih awal dari tanggal mulai.' });
  }

  const overlap = checkDateOverlap(userId, start_date, end_date);
  if (overlap) {
    return res.status(409).json({
      error: `Rentang tanggal bertabrakan dengan ST ${overlap.st_number} (${formatDateDMY(overlap.start_date)} s/d ${formatDateDMY(overlap.end_date)}, Status: ${overlap.status}).`,
      overlap,
    });
  }

  const extraJson = extra_fields && typeof extra_fields === 'object' ? JSON.stringify(extra_fields) : existing.extra_fields_json;
  db.prepare(`
    UPDATE pengajuan_st
    SET start_date = ?, end_date = ?, keperluan = ?, customer = ?, lokasi = ?,
        wo_number = ?, advance_money = ?, notes = ?, extra_fields_json = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND user_id = ?
  `).run(
    start_date,
    end_date,
    String(keperluan).trim(),
    String(customer || '').trim(),
    String(lokasi || '').trim(),
    String(wo_number || '').trim(),
    Math.max(0, parseInt(advance_money, 10) || 0),
    String(notes || '').trim(),
    extraJson,
    id,
    userId
  );

  const updated = db.prepare('SELECT * FROM visible_pengajuan_st WHERE id = ?').get(id);
  res.json({ success: true, item: updated });
});

app.delete('/api/pengajuan-st/:id', (req, res) => {
  const userId = req.authUserId;
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT id, source, status FROM visible_pengajuan_st WHERE id = ? AND user_id = ?').get(id, userId);
  if (!existing) return res.status(404).json({ error: 'Data pengajuan ST tidak ditemukan.' });
  if (existing.source !== 'LOCAL' || existing.status !== 'DRAFT') {
    return res.status(400).json({ error: 'Hanya draft lokal berstatus DRAFT yang dapat dihapus.' });
  }
  db.prepare('DELETE FROM pengajuan_st WHERE id = ? AND user_id = ?').run(id, userId);
  res.json({ success: true });
});

app.post('/api/pengajuan-st/:id/submit', jobSubmitLimiter, async (req, res) => {
  try {
    const userId = req.authUserId;
    const id = Number(req.params.id);
    const item = db.prepare('SELECT * FROM visible_pengajuan_st WHERE id = ? AND user_id = ?').get(id, userId);
    if (!item) return res.status(404).json({ error: 'Pengajuan ST tidak ditemukan.' });
    if (item.status !== 'DRAFT') {
      return res.status(400).json({ error: 'Pengajuan ST yang sudah dikirim atau disetujui tidak dapat diajukan ulang.' });
    }

    let extra = {};
    if (item.extra_fields_json) {
      try { extra = JSON.parse(item.extra_fields_json) || {}; } catch {}
    }

    const missing = [];
    if (!item.start_date || !item.end_date) missing.push('Tanggal Keberangkatan & Kepulangan');
    if (!String(item.keperluan || '').trim()) missing.push('Keperluan');
    if (!String(item.lokasi || item.customer || '').trim()) missing.push('Lokasi Tujuan');
    if (!String(extra.nohp || '').trim()) missing.push('No. HP');
    if (!extra.wilayah) missing.push('Wilayah');
    if (!extra.stay) missing.push('Keterangan');
    if (!extra.activity) missing.push('Akomodasi');
    if (!extra.statusPerjalanan) missing.push('Status Perjalanan');
    if (!extra.jenistransportasi) missing.push('Jenis Transportasi');

    if (missing.length > 0) {
      return res.status(400).json({
        error: `Lengkapi field wajib Bitrix terlebih dahulu: ${missing.join(', ')}.`,
      });
    }

    const autoSubmit = Boolean(req.body?.autoSubmit);
    const elig = await checkUserPengajuanEligibility(userId);
    if (elig && elig.allowed === false) {
      return res.status(400).json({
        error: elig.reason || 'Akses Ditolak! Ada Deklarasi Surat Tugas yang belum Anda selesaikan / belum clear di SAP.',
      });
    }
    const jobInfo = enqueuePengajuanJob(id, userId, autoSubmit, Boolean(req.body?.force_retry));
    res.json({ success: true, ...jobInfo });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      error: err.message || 'Gagal memasukkan job pengajuan ke antrean.',
      code: err.code || undefined,
      job_id: err.jobId || undefined,
    });
  }
});

app.get('/api/pengajuan-jobs/:jobId', (req, res) => {
  const userId = req.authUserId;
  const job = getPengajuanJobStatus(Number(req.params.jobId), userId);
  if (!job) return res.status(404).json({ error: 'Job pengajuan tidak ditemukan.' });
  res.json(job);
});

// Fungsi otomatis tautkan transaksi non-ST (st_id IS NULL) ke ST aktif yang sesuai periodenya
function autoLinkUnassignedExpensesToSt(stId) {
  const result = { linked: 0, skipped: [] };
  const st = db.prepare('SELECT * FROM visible_surat_tugas WHERE id = ?').get(stId);
  if (!st || st.status !== 'ACTIVE') return result;

  // Dapatkan seluruh daily plans untuk ST ini
  const plans = db.prepare('SELECT id, date, wo_number FROM daily_plans WHERE st_id = ?').all(stId);
  const planMap = new Map();
  plans.forEach(p => planMap.set(p.date, p));

  // Ambil transaksi non-ST milik user yang sama yang tanggalnya masuk dalam rentang ST ini
  // Abaikan transaksi yang ditandai manual Non-ST agar tidak memotong ST aktif
  const unassigned = db.prepare(`
    SELECT * FROM visible_expenses
    WHERE user_id = ? AND st_id IS NULL AND COALESCE(is_manual_non_st, 0) = 0 AND date >= ? AND date <= ?
  `).all(st.user_id, st.start_date, st.end_date);

  const insertPlan = db.prepare('INSERT OR IGNORE INTO daily_plans (st_id, date, upd_amount) VALUES (?, ?, 0)');
  const updateExp = db.prepare('UPDATE expenses SET st_id = ?, daily_plan_id = ?, wo_number = CASE WHEN wo_number IS NULL OR wo_number = \'\' THEN ? ELSE wo_number END WHERE id = ?');

  let count = 0;
  for (const exp of unassigned) {
    // Nota UPD tidak boleh menembus batas 1 UPD/hari pada ST ber-WO
    if (isUpdCategory(exp.category)) {
      const rule = resolveUpdRule(st.user_id, exp.date, { stId, excludeId: exp.id });
      if (!rule.allowed) {
        result.skipped.push({ id: exp.id, date: exp.date, reason: 'upd-duplicate' });
        continue;
      }
    }
    // Tanggal yang sudah dideklarasikan di ST lain tidak boleh ikut tertaut
    const declaredConflict = findDeclaredDateConflict(st.user_id, [exp.date], stId);
    if (declaredConflict) {
      result.skipped.push({ id: exp.id, date: exp.date, reason: 'declared-date', st_number: declaredConflict.st_number });
      continue;
    }
    let plan = planMap.get(exp.date);
    if (!plan) {
      insertPlan.run(stId, exp.date);
      plan = db.prepare('SELECT id, date, wo_number FROM daily_plans WHERE st_id = ? AND date = ?').get(stId, exp.date);
      if (plan) planMap.set(exp.date, plan);
    }
    const fallbackWo = plan ? (plan.wo_number || '') : '';
    updateExp.run(stId, plan ? plan.id : null, fallbackWo, exp.id);
    count++;
  }
  result.linked = count;
  return result;
}
function isStFinishedBackend(st) {
  if (!st) return false;
  const raw = String(st.raw_status || st.status || '').trim().toUpperCase();
  return (
    raw.includes('APPROVED') ||
    raw.includes('CONFIRMED') ||
    raw.includes('COMPLETED') ||
    raw === 'CLOSED' ||
    raw.includes('DECLARED') ||
    raw.includes('SELESAI') ||
    raw.includes('DONE') ||
    raw.includes('VERIFIED') ||
    raw.includes('FINISH')
  );
}

app.put('/api/daily-plan/:id', (req, res) => {
  const userId = req.authUserId;
  const { wo_number, job_description, customer, upd_amount } = req.body;
  const plan = db.prepare(`
    SELECT dp.id, dp.wo_number, dp.job_description, dp.customer, dp.upd_amount, st.status, st.raw_status
    FROM daily_plans dp
    JOIN visible_surat_tugas st ON st.id = dp.st_id
    WHERE dp.id = ? AND st.user_id = ?
  `).get(req.params.id, userId);
  if (!plan) return res.status(404).json({ error: 'Daily plan tidak ditemukan.' });
  if (isStFinishedBackend(plan)) {
    return res.status(400).json({ error: 'Surat Tugas sudah selesai dan daily plan tidak dapat diubah.' });
  }
  let parsedUpd = Number(plan.upd_amount || 0);
  if (upd_amount !== undefined) {
    const numUpd = Number(upd_amount);
    if (!Number.isFinite(numUpd) || numUpd < 0) {
      return res.status(400).json({ error: 'Nominal UPD tidak boleh bernilai negatif atau tidak valid.' });
    }
    parsedUpd = Math.round(numUpd);
  }
  // Hanya field yang dikirim yang diubah; sisanya dipertahankan.
  const result = db.prepare(`
    UPDATE daily_plans 
    SET wo_number = ?, job_description = ?, customer = ?, upd_amount = ?
    WHERE id = ? AND st_id IN (SELECT id FROM visible_surat_tugas WHERE user_id = ?)
  `).run(
    wo_number !== undefined ? (wo_number || '') : plan.wo_number,
    job_description !== undefined ? (job_description || '') : plan.job_description,
    customer !== undefined ? (customer || '') : plan.customer,
    parsedUpd,
    req.params.id,
    userId
  );
  if (result.changes === 0) return res.status(404).json({ error: 'Daily plan tidak ditemukan.' });
  res.json({ success: true });
});

// Auto-create or update daily plan by date & ST
app.post('/api/daily-plan', (req, res) => {
  const userId = req.authUserId;
  const { st_id, date, wo_number, job_description, customer, upd_amount } = req.body;
  if (!st_id || !isValidIsoDate(date)) {
    return res.status(400).json({ error: 'st_id dan date (YYYY-MM-DD) wajib diisi' });
  }

  const st = db.prepare('SELECT user_id, start_date, end_date, status, raw_status FROM visible_surat_tugas WHERE id = ? AND user_id = ?').get(st_id, userId);
  if (!st) {
    return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });
  }
  if (isStFinishedBackend(st)) {
    return res.status(400).json({ error: 'Surat Tugas sudah selesai dan daily plan tidak dapat diubah.' });
  }
  let parsedUpd;
  if (upd_amount !== undefined) {
    const numUpd = Number(upd_amount);
    if (!Number.isFinite(numUpd) || numUpd < 0) {
      return res.status(400).json({ error: 'Nominal UPD tidak boleh bernilai negatif atau tidak valid.' });
    }
    parsedUpd = Math.round(numUpd);
  }

  const overlap = checkDateOverlap(st.user_id, date, date, st_id);
  if (overlap) {
    return res.status(409).json({
      error: `Tanggal ${formatDateDMY(date)} sudah terpakai di ST ${overlap.st_number} (${formatDateDMY(overlap.start_date)} s/d ${formatDateDMY(overlap.end_date)}, Status: ${overlap.status}).`,
      overlap,
    });
  }

  // Upsert yang tidak merusak: field yang tidak dikirim tidak ditimpa, dan tarif UPD
  // untuk hari baru diambil dari standar berlaku (karyawan → cabang → perusahaan),
  // bukan angka mati.
  const existingPlan = db.prepare(
    'SELECT id, wo_number, job_description, customer, upd_amount FROM daily_plans WHERE st_id = ? AND date = ?'
  ).get(st_id, date);
  const userRow = db.prepare('SELECT id, dept FROM users WHERE id = ?').get(userId);
  const rateFallback = resolveUpdRates(db, userRow || { id: userId }).overnight;

  if (existingPlan) {
    const nextWo = wo_number !== undefined ? (wo_number || '') : existingPlan.wo_number;
    const nextJob = job_description !== undefined ? (job_description || '') : existingPlan.job_description;
    const nextCustomer = customer !== undefined ? (customer || '') : existingPlan.customer;
    const nextUpd = parsedUpd !== undefined ? parsedUpd : existingPlan.upd_amount;
    db.prepare(`
      UPDATE daily_plans
      SET wo_number = ?, job_description = ?, customer = ?, upd_amount = ?
      WHERE id = ?
    `).run(nextWo, nextJob, nextCustomer, nextUpd, existingPlan.id);
  } else {
    db.prepare(`
      INSERT INTO daily_plans (st_id, date, wo_number, job_description, customer, upd_amount)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      st_id,
      date,
      wo_number || '',
      job_description || '',
      customer || '',
      parsedUpd !== undefined ? parsedUpd : rateFallback
    );
  }

  // Perbarui rentang start_date dan end_date ST jika tanggal ini memperluas periode dinas
  let newStart = st.start_date;
  let newEnd = st.end_date;
  if (date < newStart) newStart = date;
  if (date > newEnd) newEnd = date;
  if (newEnd > st.end_date) {
    // Hari rencana di luar periode efektif = perpanjangan lokal
    const officialEnd = st.official_end_date || st.end_date;
    db.prepare('UPDATE surat_tugas SET start_date = ?, official_end_date = ?, extend_end_date = ?, end_date = ? WHERE id = ?')
      .run(newStart, officialEnd, newEnd, newEnd, st_id);
  } else if (newStart !== st.start_date) {
    db.prepare('UPDATE surat_tugas SET start_date = ? WHERE id = ?').run(newStart, st_id);
  }

  const savedPlan = db.prepare('SELECT * FROM daily_plans WHERE st_id = ? AND date = ?').get(st_id, date);
  res.json({ success: true, plan: savedPlan });
});

// ==================== WORK ORDERS API ====================
try { db.exec("ALTER TABLE work_orders ADD COLUMN bp_created_at TEXT DEFAULT ''"); } catch {}

const WO_ORDER_BY = `
  CASE WHEN bp_created_at IS NOT NULL AND bp_created_at != '' THEN 0 ELSE 1 END ASC,
  bp_created_at DESC,
  created_at DESC,
  id DESC
`;

app.get('/api/wo', (req, res) => {
  const userId = req.authUserId;
  const includeClosed = req.query.include_closed === 'true';
  const rawLimit = req.query.limit !== undefined ? parseInt(String(req.query.limit), 10) : null;
  const rawOffset = req.query.offset !== undefined ? parseInt(String(req.query.offset), 10) : 0;
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 1000) : (includeClosed ? null : 200);
  const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
  let query = `SELECT * FROM work_orders WHERE wo_number != 'Worktime' AND user_id = ? ORDER BY ${WO_ORDER_BY}`;
  const params = [userId];
  if (limit !== null) {
    query += ' LIMIT ? OFFSET ?';
    params.push(limit, offset);
  }
  const wos = db.prepare(query).all(...params);
  res.json(wos);
});

app.post('/api/wo', (req, res) => {
  const userId = req.authUserId;
  const { wo_number, customer, unit_model, job_description, status } = req.body;
  if (!wo_number) return res.status(400).json({ error: 'Nomor WO wajib diisi' });

  try {
    db.prepare(`
      INSERT INTO work_orders (user_id, wo_number, customer, unit_model, job_description, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(userId, wo_number.trim(), customer || '', unit_model || '', job_description || '', status || 'ACTIVE');
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: 'WO sudah ada atau error: ' + err.message });
  }
});

// ==================== AUTHENTICATION API (MULTI-USER VIA APPS BP) ====================
const loginAttempts = new Map();
function loginRateLimiter(req, res, next) {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const cleanUser = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
  const windowMs = 15 * 60 * 1000;
  const now = Date.now();
  if (loginAttempts.size > 1000) {
    for (const [k, v] of loginAttempts.entries()) {
      if (now > v.resetAt) loginAttempts.delete(k);
    }
  }
  const checks = [
    { key: `ip:${ip}`, max: 45 },
    { key: `${ip}:${cleanUser}`, max: 15 },
  ];
  for (const { key, max } of checks) {
    const entry = loginAttempts.get(key);
    if (!entry || now > entry.resetAt) {
      loginAttempts.set(key, { count: 1, resetAt: now + windowMs });
    } else {
      entry.count += 1;
      if (entry.count > max) {
        return res.status(429).json({ error: 'Terlalu banyak percobaan login. Coba lagi dalam 15 menit.' });
      }
    }
  }
  return next();
}

app.post('/api/auth/login', loginRateLimiter, async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const cleanUser = typeof username === 'string' ? username.trim() : '';
    if (!cleanUser || typeof password !== 'string' || !password) {
      return res.status(400).json({ error: 'Username dan password Apps BP wajib diisi' });
    }

    let account;
    try {
      account = await authenticateBPAccount(cleanUser, password);
    } catch {
      return res.status(401).json({ error: 'Gagal memverifikasi akun di portal Apps Bina Pertiwi.' });
    }

    const { cookies, accountId } = account;
    const encryptedPass = encryptSecret(password);
    const encryptedCookies = cookies ? encryptSecret(cookies) : null;
    let userId;
    db.exec('BEGIN IMMEDIATE;');
    try {
      const matches = db.prepare(`
        SELECT id, bp_login, bp_account_id FROM users
        WHERE lower(bp_login) = lower(?) OR lower(username) = lower(?) OR bp_account_id = ?
      `).all(cleanUser, cleanUser, accountId);
      const [existing] = matches;
      if (matches.length > 1 || (existing && (!isBpOwner(existing.bp_login, cleanUser)
        || (existing.bp_account_id && existing.bp_account_id !== accountId)))) {
        db.exec('ROLLBACK;');
        return res.status(409).json({ error: 'Identitas akun BP bentrok dengan data lama. Hubungi administrator.' });
      }
      if (existing) {
        userId = existing.id;
        db.prepare(`
          UPDATE users SET bp_account_id = ?, bp_password = ?, bp_cookies = ?, bp_cookies_updated_at = CURRENT_TIMESTAMP,
                           nrp = bp_login, fullname = COALESCE(NULLIF(fullname, ''), bp_login)
          WHERE id = ?
        `).run(accountId, encryptedPass, encryptedCookies, userId);
      } else {
        const info = db.prepare(`
          INSERT INTO users (username, fullname, nrp, bp_login, bp_account_id, bp_password, bp_cookies, bp_cookies_updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        `).run(cleanUser, cleanUser, cleanUser, cleanUser, accountId, encryptedPass, encryptedCookies);
        userId = Number(info.lastInsertRowid);
      }
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    const user = db.prepare('SELECT id, username, fullname, nrp, dept, bp_login FROM users WHERE id = ?').get(userId);
    const previousSession = readSession(req);
    if (previousSession) endSession(previousSession);
    const session = createSession(req, res, userId);
    clearUserAuthError(userId);
    res.json({
      success: true,
      session: { ...session, aiEnabled: isExternalAiEnabled() },
      user,
      offlineKey: getOfflineKey(userId),
    });

    // Jalankan fast sync di latar belakang dan simpan ke SQLite agar data langsung siap pakai
    if (process.env.DISABLE_SCHEDULERS !== '1') {
      enqueueBackgroundSync(userId, { fastOnly: true }, () =>
        executeUserSync(userId, { fastOnly: true, sessionPoolSize: 2 })
      );
    }
  } catch (err) {
    console.error('[Auth Login DB Error]', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Gagal memproses login pengguna.' });
    }
  }
});

// GET / PUT / DELETE Standar Tarif UPD (perusahaan → cabang → karyawan)
function loadRateUser(userId) {
  return db.prepare('SELECT id, username, fullname, dept FROM users WHERE id = ?').get(userId) || { id: userId };
}

// Siapa yang boleh mengubah tarif cabang & perusahaan: env ST_UPD_ADMINS (pisah koma,
// boleh username atau id). Kosong = hanya tarif karyawan sendiri yang bisa diubah.
function isUpdAdmin(user) {
  const list = (process.env.ST_UPD_ADMINS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!list.length || !user) return false;
  return list.includes(String(user.username || '').toLowerCase()) || list.includes(String(user.id || ''));
}

function updRatesPayload(user) {
  const rates = resolveUpdRates(db, user);
  return {
    success: true,
    effective: { daily: rates.daily, overnight: rates.overnight, source: rates.source },
    branch: rates.branch,
    levels: rates.levels,
    canManage: {
      user: true,
      branch: isUpdAdmin(user),
      company: isUpdAdmin(user),
    },
  };
}

app.get('/api/settings/upd', (req, res) => {
  res.json(updRatesPayload(loadRateUser(req.authUserId)));
});

app.put('/api/settings/upd', (req, res) => {
  const user = loadRateUser(req.authUserId);
  const scope = String(req.body?.scope || 'user').toLowerCase();
  if (!['user', 'branch', 'company'].includes(scope)) {
    return res.status(400).json({ error: 'Cakupan tarif tidak dikenal.' });
  }
  if (scope !== 'user' && !isUpdAdmin(user)) {
    return res.status(403).json({ error: 'Hanya admin yang dapat mengubah tarif cabang atau perusahaan.' });
  }
  const rates = parseRatePair(req.body?.daily, req.body?.overnight);
  if (!rates) {
    return res.status(400).json({ error: 'Tarif UPD tidak valid. Isi angka antara 1.000 dan 50.000.000.' });
  }
  if (scope === 'company') {
    saveRates(db, 'company', '', rates, req.authUserId);
  } else if (scope === 'branch') {
    const branch = (req.body?.ref || user.dept || '').trim();
    if (!branch) return res.status(400).json({ error: 'Cabang (departemen) belum diisi untuk akun ini.' });
    saveRates(db, 'branch', branch, rates, req.authUserId);
  } else {
    saveUserRates(db, req.authUserId, rates, req.authUserId);
  }
  res.json(updRatesPayload(loadRateUser(req.authUserId)));
});

// ==================== KUNCI API PROVIDER (AKUN ADMIN) ====================
// Ganti key provider langsung dari HP: Fenrir (antrean oni-queue-proxy), Sumopod,
// Appverse, atau provider custom. Node hanya menulis permintaan; penerapan
// (uji key, backup, restart, verifikasi, rollback) dikerjakan
// /home/ubuntu/bin/oni-key-apply.py lewat systemd user unit. Key tidak pernah
// masuk database: yang dicatat hanya masker + fingerprint.
// Daftar NRP yang boleh membuka menu kunci API (pisah koma via env API_KEY_ADMIN).
// Saat ini hanya 30114027 (ROHIM). NRP lain akan ditolak 403 di server.
const API_KEY_ADMINS = String(process.env.API_KEY_ADMIN || '30114027')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);
const API_KEY_CONFIRM = String(process.env.API_KEY_CONFIRM || 'z').trim();
const API_KEY_DIR = process.env.API_KEY_DIR || '/home/ubuntu/oni-queue-proxy';
const API_KEY_DROPIN = process.env.API_KEY_DROPIN
  || '/home/ubuntu/.config/systemd/user/oni-queue-proxy.service.d/30-keys.conf';
const HERMES_ENV_FILE = process.env.HERMES_ENV_FILE || '/home/ubuntu/.hermes/.env';
const API_KEY_UNIT = process.env.API_KEY_UNIT || 'oni-key-apply.service';
const API_KEY_WAIT_MS = Math.max(5000, Number(process.env.API_KEY_WAIT_MS || 75000));
const apiKeyAttempts = new Map();

function apiKeyUser(userId) {
  return db.prepare('SELECT id, username, bp_login, bp_password, fullname FROM users WHERE id = ?').get(userId) || null;
}

function isApiKeyAdmin(user) {
  if (!user) return false;
  return [user.bp_login, user.username]
    .filter(Boolean)
    .some((value) => API_KEY_ADMINS.includes(String(value).trim()));
}

function apiKeyAttemptAllowed(userId) {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const hits = (apiKeyAttempts.get(userId) || []).filter((t) => now - t < windowMs);
  if (hits.length >= 10) { apiKeyAttempts.set(userId, hits); return false; }
  hits.push(now);
  apiKeyAttempts.set(userId, hits);
  return true;
}

function providerActiveKeys(provider) {
  return providerKeys(provider, { dropin: API_KEY_DROPIN, envFile: HERMES_ENV_FILE });
}

// Path unit biasanya sudah menangkap file baru, tapi start eksplisit membuat
// perilakunya pasti walau watcher sedang tidak aktif (mis. setelah reboot).
function triggerApiKeyUnit() {
  const env = { ...process.env };
  env.XDG_RUNTIME_DIR = env.XDG_RUNTIME_DIR || '/run/user/1000';
  env.DBUS_SESSION_BUS_ADDRESS = env.DBUS_SESSION_BUS_ADDRESS || 'unix:path=/run/user/1000/bus';
  execFile('/bin/systemctl', ['--user', 'start', API_KEY_UNIT], { env, timeout: 15000 }, (err) => {
    if (err) console.warn('[API key] gagal memicu unit penerap:', err.message);
  });
}

app.get('/api/admin/api-key', async (req, res) => {
  const user = apiKeyUser(req.authUserId);
  if (!isApiKeyAdmin(user)) return res.status(403).json({ error: 'Menu kunci API hanya untuk akun admin.' });
  ensureApiKeyTable(db);
  const providers = Object.values(API_KEY_PROVIDERS).map((p) => ({
    id: p.id, label: p.label, kind: p.kind, multiple: Boolean(p.multiple), hint: p.hint || '',
  }));
  const active = {};
  for (const p of Object.values(API_KEY_PROVIDERS)) {
    active[p.id] = providerActiveKeys(p).map(maskApiKey);
  }
  let health = null;
  const provider = API_KEY_PROVIDERS[String(req.query.provider || '').trim().toLowerCase()];
  if (provider && provider.baseUrl) {
    const [key] = providerActiveKeys(provider);
    if (!key) {
      health = { ok: false, status: 0, error: 'belum ada key' };
    } else {
      const started = Date.now();
      try {
        const resp = await fetch(`${provider.baseUrl.replace(/\/$/, '')}/v1/models`, {
          headers: { Authorization: `Bearer ${key}`, 'User-Agent': 'curl/8.5.0' },
          signal: AbortSignal.timeout(9000),
        });
        health = { ok: resp.ok, status: resp.status, ms: Date.now() - started };
      } catch (err) {
        health = { ok: false, status: 0, error: err.name || 'gagal', ms: Date.now() - started };
      }
    }
  }
  const last = db.prepare('SELECT provider, result, detail, created_at FROM api_key_log ORDER BY id DESC LIMIT 6').all();
  res.json({ success: true, providers, active, health, last });
});

// Deteksi model untuk provider custom: GET {base}/models pakai key yang diketik.
// Tidak mengubah konfigurasi apa pun, jadi tidak perlu konfirmasi password.
const apiKeyModelLookups = new Map();
app.post('/api/admin/api-key/models', async (req, res) => {
  const user = apiKeyUser(req.authUserId);
  if (!isApiKeyAdmin(user)) return res.status(403).json({ error: 'Menu kunci API hanya untuk akun admin.' });
  const now = Date.now();
  const hits = (apiKeyModelLookups.get(req.authUserId) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (hits.length >= 30) return res.status(429).json({ error: 'Terlalu banyak permintaan deteksi model. Coba lagi nanti.' });
  hits.push(now);
  apiKeyModelLookups.set(req.authUserId, hits);

  let baseUrl;
  try {
    baseUrl = normalizeCustomBase(req.body?.baseUrl);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const parsed = parseApiKeys(req.body?.keys, false);
  if (!parsed.keys.length) return res.status(400).json({ error: 'Isi API key dulu supaya model bisa dibaca.' });

  const started = Date.now();
  try {
    const resp = await fetch(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${parsed.keys[0]}`, 'User-Agent': 'curl/8.5.0', Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
    const body = await resp.json().catch(() => null);
    if (!resp.ok) {
      return res.status(400).json({ error: `Endpoint ${baseUrl}/models menjawab HTTP ${resp.status}.`, baseUrl });
    }
    const models = parseModelList(body);
    if (!models.length) {
      return res.status(400).json({ error: 'Endpoint tidak mengembalikan daftar model. Isi model manual.', baseUrl });
    }
    res.json({ success: true, baseUrl, models, ms: Date.now() - started });
  } catch (err) {
    res.status(400).json({ error: `Tidak bisa membaca daftar model: ${err.name || err.message}`, baseUrl });
  }
});

app.post('/api/admin/api-key', async (req, res) => {
  const user = apiKeyUser(req.authUserId);
  if (!isApiKeyAdmin(user)) return res.status(403).json({ error: 'Menu kunci API hanya untuk akun admin.' });
  if (!apiKeyAttemptAllowed(req.authUserId)) {
    return res.status(429).json({ error: 'Terlalu banyak percobaan. Coba lagi 10 menit lagi.' });
  }
  const providerId = String(req.body?.provider || '').trim().toLowerCase();
  const provider = API_KEY_PROVIDERS[providerId];
  if (!provider) return res.status(400).json({ error: 'Provider tidak dikenal.' });

  const password = String(req.body?.password || '').trim();
  let stored = '';
  try { stored = user?.bp_password ? decryptSecret(user.bp_password) : ''; } catch { stored = ''; }
  // Konfirmasi ringan (default "z") supaya gampang dari HP; password akun BP
  // tetap diterima kalau suatu saat mau dikembalikan ke cara lama
  // (kosongkan API_KEY_CONFIRM lalu pakai password BP).
  if (!password || (!isConfirmAccepted(password, API_KEY_CONFIRM) && password !== stored)) {
    return res.status(400).json({
      error: `Ketik "${API_KEY_CONFIRM}" atau titik-titik (...) pada kolom konfirmasi. Kunci tidak diubah.`,
    });
  }

  const parsed = parseApiKeys(req.body?.keys, provider.multiple);
  if (!parsed.keys.length) {
    return res.status(400).json({ error: parsed.invalid.length ? 'Format key tidak valid.' : 'API key belum diisi.' });
  }

  let baseUrl = '';
  let name = String(req.body?.name || '').trim().slice(0, 60);
  if (provider.kind === 'custom') {
    try {
      baseUrl = normalizeCustomBase(req.body?.baseUrl);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    name = name || new URL(baseUrl).host;
  }

  ensureApiKeyTable(db);
  const requestId = crypto.randomUUID();
  try {
    writeRequest(API_KEY_DIR, {
      id: requestId,
      provider: providerId,
      keys: parsed.keys,
      source: `aplikasi ST (${user.username || user.bp_login || user.id})`,
      base_url: baseUrl,
      endpoint: '',
      model: String(req.body?.model || '').trim().slice(0, 160),
      name,
      requested_at: new Date().toISOString(),
    });
  } catch (err) {
    return res.status(500).json({ error: `Tidak bisa menulis permintaan: ${err.message}` });
  }
  triggerApiKeyUnit();

  let result = null;
  const deadline = Date.now() + API_KEY_WAIT_MS;
  while (Date.now() < deadline) {
    result = readResult(API_KEY_DIR, requestId);
    if (result) break;
    await new Promise((resolve) => setTimeout(resolve, 700));
  }

  const masks = Array.isArray(result?.applied) ? result.applied.map((item) => item.mask).join(', ') : '';
  const detail = [provider.label, masks, result?.message || 'menunggu hasil dari unit penerap']
    .filter(Boolean)
    .join(' · ');
  try {
    db.prepare('INSERT INTO api_key_log (user_id, username, provider, result, detail) VALUES (?, ?, ?, ?, ?)')
      .run(user.id, user.username || user.bp_login || '', providerId, result?.ok ? 'ok' : 'gagal', detail.slice(0, 500));
  } catch (err) {
    console.warn('[API key] gagal mencatat log:', err.message);
  }

  if (!result) {
    return res.status(504).json({ error: 'Perubahan masih diproses di server. Tunggu sebentar lalu cek status.' });
  }
  if (!result.ok) {
    return res.status(400).json({ error: result.message || 'Key ditolak.', rejected: result.rejected || [] });
  }
  res.json({
    success: true,
    provider: providerId,
    message: result.message || 'Key tersimpan.',
    applied: result.applied || [],
    rejected: result.rejected || [],
  });
});

// Tarif UPD resmi mengikuti portal BP Net (per wilayah, per akomodasi). Cache 6 jam.
app.get('/api/bp-upd-rates', async (req, res) => {
  const wilayah = String(req.query.wilayah || '').trim().toUpperCase();
  if (!WILAYAH_LABELS[wilayah]) return res.status(400).json({ error: 'Wilayah tidak dikenal.' });
  const user = db.prepare(
    'SELECT id, username, fullname, dept, bp_login, bp_account_id, bp_cookies FROM users WHERE id = ?'
  ).get(req.authUserId);
  if (!user) return res.status(404).json({ error: 'User tidak ditemukan.' });
  try {
    const out = await getBpUpdRates(user, wilayah, { force: String(req.query.refresh || '') === '1' });
    res.json({ ok: true, wilayah, activity_labels: ACTIVITY_LABELS, ...out });
  } catch (err) {
    const status = ['no_bp_cookies', 'bp_session_expired', 'no_bp_account'].includes(err.code) ? 409 : 502;
    res.status(status).json({ error: err.message || 'Gagal mengambil tarif BP Net.', code: err.code || 'bp_upd_failed' });
  }
});

app.delete('/api/settings/upd', (req, res) => {
  const user = loadRateUser(req.authUserId);
  const scope = String(req.query.scope || 'user').toLowerCase();
  if (!['user', 'branch', 'company'].includes(scope)) {
    return res.status(400).json({ error: 'Cakupan tarif tidak dikenal.' });
  }
  if (scope !== 'user' && !isUpdAdmin(user)) {
    return res.status(403).json({ error: 'Hanya admin yang dapat mengubah tarif cabang atau perusahaan.' });
  }
  if (scope === 'company') {
    clearRates(db, 'company', '');
  } else if (scope === 'branch') {
    const branch = (req.query.ref || user.dept || '').trim();
    if (branch) clearRates(db, 'branch', branch);
  } else {
    clearUserRates(db, req.authUserId);
  }
  res.json(updRatesPayload(loadRateUser(req.authUserId)));
});

// GET / PUT User BP Account Settings
app.get('/api/user/bp-account', (req, res) => {
  const userId = req.authUserId;
  const user = db.prepare('SELECT id, username, fullname, nrp, dept, bp_login FROM users WHERE id = ?').get(userId);
  res.json(user || {});
});

app.post('/api/user/bp-account', async (req, res) => {
  try {
    const userId = req.authUserId;
    const { bp_login, bp_password } = req.body || {};
    const cleanBpLogin = typeof bp_login === 'string' ? bp_login.trim() : '';
    if (!cleanBpLogin) {
      return res.status(400).json({ error: 'Username BP wajib diisi' });
    }

    const currentUser = db.prepare('SELECT bp_login, bp_account_id FROM users WHERE id = ?').get(userId);
    if (!isBpOwner(currentUser?.bp_login, cleanBpLogin)) {
      return res.status(403).json({ error: 'Ganti akun hanya dapat dilakukan melalui Keluar / Ganti Akun di menu Pengaturan.' });
    }

    if (typeof bp_password === 'string' && bp_password) {
      let account;
      try {
        account = await authenticateBPAccount(currentUser.bp_login, bp_password);
      } catch {
        return res.status(400).json({ error: 'Gagal memverifikasi kata sandi akun BP.' });
      }
      if (account.accountId !== currentUser.bp_account_id) {
        return res.status(409).json({ error: 'Identitas portal BP berubah. Hubungi administrator.' });
      }
      db.prepare(`
        UPDATE users 
        SET bp_password = ?, bp_cookies = ?, bp_cookies_updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND bp_account_id = ?
      `).run(encryptSecret(bp_password), account.cookies ? encryptSecret(account.cookies) : null, userId, currentUser.bp_account_id);
    }

    clearUserAuthError(userId);
    res.json({ success: true, message: 'Kredensial BP berhasil disimpan.' });
  } catch (err) {
    console.error('[BP Account Update Error]', err);
    res.status(500).json({ error: 'Gagal menyimpan kredensial BP.' });
  }
});

// SYNC DATA (WO & SURAT TUGAS & PROFIL) FROM apps.binapertiwi.co.id
const syncInFlight = new Map();

async function executeUserSync(userId, syncOptions = {}) {
  if (syncInFlight.has(userId)) {
    return syncInFlight.get(userId);
  }

  const runPromise = (async () => {
    const user = db.prepare('SELECT bp_login, bp_password, bp_cookies, bp_account_id FROM users WHERE id = ?').get(userId);
    const bp_login = user?.bp_login;
    const bp_password = decryptSecret(user?.bp_password);

    if (!bp_login || !bp_password || !user?.bp_account_id) {
      const err = new Error('Akun portal Bina Pertiwi belum disetting. Silakan masukkan Username & Password akun apps.binapertiwi Anda.');
      err.statusCode = 400;
      throw err;
    }

    // Siapkan metadata DB agar sync hanya menarik WO/ST yang baru atau belum lengkap
    const existingWoCountRow = db.prepare('SELECT COUNT(*) AS cnt FROM work_orders WHERE user_id = ?').get(userId);
    const existingWoCount = Number(existingWoCountRow?.cnt || 0);
    const completeWoRows = db.prepare(`
      SELECT wo_number FROM work_orders
      WHERE user_id = ?
        AND detail_checked_at IS NOT NULL
        AND (
          (unit_model IS NOT NULL AND unit_model != ''
           AND serial_number IS NOT NULL AND serial_number != ''
           AND customer IS NOT NULL AND customer != '' AND customer NOT GLOB '[0-9]*'
           AND customer NOT IN ('PT Bina Pertiwi', 'PT Bina Pertiwi Customer')
           AND bp_created_at IS NOT NULL AND bp_created_at != '')
          OR (detail_checked_at >= datetime('now', '-7 days') AND customer NOT GLOB '[0-9]*' AND bp_created_at IS NOT NULL AND bp_created_at != '')
        )
    `).all(userId);
    const knownCompleteWoSet = new Set(completeWoRows.map(r => r.wo_number));

    const existingStRows = db.prepare(`
      SELECT st_number, status, wo_required,
             (SELECT COUNT(*) FROM visible_expenses e WHERE e.st_id = st.id AND e.user_id = st.user_id) AS exp_cnt
      FROM visible_surat_tugas st
      WHERE user_id = ?
    `).all(userId);
    const knownStMap = new Map(
      existingStRows.map(r => [r.st_number, {
        status: r.status,
        woRequired: r.wo_required,
        hasExpenses: Number(r.exp_cnt || 0) > 0
      }])
    );

    const existingPengajuanRows = db.prepare(`
      SELECT id, st_number, status, raw_status FROM visible_pengajuan_st WHERE user_id = ? AND source = 'BP_ESS'
    `).all(userId);

    const existingSchemaRow = db.prepare(`
      SELECT updated_at FROM ess_form_schemas
      WHERE user_id = ? AND form_key = 'pengajuan_dinas' AND updated_at >= datetime('now', '-24 hours')
    `).get(userId);
    const needsPengajuanSchema = !existingSchemaRow || (!syncOptions.fastOnly && Boolean(syncOptions.forceFull));

    const activeCookie = user.bp_cookies ? (decryptSecret(user.bp_cookies) || null) : null;

    // Eksekusi HTTP Sync Bitrix dengan Smart Reusable Cookies + Incremental/Fast Fetch
    const result = await syncBitrixData(bp_login, bp_password, activeCookie, {
      existingWoCount,
      knownCompleteWoSet,
      knownStMap,
      forceFull: Boolean(syncOptions.forceFull),
      fastOnly: Boolean(syncOptions.fastOnly),
      fetchPengajuanSchema: needsPengajuanSchema,
      sessionPoolSize: syncOptions.sessionPoolSize,
      accountId: user.bp_account_id,
    });
    clearUserAuthError(userId);

    // Simpan session cookie terbaru jika ada pembaruan sesi login
    if (result.cookies && result.cookies !== activeCookie) {
      persistRefreshedBpCookies(userId, result.cookies);
    }

    // 1. Update profil karyawan jika terdeteksi
    if (result.employeeProfile) {
      db.prepare(`
        UPDATE users 
        SET fullname = ?, nrp = ?, dept = ?
        WHERE id = ?
      `).run(
        result.employeeProfile.pemohon || '',
        result.employeeProfile.nrp || '',
        result.employeeProfile.dept || '',
        userId
      );
    }

    // 2. Upsert data WO + ST ke SQLite dalam 1 transaksi agar tidak ratusan fsync terpisah
    const upsertWoStmt = db.prepare(`
      INSERT INTO work_orders (user_id, wo_number, customer, unit_model, serial_number, job_description, status, bp_created_at, detail_checked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, wo_number) DO UPDATE SET
        customer = CASE
          WHEN excluded.customer != '' AND excluded.customer != '-' AND excluded.customer NOT GLOB '[0-9]*' THEN excluded.customer
          WHEN work_orders.customer IN ('PT Bina Pertiwi', 'PT Bina Pertiwi Customer') OR work_orders.customer GLOB '[0-9]*' THEN ''
          ELSE work_orders.customer
        END,
        unit_model = CASE WHEN excluded.unit_model != '' THEN excluded.unit_model ELSE work_orders.unit_model END,
        serial_number = CASE WHEN excluded.serial_number != '' THEN excluded.serial_number ELSE work_orders.serial_number END,
        job_description = excluded.job_description,
        status = excluded.status,
        bp_created_at = CASE
          WHEN excluded.bp_created_at != '' AND (
            excluded.detail_checked_at IS NOT NULL
            OR work_orders.bp_created_at IS NULL
            OR work_orders.bp_created_at = ''
          ) THEN excluded.bp_created_at
          ELSE work_orders.bp_created_at
        END,
        detail_checked_at = COALESCE(excluded.detail_checked_at, work_orders.detail_checked_at)
    `);

    const checkStStmt = db.prepare('SELECT id FROM surat_tugas WHERE st_number = ? AND user_id = ?');
    const insertStStmt = db.prepare(`
      INSERT INTO surat_tugas (user_id, st_number, title, advance_money, start_date, end_date, status, raw_status, ess_form_id, wo_required, official_end_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateStStmt = db.prepare(`
      UPDATE surat_tugas
      SET title = ?, start_date = ?,
          official_end_date = ?,
          end_date = MAX(?, COALESCE(extend_end_date, ?)),
          status = ?, raw_status = COALESCE(NULLIF(?, ''), raw_status), ess_form_id = COALESCE(?, ess_form_id), wo_required = COALESCE(?, wo_required), bp_owner_verified = 1
      WHERE id = ?
    `);
    const insertDailyStmt = db.prepare(`
      INSERT OR IGNORE INTO daily_plans (st_id, date, upd_amount)
      VALUES (?, ?, ?)
    `);

    let woCount = 0;
    let stCount = 0;
    let autoLinkedTotal = 0;
    const autoLinkSkipped = [];
    const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);

    db.exec('BEGIN IMMEDIATE;');
    try {
      for (const wo of result.workOrders) {
        upsertWoStmt.run(
          userId,
          wo.wo_number,
          wo.customer,
          wo.unit_model,
          wo.serial_number || '',
          wo.job_description,
          wo.status,
          wo.bp_created_at || '',
          wo.detail_fetched ? nowIso : null
        );
        woCount++;
      }

      for (const st of result.stList) {
        if (!st.st_number || !st.start_date || !st.end_date) continue;
        const existing = checkStStmt.get(st.st_number, userId);
        let stId;
        const woReqVal = st.wo_required !== undefined ? st.wo_required : null;
        if (existing) {
          stId = existing.id;
          updateStStmt.run(st.title, st.start_date, st.end_date, st.end_date, st.end_date, st.status || 'ACTIVE', st.raw_status || '', st.ess_form_id || null, woReqVal, stId);
          if (st.advance_money > 0) {
            db.prepare("UPDATE surat_tugas SET advance_money = ? WHERE id = ?").run(st.advance_money, stId);
          }
        } else {
          const resSt = insertStStmt.run(
            userId,
            st.st_number,
            st.title,
            st.advance_money || 0,
            st.start_date,
            st.end_date,
            st.status || 'ACTIVE',
            st.raw_status || '',
            st.ess_form_id || null,
            woReqVal !== null ? woReqVal : 1,
            st.end_date
          );
          stId = resSt.lastInsertRowid;
        }

        // Generate hari-hari rencana dinas untuk ST jika belum ada.
        // Pakai end_date efektif (bisa lebih panjang karena perpanjangan lokal).
        try {
          const effectiveEndRow = db.prepare('SELECT end_date FROM surat_tugas WHERE id = ?').get(stId);
          const curr = new Date(st.start_date);
          const end = new Date(effectiveEndRow?.end_date || st.end_date);
          while (curr <= end) {
            const dStr = curr.toISOString().split('T')[0];
            insertDailyStmt.run(stId, dStr, 0);
            curr.setDate(curr.getDate() + 1);
          }
        } catch (e) {}

        // Auto-link pengeluaran non-ST yang masuk dalam rentang tanggal ST ini
        const autoLinkInfo = autoLinkUnassignedExpensesToSt(stId);
        autoLinkedTotal += autoLinkInfo.linked;
        autoLinkSkipped.push(...autoLinkInfo.skipped.map((s) => ({ ...s, st_number: st.st_number })));

        // Simpan atau perbarui rincian pengeluaran hasil sync dari portal BP
        if (Array.isArray(st.expenses) && st.expenses.length > 0) {
          const expCountRow = db.prepare("SELECT COUNT(*) as cnt FROM visible_expenses WHERE st_id = ?").get(stId);
          if (!expCountRow || expCountRow.cnt === 0) {
            const insExp = db.prepare("INSERT INTO expenses (user_id, st_id, date, category, keterangan, amount, wo_number, receipt_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
            for (const ex of st.expenses) {
              insExp.run(userId, stId, ex.date || st.start_date, ex.category || 'Lainnya', ex.description, ex.amount, ex.wo_number || null, ex.receipt_url || null);
            }
          } else {
            const updExpWo = db.prepare(`
              UPDATE expenses SET wo_number = ?
              WHERE st_id = ? AND user_id = ? AND date = ? AND amount = ? AND (wo_number IS NULL OR wo_number = '')
            `);
            const updExpReceipt = db.prepare(`
              UPDATE expenses SET receipt_path = ?
              WHERE st_id = ? AND user_id = ? AND date = ? AND amount = ? AND (receipt_path IS NULL OR receipt_path = '')
            `);
            const updPlanWo = db.prepare(`
              UPDATE daily_plans SET wo_number = ?
              WHERE st_id = ? AND date = ? AND (wo_number IS NULL OR wo_number = '')
            `);
            for (const ex of st.expenses) {
              const exDate = ex.date || st.start_date;
              if (ex.wo_number) {
                updExpWo.run(ex.wo_number, stId, userId, exDate, ex.amount);
                updPlanWo.run(ex.wo_number, stId, exDate);
              }
              if (ex.receipt_url) {
                updExpReceipt.run(ex.receipt_url, stId, userId, exDate, ex.amount);
              }
            }
          }
        }

        stCount++;
      }

      // 4. Upsert daftar Pengajuan ST dari /ess/list_pengajuandinas.php
      if (Array.isArray(result.pengajuanList) && result.pengajuanList.length > 0) {
        const checkPengStmt = db.prepare("SELECT id FROM pengajuan_st WHERE user_id = ? AND st_number = ? AND source = 'BP_ESS'");
        const insPengStmt = db.prepare(`
          INSERT INTO pengajuan_st (
            user_id, st_number, ess_pengajuan_id, detail_path, pemohon, nrp, dept,
            start_date, end_date, keperluan, customer, lokasi, raw_status, status, source, synced_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BP_ESS', CURRENT_TIMESTAMP)
        `);
        const updPengStmt = db.prepare(`
          UPDATE pengajuan_st
          SET ess_pengajuan_id = COALESCE(?, ess_pengajuan_id),
              detail_path = COALESCE(NULLIF(?, ''), detail_path),
              pemohon = ?, nrp = ?, dept = ?,
              start_date = ?, end_date = ?, keperluan = ?, customer = ?, lokasi = ?,
              raw_status = ?, status = ?, synced_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `);

        for (const p of result.pengajuanList) {
          if (!p.st_number || !p.start_date || !p.end_date) continue;
          const existingPeng = checkPengStmt.get(userId, p.st_number);
          if (existingPeng) {
            updPengStmt.run(
              p.ess_pengajuan_id || null,
              p.detail_path || '',
              p.pemohon || '',
              p.nrp || '',
              p.dept || '',
              p.start_date,
              p.end_date,
              p.keperluan || 'Dinas Lapangan',
              p.customer || '',
              p.lokasi || '',
              p.raw_status || 'Menunggu Approval',
              p.status || 'PENDING',
              existingPeng.id
            );
          } else {
            insPengStmt.run(
              userId,
              p.st_number,
              p.ess_pengajuan_id || null,
              p.detail_path || '',
              p.pemohon || '',
              p.nrp || '',
              p.dept || '',
              p.start_date,
              p.end_date,
              p.keperluan || 'Dinas Lapangan',
              p.customer || '',
              p.lokasi || '',
              p.raw_status || 'Menunggu Approval',
              p.status || 'PENDING'
            );
          }
        }
      }

      // 5. Simpan schema form Pengajuan ST (/ess/form_pengajuandinas.php?id=0) bila berhasil ditarik (terisolasi per user_id)
      if (result.pengajuanFormSchema && Array.isArray(result.pengajuanFormSchema.fields) && result.pengajuanFormSchema.fields.length > 0) {
        db.prepare(`
          INSERT INTO ess_form_schemas (user_id, form_key, action_url, fields_json, updated_at)
          VALUES (?, 'pengajuan_dinas', ?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(user_id, form_key) DO UPDATE SET
            action_url = excluded.action_url,
            fields_json = excluded.fields_json,
            updated_at = CURRENT_TIMESTAMP
        `).run(
          userId,
          result.pengajuanFormSchema.actionUrl || '/ess/form_pengajuandinas.php?id=0',
          JSON.stringify(result.pengajuanFormSchema.fields)
        );
      }

      db.exec('COMMIT;');
    } catch (txErr) {
      try { db.exec('ROLLBACK;'); } catch {}
      throw txErr;
    }

    // 2b. Backfill paralel maks 5 WO lama secara non-blocking di background agar respons sync langsung cepat
    const missingWos = db.prepare(`
      SELECT wo_number FROM work_orders
      WHERE user_id = ? AND wo_number != 'Worktime'
        AND (detail_checked_at IS NULL OR detail_checked_at < datetime('now', '-7 days') OR bp_created_at IS NULL OR bp_created_at = '')
        AND (unit_model IS NULL OR LENGTH(unit_model) = 0 OR customer IS NULL OR customer = '' OR customer GLOB '[0-9]*' OR customer IN ('PT Bina Pertiwi', 'PT Bina Pertiwi Customer') OR bp_created_at IS NULL OR bp_created_at = '')
      ORDER BY id DESC LIMIT 5
    `).all(userId);
    const pool = (Array.isArray(result.sessionPool) && result.sessionPool.length > 0)
      ? result.sessionPool
      : (result.cookies ? [result.cookies] : []);
    if (missingWos.length > 0 && pool.length > 0) {
      setImmediate(async () => {
        try {
          const { parseWorkOrderHtml, parseWorkOrderDetailHtml } = await import('./bp-sync.js');
          const updMissingStmt = db.prepare(`
            UPDATE work_orders
            SET unit_model = COALESCE(NULLIF(?, ''), unit_model),
                serial_number = COALESCE(NULLIF(?, ''), serial_number),
                customer = CASE WHEN LENGTH(?) > 0 AND ? != '-' THEN ? ELSE customer END,
                bp_created_at = COALESCE(NULLIF(?, ''), bp_created_at),
                detail_checked_at = CURRENT_TIMESTAMP
            WHERE user_id = ? AND wo_number = ?
          `);
          const markCheckedStmt = db.prepare('UPDATE work_orders SET detail_checked_at = CURRENT_TIMESTAMP WHERE user_id = ? AND wo_number = ?');

          await Promise.all(missingWos.map(async (m, idx) => {
            const cookie = pool[idx % pool.length];
            try {
              const fRes = await fetch(`https://apps.binapertiwi.co.id/workorder/lists.php?apply_filter=Y&FIND=${encodeURIComponent(m.wo_number)}`, {
                headers: { 'User-Agent': 'Mozilla/5.0', 'Cookie': cookie },
                signal: AbortSignal.timeout(10000)
              });
              const found = parseWorkOrderHtml(await fRes.text()).find(w => w.wo_number === m.wo_number);
              if (found?.detail_path) {
                const dRes = await fetch(`https://apps.binapertiwi.co.id${found.detail_path}`, {
                  headers: { 'User-Agent': 'Mozilla/5.0', 'Cookie': cookie },
                  signal: AbortSignal.timeout(10000)
                });
                const d = parseWorkOrderDetailHtml(await dRes.text());
                if (d.unit_model || d.serial_number || d.customer || d.task_created_at) {
                  updMissingStmt.run(d.unit_model, d.serial_number, d.customer, d.customer, d.customer, d.task_created_at || '', userId, m.wo_number);
                  return;
                }
              }
              markCheckedStmt.run(userId, m.wo_number);
            } catch {
              /* biarkan detail_checked_at null jika timeout jaringan */
            }
          }));
        } catch (bgErr) {
          console.warn('[WO Backfill] Background error:', bgErr.message);
        }
      });
    }

    // Ambil daftar WO, ST, & Pengajuan ST terbaru
    const updatedWos = db.prepare(`SELECT * FROM work_orders WHERE user_id = ? AND wo_number != 'Worktime' ORDER BY ${WO_ORDER_BY} LIMIT 200`).all(userId);
    const updatedSts = db.prepare("SELECT * FROM visible_surat_tugas WHERE user_id = ? ORDER BY id DESC").all(userId);
    const updatedPengajuan = db.prepare("SELECT * FROM visible_pengajuan_st WHERE user_id = ? ORDER BY start_date DESC, id DESC").all(userId);
    const updatedUser = db.prepare("SELECT id, username, fullname, nrp, dept FROM users WHERE id = ?").get(userId);

    // Deteksi perubahan ST/WO/Pengajuan dan dorong update real-time via SSE ke browser user yang sedang membuka app
    const prevStStatusMap = new Map(existingStRows.map(r => [r.st_number, r.status]));
    const newSts = [];
    const statusChanges = [];
    for (const stRow of updatedSts) {
      if (!prevStStatusMap.has(stRow.st_number)) {
        newSts.push({ st_number: stRow.st_number, status: stRow.status, title: stRow.title });
      } else if (prevStStatusMap.get(stRow.st_number) !== stRow.status) {
        statusChanges.push({
          st_number: stRow.st_number,
          from: prevStStatusMap.get(stRow.st_number),
          to: stRow.status,
          title: stRow.title,
        });
      }
    }
    const prevPengMap = new Map(existingPengajuanRows.map(r => [r.st_number, r.status]));
    const newPengajuan = [];
    const pengajuanStatusChanges = [];
    for (const pRow of updatedPengajuan) {
      if (pRow.source !== 'BP_ESS') continue;
      if (!prevPengMap.has(pRow.st_number)) {
        newPengajuan.push({ st_number: pRow.st_number, status: pRow.status, keperluan: pRow.keperluan });
      } else if (prevPengMap.get(pRow.st_number) !== pRow.status) {
        pengajuanStatusChanges.push({
          st_number: pRow.st_number,
          from: prevPengMap.get(pRow.st_number),
          to: pRow.status,
          keperluan: pRow.keperluan,
        });
      }
    }
    const newWoCountAfter = Number(db.prepare('SELECT COUNT(*) AS cnt FROM work_orders WHERE user_id = ?').get(userId)?.cnt || 0);
    const addedWoCount = Math.max(0, newWoCountAfter - existingWoCount);
    if (newSts.length > 0 || statusChanges.length > 0 || newPengajuan.length > 0 || pengajuanStatusChanges.length > 0 || addedWoCount > 0 || autoLinkedTotal > 0) {
      broadcastUserEvent(userId, 'sync_update', {
        newSts,
        statusChanges,
        newPengajuan,
        pengajuanStatusChanges,
        addedWoCount,
        autoLinkedCount: autoLinkedTotal,
        autoLinkSkippedCount: autoLinkSkipped.length,
        fastOnly: Boolean(syncOptions.fastOnly),
        ts: Date.now(),
      });
    }

    const pengajuanCount = updatedPengajuan.filter(p => p.source === 'BP_ESS').length;
    return {
      success: true,
      synced_wo_count: woCount,
      synced_st_count: stCount,
      synced_pengajuan_count: pengajuanCount,
      employee: updatedUser,
      auto_linked_count: autoLinkedTotal,
      auto_link_skipped: autoLinkSkipped,
      message: `Berhasil menyinkronkan ${stCount} Surat Tugas, ${pengajuanCount} Pengajuan ST & ${woCount} Work Order dari portal Bina Pertiwi.`,
      work_orders: updatedWos,
      surat_tugas: updatedSts,
      pengajuan_st: updatedPengajuan
    };
  })().finally(() => {
    syncInFlight.delete(userId);
  });

  syncInFlight.set(userId, runPromise);
  return runPromise;
}

async function handleSyncRequest(req, res) {
  try {
    const userId = req.authUserId;
    const { bp_login, full, fast } = req.body || {};
    if (bp_login && !isBpOwner(db.prepare('SELECT bp_login FROM users WHERE id = ?').get(userId)?.bp_login, bp_login)) {
      return res.status(403).json({ error: 'Sinkronisasi hanya tersedia untuk akun BP aktif.' });
    }
    const isFast = Boolean(fast || req.query?.fast === '1' || req.query?.fast === 'true') && !Boolean(full);
    const payload = isFast
      ? await executeUserSync(userId, { fastOnly: true, sessionPoolSize: 2 })
      : await runWithManualPriority(() =>
          executeUserSync(userId, { forceFull: true })
        );
    res.json(payload);
  } catch (err) {
    console.error('[BP Sync Error]', err.message);
    res.status(err.statusCode || 500).json({
      error: err.message || 'Gagal menyinkronkan data dari portal Bina Pertiwi.'
    });
  }
}

app.post('/api/wo/sync', handleSyncRequest);
app.post('/api/sync', handleSyncRequest);

// ==================== BP NET PLAYWRIGHT (LEMBUR & ABSEN) ====================
function resolveUserBpCredentials(userId) {
  const user = db.prepare('SELECT bp_login, bp_password, bp_cookies, bp_account_id FROM users WHERE id = ?').get(userId);
  const bpLogin = user?.bp_login || '';
  const bpPassword = user?.bp_password ? decryptSecret(user.bp_password) : '';
  const bpCookies = user?.bp_cookies ? (decryptSecret(user.bp_cookies) || '') : '';
  if (!user?.bp_account_id || (!bpCookies && (!bpLogin || !bpPassword))) {
    const err = new Error('Akun portal Bina Pertiwi belum disetting. Silakan masukkan Username & Password akun BP Anda.');
    err.statusCode = 400;
    throw err;
  }
  return { bpLogin, bpPassword, bpCookies, accountId: user.bp_account_id };
}

function persistRefreshedBpCookies(userId, refreshedCookies) {
  if (!refreshedCookies) return;
  db.prepare(`
    UPDATE users
    SET bp_cookies = ?, bp_cookies_updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(encryptSecret(refreshedCookies), userId);
}

async function syncLemburFormForUser(userId, { formId = 0, includeList = true } = {}) {
  const { bpLogin, bpPassword, bpCookies, accountId } = resolveUserBpCredentials(userId);
  if (!Number.isSafeInteger(formId) || formId < 0 || (formId > 0 && !db.prepare(`
    SELECT 1 FROM visible_lembur_requests WHERE user_id = ? AND ess_lembur_id = ? AND source = 'BP_ESS'
  `).get(userId, formId))) {
    const err = new Error('Formulir lembur tidak ditemukan untuk akun aktif.');
    err.statusCode = 404;
    throw err;
  }
  const data = await fetchLemburFormWithPlaywright({
    cookies: bpCookies,
    username: bpLogin,
    password: bpPassword,
    formId,
    includeList,
    accountId,
  });
  persistRefreshedBpCookies(userId, data.refreshedCookies);

  if (formId === 0) {
    const schemaPayload = {
      form: data.form,
      header: data.header,
      totals: data.totals,
      detailRows: data.detailRows,
      fields: data.fields,
    };
    db.prepare(`
      INSERT INTO ess_form_schemas (user_id, form_key, action_url, fields_json, updated_at)
      VALUES (?, 'lembur', ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id, form_key) DO UPDATE SET
        action_url = excluded.action_url,
        fields_json = excluded.fields_json,
        updated_at = CURRENT_TIMESTAMP
    `).run(userId, data.form?.action || '/ess/form_lembur.php?id=0', JSON.stringify(schemaPayload));
  }

  return data;
}

app.get('/api/bp/lembur-form', async (req, res) => {
  try {
    const userId = req.authUserId;
    const formId = Number.isFinite(Number(req.query.id)) ? Number(req.query.id) : 0;
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true' || formId > 0;
    const includeList = req.query.include_list !== '0' && req.query.include_list !== 'false';

    if (!forceRefresh) {
      const schemaRow = db.prepare("SELECT action_url, fields_json, updated_at FROM ess_form_schemas WHERE user_id = ? AND form_key = 'lembur'").get(userId);
      if (schemaRow) {
        return res.json({
          success: true,
          cached: true,
          action_url: schemaRow.action_url,
          schema: parseJsonSafe(schemaRow.fields_json, {}),
          updated_at: schemaRow.updated_at,
        });
      }
    }

    const data = await syncLemburFormForUser(userId, { formId, includeList });
    res.json({
      success: true,
      cached: false,
      ...data,
      refreshedCookies: undefined,
    });
  } catch (err) {
    console.error('[BP Lembur Playwright Error]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message || 'Gagal mengambil data form lembur.' });
  }
});

app.post('/api/bp/lembur-form/sync', async (req, res) => {
  try {
    const userId = req.authUserId;
    const { id = 0, include_list = true } = req.body || {};
    const formId = Number.isFinite(Number(id)) ? Number(id) : 0;
    const data = await syncLemburFormForUser(userId, { formId, includeList: Boolean(include_list) });

    res.json({
      success: true,
      ...data,
      refreshedCookies: undefined,
    });
  } catch (err) {
    console.error('[BP Lembur Sync Error]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message || 'Gagal menyinkronkan form lembur.' });
  }
});

function upsertAttendanceRecords(userId, records) {
  if (!Array.isArray(records) || records.length === 0) return 0;
  const stmt = db.prepare(`
    INSERT INTO bp_attendance (
      user_id, bp_employee_id, employee_name, employee_position, department,
      work_date, day_label, duration, clock_in, clock_out,
      clock_in_status, clock_out_status,
      clock_in_lat, clock_in_lon, clock_out_lat, clock_out_lon,
      supervisor_name, record_id, report_path, synced_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id, bp_employee_id, employee_name, work_date) DO UPDATE SET
      employee_position = COALESCE(NULLIF(excluded.employee_position, ''), bp_attendance.employee_position),
      department = COALESCE(NULLIF(excluded.department, ''), bp_attendance.department),
      day_label = COALESCE(NULLIF(excluded.day_label, ''), bp_attendance.day_label),
      duration = COALESCE(NULLIF(excluded.duration, ''), bp_attendance.duration),
      clock_in = COALESCE(NULLIF(excluded.clock_in, ''), bp_attendance.clock_in),
      clock_out = COALESCE(NULLIF(excluded.clock_out, ''), bp_attendance.clock_out),
      clock_in_status = COALESCE(NULLIF(excluded.clock_in_status, ''), bp_attendance.clock_in_status),
      clock_out_status = COALESCE(NULLIF(excluded.clock_out_status, ''), bp_attendance.clock_out_status),
      clock_in_lat = COALESCE(NULLIF(excluded.clock_in_lat, ''), bp_attendance.clock_in_lat),
      clock_in_lon = COALESCE(NULLIF(excluded.clock_in_lon, ''), bp_attendance.clock_in_lon),
      clock_out_lat = COALESCE(NULLIF(excluded.clock_out_lat, ''), bp_attendance.clock_out_lat),
      clock_out_lon = COALESCE(NULLIF(excluded.clock_out_lon, ''), bp_attendance.clock_out_lon),
      supervisor_name = COALESCE(NULLIF(excluded.supervisor_name, ''), bp_attendance.supervisor_name),
      record_id = COALESCE(NULLIF(excluded.record_id, ''), bp_attendance.record_id),
      report_path = COALESCE(NULLIF(excluded.report_path, ''), bp_attendance.report_path),
      synced_at = CURRENT_TIMESTAMP
  `);

  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const r of records) {
      stmt.run(
        userId,
        r.bp_employee_id || '',
        r.employee_name || '',
        r.employee_position || '',
        r.department || '',
        r.work_date,
        r.day_label || '',
        r.duration || '',
        r.clock_in || '',
        r.clock_out || '',
        r.clock_in_status || '',
        r.clock_out_status || '',
        r.clock_in_lat || '',
        r.clock_in_lon || '',
        r.clock_out_lat || '',
        r.clock_out_lon || '',
        r.supervisor_name || '',
        r.record_id || '',
        r.report_path || ''
      );
    }
    db.exec('COMMIT;');
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch {}
    throw err;
  }
  return records.length;
}

async function syncAttendanceForUser(userId, { from, to, includeDetails = false, maxDetails = 31, selfOnly = true } = {}) {
  const { bpLogin, bpPassword, bpCookies, accountId } = resolveUserBpCredentials(userId);
  const data = await fetchAttendanceFast({
    cookies: bpCookies,
    username: bpLogin,
    password: bpPassword,
    from,
    to,
    includeDetails,
    maxDetails,
    selfOnly,
    accountId,
  });
  persistRefreshedBpCookies(userId, data.refreshedCookies);
  const syncedCount = upsertAttendanceRecords(userId, data.records);
  return { ...data, syncedCount };
}

app.get('/api/bp/absen', async (req, res) => {
  try {
    const userId = req.authUserId;
    const { from, to, sync, include_details } = req.query;

    if (sync === '1' || sync === 'true') {
      await syncAttendanceForUser(userId, {
        from,
        to,
        includeDetails: include_details === '1' || include_details === 'true',
      });
    }

    let q = 'SELECT * FROM visible_bp_attendance WHERE user_id = ?';
    const params = [userId];
    if (from) { q += ' AND work_date >= ?'; params.push(String(from)); }
    if (to) { q += ' AND work_date <= ?'; params.push(String(to)); }
    q += ' ORDER BY work_date DESC, employee_name ASC';
    const items = db.prepare(q).all(...params);

    res.json({ success: true, count: items.length, items });
  } catch (err) {
    console.error('[BP Absen Error]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message || 'Gagal mengambil data absen BP NET.' });
  }
});

app.post('/api/bp/absen/sync', async (req, res) => {
  try {
    const userId = req.authUserId;
    const { from, to, include_details = false, max_details = 31 } = req.body || {};
    const data = await syncAttendanceForUser(userId, {
      from,
      to,
      includeDetails: Boolean(include_details),
      maxDetails: Math.max(1, Math.min(Number(max_details) || 31, 62)),
      selfOnly: true,
    });

    res.json({
      success: true,
      period_title: data.periodTitle,
      synced_count: data.syncedCount,
      employees: data.employees,
      records: data.records,
    });
  } catch (err) {
    console.error('[BP Absen Sync Error]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message || 'Gagal menarik data absen dari BP NET.' });
  }
});

// ==================== ABSEN LANGSUNG DARI APLIKASI (CLOCK IN / OUT) ====================
// Aplikasi BP NET menolak absen saat mock location aktif karena validasinya di sisi klien.
// Endpoint ini menembak REST Bitrix (/rest/timeman.*) sehingga koordinat apa pun diterima server.
// Sementara dibatasi ke akun developer (NRP 30114027) sampai alur lain ikut diuji.

const ABSEN_DEV_LOGIN = String(process.env.ABSEN_DEV_LOGIN || '30114027').trim();

// Titik kantor Palembang sebagai default koordinat clock in/out dari aplikasi.
const ABSEN_BASE_LAT = Number(process.env.ABSEN_BASE_LAT || -2.9341389);
const ABSEN_BASE_LON = Number(process.env.ABSEN_BASE_LON || 104.7170278);
// Jitter acak tambahan (meter) di atas geseran tetap; 0 = geseran saja.
const ABSEN_JITTER_METER = Number(process.env.ABSEN_JITTER_METER || 0);
// Radius area kantor: <= radius dianggap On Site, > radius wajib Out Site + keterangan.
// Keputusan diambil server (jarak titik klien ke titik kantor), bukan label mode klien.
const ABSEN_SITE_RADIUS_M = Math.max(10, Number(process.env.ABSEN_SITE_RADIUS_M || 100));

function userOwnsAbsenDev(bpLogin) {
  return Boolean(bpLogin) && String(bpLogin).trim() === ABSEN_DEV_LOGIN;
}

function assertAbsenDev(userId) {
  const row = db.prepare('SELECT bp_login FROM users WHERE id = ?').get(userId);
  if (!userOwnsAbsenDev(row?.bp_login)) {
    const err = new Error(`Fitur absen langsung masih khusus akun developer (${ABSEN_DEV_LOGIN}).`);
    err.statusCode = 403;
    throw err;
  }
}

// Sebaran lokasi absen: acak pada cincin antara radius minimum dan maksimum
// dari titik kantor. Arah bebas 360 derajat, jarak diacak merata pada luas
// (bukan menumpuk di tengah) supaya tidak ada pola yang berulang.
// Default 5-20 m: cukup bervariasi, tetap di dalam halaman kantor.
const ABSEN_RADIUS_MIN = Math.max(1, Number(process.env.ABSEN_RADIUS_MIN || 5));
const ABSEN_RADIUS_MAX = Math.max(ABSEN_RADIUS_MIN, Number(process.env.ABSEN_RADIUS_MAX || 20));

function metersToLat(meters) {
  return meters / 111320;
}

function metersToLon(meters, lat) {
  return meters / (111320 * Math.cos((lat * Math.PI) / 180));
}

/** Geseran acak (meter) pada cincin annulus [MIN, MAX], merata pada luas. */
function randomOffsetMeters() {
  const angle = Math.random() * Math.PI * 2;
  const minSq = ABSEN_RADIUS_MIN ** 2;
  const maxSq = ABSEN_RADIUS_MAX ** 2;
  const distance = Math.sqrt(minSq + Math.random() * (maxSq - minSq));
  return [Math.sin(angle) * distance, Math.cos(angle) * distance];
}

app.get('/api/bp/absen/status', async (req, res) => {
  try {
    assertAbsenDev(req.authUserId);
    const creds = resolveUserBpCredentials(req.authUserId);
    const data = await getWorkdayStatus({
      cookies: creds.bpCookies,
      username: creds.bpLogin,
      password: creds.bpPassword,
      accountId: creds.accountId,
    });
    persistRefreshedBpCookies(req.authUserId, data.cookies);
    res.json({
      success: true,
      status: data.status.STATUS,
      time_start: data.status.TIME_START,
      time_finish: data.status.TIME_FINISH,
      duration: data.status.DURATION,
      lat_open: data.status.LAT_OPEN,
      lon_open: data.status.LON_OPEN,
      lat_close: data.status.LAT_CLOSE,
      lon_close: data.status.LON_CLOSE,
      ip_open: data.status.IP_OPEN,
      ip_close: data.status.IP_CLOSE,
      // Titik kantor & sebaran default, dipakai UI untuk menampilkan jarak.
      office_lat: ABSEN_BASE_LAT,
      office_lon: ABSEN_BASE_LON,
      radius_min: ABSEN_RADIUS_MIN,
      radius_max: ABSEN_RADIUS_MAX,
      site_radius_m: ABSEN_SITE_RADIUS_M,
    });
  } catch (err) {
    console.error('[BP Absen Status Error]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message || 'Gagal mengambil status workday.' });
  }
});

// Tautan pendek Google Maps (maps.app.goo.gl) tidak memuat koordinat sama sekali.
// Endpoint ini membuka tautannya di server lalu membaca koordinat dari URL akhir
// (atau dari isi halaman) sehingga tempelan dari aplikasi Maps tetap bisa dipakai.
const MAPS_LINK_HOSTS = /(^|\.)(goo\.gl|google\.com|google\.co\.id|g\.co|maps\.google\.com)$/i;

// Batas fetch link Maps: hanya host Google, tiap hop redirect divalidasi ulang,
// dan isi halaman dipotong supaya tidak bisa dipakai menarik file besar.
const MAPS_FETCH_MAX_BYTES = 512 * 1024;
const MAPS_FETCH_MAX_HOPS = 4;
const MAPS_USER_AGENT = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36';

function isAllowedMapsUrl(url) {
  return /^https?:$/.test(url.protocol)
    && MAPS_LINK_HOSTS.test(url.hostname)
    && !isBlockedHost(url.hostname);
}

async function fetchMapsPage(startUrl) {
  let current = new URL(startUrl.toString());
  for (let hop = 0; hop < MAPS_FETCH_MAX_HOPS; hop += 1) {
    if (!isAllowedMapsUrl(current)) return null;
    const response = await fetch(current.toString(), {
      redirect: 'manual',
      headers: { 'User-Agent': MAPS_USER_AGENT },
      signal: AbortSignal.timeout(8000),
    });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      let next;
      try {
        next = new URL(location, current);
      } catch {
        return null;
      }
      current = next;
      continue;
    }
    return { response, finalUrl: current.toString() };
  }
  return null;
}

async function readBodyCapped(response, maxBytes) {
  const reader = response.body?.getReader?.();
  if (!reader) return '';
  const chunks = [];
  let total = 0;
  while (total < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    const buf = Buffer.from(value);
    chunks.push(buf);
    total += buf.length;
  }
  try { await reader.cancel(); } catch { /* abaikan */ }
  return Buffer.concat(chunks).subarray(0, maxBytes).toString('utf8');
}

/**
 * Cari titik acuan untuk Plus Code pendek ("PVCW+XQM") dari sisa teks alamatnya.
 * Query dicoba dari yang paling spesifik ke paling umum karena Nominatim sering
 * gagal pada alamat lengkap ("Watervang, Kec. Lubuk Linggau Tim. I, …").
 */
async function geocodePlusCodeReference(addressText) {
  const cleaned = String(addressText || '')
    .replace(/[^\p{L}\p{N}\s,.-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const parts = cleaned.split(',').map((part) => part.trim()).filter((part) => part.length > 2);
  if (!parts.length) return null;
  const candidates = [];
  for (let i = 0; i < parts.length; i += 1) candidates.push(parts.slice(i).join(', '));
  for (const query of candidates.slice(0, 4)) {
    try {
      const response = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=id&q=${encodeURIComponent(query)}`,
        {
          headers: { 'User-Agent': 'ST-BinaPertiwi/1.0 (titik absen)', 'Accept-Language': 'id' },
          signal: AbortSignal.timeout(6000),
        },
      );
      if (!response.ok) continue;
      const list = await response.json();
      const hit = Array.isArray(list) ? list[0] : null;
      const lat = Number(hit?.lat);
      const lon = Number(hit?.lon);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        return { lat, lon, query, label: hit.display_name || query };
      }
    } catch {
      /* coba kandidat berikutnya */
    }
  }
  return null;
}

app.post('/api/bp/absen/resolve-location', async (req, res) => {
  try {
    assertAbsenDev(req.authUserId);
    const raw = String(req.body?.url || req.body?.text || '').trim();
    if (!raw) return res.status(400).json({ error: 'Tempel titik lokasi atau link Google Maps dulu.' });

    // 1) Plus Code (Open Location Code) — didahulukan karena teksnya juga memuat
    // angka yang bisa salah dibaca sebagai lat/lon oleh parser desimal. Tautan
    // (http/geo) tidak lewat sini karena plus code di dalam URL bukan titik acuan.
    const isLinkInput = /^https?:\/\//i.test(raw) || /^geo:/i.test(raw);
    const plusInfo = isLinkInput ? null : extractPlusCode(raw);
    if (plusInfo) {
      if (plusInfo.beforeLength >= 8) {
        const decoded = decodePlusCode(plusInfo.code);
        if (decoded) {
          return res.json({ success: true, lat: decoded.lat, lon: decoded.lon, expanded: false, url: null, source: 'pluscode', recovered_from: null });
        }
      } else {
        const reference = await geocodePlusCodeReference(plusInfo.addressText);
        const refLat = reference ? reference.lat : ABSEN_BASE_LAT;
        const refLon = reference ? reference.lon : ABSEN_BASE_LON;
        const decoded = decodePlusCode(plusInfo.code, refLat, refLon);
        if (decoded) {
          return res.json({
            success: true,
            lat: decoded.lat,
            lon: decoded.lon,
            expanded: true,
            url: null,
            source: 'pluscode',
            code: plusInfo.code,
            full_code: decoded.recovered,
            recovered_from: reference ? 'alamat' : 'kantor',
            reference,
          });
        }
      }
      return res.status(422).json({
        error: 'Plus code tidak bisa dibaca. Tempel kode lengkap (mis. 6P84PVFW+2Q) atau tambahkan nama kota setelah kodenya.',
      });
    }

    const direct = parseLocationInput(raw);
    if (direct) return res.json({ success: true, lat: direct.lat, lon: direct.lon, expanded: false, url: null, source: 'text' });

    if (!/^https?:\/\//i.test(raw)) {
      return res.status(400).json({ error: 'Titik lokasi tidak dikenali. Contoh: -2.9410296, 104.7142101' });
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(raw);
    } catch {
      return res.status(400).json({ error: 'Link tidak valid.' });
    }
    if (!/^https?:$/.test(parsedUrl.protocol) || !MAPS_LINK_HOSTS.test(parsedUrl.hostname)) {
      return res.status(400).json({ error: 'Hanya link Google Maps yang bisa dibuka otomatis.' });
    }

    const fetched = await fetchMapsPage(parsedUrl);
    if (!fetched) {
      return res.status(400).json({ error: 'Link tidak bisa dibuka otomatis. Tempel titik koordinatnya langsung.' });
    }
    const finalUrl = fetched.finalUrl;
    const html = await readBodyCapped(fetched.response, MAPS_FETCH_MAX_BYTES).catch(() => '');

    const fromUrl = parseLocationInput(finalUrl);
    if (fromUrl) return res.json({ success: true, lat: fromUrl.lat, lon: fromUrl.lon, expanded: true, url: finalUrl });

    // Cadangan: koordinat hanya ada di isi halaman (JSON peta / meta tag).
    const bodyMatches = [
      html.match(/@(-?\d{1,3}\.\d+),(-?\d{1,3}\.\d+)/),
      html.match(/!3d(-?\d{1,3}\.\d+)!4d(-?\d{1,3}\.\d+)/),
      html.match(/"latitude"\s*:\s*(-?\d{1,3}\.\d+)\s*,\s*"longitude"\s*:\s*(-?\d{1,3}\.\d+)/),
    ].filter(Boolean);
    for (const match of bodyMatches) {
      const found = parseLocationInput(`${match[1]}, ${match[2]}`);
      if (found) return res.json({ success: true, lat: found.lat, lon: found.lon, expanded: true, url: finalUrl });
    }
    return res.status(422).json({ error: 'Link tidak memuat koordinat. Buka link di Google Maps lalu salin titiknya.' });
  } catch (err) {
    console.error('[BP Absen Resolve Error]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message || 'Gagal membuka link.' });
  }
});

app.post('/api/bp/absen/punch', async (req, res) => {
  try {
    assertAbsenDev(req.authUserId);
    const action = String(req.body?.action || '').trim().toLowerCase();
    if (!ABSEN_ACTIONS.has(action)) {
      return res.status(400).json({ error: `Aksi harus salah satu dari: ${[...ABSEN_ACTIONS].join(', ')}.` });
    }
    // Rencana absen: Area Kantor (titik kantor acak 5-20 m, tanpa keterangan)
    // atau Jobsite (titik + keterangan wajib). Validasi terjadi SEBELUM BP dipanggil.
    const plan = buildAbsenPlan({
      position: req.body?.position,
      lat: req.body?.lat,
      lon: req.body?.lon,
      report: req.body?.report,
      office: { lat: ABSEN_BASE_LAT, lon: ABSEN_BASE_LON },
      radiusM: ABSEN_SITE_RADIUS_M,
    });
    if (plan.error) {
      return res.status(400).json({ error: plan.error, code: plan.code });
    }
    const coords = plan.mode === 'jobsite'
      ? { lat: plan.lat, lon: plan.lon, source: 'request' }
      : (() => {
        const [dx, dy] = randomOffsetMeters();
        return {
          lat: ABSEN_BASE_LAT + metersToLat(dy),
          lon: ABSEN_BASE_LON + metersToLon(dx, ABSEN_BASE_LAT),
          source: 'office_random',
        };
      })();

    const creds = resolveUserBpCredentials(req.authUserId);

    // Cegah aksi ganda: cek status dulu (read-only), baru tembak BP.
    // Ini yang membuat klik Clock In dua kali atau Clock Out tanpa Clock In
    // tidak menghasilkan record ganda / penolakan dari Bitrix.
    const current = await getWorkdayStatus({
      cookies: creds.bpCookies,
      username: creds.bpLogin,
      password: creds.bpPassword,
      accountId: creds.accountId,
    });
    persistRefreshedBpCookies(req.authUserId, current.cookies);

    const state = String(current.status?.STATUS || '').toUpperCase();
    const alreadyIn = state === 'OPENED' || state === 'PAUSED';
    if (action === 'open' && alreadyIn) {
      const since = String(current.status?.TIME_START || '').slice(11, 16);
      return res.status(409).json({
        error: `Sudah Clock In${since ? ` sejak ${since}` : ''}. Klik Clock Out dulu, tidak dikirim ulang.`,
        status: state,
        time_start: current.status?.TIME_START || null,
      });
    }
    if (action === 'close' && !alreadyIn) {
      return res.status(409).json({
        error: 'Belum Clock In hari ini, jadi belum ada yang bisa di-Clock Out.',
        status: state,
      });
    }
    if (action === 'pause' && !alreadyIn) {
      return res.status(409).json({
        error: 'Belum Clock In, tidak ada workday yang bisa di-pause.',
        status: state,
      });
    }
    if (action === 'reopen' && state !== 'CLOSED') {
      return res.status(409).json({
        error: `Workday masih berstatus ${state}, tidak perlu dibuka ulang.`,
        status: state,
      });
    }

    const data = await punchWorkday({
      action,
      lat: coords.lat,
      lon: coords.lon,
      report: plan.report || '',
      position: plan.position,
      cookies: creds.bpCookies,
      username: creds.bpLogin,
      password: creds.bpPassword,
      accountId: creds.accountId,
    });
    persistRefreshedBpCookies(req.authUserId, data.cookies);

    res.json({
      success: true,
      action,
      coord_source: coords.source,
      step: coords.step || null,
      lat: Number(coords.lat),
      lon: Number(coords.lon),
      position: plan.position,
      jobsite: plan.mode === 'jobsite',
      distance_m: plan.distance_m ?? null,
      report: plan.report || '',
      status: data.status.STATUS,
      time_start: data.status.TIME_START,
      time_finish: data.status.TIME_FINISH,
      lat_open: data.status.LAT_OPEN,
      lon_open: data.status.LON_OPEN,
      lat_close: data.status.LAT_CLOSE,
      lon_close: data.status.LON_CLOSE,
    });
  } catch (err) {
    console.error('[BP Absen Punch Error]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message || 'Gagal mengirim absen ke BP NET.' });
  }
});

function upsertBpLemburHistory(userId, splList) {
  if (!Array.isArray(splList) || splList.length === 0) return 0;

  const findExisting = db.prepare(`
    SELECT id FROM lembur_requests
    WHERE user_id = ? AND source = 'BP_ESS' AND ess_lembur_id = ?
    LIMIT 1
  `);
  const insertReq = db.prepare(`
    INSERT INTO lembur_requests (
      user_id, periode, title, status, raw_status, source,
      ess_lembur_id, no_registrasi, total_jam, total_faktor, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'BP_ESS', ?, ?, ?, ?, CURRENT_TIMESTAMP)
  `);
  const updateReq = db.prepare(`
    UPDATE lembur_requests
    SET periode = ?, title = ?, status = ?, raw_status = ?, no_registrasi = ?, bp_owner_verified = 1,
        total_jam = ?, total_faktor = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);

  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const spl of splList) {
      const existing = findExisting.get(userId, spl.ess_lembur_id);
      const title = `${spl.no_registrasi} (${spl.items?.length || 0} hari)`;
      let lemburId = existing?.id;
      if (lemburId) {
        updateReq.run(
          spl.periode || '',
          title,
          spl.status || 'PENDING',
          spl.raw_status || '',
          spl.no_registrasi || '',
          Number(spl.total_jam || 0),
          Number(spl.total_faktor || 0),
          lemburId
        );
      } else {
        const info = insertReq.run(
          userId,
          spl.periode || '',
          title,
          spl.status || 'PENDING',
          spl.raw_status || '',
          spl.ess_lembur_id,
          spl.no_registrasi || '',
          Number(spl.total_jam || 0),
          Number(spl.total_faktor || 0)
        );
        lemburId = Number(info.lastInsertRowid);
      }

      const normalizedItems = (spl.items || []).map((it) => {
        const [sh = '00', sm = '00'] = String(it.start_time || '00:00').split(':');
        const [eh = '00', em = '00'] = String(it.end_time || '00:00').split(':');
        const mins = Math.max(0, (Number(eh) * 60 + Number(em)) - (Number(sh) * 60 + Number(sm)));
        return {
          work_date: it.work_date,
          day_name: it.day_name || '',
          keterangan: it.keterangan || 'Hari Kerja',
          start_time: it.start_time,
          end_time: it.end_time,
          duration_minutes: mins,
          wo_number: '',
          keperluan: it.keperluan || 'Lembur BP NET',
          source_clock_in: '',
          source_clock_out: '',
        };
      });
      replaceLemburItems(lemburId, userId, normalizedItems);
    }
    db.exec('COMMIT;');
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch {}
    throw err;
  }
  return splList.length;
}

app.post('/api/bp/lembur-history/sync', async (req, res) => {
  try {
    const userId = req.authUserId;
    const { month, periode } = req.body || {};
    let targetPeriode = String(periode || '').trim();
    if (!targetPeriode && month) {
      const bounds = getMonthRangeFromParam(month);
      if (bounds) targetPeriode = formatPeriodeFromIso(bounds.from);
    }

    const { bpLogin, bpPassword, bpCookies, accountId } = resolveUserBpCredentials(userId);
    const data = await fetchLemburHistoryFast({
      cookies: bpCookies,
      username: bpLogin,
      password: bpPassword,
      periode: targetPeriode,
      selfOnly: true,
      accountId,
    });
    persistRefreshedBpCookies(userId, data.refreshedCookies);
    const syncedCount = upsertBpLemburHistory(userId, data.splList);

    res.json({
      success: true,
      periode: targetPeriode,
      synced_count: syncedCount,
      spl_list: data.splList,
    });
  } catch (err) {
    console.error('[BP Lembur History Sync Error]', err.message);
    res.status(err.statusCode || 500).json({ error: err.message || 'Gagal menarik riwayat SPL dari BP NET.' });
  }
});

// ==================== LEMBUR (SURAT PERSETUJUAN LEMBUR) API ====================
function getHolidayMap(userId) {
  const rows = db.prepare('SELECT holiday_date, name FROM lembur_holidays WHERE user_id IN (0, ?) ORDER BY user_id ASC, holiday_date ASC').all(userId || 0);
  return new Map(rows.map((r) => [r.holiday_date, r.name]));
}

function normalizeAndValidateLemburItems(rawItems, holidayMap) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    const err = new Error('Minimal harus ada 1 baris tanggal lembur.');
    err.statusCode = 400;
    throw err;
  }

  const normalized = [];
  let totalHours = 0;
  let totalFaktor = 0;
  const seenDates = new Set();

  for (let i = 0; i < rawItems.length; i++) {
    const r = rawItems[i] || {};
    const workDate = String(r.work_date || '').trim();
    const startTime = String(r.start_time || '').trim();
    const endTime = String(r.end_time || '').trim();
    const woNumber = String(r.wo_number || '').trim();
    const keperluan = String(r.keperluan || '').trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) {
      const err = new Error(`Baris ${i + 1}: Format tanggal tidak valid.`);
      err.statusCode = 400;
      throw err;
    }
    if (seenDates.has(workDate)) {
      const err = new Error(`Tanggal ${formatDateDMY(workDate)} duplikat dalam satu form lembur.`);
      err.statusCode = 400;
      throw err;
    }
    seenDates.add(workDate);

    if (startTime === '00:00' || endTime === '00:00') {
      const err = new Error(`Tanggal ${formatDateDMY(workDate)}: Jam 00:00 tidak diizinkan pada form lembur BP NET.`);
      err.statusCode = 400;
      throw err;
    }

    const metrics = computeOvertimeMetrics({ workDate, startTime, endTime, holidayMap });
    const netMinutes = Math.max(0, metrics.duration_minutes - metrics.istirahat_minutes);
    if (netMinutes < 60) {
      const err = new Error(`Tanggal ${formatDateDMY(workDate)}: Durasi bersih lembur minimal 1 jam (saat ini ${netMinutes} menit).`);
      err.statusCode = 400;
      throw err;
    }

    if (keperluan.split(/\s+/).filter(Boolean).length < 2) {
      const err = new Error(`Tanggal ${formatDateDMY(workDate)}: Keperluan lembur minimal 2 kata.`);
      err.statusCode = 400;
      throw err;
    }

    totalHours += metrics.net_lembur_hours;
    totalFaktor += metrics.estimated_faktor;
    normalized.push({
      work_date: workDate,
      day_name: metrics.dayName,
      keterangan: metrics.keterangan,
      start_time: startTime,
      end_time: endTime,
      duration_minutes: metrics.duration_minutes,
      wo_number: woNumber,
      keperluan,
      source_clock_in: String(r.source_clock_in || '').trim(),
      source_clock_out: String(r.source_clock_out || '').trim(),
    });
  }

  normalized.sort((a, b) => a.work_date.localeCompare(b.work_date));
  return {
    items: normalized,
    totalJam: Number(totalHours.toFixed(2)),
    totalFaktor: Number(totalFaktor.toFixed(2)),
    periode: formatPeriodeFromIso(normalized[0].work_date),
  };
}

function getLemburWithItems(userId, lemburId = null) {
  const reqs = lemburId
    ? db.prepare('SELECT * FROM visible_lembur_requests WHERE id = ? AND user_id = ?').all(lemburId, userId)
    : db.prepare('SELECT * FROM visible_lembur_requests WHERE user_id = ? ORDER BY created_at DESC, id DESC').all(userId);
  if (reqs.length === 0) return [];

  const ids = reqs.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const allItems = db.prepare(
    `SELECT * FROM lembur_items WHERE lembur_id IN (${placeholders}) AND user_id = ? ORDER BY work_date ASC, id ASC`
  ).all(...ids, userId);
  const byLemburId = new Map();
  for (const item of allItems) {
    if (!byLemburId.has(item.lembur_id)) byLemburId.set(item.lembur_id, []);
    byLemburId.get(item.lembur_id).push(item);
  }
  return reqs.map((reqRow) => ({
    ...reqRow,
    items: byLemburId.get(reqRow.id) || [],
  }));
}

function buildDefaultLemburTitle(items, periode) {
  return items.length === 1
    ? `Lembur ${formatDateDMY(items[0].work_date)}`
    : `Lembur ${items.length} Hari (${periode})`;
}

function recalculateDraftRequest(userId, lemburId, holidayMap) {
  const reqRow = db.prepare('SELECT id, status, title FROM visible_lembur_requests WHERE id = ? AND user_id = ?').get(lemburId, userId);
  if (!reqRow || reqRow.status !== 'DRAFT') return null;

  const remaining = db.prepare('SELECT * FROM lembur_items WHERE lembur_id = ? ORDER BY work_date ASC, id ASC').all(lemburId);
  if (remaining.length === 0) {
    db.prepare('DELETE FROM lembur_requests WHERE id = ? AND user_id = ?').run(lemburId, userId);
    return null;
  }

  let totalHours = 0;
  let totalFaktor = 0;
  for (const it of remaining) {
    const metrics = computeOvertimeMetrics({
      workDate: it.work_date,
      startTime: it.start_time,
      endTime: it.end_time,
      holidayMap,
    });
    totalHours += metrics.net_lembur_hours;
    totalFaktor += metrics.estimated_faktor;
  }
  const periode = formatPeriodeFromIso(remaining[0].work_date);
  const autoTitle = buildDefaultLemburTitle(remaining, periode);
  const nextTitle = /^Lembur\s/.test(String(reqRow.title || '')) ? autoTitle : reqRow.title;

  db.prepare(`
    UPDATE lembur_requests
    SET periode = ?, title = ?, total_jam = ?, total_faktor = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND user_id = ?
  `).run(periode, nextTitle, Number(totalHours.toFixed(2)), Number(totalFaktor.toFixed(2)), lemburId, userId);

  return getLemburWithItems(userId, lemburId)[0] || null;
}

function consolidateOverlappingDraftItems(userId, targetLemburId, items, holidayMap) {
  if (!Array.isArray(items) || items.length === 0) return;
  const dates = items.map((it) => it.work_date);
  const placeholders = dates.map(() => '?').join(', ');
  const affectedRows = db.prepare(`
    SELECT DISTINCT li.lembur_id
    FROM lembur_items li
    JOIN visible_lembur_requests lr ON lr.id = li.lembur_id
    WHERE li.user_id = ?
      AND lr.status = 'DRAFT'
      AND li.lembur_id != ?
      AND li.work_date IN (${placeholders})
      AND lr.id NOT IN (SELECT lembur_id FROM lembur_jobs WHERE user_id = ? AND status IN ('pending', 'running'))
  `).all(userId, targetLemburId, ...dates, userId);

  if (affectedRows.length === 0) return;

  db.prepare(`
    DELETE FROM lembur_items
    WHERE user_id = ?
      AND lembur_id != ?
      AND lembur_id IN (
        SELECT id FROM visible_lembur_requests
        WHERE user_id = ? AND status = 'DRAFT'
          AND id NOT IN (SELECT lembur_id FROM lembur_jobs WHERE user_id = ? AND status IN ('pending', 'running'))
      )
      AND work_date IN (${placeholders})
  `).run(userId, targetLemburId, userId, userId, ...dates);

  for (const row of affectedRows) {
    recalculateDraftRequest(userId, row.lembur_id, holidayMap);
  }
}

function assertNoDuplicateLemburDates(userId, items, excludeLemburId = null) {
  const existingRows = db.prepare(`
    SELECT li.work_date, lr.id AS lembur_id, lr.status, lr.no_registrasi
    FROM lembur_items li
    JOIN visible_lembur_requests lr ON lr.id = li.lembur_id
    WHERE li.user_id = ?
      AND lr.status NOT IN ('DECLINED', 'DRAFT')
      ${excludeLemburId ? 'AND lr.id != ?' : ''}
  `).all(...(excludeLemburId ? [userId, excludeLemburId] : [userId]));

  const existingMap = new Map(existingRows.map((r) => [r.work_date, r]));
  for (const it of items) {
    const dup = existingMap.get(it.work_date);
    if (dup) {
      const ref = dup.no_registrasi || `Draft #${dup.lembur_id}`;
      const err = new Error(`Tanggal ${formatDateDMY(it.work_date)} sudah ada di riwayat lembur (${ref} — ${dup.status}) sehingga tidak bisa diajukan dobel.`);
      err.statusCode = 409;
      throw err;
    }
  }
}

function validateLemburItemsAgainstAttendance(userId, items, holidayMap) {
  const attStmt = db.prepare('SELECT * FROM visible_bp_attendance WHERE user_id = ? AND work_date = ? ORDER BY id DESC');
  for (const it of items) {
    const attRows = attStmt.all(userId, it.work_date);
    if (attRows.length === 0) {
      const err = new Error(`Tanggal ${formatDateDMY(it.work_date)}: Data absen tidak ditemukan. Tarik absen terlebih dahulu dan pastikan absensi memenuhi syarat lembur.`);
      err.statusCode = 400;
      throw err;
    }

    const evaluations = attRows.map((row) => evaluateAttendanceOvertime(row, holidayMap));
    const eligibleEval = evaluations.find((ev) => ev.eligible);
    if (!eligibleEval) {
      const reason = evaluations[0]?.reason || 'absensi tidak memenuhi syarat lembur';
      const err = new Error(`Tanggal ${formatDateDMY(it.work_date)}: Absen tidak memenuhi syarat lembur (${reason}).`);
      err.statusCode = 400;
      throw err;
    }

    const allowedStartTime = eligibleEval.min_start_time || eligibleEval.start_time;
    const allowedStartMin = timeToMinutes(allowedStartTime);
    const allowedEndMin = timeToMinutes(eligibleEval.end_time);
    const itemStartMin = timeToMinutes(it.start_time);
    const itemEndMin = timeToMinutes(it.end_time);

    if (
      itemStartMin === null
      || itemEndMin === null
      || allowedStartMin === null
      || allowedEndMin === null
      || itemStartMin < allowedStartMin
      || itemEndMin > allowedEndMin
    ) {
      const err = new Error(
        `Tanggal ${formatDateDMY(it.work_date)}: Jam lembur (${it.start_time}–${it.end_time}) tidak sesuai dengan data absen (${allowedStartTime}–${eligibleEval.end_time}).`
      );
      err.statusCode = 400;
      throw err;
    }

    it.source_clock_in = eligibleEval.clock_in || it.source_clock_in;
    it.source_clock_out = eligibleEval.clock_out || it.source_clock_out;
  }
}

function getMonthRangeFromParam(monthParam) {
  const m = String(monthParam || '').trim().match(/^(\d{4})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    from: `${m[1]}-${m[2]}-01`,
    to: `${m[1]}-${m[2]}-${String(lastDay).padStart(2, '0')}`,
  };
}

app.get('/api/lembur', (req, res) => {
  const userId = req.authUserId;
  const monthRange = getMonthRangeFromParam(req.query.month);
  const from = req.query.from || monthRange?.from || '';
  const to = req.query.to || monthRange?.to || '';
  const holidayRows = db.prepare('SELECT holiday_date, name, is_national, user_id FROM lembur_holidays WHERE user_id IN (0, ?) ORDER BY holiday_date ASC, user_id ASC').all(userId);
  const holidayMap = new Map(holidayRows.map((r) => [r.holiday_date, r.name]));

  const requests = getLemburWithItems(userId);
  const existingByDate = new Map();
  for (const r of requests) {
    if (r.status === 'DECLINED') continue;
    for (const it of r.items || []) {
      if (!existingByDate.has(it.work_date)) {
        existingByDate.set(it.work_date, {
          lembur_id: r.id,
          status: r.status,
          raw_status: r.raw_status,
          no_registrasi: r.no_registrasi,
          wo_number: it.wo_number || '',
          keperluan: it.keperluan || '',
          start_time: it.start_time,
          end_time: it.end_time,
        });
      }
    }
  }

  let attQ = 'SELECT * FROM visible_bp_attendance WHERE user_id = ?';
  const attParams = [userId];
  if (from) { attQ += ' AND work_date >= ?'; attParams.push(String(from)); }
  if (to) { attQ += ' AND work_date <= ?'; attParams.push(String(to)); }
  attQ += ' ORDER BY work_date ASC, id ASC';

  const attRows = db.prepare(attQ).all(...attParams);
  const candidates = attRows.map((row) => {
    const evalRes = evaluateAttendanceOvertime(row, holidayMap);
    const hist = existingByDate.get(row.work_date) || null;
    return {
      ...evalRes,
      employee_name: row.employee_name,
      department: row.department,
      already_requested: Boolean(hist),
      existing_request: hist,
    };
  });

  const profile = db.prepare('SELECT id, username, fullname, nrp, dept FROM users WHERE id = ?').get(userId) || null;
  res.json({
    success: true,
    items: requests,
    candidates,
    holidays: holidayRows,
    profile,
  });
});

function replaceLemburItems(lemburId, userId, items) {
  db.prepare('DELETE FROM lembur_items WHERE lembur_id = ?').run(lemburId);
  const insItem = db.prepare(`
    INSERT INTO lembur_items (
      lembur_id, user_id, work_date, day_name, keterangan,
      start_time, end_time, duration_minutes, wo_number, keperluan,
      source_clock_in, source_clock_out
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const it of items) {
    insItem.run(
      lemburId, userId, it.work_date, it.day_name, it.keterangan,
      it.start_time, it.end_time, it.duration_minutes, it.wo_number, it.keperluan,
      it.source_clock_in, it.source_clock_out
    );
  }
}

app.post('/api/lembur', (req, res) => {
  try {
    const userId = req.authUserId;
    const { title, items } = req.body || {};
    const holidayMap = getHolidayMap(userId);
    const parsed = normalizeAndValidateLemburItems(items, holidayMap);
    assertNoDuplicateLemburDates(userId, parsed.items, null);
    validateLemburItemsAgainstAttendance(userId, parsed.items, holidayMap);
    const defaultTitle = buildDefaultLemburTitle(parsed.items, parsed.periode);

    db.exec('BEGIN IMMEDIATE;');
    let createdId = null;
    try {
      const info = db.prepare(`
        INSERT INTO lembur_requests (user_id, periode, title, status, raw_status, source, total_jam, total_faktor)
        VALUES (?, ?, ?, 'DRAFT', 'Draft Lokal', 'LOCAL', ?, ?)
      `).run(userId, parsed.periode, String(title || '').trim() || defaultTitle, parsed.totalJam, parsed.totalFaktor);
      createdId = Number(info.lastInsertRowid);
      replaceLemburItems(createdId, userId, parsed.items);
      consolidateOverlappingDraftItems(userId, createdId, parsed.items, holidayMap);
      db.exec('COMMIT;');
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      throw err;
    }

    const created = getLemburWithItems(userId, createdId)[0];
    res.json({ success: true, item: created });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'Gagal menyimpan pengajuan lembur.' });
  }
});

app.put('/api/lembur/:id', (req, res) => {
  try {
    const userId = req.authUserId;
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM visible_lembur_requests WHERE id = ? AND user_id = ?').get(id, userId);
    if (!existing) return res.status(404).json({ error: 'Pengajuan lembur tidak ditemukan.' });
    if (existing.status !== 'DRAFT') {
      return res.status(400).json({ error: 'Hanya pengajuan lembur berstatus DRAFT yang dapat diubah.' });
    }
    const activeJob = db.prepare("SELECT id FROM lembur_jobs WHERE lembur_id = ? AND user_id = ? AND status IN ('pending', 'running') LIMIT 1").get(id, userId);
    if (activeJob) {
      return res.status(409).json({ error: 'Pengajuan lembur sedang diproses antrean BP NET.' });
    }

    const { title, items } = req.body || {};
    const holidayMap = getHolidayMap(userId);
    const parsed = normalizeAndValidateLemburItems(items, holidayMap);
    assertNoDuplicateLemburDates(userId, parsed.items, id);
    validateLemburItemsAgainstAttendance(userId, parsed.items, holidayMap);
    const defaultTitle = buildDefaultLemburTitle(parsed.items, parsed.periode);

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare(`
        UPDATE lembur_requests
        SET periode = ?, title = ?, total_jam = ?, total_faktor = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND user_id = ?
      `).run(parsed.periode, String(title || '').trim() || defaultTitle, parsed.totalJam, parsed.totalFaktor, id, userId);

      replaceLemburItems(id, userId, parsed.items);
      consolidateOverlappingDraftItems(userId, id, parsed.items, holidayMap);
      db.exec('COMMIT;');
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      throw err;
    }

    const updated = getLemburWithItems(userId, id)[0];
    res.json({ success: true, item: updated });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'Gagal memperbarui pengajuan lembur.' });
  }
});

app.delete('/api/lembur/:id/items/:workDate', (req, res) => {
  const userId = req.authUserId;
  const id = Number(req.params.id);
  const workDate = String(req.params.workDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) {
    return res.status(400).json({ error: 'Format tanggal tidak valid.' });
  }
  const existing = db.prepare('SELECT id, status FROM visible_lembur_requests WHERE id = ? AND user_id = ?').get(id, userId);
  if (!existing) return res.status(404).json({ error: 'Pengajuan lembur tidak ditemukan.' });
  if (existing.status !== 'DRAFT') {
    return res.status(400).json({ error: 'Hanya item berstatus DRAFT yang dapat dibatalkan.' });
  }
  const activeJobItem = db.prepare("SELECT id FROM lembur_jobs WHERE lembur_id = ? AND user_id = ? AND status IN ('pending', 'running') LIMIT 1").get(id, userId);
  if (activeJobItem) {
    return res.status(409).json({ error: 'Pengajuan lembur sedang diproses antrean BP NET.' });
  }

  const holidayMap = getHolidayMap(userId);
  let updated = null;
  db.exec('BEGIN IMMEDIATE;');
  try {
    const info = db.prepare('DELETE FROM lembur_items WHERE lembur_id = ? AND user_id = ? AND work_date = ?').run(id, userId, workDate);
    if (info.changes === 0) {
      db.exec('ROLLBACK;');
      return res.status(404).json({ error: 'Tanggal tersebut tidak ditemukan pada draft.' });
    }
    updated = recalculateDraftRequest(userId, id, holidayMap);
    db.exec('COMMIT;');
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch {}
    return res.status(500).json({ error: err.message || 'Gagal membatalkan item draft.' });
  }

  res.json({ success: true, deletedRequest: !updated, item: updated });
});

app.delete('/api/lembur/:id', (req, res) => {
  const userId = req.authUserId;
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT id, status FROM visible_lembur_requests WHERE id = ? AND user_id = ?').get(id, userId);
  if (!existing) return res.status(404).json({ error: 'Pengajuan lembur tidak ditemukan.' });
  if (existing.status !== 'DRAFT') {
    return res.status(400).json({ error: 'Pengajuan yang sudah dikirim tidak dapat dihapus dari lokal.' });
  }
  const activeJobDel = db.prepare("SELECT id FROM lembur_jobs WHERE lembur_id = ? AND user_id = ? AND status IN ('pending', 'running') LIMIT 1").get(id, userId);
  if (activeJobDel) {
    return res.status(409).json({ error: 'Pengajuan lembur sedang diproses antrean BP NET.' });
  }
  db.prepare('DELETE FROM lembur_requests WHERE id = ? AND user_id = ?').run(id, userId);
  res.json({ success: true });
});

app.post('/api/lembur/:id/submit-bitrix', jobSubmitLimiter, (req, res) => {
  const userId = req.authUserId;
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM visible_lembur_requests WHERE id = ? AND user_id = ?').get(id, userId);
  if (!existing) return res.status(404).json({ error: 'Pengajuan lembur tidak ditemukan.' });
  if (existing.status !== 'DRAFT') {
    return res.status(400).json({ error: 'Pengajuan lembur yang sudah disubmit atau disetujui tidak dapat diajukan lagi.' });
  }

  try {
    const items = db.prepare('SELECT * FROM lembur_items WHERE lembur_id = ? ORDER BY work_date ASC, id ASC').all(id);
    if (items.length === 0) {
      return res.status(400).json({ error: 'Baris detail lembur kosong.' });
    }
    const holidayMap = getHolidayMap(userId);
    assertNoDuplicateLemburDates(userId, items, id);
    validateLemburItemsAgainstAttendance(userId, items, holidayMap);

    const autoSubmit = Boolean(req.body?.autoSubmit);
    const jobInfo = enqueueLemburJob(id, userId, autoSubmit, Boolean(req.body?.force_retry));
    res.json({ success: true, ...jobInfo });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      error: err.message || 'Gagal memulai proses Playwright lembur.',
      code: err.code || undefined,
      job_id: err.jobId || undefined,
    });
  }
});

app.get('/api/lembur-jobs/:jobId', (req, res) => {
  const userId = req.authUserId;
  const job = getLemburJobStatus(Number(req.params.jobId), userId);
  if (!job) return res.status(404).json({ error: 'Job lembur tidak ditemukan.' });
  res.json(job);
});

app.post('/api/lembur/holidays', (req, res) => {
  const userId = req.authUserId;
  const { holiday_date, name } = req.body || {};
  const cleanDate = String(holiday_date || '').trim();
  const cleanName = String(name || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate) || !cleanName) {
    return res.status(400).json({ error: 'Tanggal (YYYY-MM-DD) dan nama hari libur wajib diisi.' });
  }
  const nationalExists = db.prepare('SELECT 1 FROM lembur_holidays WHERE holiday_date = ? AND user_id = 0 LIMIT 1').get(cleanDate);
  if (nationalExists) {
    return res.status(403).json({ error: 'Hari libur nasional bersama tidak dapat diubah oleh pengguna biasa.' });
  }
  db.prepare(`
    INSERT INTO lembur_holidays (user_id, holiday_date, name, is_national)
    VALUES (?, ?, ?, 0)
    ON CONFLICT(holiday_date, user_id) DO UPDATE SET name = excluded.name
  `).run(userId, cleanDate, cleanName);
  res.json({ success: true });
});

app.delete('/api/lembur/holidays/:date', (req, res) => {
  const userId = req.authUserId;
  const cleanDate = String(req.params.date || '').trim();
  const info = db.prepare('DELETE FROM lembur_holidays WHERE holiday_date = ? AND user_id = ?').run(cleanDate, userId);
  if (info.changes === 0) {
    const nationalExists = db.prepare('SELECT 1 FROM lembur_holidays WHERE holiday_date = ? AND user_id = 0 LIMIT 1').get(cleanDate);
    if (nationalExists) {
      return res.status(403).json({ error: 'Hari libur nasional bersama tidak dapat dihapus oleh pengguna biasa.' });
    }
    return res.status(404).json({ error: 'Hari libur pribadi tidak ditemukan.' });
  }
  res.json({ success: true });
});

// ==================== EXPENSES API ====================
app.get('/api/expenses', (req, res) => {
  const userId = req.authUserId;
  const { st_id, date, unassigned } = req.query;
  const rawLimit = req.query.limit !== undefined ? parseInt(String(req.query.limit), 10) : null;
  const rawOffset = req.query.offset !== undefined ? parseInt(String(req.query.offset), 10) : 0;
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 1000) : null;
  const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
  let q = 'SELECT * FROM visible_expenses WHERE user_id = ?';
  const params = [userId];
  if (unassigned === 'true' || unassigned === '1') {
    q += ' AND st_id IS NULL';
  } else if (st_id) {
    q += ' AND st_id = ?';
    params.push(st_id);
  }
  if (date) { q += ' AND date = ?'; params.push(date); }
  q += ' ORDER BY date DESC, id DESC';
  if (limit !== null) {
    q += ' LIMIT ? OFFSET ?';
    params.push(limit, offset);
  }
  const items = db.prepare(q).all(...params);
  res.json(items);
});

function validateUploadedFileMagic(file) {
  if (!file || !file.path) return false;
  try {
    const fd = fs.openSync(file.path, 'r');
    const buf = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, buf, 0, 12, 0);
    fs.closeSync(fd);
    if (bytesRead < 4) return false;
    if (file.mimetype === 'image/jpeg') {
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    }
    if (file.mimetype === 'image/png') {
      return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    }
    if (file.mimetype === 'image/webp') {
      return bytesRead >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
    }
    if (file.mimetype === 'application/pdf') {
      return buf.toString('ascii', 0, 4) === '%PDF';
    }
    return false;
  } catch {
    return false;
  }
}

function isUpdCategory(cat) {
  const norm = String(cat || '').trim().toLowerCase();
  return norm === 'upah perjalanan dinas' || norm === 'upd';
}

const UPD_CATEGORY_SQL = "LOWER(TRIM(category)) IN ('upah perjalanan dinas', 'upd')";

/**
 * Aturan UPD per tanggal:
 * - ST ber-WO (wo_required != 0): maksimal 1 UPD per hari.
 * - ST tanpa WO, atau tanggal tanpa ST sama sekali: boleh lebih dari 1 UPD (dengan reminder).
 * Nota Non-ST mengikuti ST yang mencakup tanggalnya agar tidak jadi celah.
 */
function resolveUpdRule(userId, date, options = {}) {
  const excludeId = Number(options.excludeId) || 0;
  const requestedStId = options.stId ? Number(options.stId) : null;
  const stColumns = 'id, st_number, wo_required, status, start_date, end_date';

  const existing = db.prepare(`
    SELECT id, st_id, amount FROM visible_expenses
    WHERE user_id = ? AND date = ? AND id != ? AND ${UPD_CATEGORY_SQL}
  `).all(userId, date, excludeId);

  let scopeSt = null;
  if (requestedStId) {
    scopeSt = db.prepare(`SELECT ${stColumns} FROM visible_surat_tugas WHERE id = ? AND user_id = ?`).get(requestedStId, userId) || null;
  }
  if (!scopeSt) {
    scopeSt = db.prepare(`
      SELECT ${stColumns} FROM visible_surat_tugas
      WHERE user_id = ? AND start_date <= ? AND end_date >= ?
        AND LOWER(COALESCE(status, '')) NOT LIKE '%cancel%'
        AND LOWER(COALESCE(status, '')) NOT LIKE '%reject%'
      ORDER BY (COALESCE(wo_required, 1) = 1) DESC, start_date DESC
      LIMIT 1
    `).get(userId, date, date) || null;
  }

  const woRequired = scopeSt ? Number(scopeSt.wo_required ?? 1) !== 0 : false;
  const existingCount = existing.length;
  const existingTotal = existing.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);

  return {
    date,
    st_id: scopeSt ? scopeSt.id : null,
    st_number: scopeSt ? scopeSt.st_number : '',
    wo_required: woRequired,
    existing_count: existingCount,
    existing_total: existingTotal,
    allowed: !woRequired || existingCount === 0,
    reminder: !woRequired && existingCount > 0,
  };
}

function buildUpdBlockedPayload(rule) {
  const stLabel = rule.st_number ? `ST ${rule.st_number}` : 'ST ini';
  return {
    error: `UPD tanggal ${formatDateDMY(rule.date)} sudah ada (${rule.existing_count} baris). ${stLabel} memakai WO, jadi maksimal 1 UPD per hari.`,
    code: 'UPD_DUPLICATE',
    ...rule,
  };
}

function getJakartaTodayIso() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
}

function renameReceiptFile(file, { userId, date, category, amount }) {
  if (!file) return '';
  const dStr = (date || '').trim();
  const datePart = /^\d{4}-\d{2}-\d{2}/.test(dStr)
    ? `${dStr.slice(8, 10)}-${dStr.slice(5, 7)}-${dStr.slice(0, 4)}`
    : 'tanpa-tanggal';
  const catPart = String(category || 'Pengeluaran').trim().replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'Pengeluaran';
  const amtPart = String(Math.round(Number(amount) || 0));
  const randHex = crypto.randomBytes(6).toString('hex');
  const ext = MIME_TO_EXT[file.mimetype] || '.jpg';
  const safeUid = Number(userId) || 0;
  const newName = `u${safeUid}_${catPart}_${datePart}_${amtPart}_${randHex}${ext}`;
  const newPath = path.join(UPLOAD_DIR, newName);
  try {
    fs.renameSync(file.path, newPath);
    return `/uploads/${newName}`;
  } catch (_) {
    return `/uploads/${file.filename}`;
  }
}

// ==================== Anti nota ganda (sidik jari file) ====================
const RECEIPT_HASH_RE = /^[a-f0-9]{64}$/;

function normalizeReceiptHash(value) {
  const clean = String(value || '').trim().toLowerCase();
  return RECEIPT_HASH_RE.test(clean) ? clean : '';
}

function sha256OfFile(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return '';
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch (_) {
    return '';
  }
}

function isDuplicateAckRequested(body) {
  const raw = body ? body.allow_duplicate : undefined;
  return raw === true || raw === 1 || raw === '1' || raw === 'true';
}

function formatRupiahServer(value) {
  return `Rp ${Math.round(Number(value) || 0).toLocaleString('id-ID')}`;
}

// `hash` = sidik jari isi nota (lintas akun). `date/category/amount` = jaring
// kedua untuk nota yang difoto ulang (hash berbeda) atau hasil import BP.
function findDuplicateReceipt({ hash, userId, date, category, amount, excludeId }) {
  const cleanHash = normalizeReceiptHash(hash);
  const exclude = Number(excludeId) > 0 ? Number(excludeId) : 0;
  const baseSelect = `
    SELECT e.id, e.user_id, e.date, e.category, e.amount, e.created_at, e.st_id,
           COALESCE(u.fullname, '') AS owner_name,
           COALESCE(s.st_number, '') AS st_number
    FROM expenses e
    LEFT JOIN users u ON u.id = e.user_id
    LEFT JOIN surat_tugas s ON s.id = e.st_id AND s.user_id = e.user_id
  `;
  let row = null;
  let matchType = '';

  if (cleanHash) {
    row = db.prepare(`${baseSelect}
      WHERE e.receipt_hash = ? AND (? = 0 OR e.id <> ?)
      ORDER BY e.id ASC LIMIT 1
    `).get(cleanHash, exclude, exclude);
    if (row) matchType = 'file';
  }

  const cleanDate = String(date || '').trim();
  const cleanCategory = String(category || '').trim();
  const cleanAmount = Math.round(Number(amount) || 0);
  if (!row && isValidIsoDate(cleanDate) && cleanCategory && cleanAmount > 0) {
    row = db.prepare(`${baseSelect}
      WHERE e.user_id = ? AND e.date = ?
        AND LOWER(TRIM(e.category)) = LOWER(TRIM(?)) AND e.amount = ?
        AND (? = 0 OR e.id <> ?)
      ORDER BY e.id ASC LIMIT 1
    `).get(userId, cleanDate, cleanCategory, cleanAmount, exclude, exclude);
    if (row) matchType = 'similar';
  }

  if (!row) return null;
  return {
    match_type: matchType,
    expense_id: Number(row.id),
    date: row.date || '',
    category: row.category || '',
    amount: Number(row.amount) || 0,
    st_number: row.st_number || '',
    created_at: row.created_at || '',
    owner_id: Number(row.user_id) || 0,
    owner_name: row.owner_name || '',
    is_own: Number(row.user_id) === Number(userId),
  };
}

function buildDuplicateReceiptPayload(dup) {
  const owner = dup.is_own ? 'akun kamu' : `akun ${dup.owner_name || 'lain'}`;
  const label = dup.match_type === 'file'
    ? 'Nota ini sudah pernah diinput'
    : 'Nota dengan tanggal, kategori, dan nominal yang sama sudah ada';
  return {
    error: `${label} (${formatDateDMY(dup.date)} · ${dup.category} · ${formatRupiahServer(dup.amount)} · ${owner}).`,
    code: 'DUPLICATE_RECEIPT',
    detail: dup,
  };
}

// Hasil pembacaan nota dianggap "perlu dicek" bila nominal atau tanggalnya
// tidak wajar. Ini bukan aturan bisnis (nota lama tetap boleh disimpan):
// tujuannya hanya memicu model cadangan, lalu memberi tanda cek manual bila
// dua model sama-sama meragukan.
function receiptSanityIssues(scan) {
  const issues = [];
  const total = Number(scan?.total) || 0;
  if (scan?.hasAmount !== false && (total < 1000 || total > 50000000)) issues.push('nominal');
  const iso = typeof scan?.receiptDate === 'string' ? scan.receiptDate : '';
  if (!iso) {
    issues.push('tanggal');
  } else {
    const year = Number(iso.slice(0, 4));
    const nowYear = Number(getJakartaTodayIso().slice(0, 4));
    // Tahun lampau pada nota hampir selalu salah baca digit; tahun depan masih
    // wajar (tiket dipesan lebih awal), lebih dari itu tidak.
    if (!Number.isInteger(year) || year < nowYear || year > nowYear + 1) issues.push('tahun');
  }
  return issues;
}

// Provider pembacaan nota (server-side proxy). Sejak 2026-12-14 memakai
// Oni (oni.lio.id, gateway OpenAI-compatible) setelah saldo DeepSeek resmi
// habis (upstream 402 → semua scan gagal) dan Aethera hanya dipakai sebentar.
// Bisa dikembalikan ke provider lain lewat env DEEPSEEK_BASE_URL + model + kunci.
const AI_KEY_PATHS = [path.join(ROOT_DIR, '.ai-key'), path.join(ROOT_DIR, '.deepseek-key')];
const EXTERNAL_AI_ENABLED = process.env.ALLOW_EXTERNAL_AI === '1';
const DEEPSEEK_BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://oni.lio.id/v1').replace(/\/+$/, '');
const DEEPSEEK_VISION_MODEL = process.env.DEEPSEEK_VISION_MODEL || 'deepseek/deepseek-v4.1-flash';
const DEEPSEEK_CHAT_MODEL = process.env.DEEPSEEK_CHAT_MODEL || 'deepseek/deepseek-v4.1-flash';
// Model cadangan: dipanggil sekali bila hasil model utama tidak masuk akal
// (nominal di luar batas wajar, tanggal kosong, atau tahun tanggal meleset).
// Kosongkan env-nya untuk mematikan fallback.
const RECEIPT_FALLBACK_MODEL = (process.env.DEEPSEEK_VISION_FALLBACK_MODEL ?? 'deepseek-v4-flash').trim();
const RECEIPT_PRIMARY_TIMEOUT_MS = Math.max(5000, Number(process.env.RECEIPT_PRIMARY_TIMEOUT_MS) || 12000);
const RECEIPT_FALLBACK_TIMEOUT_MS = Math.max(8000, Number(process.env.RECEIPT_FALLBACK_TIMEOUT_MS) || 20000);
const VALID_RECEIPT_CATEGORIES = ['Fuel', 'Hotel', 'Taxi', 'Ticket', 'Airport Tax', 'Upah Perjalanan Dinas'];
const RECEIPT_CATEGORY_RULES = [
  { category: 'Taxi', keywords: ['tiket parkir', 'karcis parkir', 'struk parkir', 'tiket tol', 'karcis tol', 'parkir hotel', 'parkir bandara', 'parkir stasiun', 'cuci mobil', 'car wash', 'doorsmeer', 'sewa mobil', 'rental mobil', 'rent car', 'sewa motor', 'top up tol', 'topup tol', 'isi tol', 'isi e-toll', 'isi etoll', 'isi flazz'] },
  { category: 'Upah Perjalanan Dinas', keywords: ['makan di hotel', 'sarapan hotel', 'grabfood', 'grab food', 'gofood', 'go food', 'shopeefood', 'shopee food', 'upah perjalanan dinas', 'uang perjalanan dinas', 'uang makan', 'uang harian', 'uang saku', 'upd', 'makan', 'sarapan', 'resto', 'restoran', 'warung', 'warteg', 'warkop', 'cafe', 'kafe', 'kopi', 'ngopi', 'snack'] },
  { category: 'Hotel', keywords: ['cuci baju', 'cuci pakaian', 'cuci setrika', 'sewa kamar', 'hotel', 'penginapan', 'inap', 'menginap', 'nginap', 'nginep', 'homestay', 'wisma', 'losmen', 'guest house', 'guesthouse', 'resort', 'reddoorz', 'oyo', 'laundry', 'londri', 'loundry'] },
  { category: 'Airport Tax', keywords: ['airport tax', 'airporttax', 'pajak bandara', 'wrapping koper', 'wrapping bagasi', 'excess baggage', 'kelebihan bagasi', 'wrapping', 'wrap', 'bagasi', 'porter', 'psc'] },
  { category: 'Ticket', keywords: ['tiket pesawat', 'tiket kapal', 'tiket kereta', 'tiket ferry', 'tiket feri', 'tiket damri', 'boarding pass', 'ticket', 'tiket', 'kapal', 'ferry', 'feri', 'asdp', 'pelni', 'ferizy', 'speedboat', 'pesawat', 'flight', 'garuda', 'citilink', 'lion', 'batik', 'airasia', 'kereta', 'kai', 'whoosh', 'railink', 'damri', 'boarding'] },
  { category: 'Taxi', keywords: ['taxi', 'taksi', 'bluebird', 'blue bird', 'grab', 'gocar', 'grabbike', 'gojek', 'goride', 'maxim', 'indrive', 'ojol', 'ojek', 'angkot', 'shuttle', 'tol', 'e-toll', 'etoll', 'jasa marga', 'flazz', 'brizzi', 'tapcash', 'parkir', 'parking', 'valet', 'rental', 'tambal ban'] },
  { category: 'Fuel', keywords: ['isi bensin', 'isi solar', 'isi bbm', 'fuel', 'bbm', 'bensin', 'solar', 'biosolar', 'bio solar', 'spbu', 'pertamina', 'pertamax', 'pertalite', 'dexlite', 'pertamina dex', 'dex', 'shell', 'vivo', 'revvo'] },
];

function resolveDeepseekApiKey() {
  if (process.env.DEEPSEEK_API_KEY && process.env.DEEPSEEK_API_KEY.trim()) {
    return process.env.DEEPSEEK_API_KEY.trim();
  }
  for (const keyPath of AI_KEY_PATHS) {
    try {
      if (fs.existsSync(keyPath)) {
        const key = fs.readFileSync(keyPath, 'utf8').trim();
        if (key) return key;
      }
    } catch (err) {
      console.warn(`[ReceiptScan] Gagal membaca ${path.basename(keyPath)}:`, err.message);
    }
  }
  return '';
}

function isExternalAiEnabled() {
  return EXTERNAL_AI_ENABLED && Boolean(resolveDeepseekApiKey());
}

function normalizeReceiptCategory(rawCategory, merchant = '') {
  const exact = VALID_RECEIPT_CATEGORIES.find(
    (c) => c.toLowerCase() === String(rawCategory || '').trim().toLowerCase()
  );
  if (exact) return exact;
  const hay = `${rawCategory || ''} ${merchant || ''}`.toLowerCase();
  for (const rule of RECEIPT_CATEGORY_RULES) {
    for (const kw of rule.keywords) {
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(hay)) {
        return rule.category;
      }
    }
  }
  return null;
}

// Keterangan singkat dari nota ("Tol", "Parkir", "Tambal Ban"). Bukan nama
// kategori: kategori BP hanya 6 pilihan, sementara Taxi menampung tol, parkir,
// taksi, travel, tambal ban. Jangan pernah mengarang: kosong lebih baik.
function normalizeReceiptLabel(raw, merchant = '', category = '') {
  let text = String(raw ?? '').replace(/[\r\n\t]+/g, ' ').trim();
  if (!text || /^(null|undefined|none|-)$/i.test(text)) return null;
  text = text.replace(/^["'`“”‘’\s]+|["'`“”‘’\s]+$/g, '').replace(/\s{2,}/g, ' ').trim();
  if (!text || !/[A-Za-z]/.test(text)) return null;
  // Nominal/tanggal bukan keterangan.
  if (/^rp?\s*[\d.,\s]+$/i.test(text) || /^\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}$/.test(text)) return null;
  const clipped = text.slice(0, 60).trim();
  // Nota BBM: user hanya ingin "BBM" di keterangan, tanpa jenis bahan bakar
  // (Pertalite/Pertamax/Dexlite/Solar/Biosolar). Berlaku untuk transaksi baru;
  // data lama sengaja tidak diubah. Bila nota memang bukan BBM, kategori lain
  // tidak tersentuh oleh aturan ini.
  if (String(category || '').toLowerCase() === 'fuel'
      && /^(bbm|fuel)$|\bbbm\b|bensin|biosolar|solar|pertalite|pertamax|dexlite|pertamina|shell|vivo|revvo/i.test(clipped)) {
    return 'BBM';
  }
  // Model kadang hanya mengulang kategori; simpan tetap boleh untuk kategori
  // yang memang sudah spesifik (Hotel/Ticket/Fuel/Airport Tax), tapi bukan untuk
  // Taxi/UPD yang cakupannya luas — di situ merchant lebih informatif.
  const broadCategories = ['taxi', 'upah perjalanan dinas'];
  if (broadCategories.includes(String(category || '').toLowerCase())
      && clipped.toLowerCase() === String(category || '').toLowerCase()) {
    const shortMerchant = String(merchant || '').replace(/\s{2,}/g, ' ').trim().slice(0, 60);
    return shortMerchant || null;
  }
  return clipped;
}

function isValidIsoDate(str) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(str || ''))) return false;
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// Model sering membalas "1.053.420" / "Rp 1.053.420,00". Number("1.053.420")
// bernilai NaN, jadi nominal benar bisa hilang. Normalisasi pemisah dulu.
function parseReceiptTotal(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : null;
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const digits = text.replace(/[^\d.,]/g, '');
  if (!digits || !/\d/.test(digits)) return null;

  const lastDot = digits.lastIndexOf('.');
  const lastComma = digits.lastIndexOf(',');
  let normalized = digits;
  if (lastDot >= 0 && lastComma >= 0) {
    // pemisah yang muncul terakhir = desimal
    const decimalSep = lastDot > lastComma ? '.' : ',';
    const groupSep = decimalSep === '.' ? ',' : '.';
    normalized = digits.split(groupSep).join('').replace(decimalSep, '.');
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? '.' : ',';
    const parts = digits.split(sep);
    const looksGrouped = parts.length > 1
      && parts[0].length <= 3
      && parts.slice(1).every((p) => p.length === 3);
    normalized = looksGrouped ? parts.join('') : digits.replace(sep, '.');
  }

  const value = Number(normalized);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value);
}

const RECEIPT_MONTH_NAMES = {
  jan: 1, januari: 1, feb: 2, februari: 2, mar: 3, maret: 3, apr: 4, april: 4,
  mei: 5, may: 5, jun: 6, juni: 6, jul: 7, juli: 7, agu: 8, agt: 8, agustus: 8,
  aug: 8, sep: 9, sept: 9, september: 9, okt: 10, oktober: 10, oct: 10,
  nov: 11, november: 11, des: 12, desember: 12, dec: 12,
};

function buildIsoDate(year, month, day) {
  const candidate = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return isValidIsoDate(candidate) ? candidate : null;
}

// Terima YYYY-MM-DD (boleh berisi jam), DD-MM-YYYY, DD/MM/YYYY, DD.MM.YYYY,
// "13 Agustus 2026", dan tahun 2 digit. Format Indonesia = hari dulu.
function normalizeReceiptDate(raw) {
  const text = String(raw ?? '').trim();
  if (!text || /^(null|undefined|none|-)$/i.test(text)) return null;

  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return buildIsoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const dmy = text.match(/^(\d{1,2})[\/\-.\s](\d{1,2})[\/\-.\s](\d{2,4})/);
  if (dmy) {
    const first = Number(dmy[1]);
    const second = Number(dmy[2]);
    let year = Number(dmy[3]);
    if (String(dmy[3]).length === 2) year += year > 69 ? 1900 : 2000;
    const asDmy = buildIsoDate(year, second, first);
    if (asDmy) return asDmy;
    // bulan > 12 pada urutan DD-MM berarti dokumennya MM/DD (mis. 08/13/2026)
    return buildIsoDate(year, first, second);
  }

  const named = text.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{2,4})/);
  if (named) {
    const month = RECEIPT_MONTH_NAMES[named[2].toLowerCase()];
    if (month) {
      let year = Number(named[3]);
      if (named[3].length === 2) year += year > 69 ? 1900 : 2000;
      return buildIsoDate(year, month, Number(named[1]));
    }
  }

  const ymdSlash = text.match(/^(\d{4})[\/.](\d{1,2})[\/.](\d{1,2})/);
  if (ymdSlash) return buildIsoDate(Number(ymdSlash[1]), Number(ymdSlash[2]), Number(ymdSlash[3]));

  return null;
}

// Jumlah malam dari nota penginapan/sewa. Dihitung di server, bukan dipercaya
// dari model: 20-11-2026 s/d 23-11-2026 = 3 malam, bukan 4 hari kalender.
function normalizeReceiptNights(rawNights, checkIn, checkOut) {
  const span = (from, to) => {
    if (!isValidIsoDate(from) || !isValidIsoDate(to)) return 0;
    const a = Date.UTC(...from.split('-').map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))));
    const b = Date.UTC(...to.split('-').map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))));
    return Math.round((b - a) / 86400000);
  };
  const fromDates = span(checkIn, checkOut);
  if (fromDates > 1 && fromDates <= 60) return fromDates;
  const printed = Number(rawNights);
  if (Number.isSafeInteger(printed) && printed > 1 && printed <= 60) return printed;
  return null;
}

// Geser tanggal ISO sejumlah hari (untuk menurunkan check-in dari check-out).
function shiftIsoDays(iso, delta) {
  if (!isValidIsoDate(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + Number(delta), 12));
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString().slice(0, 10);
}

// Scan Nota / Struk menggunakan model vision lewat gateway AI (server-side proxy)
app.post('/api/receipts/scan', aiEndpointLimiter, async (req, res) => {
  try {
    if (!EXTERNAL_AI_ENABLED) return res.status(503).json({ error: 'Pemrosesan otomatis dinonaktifkan.' });
    if (req.body?.consent !== true) return res.status(400).json({ error: 'Konfirmasi pengiriman nota ke layanan pemeriksaan diperlukan.' });
    const apiKey = resolveDeepseekApiKey();
    if (!apiKey) {
      return res.status(503).json({ error: 'API key scan nota belum dikonfigurasi di server.' });
    }

    const { imageBase64, mimeType, images } = req.body || {};
    const cleanBase64Of = (value) => typeof value === 'string'
      ? value.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').trim()
      : '';
    const allowedImgTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
    const safeMime = allowedImgTypes.has(mimeType) ? mimeType : 'image/jpeg';

    // PDF boleh dikirim lebih dari satu halaman (halaman 1 + halaman terakhir)
    // karena total akhir invoice sering berada di halaman terakhir.
    const rawList = Array.isArray(images) ? images.slice(0, 3) : [];
    let imageList = rawList.map(cleanBase64Of).filter(Boolean);
    if (!imageList.length) {
      const single = cleanBase64Of(imageBase64);
      if (single) imageList = [single];
    }
    const totalChars = imageList.reduce((sum, item) => sum + item.length, 0);

    if (!imageList.length || totalChars > 4.2 * 1024 * 1024 || imageList.some((item) => item.length > 1.8 * 1024 * 1024)) {
      return res.status(400).json({ error: 'Data gambar nota tidak valid atau terlalu besar.' });
    }

    const prompt = [
      'Anda adalah asisten pencatat pengeluaran perjalanan dinas Indonesia.',
      'Analisa gambar nota/struk/tiket ini dengan teliti.',
      `Kategori valid (pilih persis satu): ${VALID_RECEIPT_CATEGORIES.join(', ')}.`,
      'Panduan pemetaan kategori:',
      '- Fuel: BBM, SPBU, Pertamina, Pertamax, Pertalite, Solar, Dexlite, Shell.',
      '- Hotel: hotel, penginapan, homestay, wisma, losmen, laundry.',
      '- Taxi: tol, e-toll, parkir, taxi, grab, gojek, maxim, sewa mobil, cuci mobil.',
      '- Ticket: tiket kapal, ferry, ASDP, pesawat, kereta, boarding pass.',
      '- Airport Tax: airport tax, wrapping koper/bagasi.',
      '- Upah Perjalanan Dinas: makan, resto, warung, sarapan/siang/malam, UPD.',
      'ATURAN TOTAL (paling penting): cari baris jumlah akhir yang benar-benar dibayar, lalu tulis angkanya sebagai digit saja tanpa Rp/titik/koma.',
      '- Tiket/invoice/nota digital: pakai "Total Pembayaran" / "GRAND TOTAL" / "Total Bayar" / "Total Akhir". Angka ini SUDAH termasuk biaya administrasi dan PPN, dan sudah dipotong DP.',
      '- JANGAN pakai Subtotal, Total Tagihan, Harga, Harga Satuan, PPN, nominal DP, atau angka lain yang lebih kecil dari total akhir.',
      '- Contoh: Subtotal Rp1.051.200 + Biaya Administrasi Rp2.220 = Total Pembayaran Rp1.053.420, maka total = 1053420 (BUKAN 1051200).',
      '- Struk kasir/ATM: pakai TOTAL / JUMLAH BAYAR. JANGAN pakai TUNAI/CASH, KEMBALIAN, volume/liter, harga satuan, saldo, atau nomor transaksi.',
      '- Jika ada beberapa halaman, total akhir biasanya ada di halaman terakhir.',
      'ATURAN TANGGAL: hasilkan YYYY-MM-DD, contoh 2026-08-13.',
      '- Format Indonesia adalah DD-MM-YYYY / DD/MM/YYYY: angka PERTAMA = hari, kedua = bulan. "13-08-2026" berarti 2026-08-13 (13 Agustus), BUKAN 2026-08-01.',
      '- Periksa keempat digit TAHUN dengan teliti (2024 vs 2026); jangan menebak digit yang tidak jelas.',
      '- Untuk tiket/invoice: tanggal transaksi = Tanggal Pemesanan / tanggal pembelian / tanggal cetak (bukan jadwal keberangkatan atau masa berlaku).',
      '- KECUALI bila dokumen tidak mencantumkan tanggal pemesanan sama sekali (mis. E-Tiket check-in ferizy): pakai tanggal perjalanan / "Jadwal Yang Dipilih" / "Jadwal Masuk Pelabuhan (Check In)" sebagai receiptDate.',
      'ATURAN NOMINAL TIDAK ADA: set "hasAmount": false bila dokumen memang tidak mencantumkan harga sama sekali (contoh: E-Tiket/boarding pass/check-in yang hanya berisi kode booking dan jadwal). Set "hasAmount": true bila ada angka pembayaran apa pun.',
      'ATURAN DURASI MENGINAP/SEWA (hotel, penginapan, homestay, losmen, wisma, rental/sewa mobil):',
      '- Bila nota mencantumkan tanggal menginap/sewa, tulis tanggal MULAI ke "checkIn" dan tanggal SELESAI ke "checkOut" (YYYY-MM-DD).',
      '- Contoh: "Tanggal Menginap: 23 - 25 NOVEMBER 2026" berarti checkIn 2026-11-23 dan checkOut 2026-11-25.',
      '- Tanggal kwitansi / tanggal cetak / tanggal tanda tangan BUKAN check-in. Pada nota penginapan tanggal itu biasanya check-out atau tanggal bayar, jadi jangan dipakai sebagai checkIn.',
      '- Jumlah malam = selisih checkOut - checkIn dalam hari. Contoh: 20-11-2026 s/d 23-11-2026 = 3 malam (BUKAN 4). Tulis ke "nights".',
      '- Bila hanya tertulis jumlah malam (mis. "2 malam", "3 nights"), tulis angkanya ke "nights", isi "checkIn" bila tanggal mulai tercetak, dan biarkan "checkOut" null.',
      '- Untuk nota selain penginapan/sewa (struk kasir, tiket, BBM), set "checkIn": null, "nights": null dan "checkOut": null.',
      'ATURAN KETERANGAN (label): tulis keterangan singkat 2-4 kata Bahasa Indonesia yang menjelaskan JENIS pengeluaran sesuai isi nota — bukan mengulang nama kategori, dan bukan nama merchant bila jenisnya sudah jelas.',
      '- Contoh: nota tol -> "Tol"; karcis parkir -> "Parkir"; tambal ban -> "Tambal Ban"; cuci mobil -> "Cuci Mobil"; SPBU/nota BBM -> "BBM"; nota hotel -> "Hotel"; laundry -> "Laundry"; tiket kapal -> "Tiket Kapal"; taksi/grab/gojek -> "Taksi" / "Grab" / "Gojek"; makan/resto -> "Makan".',
      '- Nota BBM/SPBU: keterangan cukup "BBM". JANGAN sebut jenis bahan bakar (Pertalite, Pertamax, Dexlite, Solar, Biosolar, Shell) walau tercetak di nota.',
      '- Jangan mengarang nama tempat, rute, atau tujuan yang tidak tercetak di nota. Bila jenis pengeluarannya tidak jelas, pakai nama merchant yang tercetak (dipendekkan).',
      '- Nota penginapan/sewa: label cukup "Hotel" (atau "Penginapan"/"Sewa Mobil"/"Kontrakan") tanpa jumlah malam.',
      '- Maksimal 60 karakter, tanpa tanda kutip, tanpa nominal, tanpa tanggal.',
      'ATURAN ORIENTASI: foto nota bisa terkirim terbalik atau miring. Bila teks tidak tegak, putar dulu secara mental, lalu baca nominal dan tanggal dari orientasi yang benar.',
      'Balas JSON murni tanpa markdown: {"total": 0, "hasAmount": true, "category": "Fuel", "merchant": "Nama merchant singkat", "label": "Keterangan singkat", "receiptDate": "YYYY-MM-DD atau null", "checkIn": "YYYY-MM-DD atau null", "checkOut": "YYYY-MM-DD atau null", "nights": null}'
    ].join('\n');

    const callVision = async (model, suffix = '', timeoutMs = RECEIPT_PRIMARY_TIMEOUT_MS) => {
      let aiRes;
      try {
        aiRes = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            temperature: 0.1,
            // 4096 tidak cukup: pada foto miring model bisa menghabiskan seluruh
            // kuota token untuk reasoning lalu membalas kosong (finish=length),
            // yang dulu berakhir 422 "nota tidak terbaca jelas" padahal jelas.
            max_tokens: 8192,
            reasoning_effort: 'low',
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: prompt + suffix },
                  ...imageList.map((item) => ({ type: 'image_url', image_url: { url: `data:${safeMime};base64,${item}` } }))
                ]
              }
            ]
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        console.warn(`[ReceiptScan] ${model} gagal dihubungi (${err?.name || err?.message || 'error'}).`);
        return { httpError: true };
      }

      if (!aiRes.ok) {
        console.warn(`[ReceiptScan] Upstream HTTP ${aiRes.status}`);
        return { httpError: true };
      }

      const data = await aiRes.json();
      const rawText = data?.choices?.[0]?.message?.content || '';
      const stripped = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
      const jsonMatch = stripped.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        const finishReason = data?.choices?.[0]?.finish_reason || 'unknown';
        console.warn(`[ReceiptScan] Penyedia AI tidak mengembalikan hasil terstruktur (finish=${finishReason}).`);
        return { empty: true, finish: finishReason };
      }
      try {
        return { parsed: JSON.parse(jsonMatch[0]) };
      } catch {
        return { empty: true, finish: 'invalid-json' };
      }
    };

    // Normalisasi dipakai dua kali (model utama & cadangan), jadi dipisah.
    const buildScan = (parsed) => {
      const total = parseReceiptTotal(parsed?.total);
      const merchant = typeof parsed?.merchant === 'string' ? parsed.merchant.trim().slice(0, 100) : '';
      const category = normalizeReceiptCategory(parsed?.category, merchant);
      // Keterangan singkat: jenis pengeluaran menurut nota, lalu diperbaiki bila
      // isinya cuma pengulangan kategori.
      const label = normalizeReceiptLabel(parsed?.label, merchant, category);
      const receiptDate = normalizeReceiptDate(parsed?.receiptDate);
      const checkOut = normalizeReceiptDate(parsed?.checkOut);
      const printedNights = Number(parsed?.nights);
      // Nota penginapan kadang hanya mencetak rentang tanggal ("23 - 25 Nov") dan
      // tanggal kwitansi = check-out. Bila model tidak mengirim checkIn, turunkan
      // dari check-out dikurangi jumlah malam tercetak — jangan pakai tanggal cetak,
      // karena pembagiannya bergeser ke tanggal setelah check-out.
      const derivedCheckIn = checkOut && receiptDate === checkOut
        && Number.isSafeInteger(printedNights) && printedNights > 1 && printedNights <= 60
        ? shiftIsoDays(checkOut, -printedNights)
        : null;
      const checkIn = normalizeReceiptDate(parsed?.checkIn) || derivedCheckIn;
      const nights = normalizeReceiptNights(printedNights, checkIn || receiptDate, checkOut);
      // Nota N malam dibebankan mulai malam pertama (check-in), bukan tanggal kwitansi.
      const stayDate = nights > 1 && checkIn ? checkIn : receiptDate;

      return {
        total,
        // false = dokumen memang tidak mencantumkan nominal (mis. E-Tiket check-in),
        // supaya UI tidak menyebut "AI gagal membaca".
        hasAmount: total ? true : parsed?.hasAmount !== false,
        category,
        merchant,
        // Keterangan singkat untuk kolom Keterangan ("Tol", "Parkir", "Tambal Ban").
        label,
        receiptDate: stayDate,
        // Nota penginapan/sewa: checkIn dipakai UI sebagai tanggal pertama pembagian.
        checkIn,
        // Nota penginapan/sewa: jumlah malam dipakai UI untuk memecah total ke
        // tanggal check-in s/d malam terakhir.
        checkOut,
        nights,
      };
    };

    let outcome = await callVision(DEEPSEEK_VISION_MODEL, '', RECEIPT_PRIMARY_TIMEOUT_MS);
    // Satu percobaan ulang: balasan kosong hampir selalu soal kuota token,
    // bukan nota yang tak terbaca, jadi jangan langsung bilang gagal.
    if (outcome.empty) {
      outcome = await callVision(DEEPSEEK_VISION_MODEL, '\nPENTING: balas hanya objek JSON di atas, satu baris, tanpa penjelasan.', RECEIPT_PRIMARY_TIMEOUT_MS);
    }

    let scan = outcome.parsed ? buildScan(outcome.parsed) : null;
    let reviewIssues = scan ? receiptSanityIssues(scan) : ['kosong'];
    let usedModel = DEEPSEEK_VISION_MODEL;
    let triedFallback = false;

    // Model utama kadang yakin tapi salah digit (tahun 2025 vs 2026, nominal
    // 40.000 vs 112.000). Daripada langsung memaksa isi manual, coba sekali
    // model cadangan; hanya hasil yang lebih masuk akal yang dipakai.
    // Fallback tidak dijalankan bila model utama gagal total (kosong/timeout):
    // penyedia & kuncinya sama, kegagalan seperti itu tidak akan berubah.
    if (scan && reviewIssues.length && RECEIPT_FALLBACK_MODEL && RECEIPT_FALLBACK_MODEL !== DEEPSEEK_VISION_MODEL) {
      triedFallback = true;
      const fbOutcome = await callVision(RECEIPT_FALLBACK_MODEL, '', RECEIPT_FALLBACK_TIMEOUT_MS);
      if (fbOutcome.parsed) {
        const fbScan = buildScan(fbOutcome.parsed);
        const fbIssues = receiptSanityIssues(fbScan);
        if (!scan || fbIssues.length < reviewIssues.length) {
          scan = fbScan;
          reviewIssues = fbIssues;
          usedModel = RECEIPT_FALLBACK_MODEL;
        }
      }
    }

    if (!scan) {
      if (outcome.httpError) {
        return res.status(502).json({ error: 'Gagal memindai nota saat ini. Silakan isi manual.', triedFallback });
      }
      return res.status(422).json({ error: 'Nota tidak terbaca jelas. Silakan isi manual.', triedFallback });
    }

    if (reviewIssues.length) {
      console.warn(`[ReceiptScan] Hasil perlu dicek (${reviewIssues.join(', ')}) dari model ${usedModel}.`);
    }

    return res.json({
      success: true,
      ...scan,
      // Model cadangan sudah dipakai: klien tidak perlu mengulang resolusi
      // gambar (biayanya dobel dan detail gambar tidak bertambah).
      triedFallback,
      model: usedModel,
      // true = dua model sama-sama meragukan; UI minta pengguna mengecek
      // tanggal/nominal sebelum menyimpan.
      needsReview: reviewIssues.length > 0,
      reviewIssues,
    });
  } catch (err) {
    console.warn('[ReceiptScan] Gagal memproses respons penyedia AI:', err?.message || err);
    return res.status(500).json({ error: 'Gagal membaca nota otomatis. Silakan isi manual.' });
  }
});

// Parse & Kroscek Transkrip Suara Pengeluaran menggunakan model teks gateway AI
app.post('/api/voice/parse', aiEndpointLimiter, async (req, res) => {
  try {
    if (!EXTERNAL_AI_ENABLED) return res.status(503).json({ error: 'Pemrosesan otomatis dinonaktifkan.' });
    if (req.body?.consent !== true) return res.status(400).json({ error: 'Konfirmasi pengiriman transkrip ke layanan pemeriksaan diperlukan.' });
    const apiKey = resolveDeepseekApiKey();
    if (!apiKey) {
      return res.status(503).json({ error: 'Kunci layanan pemeriksaan belum dikonfigurasi di server.' });
    }

    const rawInput = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!rawInput || rawInput.length > 1000) {
      return res.status(400).json({ error: 'Teks suara tidak valid atau terlalu panjang.' });
    }

    const rawAlts = Array.isArray(req.body?.alternatives)
      ? req.body.alternatives
          .map(s => (typeof s === 'string' ? s.trim().slice(0, 300) : ''))
          .filter(s => s && s !== rawInput)
          .slice(0, 3)
      : [];
    const altHint = rawAlts.length > 0
      ? `Alternatif hasil speech-to-text lain (pilih yang paling masuk akal): ${rawAlts.map(a => `"${a}"`).join(', ')}.`
      : '';

    const defaultDate = isValidIsoDate(req.body?.defaultDate) ? req.body.defaultDate : getJakartaTodayIso();
    const rateUser = db.prepare('SELECT id, dept FROM users WHERE id = ?').get(req.authUserId);
    const updRate = resolveUpdRates(db, rateUser || { id: req.authUserId });

    const prompt = [
      'Anda adalah asisten pencatat pengeluaran perjalanan dinas Indonesia (PT Bina Pertiwi).',
      'Kroscek dan ekstrak data terstruktur dari transkrip suara berikut. Perbaiki salah dengar/typo speech-to-text Indonesia:',
      '- Salah dengar kata: "ups"/"upede" -> "UPD", "itol"/"etol" -> "e-toll", "londri" -> "laundry", "reping" -> "wrapping", "spitbot" -> "speedboat", "kemaren" -> "kemarin", "rebu" -> "ribu".',
      '- Nominal terbilang/slang: "dua lima ribu" -> 25000, "tiga lima puluh ribu" -> 350000, "1 setengah juta" -> 1500000, "79 ribu 500" -> 79500, "bensin dua ratus" -> 200000, "seceng"=1000, "noceng"=2000, "goceng"=5000, "ceban"=10000, "noban"=20000, "gocap"/"goban"=50000, "cepek"=100000, "gopek"=500000.',
      `Kategori valid (pilih persis satu): ${VALID_RECEIPT_CATEGORIES.join(', ')}.`,
      'Panduan pemetaan & disambiguasi kategori:',
      '- Fuel: BBM, bensin, solar, biosolar, SPBU, pertalite, pertamax, dexlite, pertamina dex, shell, vivo, revvo.',
      '- Hotel: hotel, penginapan, homestay, guesthouse, wisma, losmen, kos, reddoorz, oyo, laundry/cuci baju.',
      '- Taxi: taksi, bluebird, grab/gocar/grabbike, gojek/goride, maxim, indrive, ojol, ojek, angkot, shuttle, sewa/rental mobil/motor, tol/e-toll/flazz/topup tol, parkir/tiket parkir/parkir hotel/parkir bandara, cuci mobil, tambal ban.',
      '- Ticket: tiket pesawat/kapal/kereta/bus/damri, garuda, citilink, lion, batik, airasia, pelni, asdp, ferry, speedboat, kai, whoosh, railink, boarding pass.',
      '- Airport Tax: airport tax, pajak bandara, psc, wrapping koper/bagasi, excess baggage, kelebihan bagasi, porter.',
      `- Upah Perjalanan Dinas: UPD (${updRate.daily} harian/standar, ${updRate.overnight} full/menginap), makan, makan di hotel, sarapan, makan siang/malam, warung, warteg, warkop, resto, kopi/ngopi, gofood, grabfood, shopeefood, snack.`,
      `Tanggal default hari ini: ${defaultDate}.`,
      'Aturan:',
      '- amount: angka bulat rupiah (tanpa titik/koma). Jika tidak ada nominal jelas, isi 0.',
      '- wo_number: ekstrak nomor WO (7-12 digit, termasuk jika dibaca berspasi/tanda hubung) HANYA jika disebutkan di transkrip, jika tidak disebutkan isi "" (tidak wajib).',
      '- date: format YYYY-MM-DD. Tangani tanggal relatif ("kemarin"=-1 hari, "kemarin lusa"=-2 hari, "seminggu lalu"=-7 hari, "N hari lalu", "tadi pagi/siang/sore"=hari ini) atau tanggal+bulan Indonesia.',
      '- keterangan: ringkasan singkat & rapi dari transkrip TANPA mengulang nominal/harga/tanggal/no WO (misal "beli BBM pertamax 300k tanggal 10 nov" -> keterangan "BBM Pertamax", maks 100 karakter).',
      '- note: catatan singkat hasil kroscek jika ada yang direvisi (maks 80 karakter), atau "".',
      `Transkrip suara utama: "${rawInput}"`,
      altHint,
      'Balas JSON murni tanpa markdown: {"category":"Fuel","amount":0,"keterangan":"","wo_number":"","date":"YYYY-MM-DD","note":""}'
    ].filter(Boolean).join('\n');

    const aiRes = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: DEEPSEEK_CHAT_MODEL,
        temperature: 0.1,
        max_tokens: 400,
        messages: [{ role: 'user', content: prompt }]
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!aiRes.ok) {
      console.warn(`[VoiceParse] Upstream HTTP ${aiRes.status}`);
      return res.status(502).json({ error: 'Gagal memproses suara.' });
    }

    const data = await aiRes.json();
    const rawText = data?.choices?.[0]?.message?.content || '';
    const stripped = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    const jsonMatch = stripped.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return res.status(422).json({ error: 'Layanan tidak mengembalikan format yang valid.' });
    }

    const parsed = JSON.parse(jsonMatch[0]);
    const rawAmount = Number(String(parsed?.amount ?? '').replace(/[^\d.-]/g, ''));
    const amount = Number.isFinite(rawAmount) && rawAmount > 0 ? Math.round(rawAmount) : 0;
    const keterangan = typeof parsed?.keterangan === 'string' && parsed.keterangan.trim()
      ? parsed.keterangan.trim().slice(0, 120)
      : rawInput.slice(0, 120);
    const category = normalizeReceiptCategory(parsed?.category, keterangan) || 'Fuel';
    const wo_number = typeof parsed?.wo_number === 'string' ? parsed.wo_number.replace(/[^\d]/g, '').slice(0, 16) : '';
    const date = isValidIsoDate(parsed?.date) ? parsed.date : defaultDate;
    const note = typeof parsed?.note === 'string' ? parsed.note.trim().slice(0, 100) : '';

    return res.json({
      success: true,
      category,
      amount,
      keterangan,
      wo_number,
      date,
      note
    });
  } catch {
    console.warn('[VoiceParse] Gagal memproses respons penyedia AI.');
    return res.status(500).json({ error: 'Gagal memproses suara.' });
  }
});

// Single Expense Add (Bisa tanpa st_id / unassigned staging)
app.post('/api/expenses/receipt-check', (req, res) => {
  const userId = req.authUserId;
  const { hash, date, category, amount, exclude_id } = req.body || {};
  const detail = findDuplicateReceipt({
    hash: normalizeReceiptHash(hash),
    userId,
    date,
    category,
    amount,
    excludeId: Number(exclude_id) > 0 ? Number(exclude_id) : 0,
  });
  res.json({ duplicate: Boolean(detail), detail });
});

app.post('/api/expenses', upload.single('receipt'), (req, res) => {
  const userId = req.authUserId;
  const cleanupTempUpload = () => {
    if (req.file?.path && fs.existsSync(req.file.path)) {
      try { fs.unlinkSync(req.file.path); } catch {}
    }
  };
  const idemKey = getIdempotencyKey(req);
  const cachedResp = findIdempotentResponse(userId, idemKey, 'POST', '/api/expenses');
  if (cachedResp) {
    cleanupTempUpload();
    return res.status(cachedResp.statusCode).json({ ...cachedResp.body, idempotentReplay: true });
  }

  const { st_id, daily_plan_id, date, category, amount, keterangan, wo_number, is_non_st } = req.body || {};
  if (req.file && !validateUploadedFileMagic(req.file)) {
    cleanupTempUpload();
    return res.status(400).json({ error: 'Isi file unggahan tidak sesuai dengan format gambar/PDF yang diizinkan.' });
  }
  const cleanCategory = String(category || '').trim();
  const cleanDate = String(date || '').trim();
  if (!cleanCategory || !isValidIsoDate(cleanDate)) {
    cleanupTempUpload();
    return res.status(400).json({ error: 'Tanggal (YYYY-MM-DD) dan kategori pengeluaran wajib diisi dengan benar.' });
  }

  const parsedAmount = Number(amount);
  if (amount === undefined || amount === null || amount === '' || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    cleanupTempUpload();
    return res.status(400).json({ error: 'Nominal pengeluaran harus lebih dari Rp 0.' });
  }
  const cleanAmount = Math.round(parsedAmount);
  const cleanYear = Number(cleanDate.slice(0, 4));
  if (cleanYear < 2000 || cleanYear > 2100) {
    cleanupTempUpload();
    return res.status(400).json({ error: 'Tahun tanggal tidak wajar (2000–2100).' });
  }

  const rawStId = st_id !== undefined && st_id !== null ? String(st_id).trim() : '';
  const explicitNonSt = is_non_st === true || is_non_st === 'true' || is_non_st === '1' || is_non_st === 1
    || !rawStId || rawStId === 'null' || rawStId === 'undefined';

  let parsedStId = null;
  let parsedDailyPlanId = null;
  let isManualNonSt = 0;

  if (!explicitNonSt) {
    const requestedStId = parseInt(rawStId, 10);
    if (!Number.isInteger(requestedStId) || requestedStId <= 0) {
      cleanupTempUpload();
      return res.status(400).json({ error: 'ID Surat Tugas tidak valid.' });
    }
    const ownedSt = db.prepare('SELECT id, st_number, start_date, end_date, status, raw_status FROM visible_surat_tugas WHERE id = ? AND user_id = ?').get(requestedStId, userId);
    if (!ownedSt) {
      cleanupTempUpload();
      return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });
    }
    if (isStFinishedBackend(ownedSt)) {
      cleanupTempUpload();
      return res.status(400).json({ error: 'Surat Tugas sudah selesai dan tidak dapat ditambah pengeluaran.' });
    }
    const periodIssue = stPeriodViolation(ownedSt, cleanDate);
    if (periodIssue) {
      cleanupTempUpload();
      return res.status(periodIssue.status).json(periodIssue.body);
    }
    const declaredConflict = findDeclaredDateConflict(userId, [cleanDate]);
    if (declaredConflict) {
      cleanupTempUpload();
      return res.status(400).json({
        error: `Tanggal ${formatDateDMY(cleanDate)} sudah pernah dideklarasikan di ST ${declaredConflict.st_number} (${declaredConflict.status}). Pengeluaran pada tanggal ini hanya dapat dicatat sebagai Non-ST dan tidak dapat dideklarasikan.`,
        declaredConflict,
      });
    }
    parsedStId = ownedSt.id;
  }

  let receipt_path = '';
  let responseBody = { success: true };
  let updNotice = null;
  let replayHit = null;
  db.exec('BEGIN IMMEDIATE;');
  try {
    replayHit = findIdempotentResponse(userId, idemKey, 'POST', '/api/expenses');
    if (replayHit) {
      db.exec('ROLLBACK;');
      cleanupTempUpload();
      return res.status(replayHit.statusCode).json({ ...replayHit.body, idempotentReplay: true });
    }
    if (parsedStId) {
      const requestedPlanId = daily_plan_id && daily_plan_id !== 'null' && daily_plan_id !== 'undefined'
        ? parseInt(daily_plan_id, 10)
        : null;
      if (Number.isInteger(requestedPlanId) && requestedPlanId > 0) {
        const ownedPlan = db.prepare('SELECT id FROM daily_plans WHERE id = ? AND st_id = ?').get(requestedPlanId, parsedStId);
        parsedDailyPlanId = ownedPlan ? ownedPlan.id : null;
      }
      if (!parsedDailyPlanId) {
        db.prepare('INSERT OR IGNORE INTO daily_plans (st_id, date, upd_amount) VALUES (?, ?, 0)').run(parsedStId, cleanDate);
        const plan = db.prepare('SELECT id FROM daily_plans WHERE st_id = ? AND date = ?').get(parsedStId, cleanDate);
        parsedDailyPlanId = plan ? plan.id : null;
      }
    } else {
      const overlappingActiveSt = db.prepare(`
        SELECT id FROM visible_surat_tugas
        WHERE user_id = ? AND status = 'ACTIVE' AND start_date <= ? AND end_date >= ?
        LIMIT 1
      `).get(userId, cleanDate, cleanDate);
      if (overlappingActiveSt) {
        isManualNonSt = 1;
      }
    }

    if (isUpdCategory(cleanCategory)) {
      const updRule = resolveUpdRule(userId, cleanDate, { stId: parsedStId });
      if (!updRule.allowed) {
        db.exec('ROLLBACK;');
        cleanupTempUpload();
        return res.status(400).json(buildUpdBlockedPayload(updRule));
      }
      if (updRule.reminder) updNotice = updRule;
    }

    // Anti nota ganda: hanya untuk nota yang membawa file. Pemeriksaan dilakukan
    // di dalam transaksi (BEGIN IMMEDIATE) supaya tidak ada celah dua request
    // menyisipkan nota yang sama secara bersamaan.
    let receiptHash = '';
    let duplicateOfId = null;
    if (req.file) {
      receiptHash = sha256OfFile(req.file.path);
      const dup = findDuplicateReceipt({
        hash: receiptHash,
        userId,
        date: cleanDate,
        category: cleanCategory,
        amount: cleanAmount,
      });
      if (dup) {
        if (!isDuplicateAckRequested(req.body)) {
          db.exec('ROLLBACK;');
          cleanupTempUpload();
          return res.status(409).json(buildDuplicateReceiptPayload(dup));
        }
        duplicateOfId = dup.expense_id;
      }
    }

    receipt_path = req.file ? renameReceiptFile(req.file, { userId, date: cleanDate, category: cleanCategory, amount: cleanAmount }) : '';
    const insResult = db.prepare(`
      INSERT INTO expenses (user_id, st_id, daily_plan_id, date, category, amount, keterangan, wo_number, receipt_path, receipt_hash, duplicate_of_id, is_manual_non_st)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(userId, parsedStId, parsedDailyPlanId, cleanDate, cleanCategory, cleanAmount, keterangan || '', wo_number || '', receipt_path, receiptHash, duplicateOfId, isManualNonSt);
    responseBody = { success: true, id: Number(insResult.lastInsertRowid || 0) };
    if (updNotice) responseBody.upd_notice = updNotice;
    saveIdempotentResponse(userId, idemKey, 'POST', '/api/expenses', 200, responseBody);
    db.exec('COMMIT;');
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch {}
    if (receipt_path) deleteReceiptFile(receipt_path);
    else cleanupTempUpload();
    return res.status(500).json({ error: 'Gagal menyimpan pengeluaran.' });
  }

  res.json(responseBody);
});

// Multi-Day / Multi-WO Split Expense Add
app.post('/api/expenses/split', upload.single('receipt'), (req, res) => {
  let receipt_path = '';
  const cleanupTempUpload = () => {
    if (req.file?.path && fs.existsSync(req.file.path)) {
      try { fs.unlinkSync(req.file.path); } catch {}
    }
  };
  try {
    const userId = req.authUserId;
    const idemKey = getIdempotencyKey(req);
    const cachedResp = findIdempotentResponse(userId, idemKey, 'POST', '/api/expenses/split');
    if (cachedResp) {
      cleanupTempUpload();
      return res.status(cachedResp.statusCode).json({ ...cachedResp.body, idempotentReplay: true });
    }
    if (req.file && !validateUploadedFileMagic(req.file)) {
      cleanupTempUpload();
      return res.status(400).json({ error: 'Isi file unggahan tidak sesuai dengan format gambar/PDF yang diizinkan.' });
    }
    const { st_id, category, splits_json, keterangan } = req.body;
    const splits = JSON.parse(splits_json); // array of { date, amount, wo_number, keterangan, daily_plan_id }
    if (!Array.isArray(splits) || splits.length === 0) {
      cleanupTempUpload();
      return res.status(400).json({ error: 'Daftar pembebanan tidak boleh kosong.' });
    }
    const cleanCategory = String(category || '').trim();
    if (!cleanCategory) {
      cleanupTempUpload();
      return res.status(400).json({ error: 'Kategori wajib diisi.' });
    }

    for (let i = 0; i < splits.length; i++) {
      const item = splits[i] || {};
      const parsedAmt = Number(item.amount);
      if (!isValidIsoDate(item.date)) {
        cleanupTempUpload();
        return res.status(400).json({ error: `Tanggal pada baris ke-${i + 1} tidak valid.` });
      }
      const rowYear = Number(String(item.date).slice(0, 4));
      if (rowYear < 2000 || rowYear > 2100) {
        cleanupTempUpload();
        return res.status(400).json({ error: `Tahun pada baris ke-${i + 1} tidak wajar (2000–2100).` });
      }
      if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
        cleanupTempUpload();
        return res.status(400).json({ error: `Nominal pada baris ke-${i + 1} harus lebih dari 0.` });
      }
    }

    const parsedStId = (st_id && st_id !== 'null' && st_id !== 'undefined' && st_id !== '') ? parseInt(st_id, 10) : null;
    let ownedSt = null;
    if (parsedStId) {
      ownedSt = db.prepare('SELECT id, st_number, start_date, end_date, status, raw_status FROM visible_surat_tugas WHERE id = ? AND user_id = ?').get(parsedStId, userId);
      if (!ownedSt) {
        cleanupTempUpload();
        return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });
      }
      if (isStFinishedBackend(ownedSt)) {
        cleanupTempUpload();
        return res.status(400).json({ error: 'Surat Tugas sudah selesai dan tidak dapat ditambah pengeluaran.' });
      }

      // Semua baris ber-ST wajib berada di dalam periode (atomik: tolak semua bila ada yang lolos)
      const periodRows = [];
      splits.forEach((item, index) => {
        const isNonStRow = item.st_id === null || item.is_non_st === true || item.is_non_st === '1' || item.is_non_st === 1;
        if (isNonStRow) return;
        const issue = stPeriodViolation(ownedSt, item.date);
        if (issue) periodRows.push({ index: index + 1, date: item.date, code: issue.body.code });
      });
      if (periodRows.length > 0) {
        cleanupTempUpload();
        return res.status(409).json({
          error: `Ada ${periodRows.length} baris di luar periode ST ${ownedSt.st_number} (${formatDateDMY(ownedSt.start_date)} s/d ${formatDateDMY(ownedSt.end_date)}). Perbaiki tanggal atau bebaskan baris tersebut sebagai Non-ST.`,
          code: 'OUT_OF_PERIOD',
          needs_extend: true,
          rows: periodRows,
          st: { id: ownedSt.id, st_number: ownedSt.st_number, start_date: ownedSt.start_date, end_date: ownedSt.end_date },
        });
      }
    }

    const receiptHash = req.file ? sha256OfFile(req.file.path) : '';
    receipt_path = req.file
      ? renameReceiptFile(req.file, {
          userId,
          date: splits[0]?.date,
          category: cleanCategory,
          amount: splits.reduce((sum, s) => sum + (parseInt(s.amount, 10) || 0), 0) || splits[0]?.amount,
        })
      : '';

    const stmt = db.prepare(`
      INSERT INTO expenses (user_id, st_id, daily_plan_id, date, category, amount, keterangan, wo_number, receipt_path, receipt_hash, duplicate_of_id, is_shared_split, is_manual_non_st)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);
    const checkOverlapActiveSt = db.prepare(`
      SELECT id FROM visible_surat_tugas
      WHERE user_id = ? AND status = 'ACTIVE' AND start_date <= ? AND end_date >= ?
      LIMIT 1
    `);

    db.exec('BEGIN IMMEDIATE;');
    try {
      const replayHit = findIdempotentResponse(userId, idemKey, 'POST', '/api/expenses/split');
      if (replayHit) {
        db.exec('ROLLBACK;');
        if (receipt_path) deleteReceiptFile(receipt_path);
        else cleanupTempUpload();
        return res.status(replayHit.statusCode).json({ ...replayHit.body, idempotentReplay: true });
      }
      if (isUpdCategory(cleanCategory)) {
        const seenDates = new Set();
        for (const item of splits) {
          const isNonSt = item.st_id === null || item.is_non_st === true || item.is_non_st === '1' || item.is_non_st === 1;
          const rule = resolveUpdRule(userId, item.date, { stId: isNonSt ? null : parsedStId });
          const duplicateInRequest = rule.wo_required && seenDates.has(item.date);
          if (!rule.allowed || duplicateInRequest) {
            throw new Error(buildUpdBlockedPayload({ ...rule, existing_count: rule.existing_count + (duplicateInRequest ? 1 : 0), existing_total: rule.existing_total }).error);
          }
          seenDates.add(item.date);
        }
      }

      const stBoundDates = splits
        .filter((item) => !(item.st_id === null || item.is_non_st === true || item.is_non_st === '1' || item.is_non_st === 1))
        .map((item) => item.date);
      if (stBoundDates.length > 0 && parsedStId) {
        const declaredConflict = findDeclaredDateConflict(userId, stBoundDates);
        if (declaredConflict) {
          throw new Error(
            `Tanggal ${formatDateDMY(declaredConflict.date)} sudah pernah dideklarasikan di ST ${declaredConflict.st_number} (${declaredConflict.status}). Catat tanggal tersebut sebagai Non-ST.`
          );
        }
      }

      // Anti nota ganda untuk satu file nota yang dipakai banyak baris.
      let duplicateOfId = null;
      if (receiptHash) {
        const single = splits.length === 1 ? splits[0] : null;
        const dup = findDuplicateReceipt({
          hash: receiptHash,
          userId,
          date: single ? single.date : '',
          category: cleanCategory,
          amount: single ? single.amount : 0,
        });
        if (dup) {
          if (!isDuplicateAckRequested(req.body)) {
            const blocked = buildDuplicateReceiptPayload(dup);
            db.exec('ROLLBACK;');
            deleteReceiptFile(receipt_path);
            receipt_path = '';
            return res.status(409).json(blocked);
          }
          duplicateOfId = dup.expense_id;
        }
      }

      for (const item of splits) {
        const isNonSt = item.st_id === null || item.is_non_st === true || item.is_non_st === '1' || item.is_non_st === 1;
        const itemStId = isNonSt ? null : parsedStId;
        if (!isNonSt && !itemStId) {
          throw new Error('Surat Tugas tidak valid untuk baris pembebanan.');
        }
        let validPlanId = null;
        if (itemStId) {
          if (item.daily_plan_id) {
            const ownedPlan = db.prepare('SELECT id FROM daily_plans WHERE id = ? AND st_id = ?').get(item.daily_plan_id, itemStId);
            validPlanId = ownedPlan ? ownedPlan.id : null;
          }
          if (!validPlanId) {
            db.prepare('INSERT OR IGNORE INTO daily_plans (st_id, date, upd_amount) VALUES (?, ?, 0)').run(itemStId, item.date);
            const plan = db.prepare('SELECT id FROM daily_plans WHERE st_id = ? AND date = ?').get(itemStId, item.date);
            validPlanId = plan ? plan.id : null;
          }
        }
        const itemManualNonSt = (!itemStId && item.date && checkOverlapActiveSt.get(userId, item.date, item.date)) ? 1 : 0;
        stmt.run(
          userId,
          itemStId,
          validPlanId,
          item.date,
          cleanCategory,
          Math.round(Number(item.amount)),
          item.keterangan || keterangan || '',
          item.wo_number || '',
          receipt_path,
          receiptHash,
          duplicateOfId,
          itemManualNonSt
        );
      }
      const responseBody = { success: true, count: splits.length };
      saveIdempotentResponse(userId, idemKey, 'POST', '/api/expenses/split', 200, responseBody);
      db.exec('COMMIT;');
    } catch (txErr) {
      try { db.exec('ROLLBACK;'); } catch {}
      throw txErr;
    }

    res.json({ success: true, count: splits.length });
  } catch (err) {
    if (receipt_path) deleteReceiptFile(receipt_path);
    else cleanupTempUpload();
    res.status(400).json({ error: err.message });
  }
});

// Bulk assign / link unassigned expenses to ST.
// Mendukung `extend_to` untuk memperpanjang tanggal akhir ST secara atomik
// sekaligus menautkan pengeluaran yang tadinya berada di luar periode.
app.post('/api/expenses/assign-to-st', (req, res) => {
  try {
    const userId = req.authUserId;
    const { st_id, expense_ids, extend_to } = req.body || {};
    const parsedStId = parseInt(String(st_id ?? ''), 10);
    const normalizedIds = Array.isArray(expense_ids)
      ? Array.from(new Set(expense_ids.map((id) => parseInt(String(id), 10)).filter((id) => Number.isInteger(id) && id > 0)))
      : [];

    if (!Number.isInteger(parsedStId) || parsedStId <= 0 || normalizedIds.length === 0) {
      return res.status(400).json({ error: 'Data tidak lengkap (ST tujuan dan minimal 1 pengeluaran valid diperlukan).' });
    }

    const st = db.prepare('SELECT * FROM visible_surat_tugas WHERE id = ? AND user_id = ?').get(parsedStId, userId);
    if (!st) return res.status(404).json({ error: 'Surat Tugas tidak ditemukan' });
    if (isStFinishedBackend(st)) {
      return res.status(400).json({ error: 'Surat Tugas sudah selesai dan tidak dapat ditautkan pengeluaran baru.' });
    }

    const getExp = db.prepare('SELECT * FROM visible_expenses WHERE id = ? AND user_id = ?');
    const expensesToLink = [];
    for (const expId of normalizedIds) {
      const exp = getExp.get(expId, userId);
      if (exp) expensesToLink.push(exp);
    }
    if (expensesToLink.length === 0) {
      return res.status(404).json({ error: 'Pengeluaran yang dipilih tidak ditemukan atau tidak tersedia untuk ditautkan.' });
    }

    for (const exp of expensesToLink) {
      const declaredConflict = findDeclaredDateConflict(userId, [exp.date]);
      if (declaredConflict) {
        return res.status(400).json({
          error: `Pengeluaran tanggal ${formatDateDMY(exp.date)} sudah pernah dideklarasikan di ST ${declaredConflict.st_number} (${declaredConflict.status}) dan tidak dapat ditautkan atau dideklarasikan ke ST.`,
          declaredConflict,
        });
      }
    }

    // Aturan UPD tetap berlaku saat menautkan nota, bukan hanya saat input baru.
    // Tanpa ini, nota UPD Non-ST bisa dipakai menembus batas 1 UPD/hari pada ST ber-WO.
    const updDatesInRequest = new Set();
    for (const exp of expensesToLink) {
      if (!isUpdCategory(exp.category)) continue;
      const rule = resolveUpdRule(userId, exp.date, { stId: parsedStId, excludeId: exp.id });
      const duplicateInRequest = rule.wo_required && updDatesInRequest.has(exp.date);
      if (!rule.allowed || duplicateInRequest) {
        return res.status(400).json(buildUpdBlockedPayload({
          ...rule,
          existing_count: rule.existing_count + (duplicateInRequest ? 1 : 0),
        }));
      }
      updDatesInRequest.add(exp.date);
    }

    // Hitung pengeluaran yang di luar periode ST saat ini.
    const periodText = `${formatDateDMY(st.start_date)} s/d ${formatDateDMY(st.end_date)}`;
    const outOfPeriod = expensesToLink.filter(exp =>
      (st.start_date && exp.date < st.start_date) || (st.end_date && exp.date > st.end_date)
    );
    const beforeStart = outOfPeriod.find(exp => st.start_date && exp.date < st.start_date);
    if (beforeStart) {
      return res.status(400).json({
        error: `Tanggal pengeluaran ${formatDateDMY(beforeStart.date)} berada sebelum tanggal mulai ST ${st.st_number} (${periodText}).`,
        code: 'BEFORE_START',
        st: { id: st.id, st_number: st.st_number, start_date: st.start_date, end_date: st.end_date },
      });
    }

    let newEndDate = st.end_date;
    if (outOfPeriod.length > 0) {
      const maxOutDate = outOfPeriod.map(exp => exp.date).sort().pop();

      if (!extend_to) {
        return res.status(409).json({
          error: `Tanggal pengeluaran ${formatDateDMY(maxOutDate)} di luar periode ST ${st.st_number} (${periodText}). Perpanjang tanggal ST untuk menautkan nota ini.`,
          code: 'OUT_OF_PERIOD',
          needs_extend: true,
          max_out_date: maxOutDate,
          out_of_period_count: outOfPeriod.length,
          st: { id: st.id, st_number: st.st_number, start_date: st.start_date, end_date: st.end_date },
        });
      }

      if (!isValidIsoDate(extend_to)) {
        return res.status(400).json({ error: 'Tanggal extend (extend_to) tidak valid (gunakan YYYY-MM-DD).' });
      }
      if (extend_to < maxOutDate) {
        return res.status(400).json({
          error: `Tanggal extend ${formatDateDMY(extend_to)} belum mencakup pengeluaran terakhir tanggal ${formatDateDMY(maxOutDate)}.`,
          code: 'EXTEND_TOO_SHORT',
          max_out_date: maxOutDate,
        });
      }
      if (extend_to < st.start_date) {
        return res.status(400).json({
          error: `Tanggal extend tidak boleh lebih awal dari tanggal mulai ST (${formatDateDMY(st.start_date)}).`,
        });
      }

      const overlap = checkDateOverlap(st.user_id, st.start_date, extend_to, st.id);
      if (overlap) {
        return res.status(409).json({
          error: `Tidak dapat memperpanjang ST ke ${formatDateDMY(extend_to)} karena bertabrakan dengan ST ${overlap.st_number} (${formatDateDMY(overlap.start_date)} s/d ${formatDateDMY(overlap.end_date)}, Status: ${overlap.status}).`,
          code: 'EXTEND_OVERLAP',
          overlap,
        });
      }
      newEndDate = extend_to;
    }

    const insertDailyPlan = db.prepare(`
      INSERT OR IGNORE INTO daily_plans (st_id, date, upd_amount)
      VALUES (?, ?, 0)
    `);
    const updateExp = db.prepare(`
      UPDATE expenses 
      SET st_id = ?, daily_plan_id = ?, is_manual_non_st = 0
      WHERE id = ? AND user_id = ?
    `);

    let updatedCount = 0;
    let extendedTo = null;

    db.exec('BEGIN IMMEDIATE;');
    try {
      if (newEndDate && st.end_date && newEndDate > st.end_date) {
        const officialEnd = st.official_end_date || st.end_date;
        db.prepare(`
          UPDATE surat_tugas
          SET official_end_date = ?, extend_end_date = ?, end_date = ?
          WHERE id = ? AND user_id = ?
        `).run(officialEnd, newEndDate, newEndDate, st.id, userId);
        const cursor = new Date(`${st.end_date}T00:00:00Z`);
        cursor.setUTCDate(cursor.getUTCDate() + 1);
        const endCursor = new Date(`${newEndDate}T00:00:00Z`);
        while (cursor <= endCursor) {
          insertDailyPlan.run(st.id, cursor.toISOString().slice(0, 10));
          cursor.setUTCDate(cursor.getUTCDate() + 1);
        }
        extendedTo = newEndDate;
      }

      const planMap = new Map();
      db.prepare('SELECT id, date FROM daily_plans WHERE st_id = ?').all(st.id)
        .forEach(p => planMap.set(p.date, p.id));

      for (const exp of expensesToLink) {
        let planId = planMap.get(exp.date);
        if (!planId) {
          insertDailyPlan.run(st.id, exp.date);
          const createdPlan = db.prepare('SELECT id FROM daily_plans WHERE st_id = ? AND date = ?').get(st.id, exp.date);
          if (createdPlan) {
            planId = createdPlan.id;
            planMap.set(exp.date, planId);
          }
        }
        if (!planId) {
          throw new Error(`Gagal menyiapkan jadwal harian untuk tanggal ${exp.date}.`);
        }
        updateExp.run(st.id, planId, exp.id, userId);
        updatedCount++;
      }

      db.exec('COMMIT;');
    } catch (txErr) {
      try { db.exec('ROLLBACK;'); } catch {}
      throw txErr;
    }

    res.json({ success: true, count: updatedCount, extended_to: extendedTo });
  } catch (err) {
    console.error('assign-to-st error:', err);
    res.status(500).json({ error: 'Gagal menautkan pengeluaran ke Surat Tugas.' });
  }
});

// Perbaiki tanggal nota Non-ST (OCR salah baca tanggal) tanpa membuka form penuh.
app.patch('/api/expenses/:id/date', (req, res) => {
  try {
    const userId = req.authUserId;
    const expenseId = Number(req.params.id);
    const { date } = req.body || {};

    if (!Number.isInteger(expenseId) || expenseId <= 0) {
      return res.status(400).json({ error: 'ID pengeluaran tidak valid.' });
    }
    if (!isValidIsoDate(date)) {
      return res.status(400).json({ error: 'Format tanggal tidak valid (gunakan YYYY-MM-DD).' });
    }
    const year = Number(String(date).slice(0, 4));
    if (year < 2000 || year > 2100) {
      return res.status(400).json({ error: 'Tahun tanggal tidak wajar (2000–2100).' });
    }

    const exp = db.prepare('SELECT * FROM visible_expenses WHERE id = ? AND user_id = ?').get(expenseId, userId);
    if (!exp) {
      return res.status(404).json({ error: 'Pengeluaran tidak ditemukan.' });
    }
    if (exp.st_id) {
      return res.status(400).json({
        error: 'Nota ini sudah tertaut ke Surat Tugas. Lepaskan tautannya dulu sebelum mengubah tanggal.',
        code: 'LINKED',
      });
    }

    // Nota UPD tidak boleh dipindah ke tanggal yang sudah punya UPD (mengikuti aturan ST di tanggal tujuan)
    if (isUpdCategory(exp.category)) {
      const updRule = resolveUpdRule(userId, date, { excludeId: expenseId });
      if (!updRule.allowed) {
        return res.status(400).json(buildUpdBlockedPayload(updRule));
      }
    }

    db.prepare('UPDATE expenses SET date = ? WHERE id = ? AND user_id = ?')
      .run(date, expenseId, userId);

    res.json({ success: true, expense_id: expenseId, date });
  } catch (err) {
    console.error('update expense date error:', err);
    res.status(500).json({ error: 'Gagal memperbarui tanggal pengeluaran.' });
  }
});

function deleteReceiptFile(receiptPath) {
  if (!receiptPath || typeof receiptPath !== 'string') return;
  if (!receiptPath.startsWith('/uploads/')) return;
  const ref = db.prepare('SELECT COUNT(*) AS cnt FROM expenses WHERE receipt_path = ?').get(receiptPath);
  if (ref && ref.cnt > 0) return;
  const rel = receiptPath.slice('/uploads/'.length).replace(/^\/+/, '');
  if (!rel || rel.includes('..')) return;
  const baseDir = path.resolve(UPLOAD_DIR);
  const fullPath = path.resolve(baseDir, rel);
  if (!fullPath.startsWith(baseDir + path.sep)) return;
  if (fs.existsSync(fullPath)) {
    try {
      fs.unlinkSync(fullPath);
    } catch (e) {
      console.warn(`Gagal menghapus file nota ${rel}:`, e.message);
    }
  }
}

// Status aturan UPD untuk banner/reminder di form (tanpa menyimpan apa pun)
app.get('/api/expenses/upd-status', (req, res) => {
  try {
    const userId = req.authUserId;
    const { date } = req.query;
    if (!isValidIsoDate(date)) {
      return res.status(400).json({ error: 'Tanggal tidak valid (gunakan YYYY-MM-DD).' });
    }
    const stId = req.query.st_id ? Number(req.query.st_id) : null;
    const excludeId = req.query.exclude_id ? Number(req.query.exclude_id) : 0;
    const rule = resolveUpdRule(userId, date, { stId, excludeId });
    res.json({ success: true, ...rule });
  } catch (err) {
    console.error('upd-status error:', err);
    res.status(500).json({ error: 'Gagal memeriksa aturan UPD.' });
  }
});

app.delete('/api/expenses/:id', (req, res) => {
  const userId = req.authUserId;
  const existing = db.prepare(`
    SELECT e.receipt_path, st.status AS st_status, st.raw_status AS st_raw_status
    FROM visible_expenses e
    LEFT JOIN visible_surat_tugas st ON st.id = e.st_id AND st.user_id = e.user_id
    WHERE e.id = ? AND e.user_id = ?
  `).get(req.params.id, userId);
  if (!existing) return res.status(404).json({ error: 'Pengeluaran tidak ditemukan' });
  if (existing.st_status && isStFinishedBackend({ status: existing.st_status, raw_status: existing.st_raw_status })) {
    return res.status(400).json({ error: 'Pengeluaran pada ST yang sudah selesai tidak dapat dihapus.' });
  }
  db.prepare('DELETE FROM expenses WHERE id = ? AND user_id = ?').run(req.params.id, userId);
  if (existing.receipt_path) {
    deleteReceiptFile(existing.receipt_path);
  }
  res.json({ success: true });
});

app.post('/api/expenses/bulk-delete', (req, res) => {
  const userId = req.authUserId;
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'Daftar ID pengeluaran tidak valid' });
  }
  const cleanIds = ids.map(id => Number(id)).filter(id => Number.isInteger(id) && id > 0);
  if (cleanIds.length === 0) {
    return res.status(400).json({ error: 'Tidak ada ID valid untuk dihapus' });
  }

  try {
    db.exec('BEGIN IMMEDIATE');
    const placeholders = cleanIds.map(() => '?').join(',');
    const rows = db.prepare(`
      SELECT e.id, e.receipt_path, st.status AS st_status, st.raw_status AS st_raw_status
      FROM visible_expenses e
      LEFT JOIN visible_surat_tugas st ON st.id = e.st_id AND st.user_id = e.user_id
      WHERE e.user_id = ? AND e.id IN (${placeholders})
    `).all(userId, ...cleanIds);
    const blocked = rows.find(r => r.st_status && isStFinishedBackend({ status: r.st_status, raw_status: r.st_raw_status }));
    if (blocked) {
      db.exec('ROLLBACK');
      return res.status(400).json({ error: 'Sebagian pengeluaran berada pada ST yang sudah selesai dan tidak dapat dihapus.' });
    }
    const result = db.prepare(`DELETE FROM expenses WHERE user_id = ? AND id IN (
      SELECT id FROM visible_expenses WHERE user_id = ? AND id IN (${placeholders})
    )`).run(userId, userId, ...cleanIds);
    db.exec('COMMIT');
    rows.forEach(r => deleteReceiptFile(r.receipt_path));
    res.json({ success: true, deletedCount: result.changes });
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    res.status(500).json({ error: 'Gagal menghapus pengeluaran terpilih.' });
  }
});

// Update single expense (Bisa ganti ST, WO, Tanggal, Kategori, Nominal, dll)
app.put('/api/expenses/:id', upload.single('receipt'), (req, res) => {
  const userId = req.authUserId;
  const cleanupTempUpload = () => {
    if (req.file?.path && fs.existsSync(req.file.path)) {
      try { fs.unlinkSync(req.file.path); } catch {}
    }
  };
  const { category, amount, keterangan, wo_number, date, st_id } = req.body || {};
  const expenseId = req.params.id;
  let updNotice = null;

  if (req.file && !validateUploadedFileMagic(req.file)) {
    cleanupTempUpload();
    return res.status(400).json({ error: 'Isi file unggahan tidak sesuai dengan format gambar/PDF yang diizinkan.' });
  }

  const existing = db.prepare('SELECT * FROM visible_expenses WHERE id = ? AND user_id = ?').get(expenseId, userId);
  if (!existing) {
    cleanupTempUpload();
    return res.status(404).json({ error: 'Pengeluaran tidak ditemukan' });
  }

  // Optimistic locking: klien mengirim versi yang dipegangnya. Kalau sudah
  // berubah (diedit perangkat lain), tolak agar tidak saling menimpa.
  const expectedVersion = req.body?.expected_updated_at;
  if (expectedVersion !== undefined && expectedVersion !== null && String(expectedVersion) !== '') {
    const currentVersion = String(existing.updated_at || '');
    if (currentVersion && String(expectedVersion) !== currentVersion) {
      cleanupTempUpload();
      return res.status(409).json({
        error: 'Nota ini sudah diubah dari perangkat lain. Muat ulang dulu, lalu ulangi perubahan Anda.',
        code: 'VERSION_CONFLICT',
        current: {
          id: existing.id,
          amount: existing.amount,
          category: existing.category,
          keterangan: existing.keterangan,
          date: existing.date,
          updated_at: existing.updated_at,
        },
      });
    }
  }
  if (existing.st_id) {
    const oldSt = db.prepare('SELECT status, raw_status FROM visible_surat_tugas WHERE id = ? AND user_id = ?').get(existing.st_id, userId);
    if (oldSt && isStFinishedBackend(oldSt)) {
      cleanupTempUpload();
      return res.status(400).json({ error: 'Pengeluaran pada ST yang sudah selesai tidak dapat diubah.' });
    }
  }

  let cleanAmount = existing.amount;
  if (amount !== undefined && amount !== null && amount !== '') {
    const parsedAmt = Number(amount);
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      cleanupTempUpload();
      return res.status(400).json({ error: 'Nominal pengeluaran harus lebih dari Rp 0.' });
    }
    cleanAmount = Math.round(parsedAmt);
  }

  const newCategory = category !== undefined ? String(category).trim() : existing.category;
  if (!newCategory) {
    cleanupTempUpload();
    return res.status(400).json({ error: 'Kategori pengeluaran tidak valid.' });
  }
  const newDate = date !== undefined ? String(date).trim() : existing.date;
  if (!isValidIsoDate(newDate)) {
    cleanupTempUpload();
    return res.status(400).json({ error: 'Format tanggal tidak valid (gunakan YYYY-MM-DD).' });
  }
  const newYear = Number(newDate.slice(0, 4));
  if (newYear < 2000 || newYear > 2100) {
    cleanupTempUpload();
    return res.status(400).json({ error: 'Tahun tanggal tidak wajar (2000–2100).' });
  }

  // Evaluasi st_id: bisa dipindahkan ke ST lain atau dilepas ke non-ST (null)
  let targetStId = existing.st_id;
  if (st_id !== undefined) {
    if (st_id === null || st_id === '' || st_id === 'null' || st_id === 'undefined') {
      targetStId = null;
    } else {
      const parsedTarget = parseInt(String(st_id), 10);
      if (!Number.isInteger(parsedTarget) || parsedTarget <= 0) {
        cleanupTempUpload();
        return res.status(400).json({ error: 'ID Surat Tugas tujuan tidak valid.' });
      }
      targetStId = parsedTarget;
    }
  }

  if (targetStId) {
    const targetSt = db.prepare('SELECT id, st_number, start_date, end_date, status, raw_status FROM visible_surat_tugas WHERE id = ? AND user_id = ?').get(targetStId, userId);
    if (!targetSt) {
      cleanupTempUpload();
      return res.status(404).json({ error: 'Surat Tugas tujuan tidak ditemukan' });
    }
    if (isStFinishedBackend(targetSt)) {
      cleanupTempUpload();
      return res.status(400).json({ error: 'Surat Tugas tujuan sudah selesai dan tidak dapat diubah.' });
    }
    // Periode hanya divalidasi saat tanggal/ST berubah: nota lama (mis. import portal)
    // tetap boleh diperbaiki keterangannya tanpa dipaksa pindah ke Non-ST.
    const dateChanged = newDate !== existing.date;
    const stChanged = Number(targetStId) !== Number(existing.st_id);
    if (dateChanged || stChanged) {
      const periodIssue = stPeriodViolation(targetSt, newDate);
      if (periodIssue) {
        cleanupTempUpload();
        return res.status(periodIssue.status).json(periodIssue.body);
      }
    }
    const declaredConflict = findDeclaredDateConflict(userId, [newDate]);
    if (declaredConflict) {
      cleanupTempUpload();
      return res.status(400).json({
        error: `Tanggal ${formatDateDMY(newDate)} sudah pernah dideklarasikan di ST ${declaredConflict.st_number} (${declaredConflict.status}). Ubah ke Non-ST jika tetap ingin mencatat pengeluaran ini.`,
        declaredConflict,
      });
    }
  }

  let receipt_path = existing.receipt_path;
  let targetDailyPlanId = null;

  // Ganti nota pada pengeluaran yang sudah ada: file baru juga diperiksa agar
  // satu nota tidak bisa ditempel ke dua pengeluaran berbeda.
  let newReceiptHash = existing.receipt_hash || '';
  let newDuplicateOfId = existing.duplicate_of_id || null;
  if (req.file) {
    const candidateHash = sha256OfFile(req.file.path);
    // File yang sama dengan yang sudah menempel di baris ini bukan duplikat baru.
    const dup = candidateHash && candidateHash !== (existing.receipt_hash || '')
      ? findDuplicateReceipt({ hash: candidateHash, userId, excludeId: expenseId })
      : null;
    if (dup && !isDuplicateAckRequested(req.body)) {
      cleanupTempUpload();
      return res.status(409).json(buildDuplicateReceiptPayload(dup));
    }
    newReceiptHash = candidateHash;
    if (dup) newDuplicateOfId = dup.expense_id;
  }
  db.exec('BEGIN IMMEDIATE;');
  try {
    if (isUpdCategory(newCategory)) {
      const updRule = resolveUpdRule(userId, newDate, { stId: targetStId, excludeId: expenseId });
      if (!updRule.allowed) {
        db.exec('ROLLBACK;');
        cleanupTempUpload();
        return res.status(400).json(buildUpdBlockedPayload(updRule));
      }
      if (updRule.reminder) updNotice = updRule;
    }

    if (targetStId && newDate) {
      let matchedPlan = db.prepare('SELECT id FROM daily_plans WHERE st_id = ? AND date = ?').get(targetStId, newDate);
      if (!matchedPlan) {
        db.prepare('INSERT OR IGNORE INTO daily_plans (st_id, date, upd_amount) VALUES (?, ?, 0)').run(targetStId, newDate);
        matchedPlan = db.prepare('SELECT id FROM daily_plans WHERE st_id = ? AND date = ?').get(targetStId, newDate);
      }
      targetDailyPlanId = matchedPlan ? matchedPlan.id : null;
    }

    if (req.file) {
      receipt_path = renameReceiptFile(req.file, { userId, date: newDate, category: newCategory, amount: cleanAmount });
    }

    const targetManualNonSt = targetStId === null
      ? (st_id !== undefined ? 1 : (existing.is_manual_non_st ? 1 : 0))
      : 0;

    db.prepare(`
      UPDATE expenses 
      SET st_id = ?, category = ?, amount = ?, keterangan = ?, wo_number = ?, date = ?, daily_plan_id = ?, receipt_path = ?, receipt_hash = ?, duplicate_of_id = ?, is_manual_non_st = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND user_id = ?
    `).run(
      targetStId,
      newCategory,
      cleanAmount,
      keterangan !== undefined ? keterangan : existing.keterangan,
      wo_number !== undefined ? wo_number : existing.wo_number,
      newDate,
      targetDailyPlanId,
      receipt_path,
      newReceiptHash,
      newDuplicateOfId,
      targetManualNonSt,
      expenseId,
      userId
    );
    db.exec('COMMIT;');
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch {}
    if (req.file && receipt_path && receipt_path !== existing.receipt_path) {
      deleteReceiptFile(receipt_path);
    } else {
      cleanupTempUpload();
    }
    return res.status(500).json({ error: 'Gagal memperbarui pengeluaran.' });
  }

  if (req.file && existing.receipt_path && existing.receipt_path !== receipt_path) {
    deleteReceiptFile(existing.receipt_path);
  }

  res.json({ success: true, ...(updNotice ? { upd_notice: updNotice } : {}) });
});

// ==================== SUMMARY & WO ANALYSIS ====================
app.get('/api/st/:id/analysis', (req, res) => {
  const userId = req.authUserId;
  const stId = req.params.id;
  const st = db.prepare('SELECT id FROM visible_surat_tugas WHERE id = ? AND user_id = ?').get(stId, userId);
  if (!st) return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });

  // Breakdown by WO
  const woSummary = db.prepare(`
    SELECT 
      CASE WHEN wo_number IS NULL OR wo_number = '' THEN 'Tanpa WO (Overhead)' ELSE wo_number END as wo,
      SUM(amount) as total_amount,
      COUNT(*) as count_items
    FROM visible_expenses
    WHERE st_id = ? AND user_id = ?
    GROUP BY wo
    ORDER BY total_amount DESC
  `).all(stId, userId);

  // Breakdown by Category
  const catSummary = db.prepare(`
    SELECT category, SUM(amount) as total_amount, COUNT(*) as count_items
    FROM visible_expenses
    WHERE st_id = ? AND user_id = ?
    GROUP BY category
    ORDER BY total_amount DESC
  `).all(stId, userId);

  res.json({ by_wo: woSummary, by_category: catSummary });
});

// ==================== EKSPOR CSV / EXCEL ====================
function csvEscape(val) {
  let raw = String(val === undefined || val === null ? '' : val);
  if (/^[=+\-@\t\r]/.test(raw)) {
    raw = `'${raw}`;
  }
  const s = raw.replace(/"/g, '""');
  return `"${s}"`;
}

app.get('/api/st/:id/export-csv', (req, res) => {
  const userId = req.authUserId;
  const stId = req.params.id;
  const st = db.prepare('SELECT * FROM visible_surat_tugas WHERE id = ? AND user_id = ?').get(stId, userId);
  if (!st) return res.status(404).send('ST not found');

  const expenses = db.prepare(`
    SELECT e.date, e.category, e.amount, e.keterangan, e.wo_number
    FROM visible_expenses e
    WHERE e.st_id = ? AND e.user_id = ?
    ORDER BY e.date ASC, e.id ASC
  `).all(stId, userId);

  const rows = expenses.map(r => ({
    date: r.date,
    category: r.category,
    amount: Number(r.amount) || 0,
    keterangan: r.keterangan || '',
    wo_number: r.wo_number || '-',
  }));

  if (!isStFinishedBackend(st)) {
    const updExpenseDates = new Set(
      expenses
        .filter(e => {
          const c = String(e.category || '').toUpperCase();
          const k = String(e.keterangan || '').toUpperCase();
          return c.includes('UPD') || c.includes('UPAH PERJALANAN DINAS') || k.includes('UPD') || k.includes('UPAH PERJALANAN DINAS');
        })
        .map(e => e.date)
    );
    const plans = db.prepare(`
      SELECT date, wo_number, job_description, upd_amount
      FROM daily_plans
      WHERE st_id = ?
      ORDER BY date ASC
    `).all(stId);
    for (const p of plans) {
      const updAmt = Number(p.upd_amount) || 0;
      if (updAmt > 0 && !updExpenseDates.has(p.date)) {
        rows.push({
          date: p.date,
          category: 'Upah Perjalanan Dinas',
          amount: updAmt,
          keterangan: p.job_description || (updAmt >= 100000 ? 'UPD FULL' : 'UPD'),
          wo_number: p.wo_number || '-',
        });
      }
    }
    rows.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }

  let csv = `Nomor ST,${csvEscape(st.st_number)}\n`;
  csv += `Nama Tugas,${csvEscape(st.title)}\n`;
  csv += `Uang Muka,${Number(st.advance_money) || 0}\n\n`;
  csv += `Tanggal,Kategori,Nominal,Keterangan,Nomor WO\n`;

  rows.forEach(row => {
    csv += `${csvEscape(row.date)},${csvEscape(row.category)},${row.amount},${csvEscape(row.keterangan)},${csvEscape(row.wo_number || '-')}\n`;
  });

  const safeFilenameSt = String(st.st_number || 'ST').replace(/[^a-zA-Z0-9._-]+/g, '_');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="Rekap_ST_${safeFilenameSt}.csv"`);
  res.send(csv);
});

// Audit read-only: nota yang tanggalnya di luar periode ST.
// Tidak mengubah data apa pun — dipakai untuk verifikasi ke portal BP.
app.get('/api/st/:id/period-audit', (req, res) => {
  const userId = req.authUserId;
  const stId = Number(req.params.id);
  if (!Number.isInteger(stId) || stId <= 0) {
    return res.status(400).json({ error: 'ID Surat Tugas tidak valid.' });
  }
  const st = db.prepare(`
    SELECT id, st_number, title, start_date, end_date, status, raw_status
    FROM visible_surat_tugas WHERE id = ? AND user_id = ?
  `).get(stId, userId);
  if (!st) return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });

  const rows = db.prepare(`
    SELECT id, date, category, amount, keterangan, wo_number, receipt_path, created_at
    FROM visible_expenses
    WHERE st_id = ? AND user_id = ? AND (date < ? OR date > ?)
    ORDER BY date ASC, id ASC
  `).all(stId, userId, st.start_date, st.end_date);

  const beforeStart = rows.filter(r => r.date < st.start_date);
  const afterEnd = rows.filter(r => r.date > st.end_date);
  const totalAmount = rows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
  const sumOf = (list) => list.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);

  if (String(req.query.format || '').toLowerCase() === 'csv') {
    const safe = String(st.st_number || 'ST').replace(/[^a-zA-Z0-9._-]+/g, '_');
    let csv = `Nomor ST,${csvEscape(st.st_number)}\n`;
    csv += `Periode,${csvEscape(st.start_date)} s/d ${csvEscape(st.end_date)}\n`;
    csv += `Jumlah Nota Di Luar Periode,${rows.length}\n`;
    csv += `Total Nominal,${totalAmount}\n\n`;
    csv += `Tanggal,Kategori,Nominal,Keterangan,Nomor WO,Posisi\n`;
    rows.forEach((r) => {
      csv += `${csvEscape(r.date)},${csvEscape(r.category)},${Number(r.amount) || 0},${csvEscape(r.keterangan || '')},${csvEscape(r.wo_number || '-')},${r.date < st.start_date ? 'sebelum mulai' : 'setelah akhir'}\n`;
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="Audit_Periode_ST_${safe}.csv"`);
    return res.send(csv);
  }

  res.json({
    success: true,
    st: {
      id: st.id,
      st_number: st.st_number,
      title: st.title,
      start_date: st.start_date,
      end_date: st.end_date,
      status: st.status,
    },
    count: rows.length,
    total_amount: totalAmount,
    before_start: { count: beforeStart.length, total_amount: sumOf(beforeStart) },
    after_end: { count: afterEnd.length, total_amount: sumOf(afterEnd) },
    items: rows,
  });
});

// Cek kelengkapan data deklarasi (khusus ST dengan wo_required)
app.get('/api/st/:id/check-completeness', (req, res) => {
  const userId = req.authUserId;
  const stId = Number(req.params.id);
  const st = db.prepare('SELECT id, wo_required FROM visible_surat_tugas WHERE id = ? AND user_id = ?').get(stId, userId);
  if (!st) return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });
  if (st.wo_required === 0 || st.wo_required === false) {
    return res.json({ missingWo: [], missingReceipt: [] });
  }
  const exps = db.prepare(`SELECT *, date AS dayDate, keterangan AS description FROM visible_expenses
    WHERE st_id = ? AND user_id = ? ORDER BY date ASC, id ASC`).all(stId, userId);
  const missingWo = exps.filter(e => !e.wo_number || !String(e.wo_number).trim());
  const missingReceipt = exps.filter(e => {
    const cat = (e.category || '').trim();
    const desc = (e.description || '').trim();
    const isUpd = /\bupd\b|upah\s*perjalanan\s*dinas/i.test(cat) || /\bupd\b|upah\s*perjalanan\s*dinas/i.test(desc);
    return !isUpd && !e.receipt_path;
  });
  res.json({ missingWo, missingReceipt });
});

// Trigger deklarasi otomatis ke Bitrix24 (masuk antrean background)
app.post('/api/st/:id/declare', jobSubmitLimiter, (req, res) => {
  const userId = req.authUserId;
  const stId = Number(req.params.id);
  const st = db.prepare('SELECT id, st_number, start_date, end_date, status FROM visible_surat_tugas WHERE id = ? AND user_id = ?').get(stId, userId);
  if (!st) return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });

  const stStatus = (st.status || '').toUpperCase();
  if (stStatus === 'ON_PROGRESS' || stStatus === 'DECLARED' || stStatus === 'CLOSED') {
    return res.status(400).json({
      error: 'Surat Tugas sedang dalam proses verifikasi atau sudah dideklarasikan. Tidak dapat deklarasi ulang kecuali direvisi/reject oleh admin.',
    });
  }

  const exps = db.prepare(`
    SELECT e.date, e.category, e.wo_number, e.keterangan, e.receipt_path,
           w.job_description AS wo_job_description, w.unit_model AS wo_unit_model,
           w.serial_number AS wo_serial_number, w.customer AS wo_customer
    FROM visible_expenses e
    LEFT JOIN work_orders w ON e.wo_number = w.wo_number AND w.user_id = ?
    WHERE e.st_id = ? AND e.user_id = ?
  `).all(userId, stId, userId);
  const missingKet = exps.filter(e => {
    const woDetail = [e.wo_job_description, e.wo_unit_model, e.wo_serial_number].filter(Boolean).join(' ');
    const woContext = [woDetail, e.wo_customer].filter(Boolean).join(' - ');
    return !((e.keterangan || '').trim() || woContext);
  });
  if (missingKet.length > 0) {
    return res.status(400).json({
      error: `Deklarasi ditolak: ${missingKet.length} pengeluaran belum memiliki keterangan maupun data WO untuk fallback.`,
    });
  }

  const stExpDates = exps.map((e) => e.date).filter(Boolean);
  const stPlanDates = db.prepare('SELECT DISTINCT date FROM daily_plans WHERE st_id = ? AND date IS NOT NULL').all(stId).map((r) => r.date);
  const declaredConflict = findDeclaredDateConflict(userId, Array.from(new Set([...stExpDates, ...stPlanDates])), stId);
  if (declaredConflict) {
    return res.status(400).json({
      error: `Deklarasi ditolak: tanggal ${formatDateDMY(declaredConflict.date)} sudah pernah dideklarasikan di ST ${declaredConflict.st_number} (${declaredConflict.status}). Lepas atau ubah item tanggal tersebut ke Non-ST terlebih dahulu.`,
      declaredConflict,
    });
  }

  const autoSubmit = Boolean(req.body?.autoSubmit);
  try {
    const jobInfo = enqueueDeclarationJob(stId, userId, autoSubmit, Boolean(req.body?.force_retry));
    // Peringatan (non-blocking): nota hasil import portal boleh berada di luar periode,
    // tapi user perlu tahu apa yang ikut terkirim saat deklarasi.
    const outOfPeriod = db.prepare(`
      SELECT COUNT(*) AS cnt FROM visible_expenses
      WHERE st_id = ? AND user_id = ? AND (date < ? OR date > ?)
    `).get(stId, userId, st.start_date, st.end_date);
    const periodWarnings = Number(outOfPeriod?.cnt || 0) > 0
      ? { out_of_period_count: Number(outOfPeriod.cnt), start_date: st.start_date, end_date: st.end_date }
      : null;
    res.json({ success: true, ...jobInfo, ...(periodWarnings ? { period_warnings: periodWarnings } : {}) });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      error: err.message || 'Gagal memasukkan job deklarasi ke antrean.',
      code: err.code || undefined,
      job_id: err.jobId || undefined,
    });
  }
});

// Cek status job deklarasi
app.get('/api/jobs/:jobId', (req, res) => {
  const userId = req.authUserId;
  const job = getJobStatus(Number(req.params.jobId), userId);
  if (!job) return res.status(404).json({ error: 'Job tidak ditemukan.' });
  res.json(job);
});

// Global error handler agar error Multer, CORS, JSON parse, dll. mengembalikan JSON yang rapi
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);

  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE'
      ? 'Ukuran file terlalu besar. Maksimal 5 MB.'
      : `Gagal upload file: ${err.message}`;
    return res.status(400).json({ error: msg });
  }

  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'Format payload JSON tidak valid.' });
  }

  const statusCode = err.statusCode || err.status || 500;
  const safeStatus = statusCode >= 400 && statusCode < 600 ? statusCode : 500;
  console.error('[Express Error]', err.message || err);
  res.status(safeStatus).json({
    error: safeStatus >= 500 ? 'Terjadi kesalahan pada server.' : (err.message || 'Permintaan tidak valid.')
  });
});

let stopSyncSchedulers = () => {};

// Bind ke loopback: satu-satunya pintu dari internet adalah Caddy (TLS + WAF).
// Sebelumnya 0.0.0.0 sehingga app bisa dijangkau langsung tanpa TLS bila firewall berubah.
const LISTEN_HOST = process.env.HOST || '127.0.0.1';
const server = app.listen(PORT, LISTEN_HOST, () => {
  console.log(`[ST Server] Running on http://${LISTEN_HOST}:${PORT}`);
  if (process.env.DISABLE_SCHEDULERS !== '1') {
    stopSyncSchedulers = startSyncSchedulers({ db, executeUserSync });
  }
});

let isShuttingDown = false;
async function gracefulShutdown(signal, exitCode = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[ST Server] Menerima ${signal}, memulai graceful shutdown...`);

  const forceExitTimer = setTimeout(() => {
    console.error('[ST Server] Shutdown timeout, memaksa keluar.');
    process.exit(1);
  }, 10000);
  if (typeof forceExitTimer.unref === 'function') forceExitTimer.unref();

  stopSyncSchedulers();
  stopMaintenance();

  await new Promise((resolve) => {
    server.close(() => resolve());
  });

  await closeSharedBrowser();
  checkpointWal('TRUNCATE');
  try {
    db.close();
  } catch (err) {
    console.warn('[Database] Gagal menutup DB saat shutdown:', err.message);
  }

  console.log('[ST Server] Shutdown selesai dengan rapi.');
  process.exit(exitCode);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT', 0));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM', 0));
process.on('unhandledRejection', (reason) => {
  console.error('[Unhandled Rejection]', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[Uncaught Exception]', err);
  void gracefulShutdown('uncaughtException', 1);
});
