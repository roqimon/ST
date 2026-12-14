// SSE Hub + Staggered Background Sync Queue + Manual Priority Control

const sseClientsByUser = new Map(); // userId -> Map<ServerResponse, sessionId>
const authBackoffUsers = new Set(); // userId with repeated/invalid BP credentials

const MAX_MANUAL_CONCURRENT = 3;
const MAX_BG_CONCURRENT = 2;
const MAX_SSE_PER_USER = 4;
const FAST_SYNC_INTERVAL_MS = 5 * 60 * 1000; // 5 menit untuk user yang sedang membuka app
const FULL_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 jam sekali untuk seluruh akun

let activeManualCount = 0;
const manualWaiters = [];

let activeBgCount = 0;
const bgQueue = []; // Array<{ userId, fastOnly, sessionPoolSize, syncFn }>
const bgQueuedKeys = new Set(); // `${userId}:${fastOnly ? 'fast' : 'full'}`

export function registerSseClient(userId, sessionId, isActive, res) {
  const uid = Number(userId);
  if (!sseClientsByUser.has(uid)) {
    sseClientsByUser.set(uid, new Map());
  }
  const clients = sseClientsByUser.get(uid);
  // Batasi koneksi SSE per user (mis. banyak tab / EventSource di-loop):
  // tutup yang paling lama supaya socket & timer tidak menumpuk.
  if (clients.size >= MAX_SSE_PER_USER) {
    const [oldestRes] = clients.keys();
    try { oldestRes.end(); } catch { /* abaikan */ }
    clients.delete(oldestRes);
  }
  clients.set(res, { sessionId, isActive });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`event: connected\ndata: ${JSON.stringify({ userId: uid, ts: Date.now() })}\n\n`);

  const heartbeat = setInterval(() => {
    if (!isActive()) return res.end();
    if (!res.writableEnded) {
      res.write(': ping\n\n');
    }
  }, 25000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  const cleanup = () => {
    clearInterval(heartbeat);
    clients.delete(res);
    if (clients.size === 0) {
      sseClientsByUser.delete(uid);
    }
  };

  res.on('close', cleanup);
  res.on('error', cleanup);
}

export function broadcastUserEvent(userId, eventName, payload = {}) {
  const clients = sseClientsByUser.get(Number(userId));
  if (!clients || clients.size === 0) return;

  const msg = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const [res, { isActive }] of clients) {
    if (!isActive()) {
      res.end();
      continue;
    }
    if (!res.writableEnded) {
      try {
        res.write(msg);
      } catch {
        // Abaikan error write pada socket yang baru putus
      }
    }
  }
}

export function getOnlineUserIds() {
  return Array.from(sseClientsByUser.keys());
}

export function closeAllSseClients() {
  for (const clients of sseClientsByUser.values()) {
    for (const res of clients.keys()) {
      try {
        res.end();
      } catch {}
    }
  }
  sseClientsByUser.clear();
}

export function closeSessionSseClients(userId, sessionId) {
  const clients = sseClientsByUser.get(Number(userId));
  if (!clients) return;
  for (const [res, client] of clients) {
    if (client.sessionId === sessionId) res.end();
  }
}

export function markUserAuthError(userId) {
  authBackoffUsers.add(Number(userId));
}

export function clearUserAuthError(userId) {
  authBackoffUsers.delete(Number(userId));
}

export function isUserInAuthBackoff(userId) {
  return authBackoffUsers.has(Number(userId));
}

/**
 * Jalur prioritas untuk Sync Manual (maks 3 paralel; background sync otomatis mengalah).
 */
export async function runWithManualPriority(fn) {
  if (activeManualCount >= MAX_MANUAL_CONCURRENT) {
    await new Promise((resolve) => manualWaiters.push(resolve));
  }
  activeManualCount++;
  try {
    return await fn();
  } finally {
    activeManualCount--;
    if (manualWaiters.length > 0 && activeManualCount < MAX_MANUAL_CONCURRENT) {
      const next = manualWaiters.shift();
      next();
    }
    if (activeManualCount === 0) {
      setImmediate(pumpBackgroundQueue);
    }
  }
}

