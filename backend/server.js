import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import { fileURLToPath } from 'url';
import { db, initDatabase, checkpointWal } from './db.js';
import { encryptSecret, decryptSecret, signToken, verifyToken } from './crypto-utils.js';
import { syncBitrixData, fetchWorkOrdersFromBP, authenticateBP } from './bp-sync.js';
import { enqueueDeclarationJob, getJobStatus, recoverStaleJobs } from './job-queue.js';
import { getOccupiedRanges, checkDateOverlap, formatDateDMY } from './date-lock.js';
import { closeSharedBrowser } from './bitrix-autofill.js';
import { startMaintenanceScheduler } from './maintenance.js';
import { httpCompression } from './http-compression.js';
import {
  registerSseClient,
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

// Multer storage
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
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
recoverStaleJobs();
const stopMaintenance = startMaintenanceScheduler(UPLOAD_DIR);

const app = express();
const PORT = Number(process.env.PORT || 3005);

const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'http://localhost:3005,http://127.0.0.1:3005,https://st.bisabaca.web.id,https://st.bpservice.web.id')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

app.use(httpCompression());
app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
    const err = new Error('Origin tidak diizinkan oleh CORS');
    err.statusCode = 403;
    return cb(err);
  }
}));
app.use(express.json({ limit: '2mb' }));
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
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d' }));

app.get('/api/health', (req, res) => {
  try {
    db.prepare('SELECT 1').get();
    res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
  } catch (err) {
    res.status(500).json({ status: 'error', error: err.message });
  }
});

// Auth middleware for all /api/* routes except /api/auth/login and /api/health
app.use('/api', (req, res, next) => {
  if (req.path === '/auth/login' || req.path === '/health') return next();
  const authHeader = req.headers.authorization || '';
  const headerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const queryToken = (req.path === '/events' && typeof req.query?.token === 'string') ? req.query.token.trim() : '';
  const token = headerToken || queryToken;
  const payload = verifyToken(token);
  if (!payload || !payload.userId) {
    return res.status(401).json({ error: 'Sesi tidak valid atau telah berakhir. Silakan login ulang.' });
  }
  req.authUserId = Number(payload.userId);
  req.headers['x-user-id'] = String(req.authUserId);
  next();
});

// Server-Sent Events stream untuk push update real-time saat aplikasi dibuka
app.get('/api/events', (req, res) => {
  registerSseClient(req.authUserId, res);
});

// Current session user helper (for demo, defaults to first user)
const DEFAULT_USER_ID = 1;

// ==================== SURAT TUGAS API ====================
app.get('/api/st', (req, res) => {
  const limit = req.query.limit ? parseInt(req.query.limit) : null;
  let q = `
    SELECT st.*, 
      COALESCE((SELECT SUM(amount) FROM expenses WHERE st_id = st.id), 0) as total_expenses,
      (SELECT COUNT(*) FROM daily_plans WHERE st_id = st.id) as total_days
    FROM surat_tugas st
    WHERE user_id = ?
    ORDER BY start_date DESC
  `;
  if (limit) {
    q += ` LIMIT ${limit}`;
  }
  const userId = req.authUserId || DEFAULT_USER_ID;
  const stList = db.prepare(q).all(userId);
  res.json(stList);
});

app.get('/api/st/occupied-dates', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
  const excludeStId = req.query.exclude_st_id || null;
  const ranges = getOccupiedRanges(userId, excludeStId);
  res.json({ occupied: ranges });
});

