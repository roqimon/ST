import path from 'path';
import { fileURLToPath } from 'url';
import { db } from './db.js';
import { encryptSecret, decryptSecret } from './crypto-utils.js';
import { runBitrixAutofill, runBitrixPengajuanAutofill, runBitrixLemburAutofill } from './bitrix-autofill.js';
import { broadcastUserEvent } from './realtime-sync.js';
import { fetchDeklarasiStFast, fetchPengajuanStFast } from './bp-sync.js';
import { fetchLemburHistoryFast } from './bp-fast-lembur.js';

const POST_SUBMIT_VERIFY_DELAY_MS = 2000;

function getUserBpAuth(userId) {
  const user = db.prepare('SELECT id, bp_login, bp_password, bp_cookies, bp_account_id, dept FROM users WHERE id = ?').get(userId);
  if (!user?.bp_account_id || !user.bp_login || !user.bp_password) return null;
  let bpPassword = '';
  try {
    bpPassword = decryptSecret(user.bp_password);
  } catch {
    return null;
  }
  if (!bpPassword) return null;
  const bpCookies = user.bp_cookies ? decryptSecret(user.bp_cookies) : null;
  return {
    bpLogin: user.bp_login,
    bpPassword,
    bpCookies: bpCookies || null,
    accountId: user.bp_account_id,
    dept: user.dept || '',
  };
}

function saveRefreshedCookies(userId, refreshedCookies) {
  if (!refreshedCookies) return;
  db.prepare(`
    UPDATE users
    SET bp_cookies = ?, bp_cookies_updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(encryptSecret(refreshedCookies), userId);
}

function schedulePostSubmitVerify(scope, userId, taskFn) {
  setTimeout(async () => {
    try {
      await taskFn();
    } catch (err) {
      console.warn(`[PostSubmitVerify:${scope}] user=${userId} gagal cek ulang:`, err.message);
    }
  }, POST_SUBMIT_VERIFY_DELAY_MS);
}

async function verifyDeklarasiAfterSubmit(userId, stId, stNumber) {
  const auth = getUserBpAuth(userId);
  if (!auth) return;
  const res = await fetchDeklarasiStFast(auth.bpLogin, auth.bpPassword, auth.bpCookies, { targetStNumber: stNumber, accountId: auth.accountId });
  saveRefreshedCookies(userId, res.refreshedCookies);
  const stList = res.stList || [];
  const matched = stList.find((s) => s.st_number === stNumber);
  if (matched) {
    db.prepare(`
      UPDATE surat_tugas
      SET status = ?,
          raw_status = COALESCE(NULLIF(?, ''), raw_status),
          ess_form_id = COALESCE(?, ess_form_id),
          wo_required = COALESCE(?, wo_required),
          advance_money = CASE WHEN ? > 0 THEN ? ELSE advance_money END
      WHERE id = ? AND user_id = ?
    `).run(
      matched.status || 'ON_PROGRESS',
      matched.raw_status || '',
      matched.ess_form_id || null,
      matched.wo_required !== undefined ? matched.wo_required : null,
      matched.advance_money || 0,
      matched.advance_money || 0,
      stId,
      userId
    );
  }
  broadcastUserEvent(userId, 'sync_update', {
    scope: 'deklarasi',
    stId: Number(stId),
    stNumber,
    verified: Boolean(matched),
  });
}

async function verifyPengajuanAfterSubmit(userId, pengajuanId) {
  const auth = getUserBpAuth(userId);
  if (!auth) return;
  const res = await fetchPengajuanStFast(auth.bpLogin, auth.bpPassword, auth.bpCookies, auth.accountId);
  saveRefreshedCookies(userId, res.refreshedCookies);
  const pengajuanList = res.pengajuanList || [];

  const checkStmt = db.prepare("SELECT id FROM pengajuan_st WHERE user_id = ? AND st_number = ? AND source = 'BP_ESS'");
  const insStmt = db.prepare(`
    INSERT INTO pengajuan_st (
      user_id, st_number, ess_pengajuan_id, detail_path, pemohon, nrp, dept,
      start_date, end_date, keperluan, customer, lokasi, raw_status, status, source, synced_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BP_ESS', CURRENT_TIMESTAMP)
  `);
  const updStmt = db.prepare(`
    UPDATE pengajuan_st
    SET ess_pengajuan_id = COALESCE(?, ess_pengajuan_id),
        detail_path = COALESCE(NULLIF(?, ''), detail_path),
        pemohon = ?, nrp = ?, dept = ?,
        start_date = ?, end_date = ?, keperluan = ?, customer = ?, lokasi = ?,
        raw_status = ?, status = ?, synced_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);

  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const p of pengajuanList) {
      if (!p.st_number || !p.start_date || !p.end_date) continue;
      const existing = checkStmt.get(userId, p.st_number);
      if (existing) {
        updStmt.run(
          p.ess_pengajuan_id || null, p.detail_path || '',
          p.pemohon || '', p.nrp || '', p.dept || '',
          p.start_date, p.end_date, p.keperluan || 'Dinas Lapangan', p.customer || '', p.lokasi || '',
          p.raw_status || 'Menunggu Approval', p.status || 'PENDING', existing.id
        );
      } else {
        insStmt.run(
          userId, p.st_number, p.ess_pengajuan_id || null, p.detail_path || '',
          p.pemohon || '', p.nrp || '', p.dept || '',
          p.start_date, p.end_date, p.keperluan || 'Dinas Lapangan', p.customer || '', p.lokasi || '',
          p.raw_status || 'Menunggu Approval', p.status || 'PENDING'
        );
      }
    }
    db.exec('COMMIT;');
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch {}
    throw err;
  }

  broadcastUserEvent(userId, 'sync_update', {
    scope: 'pengajuan',
    pengajuanId: Number(pengajuanId),
    verified: pengajuanList.length > 0,
  });
}