function pumpBackgroundQueue() {
  // Jangan jalankan background sync saat ada Sync Manual aktif
  if (activeManualCount > 0) return;

  while (activeBgCount < MAX_BG_CONCURRENT && bgQueue.length > 0) {
    const task = bgQueue.shift();
    const key = `${task.userId}:${task.fastOnly ? 'fast' : 'full'}`;
    bgQueuedKeys.delete(key);

    if (isUserInAuthBackoff(task.userId)) continue;

    activeBgCount++;
    Promise.resolve()
      .then(() => task.syncFn())
      .catch((err) => {
        const msg = err?.message || String(err);
        if (/kredensial|auth_expired|password/i.test(msg)) {
          markUserAuthError(task.userId);
          broadcastUserEvent(task.userId, 'auth_expired', { message: msg });
        } else {
          console.warn(`[BG Sync] User ${task.userId} gagal:`, msg);
        }
      })
      .finally(() => {
        activeBgCount--;
        setTimeout(pumpBackgroundQueue, 250);
      });
  }
}

export function enqueueBackgroundSync(userId, options, syncFn) {
  const uid = Number(userId);
  if (isUserInAuthBackoff(uid)) return false;

  const fastOnly = Boolean(options?.fastOnly);
  const key = `${uid}:${fastOnly ? 'fast' : 'full'}`;
  if (bgQueuedKeys.has(key)) return false;

  bgQueuedKeys.add(key);
  bgQueue.push({ userId: uid, fastOnly, syncFn });
  setImmediate(pumpBackgroundQueue);
  return true;
}

/**
 * Jalankan scheduler Fast Sync (tiap 5 menit untuk user online SSE) & Full Sync (tiap 24 jam staggered).
 */
export function startSyncSchedulers({ db, executeUserSync }) {
  // 1. Fast Auto-Sync 5 menit: HANYA untuk user yang tab/app-nya sedang terbuka (SSE aktif)
  const fastTimer = setInterval(() => {
    const onlineIds = getOnlineUserIds();
    if (onlineIds.length === 0) return;

    onlineIds.forEach((uid, idx) => {
      if (isUserInAuthBackoff(uid)) return;
      // Sebar enqueue ringan agar tidak memukul Bitrix di milidetik yang sama
      setTimeout(() => {
        if (!getOnlineUserIds().includes(uid)) return;
        enqueueBackgroundSync(uid, { fastOnly: true }, () =>
          executeUserSync(uid, { fastOnly: true, sessionPoolSize: 2 })
        );
      }, idx * 400);
    });
  }, FAST_SYNC_INTERVAL_MS);
  if (typeof fastTimer.unref === 'function') fastTimer.unref();

  // 2. Full Auto-Sync 24 jam: Antrean berurutan (tanpa menumpuk timer) + skip full-scan untuk akun kosong (0 WO & 0 ST)
  let stopped = false;
  let fullCronRunning = false;
  const fullTimer = setInterval(async () => {
    if (stopped || fullCronRunning) return;
    fullCronRunning = true;
    try {
      const users = db.prepare(`
        SELECT u.id, u.username,
               (SELECT COUNT(*) FROM work_orders w WHERE w.user_id = u.id) AS wo_cnt,
               (SELECT COUNT(*) FROM surat_tugas s WHERE s.user_id = u.id) AS st_cnt
        FROM users u
        WHERE u.bp_account_id IS NOT NULL AND u.bp_login IS NOT NULL AND u.bp_login != ''
          AND u.bp_password IS NOT NULL AND u.bp_password != ''
      `).all();

      for (const user of users) {
        if (stopped) break;
        if (isUserInAuthBackoff(user.id)) continue;

        const isEmptyAccount = Number(user.wo_cnt || 0) === 0 && Number(user.st_cnt || 0) === 0;
        enqueueBackgroundSync(user.id, { fastOnly: isEmptyAccount }, () =>
          executeUserSync(
            user.id,
            isEmptyAccount ? { fastOnly: true, sessionPoolSize: 2 } : { forceFull: true, sessionPoolSize: 4 }
          )
        );

        await new Promise((r) => {
          const t = setTimeout(r, 8000);
          if (typeof t.unref === 'function') t.unref();
        });
      }
    } finally {
      fullCronRunning = false;
    }
  }, FULL_SYNC_INTERVAL_MS);
  if (typeof fullTimer.unref === 'function') fullTimer.unref();

  return () => {
    stopped = true;
    clearInterval(fastTimer);
    clearInterval(fullTimer);
    closeAllSseClients();
  };
}