app.post('/api/st', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
  const { st_number, title, advance_money, start_date, end_date } = req.body;
  if (!st_number || !start_date || !end_date) {
    return res.status(400).json({ error: 'Data Surat Tugas tidak lengkap.' });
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

  const result = db.prepare(`
    INSERT INTO surat_tugas (user_id, st_number, title, advance_money, start_date, end_date)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(userId, st_number.trim(), title || `Dinas ${st_number}`, advance_money || 0, start_date, end_date);

  const stId = result.lastInsertRowid;

  // Auto generate daily plans between start_date and end_date
  const curr = new Date(start_date);
  const end = new Date(end_date);
  const insertDaily = db.prepare(`
    INSERT OR IGNORE INTO daily_plans (st_id, date, upd_amount)
    VALUES (?, ?, ?)
  `);

  while (curr <= end) {
    const dStr = curr.toISOString().split('T')[0];
    insertDaily.run(stId, dStr, 0);
    curr.setDate(curr.getDate() + 1);
  }

  // Otomatis tautkan transaksi non-ST yang masuk dalam rentang ST ini
  const autoLinkedCount = autoLinkUnassignedExpensesToSt(stId);

  res.json({ success: true, st_id: stId, auto_linked_count: autoLinkedCount });
});

// Extend tanggal akhir ST & auto-generate daily_plans untuk planning deklarasi
app.post('/api/st/:id/extend', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
  const stId = Number(req.params.id);
  const { new_end_date } = req.body;
  if (!new_end_date) {
    return res.status(400).json({ error: 'Tanggal akhir baru (new_end_date) wajib diisi.' });
  }

  const st = db.prepare('SELECT * FROM surat_tugas WHERE id = ? AND user_id = ?').get(stId, userId);
  if (!st) {
    return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });
  }

  if (new_end_date < st.start_date) {
    return res.status(400).json({
      error: `Tanggal akhir baru (${formatDateDMY(new_end_date)}) tidak boleh lebih awal dari tanggal mulai (${formatDateDMY(st.start_date)}).`,
    });
  }

  const overlap = checkDateOverlap(st.user_id, st.start_date, new_end_date, st.id);
  if (overlap) {
    return res.status(409).json({
      error: `Tidak dapat extend ke ${formatDateDMY(new_end_date)} karena bertabrakan dengan ST ${overlap.st_number} (${formatDateDMY(overlap.start_date)} s/d ${formatDateDMY(overlap.end_date)}, Status: ${overlap.status}).`,
      overlap,
    });
  }

  db.prepare('UPDATE surat_tugas SET end_date = ? WHERE id = ?').run(new_end_date, st.id);

  // Auto-generate daily_plans untuk tanggal-tanggal baru
  const curr = new Date(st.start_date + 'T00:00:00');
  const end = new Date(new_end_date + 'T00:00:00');
  const insertDaily = db.prepare(`
    INSERT OR IGNORE INTO daily_plans (st_id, date, upd_amount)
    VALUES (?, ?, 132500)
  `);
  let addedDays = 0;
  while (curr <= end) {
    const iso = curr.toISOString().slice(0, 10);
    const info = insertDaily.run(st.id, iso);
    if (info.changes > 0) addedDays++;
    curr.setDate(curr.getDate() + 1);
  }

  const autoLinkedCount = autoLinkUnassignedExpensesToSt(st.id);
  const updatedSt = db.prepare('SELECT * FROM surat_tugas WHERE id = ?').get(st.id);

  res.json({
    success: true,
    st: updatedSt,
    added_days: addedDays,
    auto_linked_count: autoLinkedCount,
  });
});

app.get('/api/st/:id', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
  const st = db.prepare('SELECT * FROM surat_tugas WHERE id = ? AND user_id = ?').get(req.params.id, userId);
  if (!st) return res.status(404).json({ error: 'ST tidak ditemukan' });

  const days = db.prepare(`
    SELECT dp.*, 
      COALESCE((SELECT SUM(amount) FROM expenses WHERE daily_plan_id = dp.id), 0) as day_expenses
    FROM daily_plans dp
    WHERE dp.st_id = ?
    ORDER BY dp.date DESC
  `).all(st.id);

  const totalExpense = db.prepare('SELECT SUM(amount) as total FROM expenses WHERE st_id = ?').get(st.id)?.total || 0;

  res.json({ st, days, total_expenses: totalExpense });
});

// Fungsi otomatis tautkan transaksi non-ST (st_id IS NULL) ke ST yang sesuai periodenya
function autoLinkUnassignedExpensesToSt(stId) {
  const st = db.prepare('SELECT * FROM surat_tugas WHERE id = ?').get(stId);
  if (!st) return 0;

  // Dapatkan seluruh daily plans untuk ST ini
  const plans = db.prepare('SELECT id, date, wo_number FROM daily_plans WHERE st_id = ?').all(stId);
  const planMap = new Map();
  plans.forEach(p => planMap.set(p.date, p));

  // Ambil transaksi non-ST milik user yang sama yang tanggalnya masuk dalam rentang ST ini
  const unassigned = db.prepare(`
    SELECT * FROM expenses 
    WHERE user_id = ? AND st_id IS NULL AND date >= ? AND date <= ?
  `).all(st.user_id, st.start_date, st.end_date);

  const insertPlan = db.prepare('INSERT OR IGNORE INTO daily_plans (st_id, date, upd_amount) VALUES (?, ?, 0)');
  const updateExp = db.prepare('UPDATE expenses SET st_id = ?, daily_plan_id = ?, wo_number = CASE WHEN wo_number IS NULL OR wo_number = \'\' THEN ? ELSE wo_number END WHERE id = ?');

  let count = 0;
  for (const exp of unassigned) {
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
  return count;
}
app.put('/api/daily-plan/:id', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
  const { wo_number, job_description, customer, upd_amount } = req.body;
  const result = db.prepare(`
    UPDATE daily_plans 
    SET wo_number = ?, job_description = ?, customer = ?, upd_amount = ?
    WHERE id = ? AND st_id IN (SELECT id FROM surat_tugas WHERE user_id = ?)
  `).run(wo_number || '', job_description || '', customer || '', upd_amount !== undefined ? upd_amount : 132500, req.params.id, userId);
  if (result.changes === 0) return res.status(404).json({ error: 'Daily plan tidak ditemukan.' });
  res.json({ success: true });
});

// Auto-create or update daily plan by date & ST
app.post('/api/daily-plan', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
  const { st_id, date, wo_number, job_description, customer, upd_amount } = req.body;
  if (!st_id || !date) {
    return res.status(400).json({ error: 'st_id dan date wajib diisi' });
  }

  const st = db.prepare('SELECT user_id, start_date, end_date FROM surat_tugas WHERE id = ? AND user_id = ?').get(st_id, userId);
  if (!st) {
    return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });
  }

  const overlap = checkDateOverlap(st.user_id, date, date, st_id);
  if (overlap) {
    return res.status(409).json({
      error: `Tanggal ${formatDateDMY(date)} sudah terpakai di ST ${overlap.st_number} (${formatDateDMY(overlap.start_date)} s/d ${formatDateDMY(overlap.end_date)}, Status: ${overlap.status}).`,
      overlap,
    });
  }

  // Insert or update
  db.prepare(`
    INSERT INTO daily_plans (st_id, date, wo_number, job_description, customer, upd_amount)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(st_id, date) DO UPDATE SET
      wo_number = excluded.wo_number,
      job_description = excluded.job_description,
      customer = excluded.customer,
      upd_amount = excluded.upd_amount
  `).run(
    st_id,
    date,
    wo_number || '',
    job_description || '',
    customer || '',
    upd_amount !== undefined ? upd_amount : 132500
  );

  // Perbarui rentang start_date dan end_date ST jika tanggal ini memperluas periode dinas
  let newStart = st.start_date;
  let newEnd = st.end_date;
  if (date < newStart) newStart = date;
  if (date > newEnd) newEnd = date;
  if (newStart !== st.start_date || newEnd !== st.end_date) {
    db.prepare('UPDATE surat_tugas SET start_date = ?, end_date = ? WHERE id = ?').run(newStart, newEnd, st_id);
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
  const userId = req.authUserId || DEFAULT_USER_ID;
  const includeClosed = req.query.include_closed === 'true';
  const query = includeClosed
    ? `SELECT * FROM work_orders 
       WHERE wo_number != 'Worktime' AND user_id = ?
       ORDER BY ${WO_ORDER_BY}`
    : `SELECT * FROM work_orders 
       WHERE wo_number != 'Worktime' AND user_id = ?
       ORDER BY ${WO_ORDER_BY}
       LIMIT 200`;
  const wos = db.prepare(query).all(userId);
  res.json(wos);
});

app.post('/api/wo', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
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
app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: 'Username dan password Apps BP wajib diisi' });
  }

  const cleanUser = username.trim();
  let cookies;
  try {
    cookies = await authenticateBP(cleanUser, password);
  } catch (err) {
    return res.status(401).json({ error: 'Login Apps Bina Pertiwi gagal: ' + (err.message || 'Kredensial tidak valid') });
  }

  let user = db.prepare(`
    SELECT id, username, fullname, nrp, dept, bp_login
    FROM users
    WHERE username = ? OR bp_login = ?
    ORDER BY CASE WHEN username = ? THEN 0 ELSE 1 END ASC, id ASC
    LIMIT 1
  `).get(cleanUser, cleanUser, cleanUser);

  try {
    const encryptedPass = encryptSecret(password);
    if (!user) {
      const info = db.prepare('INSERT INTO users (username, fullname, bp_login, bp_password, bp_cookies) VALUES (?, ?, ?, ?, ?)').run(
        cleanUser,
        cleanUser,
        cleanUser,
        encryptedPass,
        cookies || null
      );
      user = { id: info.lastInsertRowid, username: cleanUser, fullname: cleanUser, nrp: cleanUser, dept: '', bp_login: cleanUser };
    } else {
      db.prepare("UPDATE users SET bp_login = ?, bp_password = ?, bp_cookies = ?, fullname = COALESCE(NULLIF(fullname, ''), ?) WHERE id = ?").run(
        cleanUser,
        encryptedPass,
        cookies || null,
        cleanUser,
        user.id
      );
    }

    clearUserAuthError(user.id);
    const token = signToken({ userId: user.id, username: user.username });
    res.json({
      success: true,
      token,
      user: {
        id: user.id,
        username: user.username,
        fullname: user.fullname || cleanUser,
        nrp: user.nrp || cleanUser,
        dept: user.dept || '',
        bp_login: cleanUser
      }
    });

    // Jalankan fast sync di latar belakang dan simpan ke SQLite agar data langsung siap pakai
    enqueueBackgroundSync(user.id, { fastOnly: true }, () =>
      executeUserSync(user.id, cleanUser, password, { fastOnly: true, sessionPoolSize: 2 })
    );
  } catch (err) {
    console.error('[Auth Login DB Error]', err);
    res.status(500).json({ error: 'Gagal menyimpan sesi pengguna: ' + err.message });
  }
});

// GET / PUT User BP Account Settings
app.get('/api/user/bp-account', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
  const user = db.prepare('SELECT id, username, fullname, nrp, dept, bp_login FROM users WHERE id = ?').get(userId);
  res.json(user || {});
});

app.post('/api/user/bp-account', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
  const { bp_login, bp_password } = req.body;
  if (!bp_login) {
    return res.status(400).json({ error: 'Username BP wajib diisi' });
  }

  const cleanBpLogin = bp_login.trim();
  const currentUser = db.prepare('SELECT bp_login FROM users WHERE id = ?').get(userId);
  if (currentUser?.bp_login && currentUser.bp_login !== cleanBpLogin) {
    return res.status(403).json({ error: 'Ganti akun hanya dapat dilakukan melalui Keluar / Ganti Akun di menu Pengaturan.' });
  }
  const loginChanged = currentUser && currentUser.bp_login !== cleanBpLogin;

  if (bp_password) {
    db.prepare(`
      UPDATE users 
      SET bp_login = ?, bp_password = ?,
          bp_cookies = CASE WHEN ? THEN NULL ELSE bp_cookies END,
          bp_cookies_updated_at = CASE WHEN ? THEN NULL ELSE bp_cookies_updated_at END
      WHERE id = ?
    `).run(cleanBpLogin, encryptSecret(bp_password), loginChanged ? 1 : 0, loginChanged ? 1 : 0, userId);
  } else {
    db.prepare(`
      UPDATE users 
      SET bp_login = ?,
          bp_cookies = CASE WHEN ? THEN NULL ELSE bp_cookies END,
          bp_cookies_updated_at = CASE WHEN ? THEN NULL ELSE bp_cookies_updated_at END
      WHERE id = ?
    `).run(cleanBpLogin, loginChanged ? 1 : 0, loginChanged ? 1 : 0, userId);
  }

  clearUserAuthError(userId);
  res.json({ success: true, message: 'Kredensial BP berhasil disimpan.' });
});

// SYNC DATA (WO & SURAT TUGAS & PROFIL) FROM apps.binapertiwi.co.id
const syncInFlight = new Map();

async function executeUserSync(userId, overrideLogin, overridePassword, syncOptions = {}) {
  if (syncInFlight.has(userId)) {
    return syncInFlight.get(userId);
  }

  const runPromise = (async () => {
    let bp_login = overrideLogin;
    let bp_password = overridePassword;

    const user = db.prepare('SELECT bp_login, bp_password, bp_cookies FROM users WHERE id = ?').get(userId);

    if (!bp_login || !bp_password) {
      if (user && user.bp_login && user.bp_password) {
        bp_login = user.bp_login;
        bp_password = decryptSecret(user.bp_password);
      }
    }

    if (!bp_login || !bp_password) {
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
             (SELECT COUNT(*) FROM expenses e WHERE e.st_id = surat_tugas.id) AS exp_cnt
      FROM surat_tugas
      WHERE user_id = ?
    `).all(userId);
    const knownStMap = new Map(
      existingStRows.map(r => [r.st_number, {
        status: r.status,
        woRequired: r.wo_required,
        hasExpenses: Number(r.exp_cnt || 0) > 0
      }])
    );

    const activeCookie = (overrideLogin && user?.bp_login && overrideLogin.trim() !== user.bp_login)
      ? null
      : (user?.bp_cookies || null);

    // Eksekusi HTTP Sync Bitrix dengan Smart Reusable Cookies + Incremental/Fast Fetch
    const result = await syncBitrixData(bp_login, bp_password, activeCookie, {
      existingWoCount,
      knownCompleteWoSet,
      knownStMap,
      forceFull: Boolean(syncOptions.forceFull),
      fastOnly: Boolean(syncOptions.fastOnly),
      sessionPoolSize: syncOptions.sessionPoolSize,
    });
    clearUserAuthError(userId);

    // Simpan session cookie terbaru jika ada pembaruan sesi login
    if (result.cookies && result.cookies !== user?.bp_cookies) {
      db.prepare(`
        UPDATE users 
        SET bp_cookies = ?, bp_cookies_updated_at = CURRENT_TIMESTAMP 
        WHERE id = ?
      `).run(result.cookies, userId);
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
      INSERT INTO surat_tugas (user_id, st_number, title, advance_money, start_date, end_date, status, ess_form_id, wo_required)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateStStmt = db.prepare(`
      UPDATE surat_tugas 
      SET title = ?, start_date = ?, end_date = ?, status = ?, ess_form_id = COALESCE(?, ess_form_id), wo_required = COALESCE(?, wo_required)
      WHERE id = ?
    `);
    const insertDailyStmt = db.prepare(`
      INSERT OR IGNORE INTO daily_plans (st_id, date, upd_amount)
      VALUES (?, ?, ?)
    `);

    let woCount = 0;
    let stCount = 0;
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

      // 3. Upsert data Surat Tugas dari ESS ke SQLite
      const syncedStNumbers = new Set(result.stList.map(s => s.st_number).filter(Boolean));
      const existingUserSts = db.prepare("SELECT id, st_number FROM surat_tugas WHERE user_id = ?").all(userId);
      for (const row of existingUserSts) {
        const isStaleDkl = row.st_number && row.st_number.startsWith('BP/HC/DKL/');
        const isRemovedFromBp = syncedStNumbers.size > 0 && !syncedStNumbers.has(row.st_number);
        if (isStaleDkl || isRemovedFromBp) {
          db.prepare("DELETE FROM expenses WHERE st_id = ?").run(row.id);
          db.prepare("DELETE FROM daily_plans WHERE st_id = ?").run(row.id);
          db.prepare("DELETE FROM deklarasi_jobs WHERE st_id = ?").run(row.id);
          db.prepare("DELETE FROM surat_tugas WHERE id = ?").run(row.id);
        }
      }

      for (const st of result.stList) {
        if (!st.st_number || !st.start_date || !st.end_date) continue;
        const existing = checkStStmt.get(st.st_number, userId);
        let stId;
        const woReqVal = st.wo_required !== undefined ? st.wo_required : null;
        if (existing) {
          stId = existing.id;
          updateStStmt.run(st.title, st.start_date, st.end_date, st.status || 'ACTIVE', st.ess_form_id || null, woReqVal, stId);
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
            st.ess_form_id || null,
            woReqVal !== null ? woReqVal : 1
          );
          stId = resSt.lastInsertRowid;
        }

        // Generate hari-hari rencana dinas untuk ST jika belum ada
        try {
          const curr = new Date(st.start_date);
          const end = new Date(st.end_date);
          while (curr <= end) {
            const dStr = curr.toISOString().split('T')[0];
            insertDailyStmt.run(stId, dStr, 0);
            curr.setDate(curr.getDate() + 1);
          }
        } catch (e) {}

        // Auto-link pengeluaran non-ST yang masuk dalam rentang tanggal ST ini
        autoLinkUnassignedExpensesToSt(stId);

        // Simpan atau perbarui rincian pengeluaran hasil sync dari portal BP
        if (Array.isArray(st.expenses) && st.expenses.length > 0) {
          const expCountRow = db.prepare("SELECT COUNT(*) as cnt FROM expenses WHERE st_id = ?").get(stId);
          if (!expCountRow || expCountRow.cnt === 0) {
            const insExp = db.prepare("INSERT INTO expenses (user_id, st_id, date, category, keterangan, amount, wo_number, receipt_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
            for (const ex of st.expenses) {
              insExp.run(userId, stId, ex.date || st.start_date, ex.category || 'Lainnya', ex.description, ex.amount, ex.wo_number || null, ex.receipt_url || null);
            }
          } else {
            const updExpWo = db.prepare(`
              UPDATE expenses SET wo_number = ?
              WHERE st_id = ? AND date = ? AND amount = ? AND (wo_number IS NULL OR wo_number = '')
            `);
            const updExpReceipt = db.prepare(`
              UPDATE expenses SET receipt_path = ?
              WHERE st_id = ? AND date = ? AND amount = ? AND (receipt_path IS NULL OR receipt_path = '')
            `);
            const updPlanWo = db.prepare(`
              UPDATE daily_plans SET wo_number = ?
              WHERE st_id = ? AND date = ? AND (wo_number IS NULL OR wo_number = '')
            `);
            for (const ex of st.expenses) {
              const exDate = ex.date || st.start_date;
              if (ex.wo_number) {
                updExpWo.run(ex.wo_number, stId, exDate, ex.amount);
                updPlanWo.run(ex.wo_number, stId, exDate);
              }
              if (ex.receipt_url) {
                updExpReceipt.run(ex.receipt_url, stId, exDate, ex.amount);
              }
            }
          }
        }

        stCount++;
      }

      db.exec('COMMIT;');
    } catch (txErr) {
      try { db.exec('ROLLBACK;'); } catch {}
      throw txErr;
    }

    // 2b. Backfill paralel maks 5 WO lama secara non-blocking di background agar respons sync langsung cepat
    const missingWos = db.prepare(`
      SELECT wo_number FROM work_orders
      WHERE (user_id = ? OR user_id IS NULL) AND wo_number != 'Worktime'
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

    // Ambil daftar WO & ST terbaru (urut berdasarkan tanggal Task Create terbaru)
    const updatedWos = db.prepare(`SELECT * FROM work_orders WHERE user_id = ? AND wo_number != 'Worktime' ORDER BY ${WO_ORDER_BY} LIMIT 200`).all(userId);
    const updatedSts = db.prepare("SELECT * FROM surat_tugas WHERE user_id = ? ORDER BY id DESC").all(userId);
    const updatedUser = db.prepare("SELECT id, username, fullname, nrp, dept FROM users WHERE id = ?").get(userId);

    // Deteksi perubahan ST/WO dan dorong update real-time via SSE ke browser user yang sedang membuka app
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
    const newWoCountAfter = Number(db.prepare('SELECT COUNT(*) AS cnt FROM work_orders WHERE user_id = ?').get(userId)?.cnt || 0);
    const addedWoCount = Math.max(0, newWoCountAfter - existingWoCount);
    if (newSts.length > 0 || statusChanges.length > 0 || addedWoCount > 0) {
      broadcastUserEvent(userId, 'sync_update', {
        newSts,
        statusChanges,
        addedWoCount,
        fastOnly: Boolean(syncOptions.fastOnly),
        ts: Date.now(),
      });
    }

    return {
      success: true,
      synced_wo_count: woCount,
      synced_st_count: stCount,
      employee: updatedUser,
      message: `Berhasil menyinkronkan ${stCount} Surat Tugas & ${woCount} Work Order aktif dari portal Bina Pertiwi.`,
      work_orders: updatedWos,
      surat_tugas: updatedSts
    };
  })().finally(() => {
    syncInFlight.delete(userId);
  });

  syncInFlight.set(userId, runPromise);
  return runPromise;
}

async function handleSyncRequest(req, res) {
  try {
    const userId = req.authUserId || DEFAULT_USER_ID;
    const { bp_login, bp_password, full, fast } = req.body || {};
    const isFast = Boolean(fast || req.query?.fast === '1' || req.query?.fast === 'true') && !Boolean(full);
    const payload = isFast
      ? await executeUserSync(userId, bp_login, bp_password, { fastOnly: true, sessionPoolSize: 2 })
      : await runWithManualPriority(() =>
          executeUserSync(userId, bp_login, bp_password, { forceFull: true })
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

// ==================== EXPENSES API ====================
app.get('/api/expenses', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
  const { st_id, date, unassigned } = req.query;
  let q = 'SELECT * FROM expenses WHERE user_id = ?';
  const params = [userId];
  if (unassigned === 'true' || unassigned === '1') {
    q += ' AND st_id IS NULL';
  } else if (st_id) {
    q += ' AND st_id = ?';
    params.push(st_id);
  }
  if (date) { q += ' AND date = ?'; params.push(date); }
  q += ' ORDER BY date DESC, id DESC';
  const items = db.prepare(q).all(...params);
  res.json(items);
});

function renameReceiptFile(file, { date, category, amount }) {
  if (!file) return '';
  const dStr = (date || '').trim();
  const datePart = /^\d{4}-\d{2}-\d{2}/.test(dStr)
    ? `${dStr.slice(8, 10)}-${dStr.slice(5, 7)}-${dStr.slice(0, 4)}`
    : 'tanpa-tanggal';
  const catPart = String(category || 'Pengeluaran').trim().replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'Pengeluaran';
  const amtPart = String(Math.round(Number(amount) || 0));
  const rand4 = String(Math.floor(1000 + Math.random() * 9000));
  const ext = path.extname(file.originalname || file.filename || '.jpg') || '.jpg';
  const newName = `${catPart}_${datePart}_${amtPart}_${rand4}${ext}`;
  const newPath = path.join(UPLOAD_DIR, newName);
  try {
    fs.renameSync(file.path, newPath);
    return `/uploads/${newName}`;
  } catch (_) {
    return `/uploads/${file.filename}`;
  }
}

// Single Expense Add (Bisa tanpa st_id / unassigned staging)
app.post('/api/expenses', upload.single('receipt'), (req, res) => {
  const { st_id, daily_plan_id, date, category, amount, keterangan, wo_number } = req.body;
  const receipt_path = renameReceiptFile(req.file, { date, category, amount });

  let parsedStId = null;
  const userId = req.authUserId || DEFAULT_USER_ID;
  let parsedDailyPlanId = null;
  if (date) {
    const matchedSt = db.prepare(`
      SELECT id FROM surat_tugas
      WHERE user_id = ? AND start_date <= ? AND end_date >= ?
      ORDER BY id DESC LIMIT 1
    `).get(userId, date, date);
    if (matchedSt) {
      parsedStId = matchedSt.id;
      db.prepare('INSERT OR IGNORE INTO daily_plans (st_id, date, upd_amount) VALUES (?, ?, 0)').run(parsedStId, date);
      const plan = db.prepare('SELECT id FROM daily_plans WHERE st_id = ? AND date = ?').get(parsedStId, date);
      parsedDailyPlanId = plan ? plan.id : null;
    }
  }

  db.prepare(`
    INSERT INTO expenses (user_id, st_id, daily_plan_id, date, category, amount, keterangan, wo_number, receipt_path)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(userId, parsedStId, parsedDailyPlanId, date, category, parseInt(amount) || 0, keterangan || '', wo_number || '', receipt_path);

  res.json({ success: true });
});

// Multi-Day / Multi-WO Split Expense Add
app.post('/api/expenses/split', upload.single('receipt'), (req, res) => {
  try {
    const userId = req.authUserId || DEFAULT_USER_ID;
    const { st_id, category, splits_json, keterangan } = req.body;
    const splits = JSON.parse(splits_json); // array of { date, amount, wo_number, keterangan, daily_plan_id }
    const receipt_path = req.file
      ? renameReceiptFile(req.file, {
          date: splits[0]?.date,
          category,
          amount: splits.reduce((sum, s) => sum + (parseInt(s.amount) || 0), 0) || splits[0]?.amount,
        })
      : '';
    const parsedStId = (st_id && st_id !== 'null' && st_id !== 'undefined' && st_id !== '') ? parseInt(st_id) : null;

    if (parsedStId) {
      const ownedSt = db.prepare('SELECT id FROM surat_tugas WHERE id = ? AND user_id = ?').get(parsedStId, userId);
      if (!ownedSt) return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });
    }

    const stmt = db.prepare(`
      INSERT INTO expenses (user_id, st_id, daily_plan_id, date, category, amount, keterangan, wo_number, receipt_path, is_shared_split)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);

    for (const item of splits) {
      const itemStId = (item.st_id === null || item.is_non_st) ? null : parsedStId;
      stmt.run(
        userId,
        itemStId,
        itemStId ? (item.daily_plan_id || null) : null,
        item.date,
        category,
        parseInt(item.amount) || 0,
        item.keterangan || keterangan || '',
        item.wo_number || '',
        receipt_path
      );
    }

    res.json({ success: true, count: splits.length });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Bulk assign / link unassigned expenses to ST
app.post('/api/expenses/assign-to-st', (req, res) => {
  try {
    const userId = req.authUserId || DEFAULT_USER_ID;
    const { st_id, expense_ids } = req.body;
    if (!st_id || !Array.isArray(expense_ids) || expense_ids.length === 0) {
      return res.status(400).json({ error: 'Data tidak lengkap (st_id dan expense_ids diperlukan).' });
    }

    const st = db.prepare('SELECT * FROM surat_tugas WHERE id = ? AND user_id = ?').get(st_id, userId);
    if (!st) return res.status(404).json({ error: 'Surat Tugas tidak ditemukan' });

    // Dapatkan semua daily_plan yang ada pada ST ini
    const plans = db.prepare('SELECT id, date FROM daily_plans WHERE st_id = ?').all(st_id);
    const planMap = new Map();
    plans.forEach(p => planMap.set(p.date, p.id));

    const insertDailyPlan = db.prepare(`
      INSERT OR IGNORE INTO daily_plans (st_id, date, upd_amount)
      VALUES (?, ?, 0)
    `);

    const updateExp = db.prepare(`
      UPDATE expenses 
      SET st_id = ?, daily_plan_id = ?
      WHERE id = ? AND user_id = ?
    `);

    const getExp = db.prepare('SELECT * FROM expenses WHERE id = ? AND user_id = ?');

    let updatedCount = 0;
    for (const expId of expense_ids) {
      const exp = getExp.get(expId, userId);
      if (!exp) continue;

      const planId = planMap.get(exp.date);
      if (!planId) {
        return res.status(400).json({
          error: `Tanggal pengeluaran ${formatDateDMY(exp.date)} di luar periode ST ${st.st_number} (${formatDateDMY(st.start_date)} s/d ${formatDateDMY(st.end_date)}). Silakan Extend Tanggal ST terlebih dahulu.`,
        });
      }

      updateExp.run(st_id, planId, expId, userId);
      updatedCount++;
    }

    res.json({ success: true, count: updatedCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function deleteReceiptFile(receiptPath) {
  if (!receiptPath || typeof receiptPath !== 'string') return;
  const filename = path.basename(receiptPath);
  if (!filename) return;
  const fullPath = path.join(UPLOAD_DIR, filename);
  if (fs.existsSync(fullPath)) {
    try {
      fs.unlinkSync(fullPath);
    } catch (e) {
      console.warn(`Gagal menghapus file nota ${filename}:`, e.message);
    }
  }
}

app.delete('/api/expenses/:id', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
  const existing = db.prepare('SELECT receipt_path FROM expenses WHERE id = ? AND user_id = ?').get(req.params.id, userId);
  if (!existing) return res.status(404).json({ error: 'Pengeluaran tidak ditemukan' });
  db.prepare('DELETE FROM expenses WHERE id = ? AND user_id = ?').run(req.params.id, userId);
  if (existing.receipt_path) {
    deleteReceiptFile(existing.receipt_path);
  }
  res.json({ success: true });
});

app.post('/api/expenses/bulk-delete', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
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
    const rows = db.prepare(`SELECT receipt_path FROM expenses WHERE user_id = ? AND id IN (${placeholders})`).all(userId, ...cleanIds);
    const result = db.prepare(`DELETE FROM expenses WHERE user_id = ? AND id IN (${placeholders})`).run(userId, ...cleanIds);
    db.exec('COMMIT');
    rows.forEach(r => deleteReceiptFile(r.receipt_path));
    res.json({ success: true, deletedCount: result.changes });
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    res.status(500).json({ error: err.message });
  }
});

// Update single expense (Bisa ganti ST, WO, Tanggal, Kategori, Nominal, dll)
app.put('/api/expenses/:id', upload.single('receipt'), (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
  const { category, amount, keterangan, wo_number, date, st_id } = req.body;
  const expenseId = req.params.id;

  const existing = db.prepare('SELECT * FROM expenses WHERE id = ? AND user_id = ?').get(expenseId, userId);
  if (!existing) return res.status(404).json({ error: 'Pengeluaran tidak ditemukan' });

  const receipt_path = req.file
    ? renameReceiptFile(req.file, {
        date: date || existing.date,
        category: category || existing.category,
        amount: amount !== undefined ? amount : existing.amount,
      })
    : existing.receipt_path;

  // Evaluasi st_id: bisa dipindahkan ke ST lain atau dilepas ke non-ST (null)
  let targetStId = existing.st_id;
  if (st_id !== undefined) {
    targetStId = (st_id && st_id !== 'null' && st_id !== 'undefined' && st_id !== '') ? parseInt(st_id) : null;
  }

  const newDate = date || existing.date;
  let targetDailyPlanId = null;

  if (targetStId && newDate) {
    const targetSt = db.prepare('SELECT id FROM surat_tugas WHERE id = ? AND user_id = ?').get(targetStId, userId);
    if (!targetSt) return res.status(404).json({ error: 'Surat Tugas tujuan tidak ditemukan' });
    let matchedPlan = db.prepare('SELECT id FROM daily_plans WHERE st_id = ? AND date = ?').get(targetStId, newDate);
    if (!matchedPlan) {
      // Buat daily_plan otomatis pada ST tujuan jika belum ada
      db.prepare('INSERT OR IGNORE INTO daily_plans (st_id, date, upd_amount) VALUES (?, ?, 0)').run(targetStId, newDate);
      matchedPlan = db.prepare('SELECT id FROM daily_plans WHERE st_id = ? AND date = ?').get(targetStId, newDate);
    }
    targetDailyPlanId = matchedPlan ? matchedPlan.id : null;
  }

  db.prepare(`
    UPDATE expenses 
    SET st_id = ?, category = ?, amount = ?, keterangan = ?, wo_number = ?, date = ?, daily_plan_id = ?, receipt_path = ?
    WHERE id = ?
  `).run(
    targetStId,
    category || existing.category,
    parseInt(amount) || existing.amount,
    keterangan !== undefined ? keterangan : existing.keterangan,
    wo_number !== undefined ? wo_number : existing.wo_number,
    newDate,
    targetDailyPlanId,
    receipt_path,
    expenseId
  );

  res.json({ success: true });
});

// ==================== SUMMARY & WO ANALYSIS ====================
app.get('/api/st/:id/analysis', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
  const stId = req.params.id;
  const st = db.prepare('SELECT id FROM surat_tugas WHERE id = ? AND user_id = ?').get(stId, userId);
  if (!st) return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });

  // Breakdown by WO
  const woSummary = db.prepare(`
    SELECT 
      CASE WHEN wo_number IS NULL OR wo_number = '' THEN 'Tanpa WO (Overhead)' ELSE wo_number END as wo,
      SUM(amount) as total_amount,
      COUNT(*) as count_items
    FROM expenses
    WHERE st_id = ?
    GROUP BY wo
    ORDER BY total_amount DESC
  `).all(stId);

  // Breakdown by Category
  const catSummary = db.prepare(`
    SELECT category, SUM(amount) as total_amount, COUNT(*) as count_items
    FROM expenses
    WHERE st_id = ?
    GROUP BY category
    ORDER BY total_amount DESC
  `).all(stId);

  res.json({ by_wo: woSummary, by_category: catSummary });
});

// ==================== EKSPOR CSV / EXCEL ====================
app.get('/api/st/:id/export-csv', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
  const stId = req.params.id;
  const st = db.prepare('SELECT * FROM surat_tugas WHERE id = ? AND user_id = ?').get(stId, userId);
  if (!st) return res.status(404).send('ST not found');

  const expenses = db.prepare(`
    SELECT e.date, e.category, e.amount, e.keterangan, e.wo_number
    FROM expenses e
    WHERE e.st_id = ?
    ORDER BY e.date ASC, e.id ASC
  `).all(stId);

  let csv = `Nomor ST,"${st.st_number}"\n`;
  csv += `Nama Tugas,"${st.title}"\n`;
  csv += `Uang Muka,${st.advance_money}\n\n`;
  csv += `Tanggal,Kategori,Nominal,Keterangan,Nomor WO\n`;

  expenses.forEach(row => {
    const cleanKet = (row.keterangan || '').replace(/"/g, '""');
    csv += `"${row.date}","${row.category}",${row.amount},"${cleanKet}","${row.wo_number || '-'}"\n`;
  });

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="Rekap_ST_${st.st_number.replace(/[\/\\]/g, '_')}.csv"`);
  res.send(csv);
});