async function verifyLemburAfterSubmit(userId, lemburId, noRegistrasi) {
  const auth = getUserBpAuth(userId);
  if (!auth) return;
  const targetReg = String(noRegistrasi || '').trim().toUpperCase();
  const res = await fetchLemburHistoryFast({
    cookies: auth.bpCookies,
    username: auth.bpLogin,
    password: auth.bpPassword,
    maxDetails: targetReg ? 1 : 5,
    selfOnly: true,
    accountId: auth.accountId,
    pageOneOnly: true,
    targetNoRegistrasi: targetReg,
  });
  saveRefreshedCookies(userId, res.refreshedCookies);

  const splList = res.splList || [];
  let matched = null;
  if (targetReg) {
    matched = splList.find((s) => String(s.no_registrasi || '').trim().toUpperCase() === targetReg) || null;
  } else {
    const localDates = db
      .prepare('SELECT work_date FROM lembur_items WHERE lembur_id = ? AND user_id = ?')
      .all(lemburId, userId)
      .map((r) => r.work_date)
      .filter(Boolean);
    if (localDates.length > 0) {
      matched = splList.find((s) => {
        const sDates = new Set((s.items || []).map((it) => it.work_date));
        return localDates.every((d) => sDates.has(d));
      }) || null;
    }
  }

  if (matched) {
    db.prepare(`
      UPDATE lembur_requests
      SET ess_lembur_id = COALESCE(?, ess_lembur_id),
          no_registrasi = COALESCE(NULLIF(?, ''), no_registrasi),
          periode = COALESCE(NULLIF(?, ''), periode),
          status = ?,
          raw_status = COALESCE(NULLIF(?, ''), raw_status),
          total_jam = CASE WHEN ? > 0 THEN ? ELSE total_jam END,
          total_faktor = CASE WHEN ? > 0 THEN ? ELSE total_faktor END,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND user_id = ?
    `).run(
      matched.ess_lembur_id || null,
      matched.no_registrasi || '',
      matched.periode || '',
      matched.status || 'PENDING',
      matched.raw_status || '',
      Number(matched.total_jam || 0),
      Number(matched.total_jam || 0),
      Number(matched.total_faktor || 0),
      Number(matched.total_faktor || 0),
      lemburId,
      userId
    );
  }

  broadcastUserEvent(userId, 'sync_update', {
    scope: 'lembur',
    lemburId: Number(lemburId),
    noRegistrasi: matched?.no_registrasi || noRegistrasi || '',
    verified: Boolean(matched),
  });
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_UPLOADS_DIR = path.resolve(__dirname, '..', 'uploads');

const MAX_CONCURRENT_JOBS = 2;
let activeJobCount = 0;

/**
 * Pulihkan job yang tertinggal saat server restart/crash.
 * Job 'running' ditandai gagal agar tidak dieksekusi ulang tanpa konfirmasi (mencegah double-submit),
 * sedangkan job 'pending' akan diproses ulang oleh antrean.
 */
export function recoverStaleJobs() {
  // Job 'running' tidak bisa dipastikan sudah terkirim ke BP atau belum saat
  // server restart. Tandai 'needs_check' (bukan 'failed') supaya user wajib
  // memverifikasi di BP NET dulu sebelum menjalankan ulang — mencegah deklarasi/
  // lembur ganda di sisi BP.
  const staleRunning = db.prepare(`
    UPDATE deklarasi_jobs
    SET status = 'needs_check',
        progress = 'Proses terhenti karena server restart.',
        error_message = 'Proses deklarasi terputus karena server restart dan MUNGKIN sudah terkirim ke BP NET. Cek dulu di BP NET, baru jalankan ulang.',
        updated_at = CURRENT_TIMESTAMP
    WHERE status = 'running'
  `).run();

  if (staleRunning.changes > 0) {
    console.warn(`[JobQueue] Menandai ${staleRunning.changes} job 'running' sebagai 'needs_check'.`);
  }

  const stalePengRunning = db.prepare(`
    UPDATE pengajuan_jobs
    SET status = 'needs_check',
        progress = 'Proses terhenti karena server restart.',
        error_message = 'Proses pengajuan terputus karena server restart dan MUNGKIN sudah terkirim ke BP NET. Cek dulu di BP NET, baru jalankan ulang.',
        updated_at = CURRENT_TIMESTAMP
    WHERE status = 'running'
  `).run();

  if (stalePengRunning.changes > 0) {
    console.warn(`[JobQueue] Menandai ${stalePengRunning.changes} job pengajuan sebagai 'needs_check'.`);
  }

  const staleLemburRunning = db.prepare(`
    UPDATE lembur_jobs
    SET status = 'needs_check',
        progress = 'Proses terhenti karena server restart.',
        error_message = 'Proses lembur terputus karena server restart dan MUNGKIN sudah terkirim ke BP NET. Cek dulu di BP NET, baru jalankan ulang.',
        updated_at = CURRENT_TIMESTAMP
    WHERE status = 'running'
  `).run();

  if (staleLemburRunning.changes > 0) {
    console.warn(`[JobQueue] Menandai ${staleLemburRunning.changes} job lembur sebagai 'needs_check'.`);
  }

  const pendingCount = db.prepare("SELECT COUNT(*) as cnt FROM deklarasi_jobs WHERE status = 'pending'").get();
  const pendingPengCount = db.prepare("SELECT COUNT(*) as cnt FROM pengajuan_jobs WHERE status = 'pending'").get();
  const pendingLemburCount = db.prepare("SELECT COUNT(*) as cnt FROM lembur_jobs WHERE status = 'pending'").get();
  const totalPending = (pendingCount?.cnt || 0) + (pendingPengCount?.cnt || 0) + (pendingLemburCount?.cnt || 0);
  if (totalPending > 0) {
    console.log(`[JobQueue] Melanjutkan ${totalPending} job 'pending' dari antrean.`);
    setImmediate(() => processQueue());
  }
}

/**
 * Blokir enqueue baru kalau ada job 'needs_check' untuk target yang sama:
 * proses lama mungkin sudah terkirim ke BP saat server restart. User harus
 * memverifikasi dulu, lalu kirim ulang dengan force=true.
 * Nama tabel/kolom adalah konstanta internal (bukan input user).
 */
function assertNoUnverifiedInterrupted(table, column, targetId, userId, force) {
  const row = db.prepare(`
    SELECT id FROM ${table}
    WHERE ${column} = ? AND user_id = ? AND status = 'needs_check'
    ORDER BY id DESC LIMIT 1
  `).get(targetId, userId);
  if (!row) return;
  if (!force) {
    const err = new Error('Proses sebelumnya terputus karena server restart dan mungkin sudah terkirim ke BP NET. Cek dulu di BP NET, lalu jalankan ulang dengan konfirmasi.');
    err.statusCode = 409;
    err.code = 'NEEDS_CHECK';
    err.jobId = Number(row.id);
    throw err;
  }
  db.prepare(`UPDATE ${table} SET status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(row.id);
}

export function enqueueDeclarationJob(stId, userId, autoSubmit = false, force = false) {
  const autoSubmitInt = autoSubmit ? 1 : 0;
  assertNoUnverifiedInterrupted('deklarasi_jobs', 'st_id', stId, userId, force);

  // Cegah duplikasi antrean untuk ST yang sama saat masih pending/running
  const existing = db.prepare(`
    SELECT id, status, auto_submit
    FROM deklarasi_jobs
    WHERE st_id = ? AND user_id = ? AND status IN ('pending', 'running')
    ORDER BY id DESC
    LIMIT 1
  `).get(stId, userId);

  if (existing) {
    if (Number(existing.auto_submit || 0) !== autoSubmitInt) {
      const err = new Error('Deklarasi untuk Surat Tugas ini sedang diproses. Tunggu hingga selesai sebelum memulai mode lain.');
      err.statusCode = 409;
      throw err;
    }
    return {
      jobId: Number(existing.id),
      status: existing.status,
      autoSubmit: Boolean(existing.auto_submit),
      deduplicated: true,
    };
  }

  const aheadRow = db.prepare("SELECT COUNT(*) AS cnt FROM deklarasi_jobs WHERE status IN ('pending', 'running')").get();
  const queuePosition = Number(aheadRow?.cnt || 0) + 1;
  const initialProgress = queuePosition > 1
    ? `Menunggu antrean (urutan ke-${queuePosition})...`
    : (autoSubmit ? 'Menunggu antrean submit...' : 'Menunggu antrean preview...');

  const result = db.prepare(`
    INSERT INTO deklarasi_jobs (st_id, user_id, status, progress, auto_submit)
    VALUES (?, ?, 'pending', ?, ?)
  `).run(stId, userId, initialProgress, autoSubmitInt);

  const jobId = Number(result.lastInsertRowid);
  setImmediate(() => processQueue());
  return {
    jobId,
    status: 'pending',
    autoSubmit: Boolean(autoSubmitInt),
    queuePosition,
    deduplicated: false,
  };
}

export function getJobStatus(jobId, userId = null) {
  const job = (userId !== null && userId !== undefined)
    ? db.prepare(`SELECT j.* FROM deklarasi_jobs j JOIN visible_surat_tugas p ON p.id = j.st_id AND p.user_id = j.user_id
      WHERE j.id = ? AND j.user_id = ?`).get(jobId, userId)
    : db.prepare('SELECT * FROM deklarasi_jobs WHERE id = ?').get(jobId);

  if (job && job.status === 'pending') {
    const aheadRow = db.prepare("SELECT COUNT(*) AS cnt FROM deklarasi_jobs WHERE status IN ('pending', 'running') AND id < ?").get(job.id);
    const pos = Number(aheadRow?.cnt || 0) + 1;
    return {
      ...job,
      queue_position: pos,
      progress: pos > 1 ? `Menunggu antrean (urutan ke-${pos})...` : job.progress,
    };
  }
  return job;
}

async function runSingleJob(job, uploadsDir) {
  try {
    const st = db.prepare('SELECT * FROM visible_surat_tugas WHERE id = ? AND user_id = ?').get(job.st_id, job.user_id);
    if (!st) throw new Error('Surat Tugas tidak ditemukan atau bukan milik pengguna.');
    const auth = getUserBpAuth(job.user_id);
    if (!auth) throw new Error('Login BP diperlukan untuk memverifikasi akun sebelum melanjutkan.');
    const dailyPlans = db.prepare('SELECT * FROM daily_plans WHERE st_id = ? ORDER BY date ASC').all(job.st_id);
    const expenses = db.prepare(`
      SELECT e.*, wo.job_description AS wo_job_description, wo.unit_model AS wo_unit_model,
             wo.serial_number AS wo_serial_number, wo.customer AS wo_customer
      FROM visible_expenses e
      LEFT JOIN work_orders wo ON wo.wo_number = e.wo_number AND wo.user_id = ?
      WHERE e.st_id = ? AND e.user_id = ?
      ORDER BY e.date ASC, e.id ASC
    `).all(job.user_id, job.st_id, job.user_id);

    const autoSubmit = Boolean(job.auto_submit);

    const result = await runBitrixAutofill({
      st,
      dailyPlans,
      expenses,
      cookies: auth.bpCookies,
      username: auth.bpLogin,
      password: auth.bpPassword,
      accountId: auth.accountId,
      userDept: auth.dept,
      uploadsDir,
      autoSubmit,
      onProgress: (msg) => {
        db.prepare(`
          UPDATE deklarasi_jobs
          SET progress = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(msg, job.id);
      },
    });
    saveRefreshedCookies(job.user_id, result.refreshedCookies);

    if (autoSubmit) {
      db.prepare("UPDATE surat_tugas SET status = 'ON_PROGRESS' WHERE id = ?").run(job.st_id);
      schedulePostSubmitVerify('deklarasi', job.user_id, () =>
        verifyDeklarasiAfterSubmit(job.user_id, job.st_id, st.st_number)
      );
    }

    db.prepare(`
      UPDATE deklarasi_jobs
      SET status = 'completed', progress = 'Deklarasi selesai diproses.', screenshot_path = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(result.screenshotUrl, job.id);
    broadcastUserEvent(job.user_id, 'job_update', {
      jobId: Number(job.id),
      stId: Number(job.st_id),
      status: 'completed',
      autoSubmit,
    });
  } catch (err) {
    db.prepare(`
      UPDATE deklarasi_jobs
      SET status = 'failed', progress = 'Gagal memproses deklarasi.', error_message = ?, screenshot_path = COALESCE(?, screenshot_path), updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(err.message, err.screenshotUrl || null, job.id);
    broadcastUserEvent(job.user_id, 'job_update', {
      jobId: Number(job.id),
      stId: Number(job.st_id),
      status: 'failed',
      error: err.message,
    });
  }
}

