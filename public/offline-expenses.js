// Offline Cache & Expense Outbox Queue (IndexedDB) for ST Bina Pertiwi PWA
(function initStOfflineModule() {
  const DB_NAME = 'st_bp_offline_v1';
  const DB_VERSION = 2;
  const STORE_CACHE = 'kv_cache';
  const STORE_OUTBOX = 'expense_outbox';
  const MEMORY_CACHE = new Map();

  let dbPromise = null;
  let flushPromise = null;
  let periodicTimer = null;
  const listeners = new Set();

  function activeSession() {
    const session = window.getStSession?.();
    const userId = Number(window.getStUser?.()?.id);
    return session && userId > 0 ? { ...session, userId } : null;
  }

  function sameSession(session) {
    const current = activeSession();
    return Boolean(current && session && current.id === session.id && current.userId === session.userId);
  }

  function requireSession(session) {
    if (!sameSession(session)) throw new DOMException('Sesi berubah.', 'AbortError');
  }

  let encryptionKey;
  const decodeBase64Url = value => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const encodeBase64Url = value => btoa(String.fromCharCode(...value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const importKey = raw => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

  async function getEncryptionKey(session) {
    requireSession(session);
    if (encryptionKey?.sessionId === session.id) return encryptionKey.key;
    const encoded = await window.getStOfflineKey?.(session);
    requireSession(session);
    if (!encoded || !globalThis.crypto?.subtle) {
      throw new Error('Penyimpanan offline terkunci. Hubungkan perangkat dan masuk kembali.');
    }
    const key = await importKey(decodeBase64Url(encoded));
    requireSession(session);
    encryptionKey = { sessionId: session.id, key };
    return key;
  }

  async function seal(key, label, data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(label) }, key, data);
    return { iv, sealed };
  }

  function unseal(key, label, record) {
    return crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: record.iv, additionalData: new TextEncoder().encode(label) }, key, record.sealed
    );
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
      const fallbackTimer = setTimeout(() => resolve(null), 2000);
      const finish = (val) => {
        clearTimeout(fallbackTimer);
        resolve(val);
      };
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (event) => {
          const db = event.target.result;
          if (!db.objectStoreNames.contains(STORE_CACHE)) {
            db.createObjectStore(STORE_CACHE, { keyPath: 'key' });
          }
          if (event.oldVersion === 1) {
            event.target.transaction.objectStore(STORE_CACHE).clear();
          }
          if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
            const store = db.createObjectStore(STORE_OUTBOX, { keyPath: 'id' });
            store.createIndex('userId', 'userId', { unique: false });
          }
        };
        req.onsuccess = () => {
          req.result.onversionchange = () => req.result.close();
          finish(req.result);
        };
        req.onerror = () => finish(null);
        req.onblocked = () => finish(null);
      } catch {
        finish(null);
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

  function idbCommit(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error('Penyimpanan lokal dibatalkan.'));
    });
  }

  async function cacheSet(name, value, session = activeSession()) {
    if (!sameSession(session)) return;
    const key = `${session.userId}:${name}`;
    MEMORY_CACHE.set(key, { value, updatedAt: Date.now() });
    try {
      const db = await openDb();
      if (!db) return;
      const cipher = await getEncryptionKey(session);
      const payload = await seal(cipher, `cache:${key}`, new TextEncoder().encode(JSON.stringify(value)));
      requireSession(session);
      const tx = db.transaction(STORE_CACHE, 'readwrite');
      tx.objectStore(STORE_CACHE).put({ key, ...payload, updatedAt: Date.now() });
      await idbCommit(tx);
    } catch {}
  }

  async function cacheGet(name, session) {
    requireSession(session);
    const key = `${session.userId}:${name}`;
    const inMemory = MEMORY_CACHE.get(key);
    if (inMemory) return inMemory;
    const db = await openDb();
    try {
      if (!db) return null;
      const tx = db.transaction(STORE_CACHE, 'readonly');
      const record = await idbRequest(tx.objectStore(STORE_CACHE).get(key));
      if (record?.sealed) {
        const cipher = await getEncryptionKey(session);
        const raw = await unseal(cipher, `cache:${key}`, record);
        requireSession(session);
        const decoded = { value: JSON.parse(new TextDecoder().decode(raw)), updatedAt: record.updatedAt };
        MEMORY_CACHE.set(key, decoded);
        return decoded;
      }
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
    }
    requireSession(session);
    return null;
  }

  async function forgetCachedData(userId) {
    MEMORY_CACHE.clear();
    encryptionKey = null;
    if (!userId) return;
    const db = await openDb();
    if (!db) return;
    const prefix = `${userId}:`;
    const tx = db.transaction(STORE_CACHE, 'readwrite');
    tx.objectStore(STORE_CACHE).delete(IDBKeyRange.bound(prefix, `${userId};`, false, true));
    await idbCommit(tx);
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
    const session = activeSession();
    requireSession(session);
    if (navigator.onLine === false) {
      const cached = await cacheGet(cacheName, session);
      if (cached) return { data: cached.value, fromCache: true, updatedAt: cached.updatedAt };
      throw new Error('Tidak ada koneksi internet dan cache belum tersedia.');
    }

    try {
      const res = await fetchWithTimeout(url, {}, timeoutMs);
      if (res.ok) {
        const data = await res.json();
        requireSession(session);
        await cacheSet(cacheName, data, session);
        requireSession(session);
        return { data, fromCache: false, updatedAt: Date.now() };
      }
      if (!isTransientStatus(res.status) && res.status < 500) {
        const errData = await res.json().catch(() => ({}));
        const err = new Error(errData.error || `HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const cached = await cacheGet(cacheName, session);
      if (cached) return { data: cached.value, fromCache: true, updatedAt: cached.updatedAt };
      throw new Error(`Server error (${res.status})`);
    } catch (err) {
      if (err && err.status && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429) {
        throw err;
      }
      const cached = await cacheGet(cacheName, session);
      if (cached) return { data: cached.value, fromCache: true, updatedAt: cached.updatedAt };
      throw err;
    }
  }

  async function sealOutboxRecord(record, key) {
    const { id, userId, receiptBlob, ...data } = record;
    const label = `outbox:${userId}:${id}`;
    const sealed = await seal(key, label, new TextEncoder().encode(JSON.stringify(data)));
    const receipt = receiptBlob ? await seal(key, `${label}:receipt`, await receiptBlob.arrayBuffer()) : null;
    return { id, userId, ...sealed, receipt };
  }

  async function putOutboxRecord(record, session) {
    requireSession(session);
    if (record.userId !== session.userId) throw new Error('Pengeluaran berasal dari akun lain.');
    const db = await openDb();
    if (!db) throw new Error('Penyimpanan lokal IndexedDB tidak tersedia di perangkat ini.');
    const key = await getEncryptionKey(session);
    const sealed = await sealOutboxRecord(record, key);
    requireSession(session);
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    tx.objectStore(STORE_OUTBOX).put(sealed);
    await idbCommit(tx);
  }

  let legacyProtection;
  function protectLegacyOutbox() {
    const session = activeSession();
    if (!session || !navigator.onLine) return Promise.resolve();
    if (legacyProtection) return legacyProtection;
    legacyProtection = (async () => {
      const db = await openDb();
      if (!db) return;
      const tx = db.transaction(STORE_OUTBOX, 'readonly');
      const legacy = [];
      await new Promise((resolve, reject) => {
        const request = tx.objectStore(STORE_OUTBOX).openCursor();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return resolve();
          const row = cursor.value;
          if (!row.sealed && row.userId !== session.userId) legacy.push(row);
          cursor.continue();
        };
      });
      for (const record of legacy) {
        requireSession(session);
        const raw = crypto.getRandomValues(new Uint8Array(32));
        const res = await fetchWithTimeout('/api/auth/legacy-outbox-key', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: record.userId, itemId: record.id, key: encodeBase64Url(raw) }),
        });
        if (res.status === 400 || res.status === 404) continue;
        if (!res.ok) throw new Error('Gagal melindungi antrean offline lama.');
        const wrappedKey = await res.json();
        const sealed = await sealOutboxRecord(record, await importKey(raw));
        requireSession(session);
        const store = db.transaction(STORE_OUTBOX, 'readwrite').objectStore(STORE_OUTBOX);
        const current = await idbRequest(store.get(record.id));
        if (sameSession(session) && current?.userId === record.userId && !current.sealed) {
          await idbRequest(store.put({ ...sealed, wrappedKey }));
        }
      }
    })().catch(err => {
      legacyProtection = null;
      throw err;
    });
    return legacyProtection;
  }

  async function deleteOutboxRecord(id, session) {
    requireSession(session);
    const db = await openDb();
    requireSession(session);
    if (!db) return;
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    const store = tx.objectStore(STORE_OUTBOX);
    const record = await idbRequest(store.get(id));
    if (sameSession(session) && record?.userId === session.userId) await idbRequest(store.delete(id));
  }

  async function getOutboxItems(session = activeSession()) {
    if (!sameSession(session)) return [];
    const db = await openDb();
    if (!db || !sameSession(session)) return [];
    const tx = db.transaction(STORE_OUTBOX, 'readonly');
    const idx = tx.objectStore(STORE_OUTBOX).index('userId');
    const rows = await idbRequest(idx.getAll(session.userId));
    if (!rows.length || !sameSession(session)) return [];
    const key = await getEncryptionKey(session);
    const items = [];
    for (const row of rows) {
      requireSession(session);
      if (!row.sealed) {
        await putOutboxRecord(row, session);
        items.push(row);
        continue;
      }
      const label = `outbox:${row.userId}:${row.id}`;
      const itemKey = row.wrappedKey ? await importKey(await unseal(key, `outbox-wrap:${row.userId}:${row.id}`, {
        iv: decodeBase64Url(row.wrappedKey.iv), sealed: decodeBase64Url(row.wrappedKey.sealed),
      })) : key;
      const raw = await unseal(itemKey, label, row);
      const data = JSON.parse(new TextDecoder().decode(raw));
      const receipt = row.receipt && await unseal(itemKey, `${label}:receipt`, row.receipt);
      items.push({ ...data, id: row.id, userId: row.userId,
        receiptBlob: receipt ? new Blob([receipt], { type: data.receiptType }) : null });
    }
    requireSession(session);
    return items.sort((a, b) => a.createdAt - b.createdAt);
  }

  async function recoverStaleSyncingItems() {
    const session = activeSession();
    const items = await getOutboxItems(session);
    let changed = false;
    const now = Date.now();
    for (const item of items) {
      if (item.status === 'syncing') {
        item.status = 'pending';
        item.updatedAt = now;
        await putOutboxRecord(item, session);
        changed = true;
      }
    }
    if (changed && sameSession(session)) notifyListeners({ type: 'outbox-updated' });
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

  async function sendOutboxItem(item, session) {
    requireSession(session);
    if (item.userId !== session.userId) throw new Error('Pengeluaran berasal dari akun lain.');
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
      code: errData.code || '',
      detail: errData.detail || null,
      error: errData.error || `Gagal mengirim data (HTTP ${res.status}).`,
    };
  }

  async function submitExpense({ endpoint = '/api/expenses', fields = {}, receiptFile = null, meta = {}, discardOnDuplicate = false }) {
    const session = activeSession();
    const userId = session?.userId;
    if (!userId) {
      throw new Error('Sesi pengguna tidak ditemukan. Silakan login terlebih dahulu.');
    }

    // Write-ahead: berkas ASLI disimpan dulu, kompresi menyusul setelah item
    // tercatat di IndexedDB. Kalau tab ditutup saat "Memproses nota...", data
    // tetap ada di antrean (dulu kompresi dilakukan sebelum simpan).
    let processedBlob = receiptFile || null;
    let receiptName = receiptFile?.name || '';
    let receiptType = receiptFile?.type || '';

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
    await putOutboxRecord(item, session);

    // Kompresi setelah tercatat: item tetap aman walau proses ini terputus.
    if (receiptFile && typeof window.compressReceiptImage === 'function') {
      try {
        const compressed = await window.compressReceiptImage(receiptFile);
        if (compressed && compressed.size > 0 && compressed.size < receiptFile.size) {
          item.receiptBlob = compressed;
          item.receiptName = compressed.name || receiptName || receiptFile.name || 'receipt.jpg';
          item.receiptType = compressed.type || receiptType || 'image/jpeg';
          item.updatedAt = Date.now();
          await putOutboxRecord(item, session);
        }
      } catch { /* berkas asli sudah tersimpan */ }
    }

    if (navigator.onLine === false) {
      registerAndroidBgSync();
      notifyListeners({ type: 'outbox-updated' });
      return { queued: true, reason: 'offline', item };
    }

    try {
      const result = await sendOutboxItem(item, session);
      if (result.ok) {
        await deleteOutboxRecord(item.id, session);
        notifyListeners({ type: 'outbox-updated' });
        return { queued: false, data: result.data };
      }

      if (result.status === 401) {
        item.status = 'pending';
        item.updatedAt = Date.now();
        await putOutboxRecord(item, session);
        notifyListeners({ type: 'outbox-updated' });
        return { queued: true, reason: 'auth', item };
      }

      if (!result.transient && result.status >= 400 && result.status < 500) {
        const valErr = new Error(result.error);
        valErr.isValidationError = true;
        valErr.code = result.code || '';
        valErr.status = result.status;
        valErr.detail = result.detail || null;

        // Nota ganda (DUPLICATE_RECEIPT) juga jatuh ke jalur ini: antrean lokal
        // dibuang supaya layar bersih setelah user membatalkan. Kalau user
        // memilih "tetap simpan", pemanggil mengirim ulang dengan allow_duplicate=1.

        await deleteOutboxRecord(item.id, session);
        notifyListeners({ type: 'outbox-updated' });
        throw valErr;
      }

      item.status = 'pending';
      item.retryCount = (item.retryCount || 0) + 1;
      item.nextRetryAt = Date.now() + Math.min(300000, 5000 * (2 ** Math.min(6, item.retryCount - 1)));
      item.updatedAt = Date.now();
      await putOutboxRecord(item, session);
      registerAndroidBgSync();
      notifyListeners({ type: 'outbox-updated' });
      return { queued: true, reason: 'network', item };
    } catch (err) {
      if (!sameSession(session)) return { queued: true, reason: 'auth', item };
      if (err && err.isValidationError) {
        throw err;
      }

      item.status = 'pending';
      item.retryCount = (item.retryCount || 0) + 1;
      item.nextRetryAt = Date.now() + Math.min(300000, 5000 * (2 ** Math.min(6, item.retryCount - 1)));
      item.updatedAt = Date.now();
      await putOutboxRecord(item, session);
      registerAndroidBgSync();
      notifyListeners({ type: 'outbox-updated' });
      return { queued: true, reason: 'network', item };
    }
  }

  async function flushOutbox({ manual = false } = {}) {
    if (flushPromise) return flushPromise;
    const session = activeSession();
    flushPromise = (async () => {
      if (!session || navigator.onLine === false) {
        const items = await getOutboxItems(session);
        return { synced: 0, remaining: items.length };
      }

      const now = Date.now();
      const items = await getOutboxItems(session);
      const targets = items.filter((it) => {
        if (manual && it.status === 'failed') return true;
        if (it.status !== 'pending' && it.status !== 'syncing') return false;
        if (!manual && it.nextRetryAt && it.nextRetryAt > now) return false;
        return true;
      });
      if (targets.length === 0) {
        return { synced: 0, remaining: items.length };
      }

      let synced = 0;
      let stoppedByNetwork = false;
      notifyListeners({ type: 'sync-start', total: targets.length });

      for (const item of targets) {
        if (!sameSession(session) || navigator.onLine === false) {
          stoppedByNetwork = true;
          break;
        }
        item.status = 'syncing';
        item.updatedAt = Date.now();
        await putOutboxRecord(item, session);
        notifyListeners({ type: 'outbox-updated' });

        try {
          const result = await sendOutboxItem(item, session);
          if (result.ok) {
            await deleteOutboxRecord(item.id, session);
            synced += 1;
            notifyListeners({ type: 'outbox-updated' });
            continue;
          }
          if (result.status === 401) {
            item.status = 'pending';
            item.updatedAt = Date.now();
            await putOutboxRecord(item, session);
            break;
          }
          if (!result.transient && result.status >= 400 && result.status < 500) {
            if (result.code === 'DUPLICATE_RECEIPT') {
              await deleteOutboxRecord(item.id, session);
              notifyListeners({ type: 'outbox-updated' });
              continue;
            }
            item.status = 'failed';
            item.error = result.error;
            if (result.detail) item.duplicateDetail = result.detail;
            item.updatedAt = Date.now();
            await putOutboxRecord(item, session);
            notifyListeners({ type: 'outbox-updated' });
            continue;
          }
          item.status = 'pending';
          item.retryCount = (item.retryCount || 0) + 1;
          item.nextRetryAt = Date.now() + Math.min(300000, 5000 * (2 ** Math.min(6, item.retryCount - 1)));
          item.updatedAt = Date.now();
          await putOutboxRecord(item, session);
          stoppedByNetwork = true;
          break;
        } catch {
          if (!sameSession(session)) break;
          item.status = 'pending';
          item.retryCount = (item.retryCount || 0) + 1;
          item.nextRetryAt = Date.now() + Math.min(300000, 5000 * (2 ** Math.min(6, item.retryCount - 1)));
          item.updatedAt = Date.now();
          await putOutboxRecord(item, session);
          stoppedByNetwork = true;
          break;
        }
      }

      const remainingList = await getOutboxItems(session);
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
    await deleteOutboxRecord(id, activeSession());
    notifyListeners({ type: 'outbox-updated' });
  }

  async function retryOutboxItem(id) {
    const session = activeSession();
    const items = await getOutboxItems(session);
    const target = items.find((it) => it.id === id);
    if (!target) return { synced: 0, remaining: items.length };
    target.status = 'pending';
    target.error = '';
    target.nextRetryAt = 0;
    target.updatedAt = Date.now();
    await putOutboxRecord(target, session);
    notifyListeners({ type: 'outbox-updated' });
    return flushOutbox({ manual: true });
  }

  // User memilih "tetap simpan" untuk nota yang ditolak server sebagai ganda.
  async function ackDuplicateOutboxItem(id) {
    const session = activeSession();
    const items = await getOutboxItems(session);
    const target = items.find((it) => it.id === id);
    if (!target) return { synced: 0, remaining: items.length };
    target.fields = { ...(target.fields || {}), allow_duplicate: '1' };
    target.status = 'pending';
    target.error = '';
    target.duplicateDetail = null;
    target.nextRetryAt = 0;
    target.updatedAt = Date.now();
    await putOutboxRecord(target, session);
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
    void openDb();
    protectLegacyOutbox().catch(() => {});
    recoverStaleSyncingItems().then(() => {
      if (navigator.onLine !== false && activeSession()) {
        flushOutbox().catch(() => {});
      }
    }).catch(() => {});

    window.addEventListener('online', () => {
      protectLegacyOutbox().catch(() => {});
      notifyListeners({ type: 'network-change', online: true });
      flushOutbox().catch(() => {});
    });
    window.addEventListener('offline', () => {
      notifyListeners({ type: 'network-change', online: false });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false && activeSession()) {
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
      periodicTimer = setInterval(() => {
        if (navigator.onLine !== false && activeSession()) {
          flushOutbox().catch(() => {});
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
    forgetCachedData,
    protectLegacyOutbox,
    fetchWithTimeout,
    fetchJsonWithCache,
    submitExpense,
    flushOutbox,
    getOutboxItems,
    removeOutboxItem,
    retryOutboxItem,
    ackDuplicateOutboxItem,
    getPendingForSt,
    toVirtualExpenses,
    subscribe,
  };
})();