// Cek kelengkapan data deklarasi (khusus ST dengan wo_required)
app.get('/api/st/:id/check-completeness', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
  const stId = Number(req.params.id);
  const st = db.prepare('SELECT id, wo_required FROM surat_tugas WHERE id = ? AND user_id = ?').get(stId, userId);
  if (!st) return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });
  if (st.wo_required === 0 || st.wo_required === false) {
    return res.json({ missingWo: [], missingReceipt: [] });
  }
  const exps = db.prepare('SELECT *, date AS dayDate, keterangan AS description FROM expenses WHERE st_id = ? ORDER BY date ASC, id ASC').all(stId);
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
app.post('/api/st/:id/declare', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
  const stId = Number(req.params.id);
  const st = db.prepare('SELECT id, status FROM surat_tugas WHERE id = ? AND user_id = ?').get(stId, userId);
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
    FROM expenses e
    LEFT JOIN work_orders w ON e.wo_number = w.wo_number AND w.user_id = ?
    WHERE e.st_id = ?
  `).all(userId, stId);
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

  const autoSubmit = Boolean(req.body?.autoSubmit);
  try {
    const jobInfo = enqueueDeclarationJob(stId, userId, autoSubmit);
    res.json({ success: true, ...jobInfo });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'Gagal memasukkan job deklarasi ke antrean.' });
  }
});

// Cek status job deklarasi
app.get('/api/jobs/:jobId', (req, res) => {
  const userId = req.authUserId || DEFAULT_USER_ID;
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

  const statusCode = err.statusCode || err.status || 400;
  console.error('[Express Error]', err.message || err);
  res.status(statusCode >= 400 && statusCode < 600 ? statusCode : 500).json({
    error: err.message || 'Terjadi kesalahan pada server.'
  });
});

let stopSyncSchedulers = () => {};

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`[ST Server] Running on http://localhost:${PORT}`);
  stopSyncSchedulers = startSyncSchedulers({ db, executeUserSync });
});

let isShuttingDown = false;
async function gracefulShutdown(signal) {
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
  process.exit(0);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  console.error('[Unhandled Rejection]', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[Uncaught Exception]', err);
});