function processQueue(uploadsDir = DEFAULT_UPLOADS_DIR) {
  while (activeJobCount < MAX_CONCURRENT_JOBS) {
    const job = db.prepare(`
      SELECT * FROM deklarasi_jobs
      WHERE status = 'pending'
      ORDER BY id ASC
      LIMIT 1
    `).get();

    if (job) {
      const claimed = db.prepare(`
        UPDATE deklarasi_jobs
        SET status = 'running', progress = 'Memulai proses deklarasi...', updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'pending'
      `).run(job.id);
      if (claimed.changes === 0) continue;

      activeJobCount++;
      runSingleJob(job, uploadsDir).finally(() => {
        activeJobCount--;
        setImmediate(() => processQueue(uploadsDir));
      });
      continue;
    }

    const pengJob = db.prepare(`
      SELECT * FROM pengajuan_jobs
      WHERE status = 'pending'
      ORDER BY id ASC
      LIMIT 1
    `).get();

    if (pengJob) {
      const claimedPeng = db.prepare(`
        UPDATE pengajuan_jobs
        SET status = 'running', progress = 'Memulai proses pengajuan ST...', updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'pending'
      `).run(pengJob.id);
      if (claimedPeng.changes === 0) continue;

      activeJobCount++;
      runSinglePengajuanJob(pengJob, uploadsDir).finally(() => {
        activeJobCount--;
        setImmediate(() => processQueue(uploadsDir));
      });
      continue;
    }

    const lemburJob = db.prepare(`
      SELECT * FROM lembur_jobs
      WHERE status = 'pending'
      ORDER BY id ASC
      LIMIT 1
    `).get();

    if (!lemburJob) break;

    const claimedLembur = db.prepare(`
      UPDATE lembur_jobs
      SET status = 'running', progress = 'Memulai proses pengisian form lembur...', updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'pending'
    `).run(lemburJob.id);
    if (claimedLembur.changes === 0) continue;

    activeJobCount++;
    runSingleLemburJob(lemburJob, uploadsDir).finally(() => {
      activeJobCount--;
      setImmediate(() => processQueue(uploadsDir));
    });
  }
}

