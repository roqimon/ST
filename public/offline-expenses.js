// Offline Cache & Expense Outbox Queue (IndexedDB) for ST Bina Pertiwi PWA
(function initStOfflineModule() {
  const DB_NAME = 'st_bp_offline_v1';
  const DB_VERSION = 1;
  const STORE_CACHE = 'kv_cache';
  const STORE_OUTBOX = 'expense_outbox';
  const MEMORY_CACHE = new Map();

  let dbPromise = null;
  let flushPromise = null;
  let periodicTimer = null;
  const listeners = new Set();

  function getActiveUserId() {
    try {
      const u = typeof window.getStUser === 'function'
        ? window.getStUser()
        : JSON.parse(localStorage.getItem('st_user') || 'null');
      return u && u.id ? Number(u.id) : 0;
    } catch {
      return 0;
    }
  }

  function hasValidSession() {
    try {
      const uid = getActiveUserId();
      const token = localStorage.getItem('st_token');
      return Boolean(uid > 0 && token);
    } catch {
      return false;
    }
  }

  function generateIdemKey() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}`;
  }

  function openDb() {
    if (dbPromise) return dbPromise;
    if (typeof indexedDB === 'undefined') {
      return Promise.resolve(null);
    }
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (event) => {
          const db = event.target.result;
          if (!db.objectStoreNames.contains(STORE_CACHE)) {
            db.createObjectStore(STORE_CACHE, { keyPath: 'key' });
          }
          if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
            const store = db.createObjectStore(STORE_OUTBOX, { keyPath: 'id' });
            store.createIndex('userId', 'userId', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return dbPromise;
  }

  function idbRequest(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB error'));
    });
  }

  async function cacheSet(name, value) {
    const uid = getActiveUserId();
    if (!uid) return;
    const key = `${uid}:${name}`;
    const record = { key, value, updatedAt: Date.now() };
    MEMORY_CACHE.set(key, record);
    const db = await openDb();
    if (!db) return;
    try {
      const tx = db.transaction(STORE_CACHE, 'readwrite');
      await idbRequest(tx.objectStore(STORE_CACHE).put(record));
    } catch {}
  }

  async function cacheGet(name) {
    const uid = getActiveUserId();
    if (!uid) return null;
    const key = `${uid}:${name}`;
    const db = await openDb();
    if (db) {
      try {
        const tx = db.transaction(STORE_CACHE, 'readonly');
        const record = await idbRequest(tx.objectStore(STORE_CACHE).get(key));
        if (record) {
          MEMORY_CACHE.set(key, record);
          return record;
        }
      } catch {}
    }
    return MEMORY_CACHE.get(key) || null;
  }

  async function fetchWithTimeout(input, init = {}, timeoutMs = 10000) {
    if (typeof AbortController === 'undefined') {
      return window.fetch(input, init);
    }
    const controller = new AbortController();
    const origSignal = init.signal;
    if (origSignal) {
      if (origSignal.aborted) controller.abort();
      else origSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await window.fetch(input, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  function isTransientStatus(status) {
    return status === 0 || status === 408 || status === 429 || status === 502 || status === 503 || status === 504;
  }

  async function fetchJsonWithCache(url, cacheName, { timeoutMs = 9000 } = {}) {
    if (navigator.onLine === false) {
      const cached = await cacheGet(cacheName);
      if (cached) return { data: cached.value, fromCache: true, updatedAt: cached.updatedAt };
      throw new Error('Tidak ada koneksi internet dan cache belum tersedia.');
    }

    try {
      const res = await fetchWithTimeout(url, {}, timeoutMs);
      if (res.ok) {
        const data = await res.json();
        await cacheSet(cacheName, data);
        return { data, fromCache: false, updatedAt: Date.now() };
      }
      if (!isTransientStatus(res.status) && res.status < 500) {
        const errData = await res.json().catch(() => ({}));
        const err = new Error(errData.error || `HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const cached = await cacheGet(cacheName);
      if (cached) return { data: cached.value, fromCache: true, updatedAt: cached.updatedAt };
      throw new Error(`Server error (${res.status})`);
    } catch (err) {
      if (err && err.status && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429) {
        throw err;
      }
      const cached = await cacheGet(cacheName);
      if (cached) return { data: cached.value, fromCache: true, updatedAt: cached.updatedAt };
      throw err;
    }
  }

  async function putOutboxRecord(record) {
    const db = await openDb();
    if (!db) throw new Error('Penyimpanan lokal IndexedDB tidak tersedia di perangkat ini.');
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    await idbRequest(tx.objectStore(STORE_OUTBOX).put(record));
  }

  async function deleteOutboxRecord(id) {
    const db = await openDb();
    if (!db) return;
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    await idbRequest(tx.objectStore(STORE_OUTBOX).delete(id));
  }

  async function getOutboxItems(userIdOverride = null) {
    const uid = userIdOverride || getActiveUserId();
    if (!uid) return [];
    const db = await openDb();
    if (!db) return [];
    try {
      const tx = db.transaction(STORE_OUTBOX, 'readonly');
      const idx = tx.objectStore(STORE_OUTBOX).index('userId');
      const list = await idbRequest(idx.getAll(uid));
      return (Array.isArray(list) ? list : []).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    } catch {
      return [];
    }
  }

  async function recoverStaleSyncingItems() {
    const items = await getOutboxItems();
    let changed = false;
    const now = Date.now();
    for (const item of items) {
      if (item.status === 'syncing') {
        item.status = 'pending';
        item.updatedAt = now;
        await putOutboxRecord(item);
        changed = true;
      }
    }
    if (changed) notifyListeners({ type: 'outbox-updated' });
  }

  function registerAndroidBgSync() {
    try {
      if ('serviceWorker' in navigator && 'SyncManager' in window) {
        navigator.serviceWorker.ready
          .then((reg) => reg.sync.register('st-expense-outbox'))
          .catch(() => {});
      }
    } catch {}
  }

  function buildFormDataFromOutboxItem(item) {
    const fd = new FormData();
    const fields = item.fields || {};
    Object.keys(fields).forEach((k) => {
      const val = fields[k];
      if (val !== undefined && val !== null) {
        fd.append(k, String(val));
      }
    });
    if (item.receiptBlob) {
      const fileName = item.receiptName || 'receipt.jpg';
      fd.append('receipt', item.receiptBlob, fileName);
    }
    return fd;
  }

  async function sendOutboxItem(item) {
    const fd = buildFormDataFromOutboxItem(item);
    const timeoutMs = item.receiptBlob ? 25000 : 12000;
    const res = await fetchWithTimeout(item.endpoint || '/api/expenses', {
      method: item.method || 'POST',
      headers: {
        'X-Idempotency-Key': item.id,
      },
      body: fd,
    }, timeoutMs);

    if (res.ok) {
      const data = await res.json().catch(() => ({ success: true }));
      return { ok: true, data };
    }

    const errData = await res.json().catch(() => ({}));
    return {
      ok: false,
      status: res.status,
      transient: isTransientStatus(res.status),
      error: errData.error || `Gagal mengirim data (HTTP ${res.status}).`,
    };
  }

  async function submitExpense({ endpoint = '/api/expenses', fields = {}, receiptFile = null, meta = {} }) {
    const userId = getActiveUserId();
    if (!userId) {
      throw new Error('Sesi pengguna tidak ditemukan. Silakan login terlebih dahulu.');
    }

    let processedBlob = null;
    let receiptName = '';
    let receiptType = '';
    if (receiptFile) {
      const compressed = typeof window.compressReceiptImage === 'function'
        ? await window.compressReceiptImage(receiptFile)
        : receiptFile;
      processedBlob = compressed;
      receiptName = compressed?.name || receiptFile.name || 'receipt.jpg';
      receiptType = compressed?.type || receiptFile.type || 'image/jpeg';
    }

    const cleanFields = {};
    Object.keys(fields || {}).forEach((k) => {
      if (fields[k] !== undefined && fields[k] !== null) {
        cleanFields[k] = String(fields[k]);
      }
    });

    const parsedStId = cleanFields.st_id && cleanFields.st_id !== 'null' && cleanFields.st_id !== 'undefined'
      ? Number(cleanFields.st_id)
      : null;

    const item = {
      id: generateIdemKey(),
      userId,
      endpoint,
      method: 'POST',
      stId: Number.isInteger(parsedStId) && parsedStId > 0 ? parsedStId : null,
      fields: cleanFields,
      receiptBlob: processedBlob,
      receiptName,
      receiptType,
      meta: {
        date: cleanFields.date || meta.date || '',
        category: cleanFields.category || meta.category || '',
        amount: Number(cleanFields.amount || meta.amount || 0),
        keterangan: cleanFields.keterangan || meta.keterangan || '',
        wo_number: cleanFields.wo_number || meta.wo_number || '',
        st_number: meta.st_number || '',
        is_non_st: cleanFields.is_non_st === '1' || cleanFields.is_non_st === 'true' || !parsedStId,
        ...meta,
      },
      status: navigator.onLine === false ? 'pending' : 'syncing',
      error: '',
      retryCount: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    // Write-ahead ke IndexedDB agar aman jika sinyal putus / browser mati / 401 reload
    await putOutboxRecord(item);

    if (navigator.onLine === false) {
      registerAndroidBgSync();
      notifyListeners({ type: 'outbox-updated' });
      return { queued: true, reason: 'offline', item };
    }

    try {
      const result = await sendOutboxItem(item);
      if (result.ok) {
        await deleteOutboxRecord(item.id);
        notifyListeners({ type: 'outbox-updated' });
        return { queued: false, data: result.data };
      }

      if (result.status === 401) {
        item.status = 'pending';
        item.updatedAt = Date.now();
        await putOutboxRecord(item);
        notifyListeners({ type: 'outbox-updated' });
        return { queued: true, reason: 'auth', item };
      }

      if (!result.transient && result.status >= 400 && result.status < 500) {
        await deleteOutboxRecord(item.id);
        notifyListeners({ type: 'outbox-updated' });
        const valErr = new Error(result.error);
        valErr.isValidationError = true;
        throw valErr;
      }

      item.status = 'pending';
      item.retryCount = (item.retryCount || 0) + 1;
      item.updatedAt = Date.now();
      await putOutboxRecord(item);
      registerAndroidBgSync();
      notifyListeners({ type: 'outbox-updated' });
      return { queued: true, reason: 'network', item };
    } catch (err) {
      if (err && err.isValidationError) {
        throw err;
      }

      item.status = 'pending';
      item.retryCount = (item.retryCount || 0) + 1;
      item.updatedAt = Date.now();
      await putOutboxRecord(item);
      registerAndroidBgSync();
      notifyListeners({ type: 'outbox-updated' });
      return { queued: true, reason: 'network', item };
    }
  }

  async function flushOutbox({ manual = false } = {}) {
    if (flushPromise) return flushPromise;
    flushPromise = (async () => {
      if (!hasValidSession() || navigator.onLine === false) {
        const items = await getOutboxItems();
        return { synced: 0, remaining: items.length };
      }

      const items = await getOutboxItems();
      const targets = items.filter((it) => it.status === 'pending' || it.status === 'syncing' || (manual && it.status === 'failed'));
      if (targets.length === 0) {
        return { synced: 0, remaining: items.length };
      }

      let synced = 0;
      let stoppedByNetwork = false;
      notifyListeners({ type: 'sync-start', total: targets.length });

      for (const item of targets) {
        if (navigator.onLine === false) {
          stoppedByNetwork = true;
          break;
        }
        item.status = 'syncing';
        item.updatedAt = Date.now();
        await putOutboxRecord(item);
        notifyListeners({ type: 'outbox-updated' });

        try {
          const result = await sendOutboxItem(item);
          if (result.ok) {
            await deleteOutboxRecord(item.id);
            synced += 1;
            notifyListeners({ type: 'outbox-updated' });
            continue;
          }
          if (result.status === 401) {
            item.status = 'pending';
            item.updatedAt = Date.now();
            await putOutboxRecord(item);
            break;
          }
          if (!result.transient && result.status >= 400 && result.status < 500) {
            item.status = 'failed';
            item.error = result.error;
            item.updatedAt = Date.now();
            await putOutboxRecord(item);
            notifyListeners({ type: 'outbox-updated' });
            continue;
          }
          item.status = 'pending';
          item.retryCount = (item.retryCount || 0) + 1;
          item.updatedAt = Date.now();
          await putOutboxRecord(item);
          stoppedByNetwork = true;
          break;
        } catch {
          item.status = 'pending';
          item.retryCount = (item.retryCount || 0) + 1;
          item.updatedAt = Date.now();
          await putOutboxRecord(item);
          stoppedByNetwork = true;
          break;
        }
      }

      const remainingList = await getOutboxItems();
      notifyListeners({
        type: 'sync-end',
        synced,
        remaining: remainingList.length,
        stoppedByNetwork,
      });
      return { synced, remaining: remainingList.length };
    })().finally(() => {
      flushPromise = null;
    });
    return flushPromise;
  }

  async function removeOutboxItem(id) {
    await deleteOutboxRecord(id);
    notifyListeners({ type: 'outbox-updated' });
  }

  async function retryOutboxItem(id) {
    const items = await getOutboxItems();
    const target = items.find((it) => it.id === id);
    if (!target) return { synced: 0, remaining: items.length };
    target.status = 'pending';
    target.error = '';
    target.updatedAt = Date.now();
    await putOutboxRecord(target);
    notifyListeners({ type: 'outbox-updated' });
    return flushOutbox({ manual: true });
  }

  function toVirtualExpenses(item) {
    const baseCommon = {
      _offlineQueueId: item.id,
      _offlineStatus: item.status || 'pending',
      _offlineError: item.error || '',
      _hasLocalReceipt: Boolean(item.receiptBlob),
      _createdAt: item.createdAt,
      receipt_path: '',
    };

    if (item.endpoint === '/api/expenses/split' && item.fields?.splits_json) {
      try {
        const splits = JSON.parse(item.fields.splits_json);
        if (Array.isArray(splits) && splits.length > 0) {
          return splits.map((s, idx) => ({
            ...baseCommon,
            id: `offline-${item.id}-${idx}`,
            st_id: s.is_non_st ? null : (item.stId || (s.st_id ? Number(s.st_id) : null)),
            daily_plan_id: s.daily_plan_id || null,
            date: s.date || item.meta?.date || '',
            category: item.fields?.category || item.meta?.category || 'Lainnya',
            amount: Number(s.amount || 0),
            keterangan: s.keterangan || item.fields?.keterangan || '',
            description: s.keterangan || item.fields?.keterangan || '',
            wo_number: s.wo_number || '',
            is_manual_non_st: s.is_non_st ? 1 : 0,
          }));
        }
      } catch {}
    }

    return [{
      ...baseCommon,
      id: `offline-${item.id}`,
      st_id: item.meta?.is_non_st ? null : item.stId,
      daily_plan_id: item.fields?.daily_plan_id ? Number(item.fields.daily_plan_id) : null,
      date: item.fields?.date || item.meta?.date || '',
      category: item.fields?.category || item.meta?.category || 'Lainnya',
      amount: Number(item.fields?.amount || item.meta?.amount || 0),
      keterangan: item.fields?.keterangan || item.meta?.keterangan || '',
      description: item.fields?.keterangan || item.meta?.keterangan || '',
      wo_number: item.fields?.wo_number || item.meta?.wo_number || '',
      is_manual_non_st: item.meta?.is_non_st ? 1 : 0,
    }];
  }

  async function getPendingForSt(stId) {
    const items = await getOutboxItems();
    const numericStId = Number(stId);
    return items.filter((item) => {
      if (item.stId === numericStId) return true;
      if (item.endpoint === '/api/expenses/split' && item.fields?.splits_json) {
        try {
          const splits = JSON.parse(item.fields.splits_json);
          return Array.isArray(splits) && splits.some((s) => !s.is_non_st && Number(s.st_id || item.stId) === numericStId);
        } catch {
          return false;
        }
      }
      return false;
    });
  }

  function subscribe(fn) {
    if (typeof fn === 'function') listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function notifyListeners(payload) {
    listeners.forEach((fn) => {
      try { fn(payload); } catch {}
    });
  }

  function startAutoSyncListeners() {
    recoverStaleSyncingItems().then(() => {
      if (navigator.onLine !== false && hasValidSession()) {
        flushOutbox().catch(() => {});
      }
    });

    window.addEventListener('online', () => {
      notifyListeners({ type: 'network-change', online: true });
      flushOutbox().catch(() => {});
    });
    window.addEventListener('offline', () => {
      notifyListeners({ type: 'network-change', online: false });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false && hasValidSession()) {
        flushOutbox().catch(() => {});
      }
    });
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'FLUSH_EXPENSE_OUTBOX') {
          flushOutbox().catch(() => {});
        }
      });
    }
    if (!periodicTimer) {
      periodicTimer = setInterval(async () => {
        if (navigator.onLine !== false && hasValidSession()) {
          const items = await getOutboxItems();
          if (items.some((it) => it.status === 'pending')) {
            flushOutbox().catch(() => {});
          }
        }
      }, 30000);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startAutoSyncListeners, { once: true });
  } else {
    startAutoSyncListeners();
  }

  window.stOffline = {
    cacheSet,
    cacheGet,
    fetchWithTimeout,
    fetchJsonWithCache,
    submitExpense,
    flushOutbox,
    getOutboxItems,
    removeOutboxItem,
    retryOutboxItem,
    getPendingForSt,
    toVirtualExpenses,
    subscribe,
  };
})();