export function enqueuePengajuanJob(pengajuanId, userId, autoSubmit = false, force = false) {
  const autoSubmitInt = autoSubmit ? 1 : 0;
  assertNoUnverifiedInterrupted('pengajuan_jobs', 'pengajuan_id', pengajuanId, userId, force);

  const existing = db.prepare(`
    SELECT id, status, auto_submit
    FROM pengajuan_jobs
    WHERE pengajuan_id = ? AND status IN ('pending', 'running')
    ORDER BY id DESC
    LIMIT 1
  `).get(pengajuanId);

  if (existing) {
    if (Number(existing.auto_submit || 0) !== autoSubmitInt) {
      const err = new Error('Pengajuan ST ini sedang diproses. Tunggu hingga selesai sebelum memulai mode lain.');
      err.statusCode = 409;
      throw err;
    }
    return {
      jobId: Number(existing.id),
      status: existing.status,
      autoSubmit: Boolean(existing.auto_submit),
      deduplicated: true,
    };
  }

  const aheadRow = db.prepare("SELECT COUNT(*) AS cnt FROM pengajuan_jobs WHERE status IN ('pending', 'running')").get();
  const queuePosition = Number(aheadRow?.cnt || 0) + 1;
  const initialProgress = queuePosition > 1
    ? `Menunggu antrean (urutan ke-${queuePosition})...`
    : (autoSubmit ? 'Menunggu antrean submit pengajuan...' : 'Menunggu antrean preview pengajuan...');

  const result = db.prepare(`
    INSERT INTO pengajuan_jobs (pengajuan_id, user_id, status, progress, auto_submit)
    VALUES (?, ?, 'pending', ?, ?)
  `).run(pengajuanId, userId, initialProgress, autoSubmitInt);

  const jobId = Number(result.lastInsertRowid);
  setImmediate(() => processQueue());
  return {
    jobId,
    status: 'pending',
    autoSubmit: Boolean(autoSubmitInt),
    queuePosition,
    deduplicated: false,
  };
}

export function getPengajuanJobStatus(jobId, userId = null) {
  const job = (userId !== null && userId !== undefined)
    ? db.prepare(`SELECT j.* FROM pengajuan_jobs j JOIN visible_pengajuan_st p ON p.id = j.pengajuan_id AND p.user_id = j.user_id
      WHERE j.id = ? AND j.user_id = ?`).get(jobId, userId)
    : db.prepare('SELECT * FROM pengajuan_jobs WHERE id = ?').get(jobId);

  if (job && job.status === 'pending') {
    const aheadRow = db.prepare("SELECT COUNT(*) AS cnt FROM pengajuan_jobs WHERE status IN ('pending', 'running') AND id < ?").get(job.id);
    const pos = Number(aheadRow?.cnt || 0) + 1;
    return {
      ...job,
      queue_position: pos,
      progress: pos > 1 ? `Menunggu antrean (urutan ke-${pos})...` : job.progress,
    };
  }
  return job;
}

async function runSinglePengajuanJob(job, uploadsDir) {
  try {
    const pengajuan = db.prepare('SELECT * FROM visible_pengajuan_st WHERE id = ? AND user_id = ?').get(job.pengajuan_id, job.user_id);
    if (!pengajuan) throw new Error('Data pengajuan ST tidak ditemukan.');
    const auth = getUserBpAuth(job.user_id);
    if (!auth) throw new Error('Login BP diperlukan untuk memverifikasi akun sebelum melanjutkan.');
    const autoSubmit = Boolean(job.auto_submit);

    const result = await runBitrixPengajuanAutofill({
      pengajuan,
      cookies: auth.bpCookies,
      username: auth.bpLogin,
      password: auth.bpPassword,
      accountId: auth.accountId,
      uploadsDir,
      autoSubmit,
      onProgress: (msg) => {
        db.prepare(`
          UPDATE pengajuan_jobs
          SET progress = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(msg, job.id);
      },
    });
    saveRefreshedCookies(job.user_id, result.refreshedCookies);

    if (autoSubmit) {
      db.prepare(`
        UPDATE pengajuan_st
        SET status = 'PENDING', raw_status = 'Submitted ke Bitrix (Menunggu Approval)', updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(job.pengajuan_id);
      schedulePostSubmitVerify('pengajuan', job.user_id, () =>
        verifyPengajuanAfterSubmit(job.user_id, job.pengajuan_id)
      );
    }

    db.prepare(`
      UPDATE pengajuan_jobs
      SET status = 'completed', progress = ?, screenshot_path = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      result.message || (autoSubmit ? 'Pengajuan ST berhasil dikirim ke Bitrix24.' : 'Preview pengajuan selesai. Periksa screenshot di bawah.'),
      result.screenshotUrl,
      job.id
    );

    broadcastUserEvent(job.user_id, 'job_update', {
      type: 'pengajuan',
      jobId: Number(job.id),
      pengajuanId: Number(job.pengajuan_id),
      status: 'completed',
      autoSubmit,
    });
  } catch (err) {
    db.prepare(`
      UPDATE pengajuan_jobs
      SET status = 'failed', progress = 'Gagal memproses pengajuan ST.', error_message = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(err.message, job.id);

    broadcastUserEvent(job.user_id, 'job_update', {
      type: 'pengajuan',
      jobId: Number(job.id),
      pengajuanId: Number(job.pengajuan_id),
      status: 'failed',
      error: err.message,
    });
  }
}

export function enqueueLemburJob(lemburId, userId, autoSubmit = false, force = false) {
  const autoSubmitInt = autoSubmit ? 1 : 0;
  assertNoUnverifiedInterrupted('lembur_jobs', 'lembur_id', lemburId, userId, force);

  const existing = db.prepare(`
    SELECT id, status, auto_submit
    FROM lembur_jobs
    WHERE lembur_id = ? AND status IN ('pending', 'running')
    ORDER BY id DESC
    LIMIT 1
  `).get(lemburId);

  if (existing) {
    if (Number(existing.auto_submit || 0) !== autoSubmitInt) {
      const err = new Error('Pengajuan lembur ini sedang diproses. Tunggu hingga selesai sebelum memulai mode lain.');
      err.statusCode = 409;
      throw err;
    }
    return {
      jobId: Number(existing.id),
      status: existing.status,
      autoSubmit: Boolean(existing.auto_submit),
      deduplicated: true,
    };
  }

  const aheadRow = db.prepare("SELECT COUNT(*) AS cnt FROM lembur_jobs WHERE status IN ('pending', 'running')").get();
  const queuePosition = Number(aheadRow?.cnt || 0) + 1;
  const initialProgress = queuePosition > 1
    ? `Menunggu antrean (urutan ke-${queuePosition})...`
    : (autoSubmit ? 'Menunggu antrean submit lembur...' : 'Menunggu antrean preview lembur...');

  const result = db.prepare(`
    INSERT INTO lembur_jobs (lembur_id, user_id, status, progress, auto_submit)
    VALUES (?, ?, 'pending', ?, ?)
  `).run(lemburId, userId, initialProgress, autoSubmitInt);

  const jobId = Number(result.lastInsertRowid);
  setImmediate(() => processQueue());
  return {
    jobId,
    status: 'pending',
    autoSubmit: Boolean(autoSubmitInt),
    queuePosition,
    deduplicated: false,
  };
}

export function getLemburJobStatus(jobId, userId = null) {
  const job = (userId !== null && userId !== undefined)
    ? db.prepare(`SELECT j.* FROM lembur_jobs j JOIN visible_lembur_requests p ON p.id = j.lembur_id AND p.user_id = j.user_id
      WHERE j.id = ? AND j.user_id = ?`).get(jobId, userId)
    : db.prepare('SELECT * FROM lembur_jobs WHERE id = ?').get(jobId);

  if (job && job.status === 'pending') {
    const aheadRow = db.prepare("SELECT COUNT(*) AS cnt FROM lembur_jobs WHERE status IN ('pending', 'running') AND id < ?").get(job.id);
    const pos = Number(aheadRow?.cnt || 0) + 1;
    return {
      ...job,
      queue_position: pos,
      progress: pos > 1 ? `Menunggu antrean (urutan ke-${pos})...` : job.progress,
    };
  }
  return job;
}

async function runSingleLemburJob(job, uploadsDir) {
  try {
    const lembur = db.prepare('SELECT * FROM visible_lembur_requests WHERE id = ? AND user_id = ?').get(job.lembur_id, job.user_id);
    if (!lembur) throw new Error('Data pengajuan lembur tidak ditemukan.');
    if (lembur.status !== 'DRAFT') throw new Error('Pengajuan lembur yang sudah disubmit atau disetujui tidak dapat diajukan lagi.');
    const items = db.prepare('SELECT * FROM lembur_items WHERE lembur_id = ? AND user_id = ? ORDER BY work_date ASC, id ASC').all(job.lembur_id, job.user_id);
    if (items.length === 0) throw new Error('Baris detail lembur kosong.');

    const auth = getUserBpAuth(job.user_id);
    if (!auth) throw new Error('Login BP diperlukan untuk memverifikasi akun sebelum melanjutkan.');
    const autoSubmit = Boolean(job.auto_submit);

    const result = await runBitrixLemburAutofill({
      lembur,
      items,
      cookies: auth.bpCookies,
      username: auth.bpLogin,
      password: auth.bpPassword,
      accountId: auth.accountId,
      uploadsDir,
      autoSubmit,
      onProgress: (msg) => {
        db.prepare(`
          UPDATE lembur_jobs
          SET progress = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(msg, job.id);
      },
    });

    if (result.refreshedCookies) {
      saveRefreshedCookies(job.user_id, result.refreshedCookies);
    }

    if (autoSubmit) {
      db.prepare(`
        UPDATE lembur_requests
        SET status = 'PENDING',
            raw_status = 'Submitted ke BP NET (Menunggu Approval)',
            no_registrasi = COALESCE(NULLIF(?, ''), no_registrasi),
            total_jam = COALESCE(?, total_jam),
            total_faktor = COALESCE(?, total_faktor),
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        result.noRegistrasi || '',
        Number(result.totalLembur) || lembur.total_jam || 0,
        Number(result.totalFaktor) || lembur.total_faktor || 0,
        job.lembur_id
      );
      schedulePostSubmitVerify('lembur', job.user_id, () =>
        verifyLemburAfterSubmit(job.user_id, job.lembur_id, result.noRegistrasi || lembur.no_registrasi || '')
      );
    }

    db.prepare(`
      UPDATE lembur_jobs
      SET status = 'completed', progress = ?, screenshot_path = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      autoSubmit ? 'Form Lembur berhasil dikirim ke BP NET.' : 'Preview form lembur selesai. Silakan periksa screenshot di bawah.',
      result.screenshotUrl,
      job.id
    );

    broadcastUserEvent(job.user_id, 'job_update', {
      type: 'lembur',
      jobId: Number(job.id),
      lemburId: Number(job.lembur_id),
      status: 'completed',
      autoSubmit,
    });
  } catch (err) {
    db.prepare(`
      UPDATE lembur_jobs
      SET status = 'failed', progress = 'Gagal memproses form lembur.', error_message = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(err.message, job.id);

    broadcastUserEvent(job.user_id, 'job_update', {
      type: 'lembur',
      jobId: Number(job.id),
      lemburId: Number(job.lembur_id),
      status: 'failed',
      error: err.message,
    });
  }
}
