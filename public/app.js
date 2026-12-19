// Ikon kategori: emoji, satu sumber untuk tombol kategori, daftar pengeluaran,
// dan grup di menu Surat Tugas.
const catIcons = {
  'Fuel': '⛽️',
  'Hotel': '🏨',
  'Taxi': '🚕',
  'Ticket': '🎫',
  'Tiket': '🎫',
  'Airport Tax': '📦',
  'Upah Perjalanan Dinas': '💼',
  'UPD': '💼',
  'Tol': '🛣️',
  'Parkir': '🅿️',
  'Laundry': '🧺',
  'Cuci Mobil': '🚗',
  'Makan': '🍽️'
};

// Resolusi berbasis kata kunci supaya varian label ikut dapat ikon yang benar
// ("BBM / Pertalite / Pertamax", "Taxi / Grab / Gojek", "Makan Siang").
function stCatIconKey(category) {
  const s = String(category || '').toLowerCase().trim();
  if (!s) return '';
  if (s.includes('perjalanan dinas') || s === 'upd' || s.startsWith('upd')) return 'Upah Perjalanan Dinas';
  if (s.includes('bbm') || s.includes('fuel') || s.includes('pertalite') || s.includes('pertamax') || s.includes('solar') || s.includes('bensin')) return 'Fuel';
  if (s.includes('hotel') || s.includes('penginapan') || s.includes('losmen')) return 'Hotel';
  if (s.includes('cuci mobil') || s.includes('car wash')) return 'Cuci Mobil';
  if (s.includes('taxi') || s.includes('taksi') || s.includes('grab') || s.includes('gojek') || s.includes('ojek')) return 'Taxi';
  if (s.includes('tol')) return 'Tol';
  if (s.includes('parkir')) return 'Parkir';
  if (s.includes('laundry') || s.includes('cuci baju')) return 'Laundry';
  if (s.includes('makan') || s.includes('sarapan') || s.includes('konsumsi') || s.includes('restoran')) return 'Makan';
  if (s.includes('airport') || s.includes('bandara') || s.includes('pesawat') || s.includes('flight')) return 'Airport Tax';
  if (s.includes('tiket') || s.includes('ticket')) return 'Ticket';
  return '';
}

function stExpenseIcon(category) {
  return catIcons[stCatIconKey(category)] || catIcons[category] || '🧾';
}
// ST Deklarasi Mobile PWA - CashFlow Style Logic with ST-Level Hierarchy
function authUploadUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const url = new URL(rawUrl, location.origin);
    if (url.origin === location.origin && url.pathname.startsWith('/uploads/')) {
      return escapeHtml(url.pathname);
    }
    const portalUrl = new URL(rawUrl, 'https://apps.binapertiwi.co.id/ess/');
    if (portalUrl.origin === 'https://apps.binapertiwi.co.id') return escapeHtml(portalUrl.href);
  } catch {}
  return '';
}

function getLocalUploadPath(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const url = new URL(rawUrl, location.origin);
    if (url.origin === location.origin && url.pathname.startsWith('/uploads/')) {
      return url.pathname;
    }
  } catch {}
  return '';
}

function revokeProtectedBlobUrl(target) {
  if (target?._protectedBlobUrl) {
    URL.revokeObjectURL(target._protectedBlobUrl);
    target._protectedBlobUrl = '';
  }
}

async function fetchProtectedUploadBlob(uploadPath) {
  const session = window.getStSession?.();
  const headers = session?.id ? { 'X-ST-Session': session.id } : {};
  const res = await fetch(uploadPath, { credentials: 'same-origin', headers });
  if (!res.ok) {
    let errMsg = '';
    try {
      const data = await res.json();
      errMsg = data?.error || '';
    } catch {}
    const err = new Error(errMsg || `Gagal membuka file (${res.status}).`);
    err.status = res.status;
    throw err;
  }
  return res.blob();
}

async function loadProtectedImage(imgEl, rawUrl) {
  if (!imgEl) return;
  revokeProtectedBlobUrl(imgEl);
  const reqId = (Number(imgEl.dataset.protectedReqId || 0) || 0) + 1;
  imgEl.dataset.protectedReqId = String(reqId);
  const localPath = getLocalUploadPath(rawUrl);
  if (!localPath) {
    imgEl.src = rawUrl || '';
    return;
  }
  imgEl.removeAttribute('src');
  try {
    const blob = await fetchProtectedUploadBlob(localPath);
    if (imgEl.dataset.protectedReqId !== String(reqId)) return;
    const blobUrl = URL.createObjectURL(blob);
    imgEl._protectedBlobUrl = blobUrl;
    imgEl.src = blobUrl;
  } catch {
    if (imgEl.dataset.protectedReqId === String(reqId)) {
      imgEl.style.display = 'none';
    }
  }
}

let activeNotaPreviewReqId = 0;
let activeNotaPreviewBlobUrl = '';

// ===== Zoom preview nota (gambar) =====
const NOTA_ZOOM_MIN = 1;
const NOTA_ZOOM_MAX = 4;
const NOTA_ZOOM_STEP = 1.5;
let notaZoomState = { scale: 1, x: 0, y: 0, pointers: new Map(), pinchStart: null, lastTapAt: 0, multiGesture: false, moveDist: 0 };
let pdfPreviewBlobUrls = [];

function notaZoomEls() {
  return {
    wrap: document.getElementById('nota-zoom'),
    img: document.getElementById('nota-zoom-img'),
    level: document.getElementById('nota-zoom-level'),
    out: document.getElementById('nota-zoom-out'),
    reset: document.getElementById('nota-zoom-reset'),
    hint: document.getElementById('nota-zoom-hint'),
  };
}

function notaZoomClamp() {
  const { img } = notaZoomEls();
  const st = notaZoomState;
  st.scale = Math.min(NOTA_ZOOM_MAX, Math.max(NOTA_ZOOM_MIN, st.scale));
  if (!img) return;
  if (st.scale <= 1.001) {
    st.scale = 1;
    st.x = 0;
    st.y = 0;
    return;
  }
  const w = img.clientWidth || 1;
  const h = img.clientHeight || 1;
  const maxX = (w * (st.scale - 1)) / 2;
  const maxY = (h * (st.scale - 1)) / 2;
  st.x = Math.min(maxX, Math.max(-maxX, st.x));
  st.y = Math.min(maxY, Math.max(-maxY, st.y));
}

function notaZoomApply(animate = true) {
  const { wrap, img, level, out, reset, hint } = notaZoomEls();
  if (!img) return;
  notaZoomClamp();
  // Saat 1x, geser vertikal tetap dipakai untuk menggulir halaman PDF;
  // saat zoom, satu jari dipakai menggeser gambar.
  if (wrap) {
    const zoomed = notaZoomState.scale > 1.001;
    wrap.style.touchAction = zoomed ? 'none' : 'pan-y';
    // PDF banyak halaman: saat 1x kotak bisa digulir; saat zoom digeser via transform.
    wrap.style.overflowY = zoomed ? 'hidden' : 'auto';
  }
  img.style.transition = animate ? '' : 'none';
  img.style.transform = `translate(${notaZoomState.x}px, ${notaZoomState.y}px) scale(${notaZoomState.scale})`;
  const pct = Math.round(notaZoomState.scale * 100);
  if (level) level.textContent = `${(pct / 100).toFixed(notaZoomState.scale < 1.25 ? 0 : 1).replace('.', ',')}x`;
  if (out) out.disabled = notaZoomState.scale <= NOTA_ZOOM_MIN + 0.001;
  if (reset) reset.disabled = notaZoomState.scale <= 1.001;
  if (hint) hint.classList.toggle('is-on', notaZoomState.scale > 1.001);
}

function notaZoomSet(scale, { animate = true } = {}) {
  notaZoomState.scale = scale;
  if (scale <= 1.001) {
    notaZoomState.x = 0;
    notaZoomState.y = 0;
  }
  notaZoomApply(animate);
}

function notaZoomToggleAt(clientX, clientY) {
  const { img } = notaZoomEls();
  if (!img) return;
  if (notaZoomState.scale > 1.001) {
    notaZoomSet(1);
    return;
  }
  const rect = img.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const target = 2.5;
  // Geser titik yang diketuk ke tengah supaya bagian kecil nota langsung terbaca.
  notaZoomState.x = (cx - clientX) * target;
  notaZoomState.y = (cy - clientY) * target;
  notaZoomState.scale = target;
  notaZoomApply();
}

function initNotaZoom() {
  const { wrap, img, out, reset, level } = notaZoomEls();
  const inBtn = document.getElementById('nota-zoom-in');
  notaZoomState = { scale: 1, x: 0, y: 0, pointers: new Map(), pinchStart: null, lastTapAt: 0, multiGesture: false, moveDist: 0 };
  if (!img || !wrap) return;
  notaZoomApply(false);

  inBtn?.addEventListener('click', () => notaZoomSet(notaZoomState.scale * NOTA_ZOOM_STEP));
  out?.addEventListener('click', () => notaZoomSet(notaZoomState.scale / NOTA_ZOOM_STEP));
  reset?.addEventListener('click', () => notaZoomSet(1));
  if (level) level.textContent = '1x';

  const dist = () => {
    const pts = Array.from(notaZoomState.pointers.values());
    if (pts.length < 2) return 0;
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  };

  wrap.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    try { wrap.setPointerCapture?.(event.pointerId); } catch { /* pointer sintetis / sudah lepas */ }
    notaZoomState.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    img.classList.add('is-dragging');
    if (notaZoomState.pointers.size === 2) {
      notaZoomState.pinchStart = { dist: dist(), scale: notaZoomState.scale };
      notaZoomState.multiGesture = true;
    }
  });

  wrap.addEventListener('pointermove', (event) => {
    const prev = notaZoomState.pointers.get(event.pointerId);
    if (!prev) return;
    const next = { x: event.clientX, y: event.clientY };
    notaZoomState.pointers.set(event.pointerId, next);

    if (notaZoomState.pointers.size >= 2 && notaZoomState.pinchStart) {
      const d = dist();
      if (d > 0) {
        notaZoomState.scale = (notaZoomState.pinchStart.scale * d) / notaZoomState.pinchStart.dist;
        notaZoomApply(false);
      }
      return;
    }
    if (notaZoomState.scale > 1.001) {
      notaZoomState.x += next.x - prev.x;
      notaZoomState.y += next.y - prev.y;
      notaZoomState.moveDist += Math.hypot(next.x - prev.x, next.y - prev.y);
      notaZoomApply(false);
    }
  });

  const endPointer = (event) => {
    if (!notaZoomState.pointers.has(event.pointerId)) return;
    notaZoomState.pointers.delete(event.pointerId);
    if (notaZoomState.pointers.size < 2) notaZoomState.pinchStart = null;
    if (notaZoomState.pointers.size === 0) {
      img.classList.remove('is-dragging');
      notaZoomState.lastMoveDist = notaZoomState.moveDist;
      notaZoomState.moveDist = 0;
      notaZoomApply();
      // Cubit selalu menghasilkan dua pointerup berdekatan; jangan dibaca
      // sebagai ketukan dua kali.
      if (notaZoomState.multiGesture) {
        setTimeout(() => { notaZoomState.multiGesture = false; }, 350);
      }
    }
  };
  wrap.addEventListener('pointerup', endPointer);
  wrap.addEventListener('pointercancel', endPointer);
  wrap.addEventListener('pointerleave', endPointer);

  // Ketuk dua kali (mouse) dan dua ketukan cepat (sentuh) untuk zoom cepat.
  wrap.addEventListener('dblclick', (event) => {
    event.preventDefault();
    notaZoomToggleAt(event.clientX, event.clientY);
  });
  wrap.addEventListener('pointerup', (event) => {
    if (event.pointerType === 'mouse') return;
    if (notaZoomState.multiGesture || (notaZoomState.lastMoveDist || 0) > 8) return;
    const now = Date.now();
    if (now - notaZoomState.lastTapAt < 300) {
      notaZoomState.lastTapAt = 0;
      notaZoomToggleAt(event.clientX, event.clientY);
    } else {
      notaZoomState.lastTapAt = now;
    }
  });

  wrap.addEventListener('wheel', (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    notaZoomSet(notaZoomState.scale * (event.deltaY < 0 ? 1.12 : 0.89), { animate: false });
  }, { passive: false });

  window.addEventListener('resize', () => notaZoomApply(false));
}

function pdfPreviewFallbackCard(bodyEl, fileName, sizeKb, message) {
  bodyEl.innerHTML = `
    <div style="padding:24px 16px; text-align:center; display:flex; flex-direction:column; align-items:center; gap:10px;">
      <div style="font-size:42px; line-height:1;">📄</div>
      <div style="font-size:13.5px; font-weight:800; color:#0f172a; word-break:break-word;">${escapeHtml(fileName)}</div>
      <div style="font-size:12px; color:#64748b;">Dokumen PDF${sizeKb ? ` • ${sizeKb} KB` : ''}</div>
      <div style="font-size:11.5px; color:#b45309; font-weight:700; max-width:280px; line-height:1.5;">${escapeHtml(message)}</div>
    </div>`;
}

// Render PDF jadi gambar supaya bisa di-zoom seperti foto nota. Halaman 1
// ditampilkan dulu (umpan balik cepat), halaman 2-3 menyusul di belakang.
function pdfPreviewCaption(count, total) {
  if (total >= 3) return '3 halaman pertama ditampilkan. Halaman lain lewat tombol Buka PDF.';
  return `${count} halaman ditampilkan.`;
}

function mountPdfPages(pages, fileName, bodyEl) {
  if (pdfPreviewBlobUrls.length) pdfPreviewBlobUrls.forEach((u) => URL.revokeObjectURL(u));
  pdfPreviewBlobUrls = pages.map((p) => URL.createObjectURL(p.blob));
  bodyEl.innerHTML = `
    <div class="nota-zoom" id="nota-zoom">
      <div class="nota-zoom-stack" id="nota-zoom-img">
        ${pages.map((p, i) => `<img src="${pdfPreviewBlobUrls[i]}" alt="${escapeHtml(fileName)} halaman ${p.page}" draggable="false" />`).join('')}
      </div>
      <span class="nota-zoom-hint" id="nota-zoom-hint">Geser untuk melihat bagian lain</span>
    </div>
    <div class="nota-zoom-bar">
      <button type="button" class="nota-zoom-btn" id="nota-zoom-out" aria-label="Perkecil">&minus;</button>
      <span class="nota-zoom-level" id="nota-zoom-level">1x</span>
      <button type="button" class="nota-zoom-btn" id="nota-zoom-in" aria-label="Perbesar">+</button>
      <button type="button" class="nota-zoom-reset" id="nota-zoom-reset">Reset</button>
    </div>
    <div id="nota-zoom-caption" style="margin-top:6px; font-size:10.5px; color:#94a3b8; font-weight:650; text-align:center;">${escapeHtml(pdfPreviewCaption(pages.length, pages.length))} Cubit atau ketuk dua kali untuk zoom (maks 4x)</div>`;
  initNotaZoom();
}

function appendPdfPages(pages) {
  const stack = document.getElementById('nota-zoom-img');
  const caption = document.getElementById('nota-zoom-caption');
  if (!stack) return;
  const fileName = document.getElementById('nota-preview-subtitle')?.textContent || 'nota';
  for (const p of pages) {
    const url = URL.createObjectURL(p.blob);
    pdfPreviewBlobUrls.push(url);
    const img = document.createElement('img');
    img.src = url;
    img.alt = `${fileName} halaman ${p.page}`;
    img.draggable = false;
    stack.appendChild(img);
  }
  if (caption) {
    const total = stack.querySelectorAll('img').length;
    caption.textContent = `${pdfPreviewCaption(total, total)} Cubit atau ketuk dua kali untuk zoom (maks 4x)`;
  }
  notaZoomApply(false);
}

async function renderPdfPreviewPages(blob, fileName, reqId, bodyEl) {
  const renderer = window.ReceiptPdfRender;
  try {
    if (!renderer || typeof renderer.renderPages !== 'function') {
      throw new Error('Pustaka pembaca PDF belum siap.');
    }
    const file = new File([blob], /\.pdf$/i.test(fileName) ? fileName : `${fileName}.pdf`, { type: 'application/pdf' });
    const opts = { maxWidth: 1600, quality: 0.9, timeoutMs: 25000 };
    const first = await renderer.renderPages(file, { ...opts, pageNumbers: [1], maxPages: 1 });
    if (reqId !== activeNotaPreviewReqId) return;
    if (!first || first.length === 0) throw new Error('Halaman PDF tidak bisa dirender.');
    mountPdfPages(first, fileName, bodyEl);

    // Halaman berikutnya menyusul; kegagalan di sini tidak menghapus halaman 1.
    try {
      const more = await renderer.renderPages(file, { ...opts, pageNumbers: [2, 3], maxPages: 2 });
      if (reqId !== activeNotaPreviewReqId) return;
      const extra = (more || []).filter((p) => p.page > 1);
      if (extra.length) appendPdfPages(extra);
    } catch { /* biarkan halaman 1 yang sudah tampil */ }
  } catch (err) {
    if (reqId !== activeNotaPreviewReqId) return;
    pdfPreviewFallbackCard(bodyEl, fileName, 0, 'Halaman PDF tidak bisa ditampilkan otomatis di sini. Gunakan tombol Buka PDF atau Unduh PDF.');
  }
}

function resetNotaPreviewModal() {
  activeNotaPreviewReqId += 1;
  notaZoomState = { scale: 1, x: 0, y: 0, pointers: new Map(), pinchStart: null, lastTapAt: 0, multiGesture: false, moveDist: 0 };
  if (activeNotaPreviewBlobUrl) {
    URL.revokeObjectURL(activeNotaPreviewBlobUrl);
    activeNotaPreviewBlobUrl = '';
  }
  if (pdfPreviewBlobUrls.length) {
    pdfPreviewBlobUrls.forEach((u) => URL.revokeObjectURL(u));
    pdfPreviewBlobUrls = [];
  }
  const bodyEl = document.getElementById('nota-preview-body');
  const actionsEl = document.getElementById('nota-preview-actions');
  if (bodyEl) bodyEl.innerHTML = '';
  if (actionsEl) actionsEl.innerHTML = '';
}

async function openProtectedUploadPreview(rawUrl) {
  const localPath = getLocalUploadPath(rawUrl);
  if (!localPath) return false;

  const modalEl = document.getElementById('modal-nota-preview');
  const titleEl = document.getElementById('nota-preview-title');
  const subEl = document.getElementById('nota-preview-subtitle');
  const bodyEl = document.getElementById('nota-preview-body');
  const actionsEl = document.getElementById('nota-preview-actions');
  if (!modalEl || !bodyEl || !actionsEl) return false;

  resetNotaPreviewModal();
  const reqId = ++activeNotaPreviewReqId;
  let fileName = 'nota';
  try {
    fileName = decodeURIComponent(localPath.split('/').pop() || 'nota');
  } catch {
    fileName = localPath.split('/').pop() || 'nota';
  }

  if (titleEl) titleEl.textContent = localPath.includes('/screenshots/') ? 'Preview Screenshot' : 'Preview Nota';
  if (subEl) subEl.textContent = fileName;
  bodyEl.innerHTML = '<div style="padding:36px 16px; text-align:center; color:#64748b; font-size:13px; font-weight:600;">Memuat file lampiran...</div>';
  actionsEl.innerHTML = '<button type="button" class="btn-secondary" data-action="close-modal" data-arg="modal-nota-preview">Tutup</button>';
  openModal('modal-nota-preview');

  try {
    const blob = await fetchProtectedUploadBlob(localPath);
    if (reqId !== activeNotaPreviewReqId) return true;
    const blobUrl = URL.createObjectURL(blob);
    activeNotaPreviewBlobUrl = blobUrl;
    const isPdf = blob.type === 'application/pdf' || /\.pdf$/i.test(fileName);
    const sizeKb = Math.max(1, Math.round(blob.size / 1024));

    if (isPdf) {
      actionsEl.innerHTML = `
        <button type="button" class="btn-secondary" data-action="close-modal" data-arg="modal-nota-preview">Tutup</button>
        <a href="${blobUrl}" target="_blank" rel="noopener noreferrer" class="btn-secondary" style="text-decoration:none; display:inline-flex; align-items:center; justify-content:center;">Buka PDF</a>
        <a href="${blobUrl}" download="${escapeHtml(fileName)}" class="btn-primary" style="text-decoration:none; display:inline-flex; align-items:center; justify-content:center; width:auto; padding:10px 16px;">Unduh PDF</a>`;
      bodyEl.innerHTML = `<div style="padding:30px 16px; text-align:center; color:#64748b; font-size:12.5px; font-weight:650; line-height:1.6;">Menyiapkan halaman PDF…</div>`;
      void renderPdfPreviewPages(blob, fileName, reqId, bodyEl);
    } else {
      bodyEl.innerHTML = `
        <div class="nota-zoom" id="nota-zoom">
          <img id="nota-zoom-img" src="${blobUrl}" alt="${escapeHtml(fileName)}" draggable="false" />
          <span class="nota-zoom-hint" id="nota-zoom-hint">Geser untuk melihat bagian lain</span>
        </div>
        <div class="nota-zoom-bar">
          <button type="button" class="nota-zoom-btn" id="nota-zoom-out" aria-label="Perkecil">&minus;</button>
          <span class="nota-zoom-level" id="nota-zoom-level">1x</span>
          <button type="button" class="nota-zoom-btn" id="nota-zoom-in" aria-label="Perbesar">+</button>
          <button type="button" class="nota-zoom-reset" id="nota-zoom-reset">Reset</button>
        </div>
        <div style="margin-top:6px; font-size:10.5px; color:#94a3b8; font-weight:650; text-align:center;">Cubit atau ketuk dua kali gambar untuk zoom (maks 4x)</div>`;
      initNotaZoom();
      actionsEl.innerHTML = `
        <button type="button" class="btn-secondary" data-action="close-modal" data-arg="modal-nota-preview">Tutup</button>
        <a href="${blobUrl}" download="${escapeHtml(fileName)}" class="btn-primary" style="text-decoration:none; display:inline-flex; align-items:center; justify-content:center; width:auto; padding:10px 16px;">Unduh Nota</a>`;
    }
  } catch (err) {
    if (reqId !== activeNotaPreviewReqId) return true;
    const isAuthErr = err?.status === 401;
    const msg = isAuthErr
      ? 'Sesi login tidak aktif atau telah berakhir. Silakan login ulang.'
      : (err?.message || 'Gagal memuat file nota. Periksa koneksi internet Anda.');
    bodyEl.innerHTML = `
      <div style="padding:28px 16px; text-align:center; display:flex; flex-direction:column; align-items:center; gap:10px;">
        <div style="font-size:34px; line-height:1;">⚠️</div>
        <div style="font-size:13px; font-weight:700; color:#b91c1c; line-height:1.45;">${escapeHtml(msg)}</div>
      </div>`;
    actionsEl.innerHTML = isAuthErr
      ? '<button type="button" class="btn-secondary" data-action="close-modal" data-arg="modal-nota-preview">Tutup</button><button type="button" class="btn-primary" data-action="nota-preview-relogin" style="width:auto; padding:10px 16px;">Login Ulang</button>'
      : '<button type="button" class="btn-secondary" data-action="close-modal" data-arg="modal-nota-preview">Tutup</button>';
  }
  return true;
}
window.openProtectedUploadPreview = openProtectedUploadPreview;

// Kompresi foto nota sebelum upload agar simpan cepat namun tanggal/nominal tetap tajam terbaca
// Memo per File: hasil kompres dipakai ulang supaya byte yang di-hash klien
// (pre-check nota ganda) benar-benar sama dengan byte yang diunggah server.
const compressReceiptCache = new WeakMap();

async function compressReceiptImage(file, maxDimension = 1400, quality = 0.78) {
  if (!file || !file.type || !file.type.startsWith('image/')) return file;
  if (file.size <= 300 * 1024) return file; // Sudah cukup kecil, tidak perlu kompres ulang
  const cacheKey = `${maxDimension}|${quality}`;
  let perFile = compressReceiptCache.get(file);
  if (!perFile) {
    perFile = new Map();
    compressReceiptCache.set(file, perFile);
  }
  if (perFile.has(cacheKey)) return perFile.get(cacheKey);
  const pending = new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let w = img.width, h = img.height;
      if (w > maxDimension || h > maxDimension) {
        if (w > h) { h = Math.round((h * maxDimension) / w); w = maxDimension; }
        else { w = Math.round((w * maxDimension) / h); h = maxDimension; }
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      canvas.toBlob((blob) => {
        if (!blob || blob.size >= file.size) return resolve(file);
        const baseName = (file.name || 'receipt').replace(/\.[^.]+$/, '');
        resolve(new File([blob], `${baseName}.jpg`, { type: 'image/jpeg', lastModified: Date.now() }));
      }, 'image/jpeg', quality);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
  perFile.set(cacheKey, pending);
  pending.catch(() => perFile.delete(cacheKey));
  return pending;
}
window.compressReceiptImage = compressReceiptImage;

// Multi-User Session Interceptor
(function initMultiUserAuth() {
  const origFetch = window.fetch.bind(window);
  const sessionStorageKey = 'st_offline_key';

  function readSession() {
    try { return JSON.parse(localStorage.getItem('st_session') || 'null'); } catch { return null; }
  }

  const initialSession = readSession();
  const sessionAbort = new AbortController();
  window.getStSession = () => {
    const current = readSession();
    return current?.id && current.id === initialSession?.id && current.expiresAt > Date.now()
      ? current : null;
  };
  window.getStUser = () => {
    const session = window.getStSession();
    if (!session) return null;
    try {
      const user = JSON.parse(localStorage.getItem('st_user') || 'null');
      return Number(user?.id) === session.userId ? user : null;
    } catch { return null; }
  };

  const accountKeys = [
    'st_last_sync', 'st_selected_id', 'st_active_page', 'st_page_ts', 'st_pengajuan_draft_v1',
    'st_user_nohp', 'st_upd_daily', 'st_upd_overnight',
  ];
  window.getStSetting = (key) => {
    const session = window.getStSession();
    return session ? localStorage.getItem(`st:${session.id}:${key}`) : null;
  };
  window.setStSetting = (key, value) => {
    const session = window.getStSession();
    if (session) localStorage.setItem(`st:${session.id}:${key}`, value);
  };
  window.removeStSetting = (key) => {
    const session = window.getStSession();
    if (session) localStorage.removeItem(`st:${session.id}:${key}`);
  };

  function forgetOfflineKey() {
    try { sessionStorage.removeItem(sessionStorageKey); } catch {}
  }

  function clearAccountCache() {
    localStorage.removeItem('st_session');
    localStorage.removeItem('st_user');
    localStorage.removeItem('st_token');
    for (const key of accountKeys) localStorage.removeItem(key);
    clearSessionSettings(initialSession);
  }

  function clearSessionSettings(session) {
    if (!session?.id) return;
    for (const key of accountKeys) localStorage.removeItem(`st:${session.id}:${key}`);
  }

  function storeOfflineKey(session, key) {
    if (!key) return;
    try { sessionStorage.setItem(sessionStorageKey, JSON.stringify({ sessionId: session.id, key })); } catch {}
  }

  function syncSessionAiEnabled(session, aiEnabled) {
    if (typeof aiEnabled !== 'boolean' || !session?.id) return;
    const current = readSession();
    if (current?.id === session.id && current.aiEnabled !== aiEnabled) {
      localStorage.setItem('st_session', JSON.stringify({ ...current, aiEnabled }));
    }
  }

  function syncSessionAbsenDev(session, absenDev) {
    if (typeof absenDev !== 'boolean' || !session?.id) return;
    const current = readSession();
    if (current?.id === session.id && current.absenDev !== absenDev) {
      localStorage.setItem('st_session', JSON.stringify({ ...current, absenDev }));
    }
  }

  let sessionMetaRequest;
  async function fetchSessionMeta(session) {
    if (!session || window.getStSession()?.id !== session.id) return null;
    if (!sessionMetaRequest) {
      sessionMetaRequest = (async () => {
        try {
          const res = await window.fetch('/api/auth/session', {
            signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
              ? AbortSignal.timeout(5000)
              : undefined
          });
          if (!res.ok) return null;
          const data = await res.json();
          if (window.getStSession()?.id !== session.id) return null;
          storeOfflineKey(session, data.offlineKey);
          syncSessionAiEnabled(session, data.aiEnabled);
          syncSessionAbsenDev(session, data.absenDev);
          return data;
        } catch {
          return null;
        }
      })().finally(() => { sessionMetaRequest = null; });
    }
    return sessionMetaRequest;
  }

  window.refreshStSessionMeta = async () => {
    const session = window.getStSession();
    if (!session) return null;
    await fetchSessionMeta(session);
    return window.getStSession();
  };

  window.getStOfflineKey = async (session) => {
    if (!session || window.getStSession()?.id !== session.id) return null;
    try {
      const stored = JSON.parse(sessionStorage.getItem(sessionStorageKey) || 'null');
      if (stored?.sessionId === session.id) return stored.key;
    } catch {}
    const meta = await fetchSessionMeta(session);
    return meta?.offlineKey || null;
  };

  function reloadSession() {
    clearSessionSettings(initialSession);
    sessionAbort.abort();
    forgetOfflineKey();
    document.documentElement.style.visibility = 'hidden';
    location.reload();
  }

  async function finishLogout(session, userId) {
    if (session?.id === readSession()?.id) clearAccountCache();
    sessionAbort.abort();
    forgetOfflineKey();
    document.documentElement.style.visibility = 'hidden';
    try { await window.stOffline?.forgetCachedData(userId); } catch {}
    location.reload();
  }

  const pendingLogoutKey = 'st_pending_logout';

  async function finishPendingLogout() {
    const marker = localStorage.getItem(pendingLogoutKey);
    if (!marker) return;
    try {
      const res = await origFetch('/api/auth/logout', {
        method: 'POST', headers: { 'X-ST-Session': marker }, signal: AbortSignal.timeout?.(4000),
      });
      if ((res.ok || res.status === 401) && localStorage.getItem(pendingLogoutKey) === marker) {
        localStorage.removeItem(pendingLogoutKey);
      }
    } catch {}
  }

  window.addEventListener('online', finishPendingLogout);
  void finishPendingLogout();

  window.logoutStUser = async () => {
    const session = window.getStSession();
    const userId = window.getStUser()?.id;
    if (!session || !userId) return reloadSession();
    localStorage.setItem(pendingLogoutKey, session.id);
    if (navigator.onLine) await finishPendingLogout();
    await finishLogout(session, userId);
  };

  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/') || url.pathname === '/api/auth/login') {
      return origFetch(input, init);
    }
    const session = window.getStSession();
    const userId = window.getStUser()?.id;
    if (!session || !userId) throw new DOMException('Sesi berubah.', 'AbortError');
    const headers = new Headers(init.headers || input.headers);
    headers.set('X-ST-Session', session.id);
    const originalSignal = init.signal || input.signal;
    const signal = originalSignal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([originalSignal, sessionAbort.signal])
      : originalSignal || sessionAbort.signal;
    const res = await origFetch(input, { ...init, headers, signal, credentials: 'same-origin' });
    if (window.getStSession()?.id !== session.id) throw new DOMException('Sesi berubah.', 'AbortError');
    if (res.status === 401) await finishLogout(session, userId);
    return res;
  };

  const reloadOnSessionChange = () => {
    const current = readSession();
    if (current?.id !== initialSession?.id) return reloadSession();
    if (current?.id && current.expiresAt <= Date.now()) void finishLogout(current, current.userId);
  };
  window.addEventListener('storage', (event) => {
    if (event.key === 'st_session' || event.key === null) reloadOnSessionChange();
  });
  window.addEventListener('pageshow', reloadOnSessionChange);
  document.addEventListener('visibilitychange', reloadOnSessionChange);
  if (initialSession?.expiresAt > Date.now()) {
    setTimeout(reloadOnSessionChange, initialSession.expiresAt - Date.now());
  }

  window.addEventListener('DOMContentLoaded', () => {
    const u = window.getStUser();
    if (!u?.id) {
      if (readSession()?.id === initialSession?.id) clearAccountCache();
      forgetOfflineKey();
      document.body.style.overflow = 'hidden';
      const overlay = document.createElement('div');
      overlay.id = 'st-auth-overlay';
      overlay.style.cssText = 'position:fixed;inset:0;background:linear-gradient(135deg,#f8fafc 0%,#eef2ff 50%,#f1f5f9 100%);z-index:99999;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:20px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;';
      overlay.innerHTML = `
        <div style="background:#ffffff;border:1px solid rgba(226,232,240,0.9);border-radius:20px;padding:32px 28px;max-width:380px;width:100%;box-shadow:0 20px 45px -15px rgba(15,23,42,0.12);box-sizing:border-box;">
          <div style="display:flex;align-items:center;gap:12px;margin-bottom:22px;">
            <div style="width:42px;height:42px;border-radius:12px;background:linear-gradient(135deg,#0f172a,#1e293b);display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:16px;letter-spacing:0.5px;flex-shrink:0;">BP</div>
            <div>
              <h2 style="margin:0;font-size:18px;font-weight:700;color:#0f172a;line-height:1.25;">Masuk Apps Bina Pertiwi</h2>
              <p style="margin:3px 0 0;font-size:12.5px;color:#64748b;">Gunakan NRP &amp; password akun BP Anda</p>
            </div>
          </div>

          <label for="st-auth-user" style="display:block;font-size:12px;font-weight:600;color:#475569;margin-bottom:6px;">NRP</label>
          <input id="st-auth-user" autocomplete="username" placeholder="Masukkan NRP" style="width:100%;box-sizing:border-box;padding:11px 14px;margin-bottom:14px;border:1px solid #cbd5e1;border-radius:10px;font-size:14px;color:#0f172a;background:#f8fafc;outline:none;transition:border-color .15s,background .15s;">

          <label for="st-auth-pass" style="display:block;font-size:12px;font-weight:600;color:#475569;margin-bottom:6px;">Password</label>
          <div style="position:relative;margin-bottom:14px;">
            <input id="st-auth-pass" type="password" autocomplete="current-password" placeholder="Masukkan password" style="width:100%;box-sizing:border-box;padding:11px 42px 11px 14px;border:1px solid #cbd5e1;border-radius:10px;font-size:14px;color:#0f172a;background:#f8fafc;outline:none;transition:border-color .15s,background .15s;">
            <button type="button" id="st-toggle-pass" aria-label="Lihat password" style="position:absolute;right:12px;top:50%;transform:translateY(-50%);background:none;border:none;cursor:pointer;color:#64748b;padding:4px;display:flex;align-items:center;">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            </button>
          </div>

          <div id="st-auth-err" style="color:#dc2626;font-size:12.5px;margin-bottom:12px;min-height:16px;line-height:1.4;"></div>

          <button id="st-btn-login" style="width:100%;padding:12px;border:none;border-radius:10px;background:#0f172a;color:#fff;font-size:14px;font-weight:600;cursor:pointer;transition:opacity .15s,transform .1s;">Masuk</button>
        </div>
        <div style="margin-top:18px;font-size:11.5px;color:#94a3b8;letter-spacing:0.2px;">ST Deklarasi &bull; Bina Pertiwi</div>`;
      document.body.appendChild(overlay);
      ['st-auth-user', 'st-auth-pass'].forEach((inpId) => {
        const inp = document.getElementById(inpId);
        if (!inp) return;
        inp.addEventListener('focus', () => { inp.style.borderColor = '#0f172a'; inp.style.background = '#fff'; });
        inp.addEventListener('blur', () => { inp.style.borderColor = '#cbd5e1'; inp.style.background = '#f8fafc'; });
      });
      document.getElementById('st-toggle-pass').onclick = () => {
        const p = document.getElementById('st-auth-pass');
        p.type = p.type === 'password' ? 'text' : 'password';
      };
      const triggerLoginOnEnter = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          document.getElementById('st-btn-login').click();
        }
      };
      document.getElementById('st-auth-user').addEventListener('keydown', triggerLoginOnEnter);
      document.getElementById('st-auth-pass').addEventListener('keydown', triggerLoginOnEnter);
      document.getElementById('st-btn-login').onclick = async () => {
        const btn = document.getElementById('st-btn-login');
        const username = document.getElementById('st-auth-user').value.trim();
        const password = document.getElementById('st-auth-pass').value;
        const errEl = document.getElementById('st-auth-err');
        errEl.textContent = '';
        btn.disabled = true;
        btn.textContent = 'Memverifikasi...';
        try {
          const res = await origFetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
          });
          const data = await res.json();
          if (!res.ok) {
            errEl.textContent = data.error || 'Login gagal';
            btn.disabled = false;
            btn.textContent = 'Masuk';
            return;
          }
          clearAccountCache();
          localStorage.setItem('st_user', JSON.stringify(data.user));
          storeOfflineKey(data.session, data.offlineKey);
          localStorage.setItem('st_session', JSON.stringify({ ...data.session, userId: Number(data.user.id) }));
          void requestPersistentStorage();
          location.reload();
        } catch (err) {
          errEl.textContent = 'Gagal terhubung ke server';
          btn.disabled = false;
          btn.textContent = 'Masuk';
        }
      };
    } else {
      if (navigator.onLine) void window.refreshStSessionMeta?.();
      const logoutBtn = document.getElementById('btn-logout-user');
      if (logoutBtn) {
        logoutBtn.style.display = 'flex';
        logoutBtn.title = `Keluar dari akun ${u.username} & login akun lain`;
        logoutBtn.onclick = async () => {
          const latestUser = window.getStUser() || u;
          const label = latestUser.fullname && latestUser.fullname !== latestUser.username
            ? `${latestUser.fullname} (${latestUser.nrp || latestUser.username})`
            : (latestUser.nrp || latestUser.username);
          const confirmed = await showAppConfirm({
            title: 'Keluar Akun',
            message: `Keluar dari akun ${label}?`,
            tone: 'info',
            danger: true,
            confirmText: 'Keluar',
            cancelText: 'Batal'
          });
          if (confirmed) {
            window.logoutStUser();
          }
        };
      }
    }
  });
})();

let currentSt = null;
let currentDays = [];
// Nominal Bulk Input yang diisi AI: dikosongkan saat nota baru dipilih supaya
// nominal nota lama tidak tertinggal dan terlihat seperti hasil baca nota baru.
let splitAmountAiFilled = false;
let allExpenses = [];
let currentExpenses = [];
let allMasterWos = [];
let selectedManualCategory = '';
let selectedQuickCategory = '';
let quickSelectedFile = null;
let quickUpdAmount = 132500;
let isListeningVoice = false;
let speechRecognizer = null;
let activeEditingDayId = null;
let declaredDatesMap = new Map();

window.getDeclaredDateInfo = function(isoDate) {
  if (!isoDate) return null;
  const key = String(isoDate).trim().slice(0, 10);
  return declaredDatesMap.get(key) || null;
};

async function refreshDeclaredDatesCache() {
  try {
    const data = window.stOffline
      ? (await window.stOffline.fetchJsonWithCache('/api/st/declared-dates', 'declared_dates')).data
      : await (async () => {
          const res = await fetch('/api/st/declared-dates');
          return res.ok ? res.json() : null;
        })();
    if (!data) return declaredDatesMap;
    const list = Array.isArray(data?.declaredDates) ? data.declaredDates : [];
    const nextMap = new Map();
    list.forEach((item) => {
      if (item?.date) nextMap.set(String(item.date).slice(0, 10), item);
    });
    declaredDatesMap = nextMap;
  } catch {}
  return declaredDatesMap;
}

// ==================== OFFLINE CACHE & ANTREAN PENGELUARAN ====================
async function getPendingVirtualExpensesForSt(stId) {
  if (!window.stOffline || !stId) return [];
  const items = await window.stOffline.getOutboxItems();
  const numericStId = Number(stId);
  const rows = [];
  items.forEach((item) => {
    window.stOffline.toVirtualExpenses(item).forEach((v) => {
      if (!v.is_manual_non_st && Number(v.st_id) === numericStId) {
        rows.push(v);
      }
    });
  });
  return rows;
}

async function getPendingVirtualExpensesForNonSt() {
  if (!window.stOffline) return [];
  const items = await window.stOffline.getOutboxItems();
  const rows = [];
  items.forEach((item) => {
    window.stOffline.toVirtualExpenses(item).forEach((v) => {
      if (!v.st_id || v.is_manual_non_st) {
        rows.push(v);
      }
    });
  });
  return rows;
}

function getOfflineStatusBadgeHtml(exp) {
  if (!exp || !exp._offlineQueueId) return '';
  if (exp._offlineStatus === 'syncing') {
    return '<span class="tx-offline-pill is-syncing">⏳ Mengunggah</span>';
  }
  if (exp._offlineStatus === 'failed') {
    return '<span class="tx-offline-pill is-failed">⚠️ Gagal Upload</span>';
  }
  return '<span class="tx-offline-pill">⏳ Menunggu Sinyal</span>';
}

async function renderOfflineSyncBanner() {
  const banner = document.getElementById('offline-sync-banner');
  if (!banner) return;
  let items;
  try {
    items = window.stOffline ? await window.stOffline.getOutboxItems() : [];
  } catch (err) {
    if (err.name === 'AbortError') return;
    banner.textContent = 'Antrean lokal terkunci. Sambungkan perangkat untuk memuat antrean.';
    banner.style.display = 'flex';
    return;
  }
  const isOffline = navigator.onLine === false;

  if (!isOffline && items.length === 0) {
    banner.style.display = 'none';
    banner.innerHTML = '';
    return;
  }

  const syncingCount = items.filter((i) => i.status === 'syncing').length;
  const failedCount = items.filter((i) => i.status === 'failed').length;
  const reviewCount = items.filter((i) => i.status === 'needs_review').length;
  const pendingCount = items.length - failedCount - reviewCount;

  banner.className = 'st-offline-banner';
  let title = '';
  let sub = '';
  let actionsHtml = '';

  if (reviewCount > 0) {
    banner.classList.add('is-error');
    title = `🔁 ${reviewCount} nota perlu keputusan`;
    sub = 'Nota ini sudah pernah diinput. Buka antrean untuk memeriksa.';
    actionsHtml = `<button type="button" class="st-offline-btn" data-action="open-outbox">Periksa</button>`;
  } else if (failedCount > 0 && pendingCount === 0) {
    banner.classList.add('is-error');
    title = `⚠️ ${failedCount} pengeluaran gagal diunggah`;
    sub = 'Periksa alasan penolakan server sebelum deklarasi.';
    actionsHtml = `<button type="button" class="st-offline-btn" data-action="open-outbox">Periksa</button>`;
  } else if (syncingCount > 0) {
    banner.classList.add('is-syncing');
    title = `⏳ Mengunggah ${items.length} pengeluaran ke server...`;
    sub = 'Jangan tutup aplikasi sampai selesai.';
    actionsHtml = `<button type="button" class="st-offline-btn" data-action="open-outbox">Lihat</button>`;
  } else if (isOffline && items.length > 0) {
    title = `📡 Mode Offline · ${items.length} pengeluaran disimpan di HP`;
    sub = 'Akan otomatis diunggah ke server saat sinyal tersedia.';
    actionsHtml = `<button type="button" class="st-offline-btn" data-action="open-outbox">Antrean (${items.length})</button>`;
  } else if (isOffline) {
    title = '📡 Tidak ada sinyal (Mode Offline)';
    sub = 'Anda tetap bisa mencatat pengeluaran & foto nota, otomatis terkirim saat online.';
  } else {
    title = `⏳ ${items.length} pengeluaran menunggu unggah ke server`;
    sub = failedCount > 0 ? `${failedCount} gagal, ${pendingCount} siap kirim.` : 'Siap diunggah otomatis.';
    actionsHtml = `
      <button type="button" class="st-offline-btn" data-action="flush-outbox">Unggah</button>
      <button type="button" class="st-offline-btn" data-action="open-outbox">Lihat</button>
    `;
  }

  banner.innerHTML = `
    <div class="st-offline-banner-text">
      ${escapeHtml(title)}
      ${sub ? `<span class="st-offline-banner-sub">${escapeHtml(sub)}</span>` : ''}
    </div>
    ${actionsHtml ? `<div class="st-offline-banner-actions">${actionsHtml}</div>` : ''}
  `;
  banner.style.display = 'flex';
}

async function openOfflineOutboxModal(focusQueueId = null) {
  const existing = document.getElementById('modal-offline-outbox');
  if (existing) existing.remove();
  if (!window.stOffline) return;

  let items;
  try {
    items = await window.stOffline.getOutboxItems();
  } catch (err) {
    if (err.name !== 'AbortError') {
      await showAppAlert({
        title: 'Antrean Terkunci',
        message: 'Antrean lokal terkunci. Sambungkan perangkat untuk membukanya.',
        tone: 'warning'
      });
    }
    return;
  }
  const objectUrls = [];

  const modal = document.createElement('div');
  modal.id = 'modal-offline-outbox';
  modal.className = 'modal-overlay active';
  modal.style.cssText = 'z-index:9999; display:flex; opacity:1; pointer-events:auto; align-items:flex-end; justify-content:center;';

  const closeOutboxModal = () => {
    objectUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch {} });
    modal.remove();
  };

  const rowsHtml = items.length === 0
    ? '<div style="padding:24px 12px; text-align:center; color:#64748b; font-size:13px;">Semua pengeluaran sudah tersimpan di server.</div>'
    : items.map((item) => {
        const meta = item.meta || {};
        const isSplit = item.endpoint === '/api/expenses/split';
        const isFocused = focusQueueId && item.id === focusQueueId;
        let thumbHtml = '';
        if (item.receiptBlob) {
          try {
            const url = URL.createObjectURL(item.receiptBlob);
            objectUrls.push(url);
            thumbHtml = `<img src="${url}" alt="Nota lokal" style="width:48px; height:48px; object-fit:cover; border-radius:8px; border:1px solid #cbd5e1; flex-shrink:0;" />`;
          } catch {}
        }
        const statusText = item.status === 'failed'
          ? '⚠️ Gagal Upload'
          : (item.status === 'needs_review'
            ? '🔁 Nota ganda — perlu keputusan'
            : (item.status === 'syncing' ? '⏳ Sedang Mengunggah' : '⏳ Menunggu Sinyal'));
        const statusColor = item.status === 'failed'
          ? '#b91c1c'
          : (item.status === 'needs_review' ? '#b45309' : '#92400e');
        const displayAmount = isSplit
          ? (() => {
              try {
                const sp = JSON.parse(item.fields?.splits_json || '[]');
                return sp.reduce((s, x) => s + Number(x.amount || 0), 0);
              } catch { return Number(meta.amount || 0); }
            })()
          : Number(meta.amount || item.fields?.amount || 0);

        return `
          <div style="border:1px solid ${isFocused ? '#f59e0b' : '#e2e8f0'}; background:${isFocused ? '#fffbeb' : '#f8fafc'}; border-radius:12px; padding:10px 12px; display:flex; gap:10px; align-items:flex-start;">
            ${thumbHtml}
            <div style="flex:1; min-width:0;">
              <div style="display:flex; justify-content:space-between; gap:8px; align-items:center;">
                <strong style="font-size:13px; color:#0f172a;">${escapeHtml(meta.category || 'Pengeluaran')}${isSplit ? ' (Split)' : ''}</strong>
                <strong style="font-size:13px; color:#0f172a;">${fmtRp(displayAmount)}</strong>
              </div>
              <div style="font-size:11.5px; color:#475569; margin-top:2px;">
                ${escapeHtml(formatDmy(meta.date))}${meta.wo_number ? ' · WO ' + escapeHtml(meta.wo_number) : ''}${meta.st_number ? ' · ' + escapeHtml(meta.st_number) : (meta.is_non_st ? ' · Non-ST' : '')}
              </div>
              ${meta.keterangan ? `<div style="font-size:11.5px; color:#64748b; margin-top:2px;">${escapeHtml(meta.keterangan)}</div>` : ''}
              <div style="font-size:11px; font-weight:700; color:${statusColor}; margin-top:4px;">${statusText}${item.error ? ' — ' + escapeHtml(item.error) : ''}</div>
              <div style="display:flex; gap:6px; margin-top:8px;">
                ${item.status === 'needs_review'
                  ? `<button type="button" data-dup-id="${escapeHtml(item.id)}" style="padding:5px 10px; border-radius:8px; border:none; background:#f59e0b; color:#fff; font-size:11.5px; font-weight:700; cursor:pointer;">Periksa Nota</button>`
                  : `<button type="button" data-retry-id="${escapeHtml(item.id)}" style="padding:5px 10px; border-radius:8px; border:1px solid #cbd5e1; background:#fff; color:#0f172a; font-size:11.5px; font-weight:700; cursor:pointer;">Kirim Ulang</button>`}
                <button type="button" data-del-id="${escapeHtml(item.id)}" style="padding:5px 10px; border-radius:8px; border:1px solid #fecaca; background:#fef2f2; color:#b91c1c; font-size:11.5px; font-weight:700; cursor:pointer;">Hapus</button>
              </div>
            </div>
          </div>
        `;
      }).join('');

  modal.innerHTML = `
    <div class="modal-sheet" style="max-height:82vh; width:100%; max-width:480px; display:flex; flex-direction:column; padding:16px 18px 22px; background:#fff; border-radius:20px 20px 0 0;">
      <div class="modal-handle"></div>
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
        <div>
          <h3 style="margin:0; font-size:16px; font-weight:800; color:#0f172a;">Antrean Pengeluaran di HP</h3>
          <div style="font-size:11.5px; color:#64748b;">Otomatis diunggah ke server saat sinyal tersedia</div>
        </div>
        <button type="button" id="btn-close-offline-outbox" style="width:32px; height:32px; border-radius:50%; border:none; background:#f1f5f9; color:#475569; font-size:17px; font-weight:700; cursor:pointer;">&times;</button>
      </div>
      <div style="flex:1; overflow-y:auto; display:flex; flex-direction:column; gap:8px; margin-bottom:12px;">
        ${rowsHtml}
      </div>
      ${items.length > 0 ? `<button type="button" id="btn-flush-all-outbox" style="width:100%; padding:11px; border:none; border-radius:12px; background:#0f172a; color:#fff; font-size:13px; font-weight:700; cursor:pointer;">Unggah Semua Sekarang</button>` : ''}
    </div>
  `;
  document.body.appendChild(modal);

  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeOutboxModal();
  });
  modal.querySelector('#btn-close-offline-outbox')?.addEventListener('click', closeOutboxModal);
  modal.querySelector('#btn-flush-all-outbox')?.addEventListener('click', async () => {
    await window.stOffline.flushOutbox({ manual: true });
    closeOutboxModal();
    await refreshActiveViewAfterExpenseChange();
  });
  modal.querySelectorAll('[data-retry-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Mengirim...';
      await window.stOffline.retryOutboxItem(btn.dataset.retryId);
      closeOutboxModal();
      await refreshActiveViewAfterExpenseChange();
    });
  });
  modal.querySelectorAll('[data-dup-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const item = items.find((it) => it.id === btn.dataset.dupId);
      const proceed = await showDuplicateReceiptSheet(item?.duplicateDetail || null);
      if (!proceed) return;
      btn.disabled = true;
      btn.textContent = 'Mengirim...';
      await window.stOffline.ackDuplicateOutboxItem(btn.dataset.dupId);
      closeOutboxModal();
      await refreshActiveViewAfterExpenseChange();
    });
  });
  modal.querySelectorAll('[data-del-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const confirmed = await showAppConfirm({
        title: 'Hapus Pengeluaran?',
        message: 'Pengeluaran tertunda ini akan dihapus dari HP dan tidak dapat dikembalikan.',
        tone: 'danger',
        confirmText: 'Hapus',
        cancelText: 'Batal',
        danger: true
      });
      if (!confirmed) return;
      await window.stOffline.removeOutboxItem(btn.dataset.delId);
      closeOutboxModal();
      await refreshActiveViewAfterExpenseChange();
    });
  });
}
window.openOfflineOutboxModal = openOfflineOutboxModal;

async function refreshActiveViewAfterExpenseChange() {
  if (window.isViewingNonSt) {
    await loadNonStDetail();
  } else if (currentSt) {
    await loadStDetail(currentSt.id);
    await checkUnassignedExpenses();
  } else {
    await checkUnassignedExpenses();
    await window.refreshReviewListIfActive?.();
  }
  await renderOfflineSyncBanner();
}

const PERIOD_ERROR_CODES = new Set(['OUT_OF_PERIOD', 'BEFORE_START']);

// Nota yang ditolak karena di luar periode ST bisa langsung disimpan sebagai Non-ST.
function buildNonStRetryFields(fields) {
  const retry = { ...(fields || {}), st_id: '', is_non_st: 'true' };
  if (retry.splits_json) {
    try {
      retry.splits_json = JSON.stringify(
        JSON.parse(retry.splits_json).map((row) => ({ ...row, st_id: null, is_non_st: true, daily_plan_id: null }))
      );
    } catch {}
  }
  return retry;
}

async function confirmPeriodSaveAsNonSt(errorMessage) {
  return showAppConfirm({
    title: 'Tanggal di Luar Periode ST',
    message: `${errorMessage || 'Tanggal berada di luar periode ST.'}\n\nSimpan nota ini sebagai Non-ST?`,
    tone: 'warning',
    confirmText: 'Simpan Non-ST',
    cancelText: 'Batal'
  });
}

async function submitExpenseRequest({ endpoint = '/api/expenses', fields = {}, receiptFile = null, meta = {}, discardOnDuplicate = false }) {
  if (fields && fields.date) {
    try {
      const guardedDate = await guardSuspiciousExpenseDate(fields.date);
      if (guardedDate && guardedDate !== fields.date) {
        fields.date = guardedDate;
        if (meta && typeof meta === 'object') meta.date = guardedDate;
      }
    } catch (guardErr) {
      console.warn('Date guard failed:', guardErr);
    }
  }
  if (window.stOffline) {
    try {
      const result = await window.stOffline.submitExpense({ endpoint, fields, receiptFile, meta, discardOnDuplicate });
      if (result.queued) {
        showRealtimeToast('📡 Disimpan di HP (menunggu sinyal). Otomatis diunggah saat online.', 'info');
      }
      return result;
    } catch (err) {
      if (PERIOD_ERROR_CODES.has(err?.code) && fields && (fields.st_id || fields.splits_json)) {
        if (await confirmPeriodSaveAsNonSt(err.message)) {
          const result = await window.stOffline.submitExpense({
            endpoint,
            fields: buildNonStRetryFields(fields),
            receiptFile,
            meta,
            discardOnDuplicate
          });
          showRealtimeToast('📎 Nota disimpan sebagai Non-ST karena di luar periode ST.', 'info');
          return result;
        }
      }
      throw err;
    }
  }

  const fd = new FormData();
  Object.keys(fields || {}).forEach((k) => {
    if (fields[k] !== undefined && fields[k] !== null) fd.append(k, String(fields[k]));
  });
  if (receiptFile) {
    fd.append('receipt', await compressReceiptImage(receiptFile));
  }
  const res = await fetch(endpoint, { method: 'POST', body: fd });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    if (PERIOD_ERROR_CODES.has(errData.code) && fields && (fields.st_id || fields.splits_json)) {
      if (await confirmPeriodSaveAsNonSt(errData.error)) {
        const retryFields = buildNonStRetryFields(fields);
        const retryFd = new FormData();
        Object.keys(retryFields).forEach((k) => {
          if (retryFields[k] !== undefined && retryFields[k] !== null) retryFd.append(k, String(retryFields[k]));
        });
        if (receiptFile) retryFd.append('receipt', await compressReceiptImage(receiptFile));
        const retryRes = await fetch(endpoint, { method: 'POST', body: retryFd });
        if (!retryRes.ok) {
          const retryErr = await retryRes.json().catch(() => ({}));
          const retryError = new Error(retryErr.error || 'Gagal menyimpan pengeluaran sebagai Non-ST.');
          retryError.code = retryErr.code || '';
          retryError.detail = retryErr.detail || null;
          throw retryError;
        }
        const retryBody = await retryRes.json().catch(() => ({ success: true }));
        showRealtimeToast('📎 Nota disimpan sebagai Non-ST karena di luar periode ST.', 'info');
        return { queued: false, data: retryBody, savedAsNonSt: true };
      }
    }
    const saveError = new Error(errData.error || 'Gagal menyimpan pengeluaran.');
    saveError.code = errData.code || '';
    saveError.detail = errData.detail || null;
    saveError.status = res.status;
    throw saveError;
  }
  const savedData = await res.json().catch(() => ({ success: true }));
  if (savedData?.upd_notice?.reminder) {
    showRealtimeToast(`ℹ️ UPD tanggal ini sudah ada ${savedData.upd_notice.existing_count} baris · ST tanpa WO, tetap tersimpan.`, 'info');
  }
  return { queued: false, data: savedData };
}

if (window.stOffline) {
  window.stOffline.subscribe((event) => {
    renderOfflineSyncBanner();
    if (event?.type === 'sync-end' && event.synced > 0) {
      showRealtimeToast(`✅ ${event.synced} pengeluaran tertunda berhasil diunggah ke server.`, 'success');
      refreshActiveViewAfterExpenseChange().catch(() => {});
    }
  });

  // Bersihkan sisa antrean lama berstatus "perlu keputusan": nota ganda tidak
  // perlu ditahan di HP — nota aslinya sudah ada di server. Tanpa ini badge
  // "N nota perlu keputusan" terus muncul padahal user sudah membatalkan.
  (async () => {
    try {
      const items = await window.stOffline.getOutboxItems();
      const stale = (items || []).filter((i) => i.status === 'needs_review');
      for (const item of stale) {
        await window.stOffline.removeOutboxItem?.(item.id);
      }
      if (stale.length) renderOfflineSyncBanner();
    } catch { /* diam: bukan alur kritis */ }
  })();
}

// Gerbang nota ganda: satu tempat untuk semua form (Catat Cepat, Bulk, Edit).
// Server tetap penentu akhir; ini hanya memastikan user melihat nota lama dan
// mengetik "lanjut" sebelum request diulang dengan allow_duplicate=1.
async function saveExpenseWithOfflineFallback(options = {}) {
  const fields = { ...(options.fields || {}) };
  try {
    return await submitExpenseRequest({ ...options, fields });
  } catch (err) {
    if (err?.code !== 'DUPLICATE_RECEIPT') throw err;
    const proceed = await showDuplicateReceiptSheet(err.detail || null);
    if (!proceed) {
      const cancelled = new Error('Input nota dibatalkan karena nota sudah pernah diinput.');
      cancelled.cancelled = true;
      cancelled.code = 'DUPLICATE_RECEIPT';
      throw cancelled;
    }
    fields.allow_duplicate = '1';
    return submitExpenseRequest({ ...options, fields });
  }
}

function formatDeclaredNoticeText(declaredInfo) {
  if (!declaredInfo) return '';
  const stLabel = declaredInfo.st_number || 'ST sebelumnya';
  return `🔒 Tanggal ini sudah dideklarasikan (${stLabel}) — hanya bisa dicatat sebagai Non-ST dan tidak dapat dideklarasikan.`;
}

function renderDeclaredDateBanner(el, declaredInfo) {
  if (!el) return;
  if (declaredInfo) {
    el.textContent = formatDeclaredNoticeText(declaredInfo);
    el.style.display = 'block';
  } else {
    el.style.display = 'none';
    el.textContent = '';
  }
}

function syncEditExpDeclaredLock(dateStr) {
  const stSelect = document.getElementById('edit-exp-st-select');
  const noticeEl = document.getElementById('edit-exp-declared-notice');
  const declaredInfo = window.getDeclaredDateInfo?.(dateStr);
  if (stSelect) {
    Array.from(stSelect.options).forEach((opt) => {
      if (opt.value !== '') opt.disabled = Boolean(declaredInfo);
    });
    if (declaredInfo) stSelect.value = '';
  }
  renderDeclaredDateBanner(noticeEl, declaredInfo);
}

// ===== Reminder aturan UPD per tanggal (ST ber-WO vs tanpa WO) =====
const updNoticeTimers = new Map();
const isUpdCategoryName = (cat) => {
  const norm = String(cat || '').trim().toLowerCase();
  return norm === 'upah perjalanan dinas' || norm === 'upd';
};

function hideUpdNotice(elId) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.style.display = 'none';
  el.classList.remove('is-blocked');
  el.innerHTML = '';
}

function renderUpdNoticeBanner(elId, status) {
  const el = document.getElementById(elId);
  if (!el) return;
  if (!status || !status.success || !Number(status.existing_count)) {
    hideUpdNotice(elId);
    return;
  }
  const count = Number(status.existing_count) || 0;
  const total = fmtRp(status.existing_total);
  const stLabel = status.st_number ? `ST ${status.st_number}` : '';
  el.classList.toggle('is-blocked', !status.allowed);
  if (status.allowed) {
    const scope = stLabel
      ? `${stLabel} <b>tanpa WO</b>`
      : 'Tanggal ini <b>tidak termasuk ST ber-WO</b>';
    el.innerHTML = `<span>Sudah ada <b>${count} UPD</b> (${total}) di tanggal ini. ${scope}, jadi masih boleh menambah.</span>`;
  } else {
    el.innerHTML = `<span>Sudah ada <b>${count} UPD</b> (${total}) di tanggal ini. ${stLabel || 'ST ini'} memakai WO, jadi maksimal <b>1 UPD per hari</b>.</span>`;
  }
  el.style.display = 'grid';
}

function refreshUpdNoticeBanner(elId, { date, stId = null, excludeId = 0 } = {}) {
  if (!elId || !date) {
    hideUpdNotice(elId);
    return;
  }
  clearTimeout(updNoticeTimers.get(elId));
  updNoticeTimers.set(elId, setTimeout(async () => {
    try {
      const qs = new URLSearchParams({ date });
      if (stId) qs.set('st_id', String(stId));
      if (excludeId) qs.set('exclude_id', String(excludeId));
      const res = await fetch(`/api/expenses/upd-status?${qs.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        hideUpdNotice(elId);
        return;
      }
      renderUpdNoticeBanner(elId, data);
    } catch {
      hideUpdNotice(elId);
    }
  }, 220));
}

function syncCameraUpdNotice() {
  const cat = document.getElementById('camera-cat-select')?.value || '';
  const date = document.getElementById('camera-date-select')?.value || '';
  if (!isUpdCategoryName(cat) || !date) {
    hideUpdNotice('camera-upd-notice');
    return;
  }
  const inSt = Boolean(currentSt && Array.isArray(currentDays) && currentDays.some(d => d.date === date));
  refreshUpdNoticeBanner('camera-upd-notice', { date, stId: inSt ? currentSt.id : null });
}

function syncEditUpdNotice() {
  const cat = document.getElementById('edit-exp-cat')?.value || '';
  const date = document.getElementById('edit-exp-date')?.value || '';
  if (!isUpdCategoryName(cat) || !date) {
    hideUpdNotice('edit-exp-upd-notice');
    return;
  }
  const stVal = document.getElementById('edit-exp-st-select')?.value || '';
  refreshUpdNoticeBanner('edit-exp-upd-notice', {
    date,
    stId: stVal ? Number(stVal) : null,
    excludeId: Number(activeEditingExpenseId) || 0
  });
}

// Helpers & Formatters
const fmtRp = (num) => 'Rp ' + (Number(num) || 0).toLocaleString('id-ID');
const dayNames = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const dayNamesShort = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const monthNames = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const monthNamesShort = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

function parseLocalIsoDate(dStr) {
  if (!dStr || typeof dStr !== 'string') return null;
  const trimmed = dStr.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const d = new Date(`${trimmed}T00:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

// ==================== WAKTU & TANGGAL: SELALU WIB (Asia/Jakarta) ====================
// Semua tanggal/jam yang dilihat user memakai WIB, bukan zona HP dan bukan UTC.
// DB menyimpan UTC (CURRENT_TIMESTAMP / toISOString), jadi timestamp dikonversi
// saat ditampilkan; tanggal kalender (YYYY-MM-DD) tidak pernah digeser.
const WIB_TZ = 'Asia/Jakarta';

function getWibParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: WIB_TZ,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  const out = {};
  parts.forEach((p) => { if (p.type !== 'literal') out[p.type] = p.value; });
  return out;
}

// Date yang field-nya = jam dinding WIB (aman untuk getMonth/getFullYear/getDate).
function getWibNow() {
  const p = getWibParts();
  return new Date(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
}

function getWibTodayIso() {
  const p = getWibParts();
  return `${p.year}-${p.month}-${p.day}`;
}

// YYYY-MM-DD (atau ISO apa pun) -> DD-MM-YYYY
function formatDmy(dStr) {
  const s = String(dStr || '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return s || '-';
  return `${m[3]}-${m[2]}-${m[1]}`;
}

// Timestamp UTC dari DB ('YYYY-MM-DD HH:MM:SS') -> 'DD-MM-YYYY HH:mm WIB'
function formatWibTimestamp(raw, { withZone = true } = {}) {
  const s = String(raw || '').trim();
  if (!s) return '-';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return formatDmy(s);
  let iso = s.replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?$/.test(iso)) iso += 'Z';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return s;
  const p = getWibParts(d);
  const stamp = `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute}`;
  return withZone ? `${stamp} WIB` : stamp;
}

function formatFullDate(dStr) {
  const d = parseLocalIsoDate(dStr);
  if (!d) return dStr || '-';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dayNames[d.getDay()]}, ${dd}-${mm}-${d.getFullYear()}`;
}

function formatShortDate(dStr) {
  const d = parseLocalIsoDate(dStr);
  if (!d) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}-${mm}-${d.getFullYear()}`;
}

// YYYY-MM-DD -> '23 Nov': tanggal + bulan singkat tanpa tahun.
// Dipakai badge periode ST di kartu atas (user: tahun tidak perlu).
function formatDayMonth(dStr) {
  const d = parseLocalIsoDate(dStr);
  if (!d) return '';
  return `${d.getDate()} ${monthNamesShort[d.getMonth()]}`;
}


function getTodayDateStr() {
  return getWibTodayIso();
}

const displayCategory = (cat) => (cat === 'Upah Perjalanan Dinas' ? 'UPD' : (cat || 'Lainnya'));

function getUpdDailyRate() {
  try {
    const eff = Number(updRatesInfo?.effective?.daily);
    if (Number.isFinite(eff) && eff > 0) return eff;
  } catch {}
  try {
    const val = parseInt(window.getStSetting('st_upd_daily') || '', 10);
    return Number.isFinite(val) && val > 0 ? val : 79500;
  } catch { return 79500; }
}

function getUpdOvernightRate() {
  try {
    const eff = Number(updRatesInfo?.effective?.overnight);
    if (Number.isFinite(eff) && eff > 0) return eff;
  } catch {}
  try {
    const val = parseInt(window.getStSetting('st_upd_overnight') || '', 10);
    return Number.isFinite(val) && val > 0 ? val : 132500;
  } catch { return 132500; }
}

function saveUpdRates(daily, overnight) {
  const d = Number.isFinite(daily) && daily > 0 ? daily : 79500;
  const o = Number.isFinite(overnight) && overnight > 0 ? overnight : 132500;
  try {
    window.setStSetting('st_upd_daily', String(d));
    window.setStSetting('st_upd_overnight', String(o));
  } catch {}
  return { daily: d, overnight: o };
}

// Tarif UPD berlaku: karyawan → cabang → perusahaan (disimpan di server).
// Cache lokal hanya salinan supaya layar langsung terisi; server tetap sumber kebenaran.
let updRatesInfo = null;

const fmtRupiah = (n) => `Rp ${Math.round(Number(n) || 0).toLocaleString('id-ID')}`;

function updRateSourceLabel(info) {
  const source = info?.effective?.source || updRatesInfo?.effective?.source;
  if (source === 'user') return 'tarif sendiri';
  if (source === 'branch') {
    const branch = info?.branch || updRatesInfo?.branch;
    return branch ? `standar cabang ${branch}` : 'standar cabang';
  }
  return 'standar perusahaan';
}

function updateUpdRateLabels(rates) {
  const daily = Number(rates?.daily) > 0 ? Number(rates.daily) : getUpdDailyRate();
  const overnight = Number(rates?.overnight) > 0 ? Number(rates.overnight) : getUpdOvernightRate();
  const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  setText('upd-seg-daily-price', `${fmtRupiah(daily)} / hari`);
  setText('upd-seg-overnight-price', `${fmtRupiah(overnight)} / hari`);
  setText('modal-upd-daily-price', fmtRupiah(daily));
  setText('modal-upd-overnight-price', fmtRupiah(overnight));
  const select = document.getElementById('input-wo-upd');
  if (typeof syncEditWoUpdOptions === 'function') {
    syncEditWoUpdOptions(select ? select.value : 0);
  }
}

function applyUpdRates(info) {
  if (!info || !info.effective) return false;
  const saved = saveUpdRates(Number(info.effective.daily), Number(info.effective.overnight));
  updRatesInfo = info;
  quickUpdAmount = saved.overnight;
  updateUpdRateLabels(saved);
  return true;
}

async function syncUpdRatesFromServer() {
  try {
    const res = await fetch('/api/settings/upd');
    if (!res.ok) return false;
    const info = await res.json();
    if (!applyUpdRates(info)) return false;
    refreshSettingsUpdFields();
    return true;
  } catch {
    return false;
  }
}

function refreshSettingsUpdFields() {
  const dailyInput = document.getElementById('setting-upd-daily');
  const overnightInput = document.getElementById('setting-upd-overnight');
  if (dailyInput) dailyInput.value = getUpdDailyRate().toLocaleString('id-ID');
  if (overnightInput) overnightInput.value = getUpdOvernightRate().toLocaleString('id-ID');
  const sourceEl = document.getElementById('settings-upd-source');
  if (sourceEl) {
    sourceEl.textContent = `Berlaku: ${updRateSourceLabel()} — Lokal ${fmtRupiah(getUpdDailyRate())}, Menginap ${fmtRupiah(getUpdOvernightRate())}`;
  }
  updateUpdRateLabels();
  refreshUpdAdminFields();
}

function refreshUpdAdminFields() {
  const box = document.getElementById('settings-upd-admin');
  if (!box) return;
  const can = updRatesInfo?.canManage || {};
  const allowed = Boolean(can.branch || can.company);
  box.style.display = allowed ? '' : 'none';
  if (!allowed) return;
  const levels = updRatesInfo?.levels || {};
  const set = (id, value) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = Number(value) > 0 ? Number(value).toLocaleString('id-ID') : '';
  };
  const branchEl = document.getElementById('settings-upd-admin-branch');
  if (branchEl) branchEl.textContent = updRatesInfo?.branch || 'belum ditentukan';
  set('setting-upd-branch-daily', levels.branch?.daily);
  set('setting-upd-branch-overnight', levels.branch?.overnight);
  set('setting-upd-company-daily', levels.company?.daily);
  set('setting-upd-company-overnight', levels.company?.overnight);
}

async function saveRateScope(scope, dailyText, overnightText) {
  const daily = parseInt(String(dailyText || '').replace(/\D/g, ''), 10);
  const overnight = parseInt(String(overnightText || '').replace(/\D/g, ''), 10);
  if (!(daily >= 1000) || !(overnight >= 1000)) {
    return { ok: false, message: '⚠️ Tarif tidak valid. Isi angka minimal 1.000.' };
  }
  try {
    const res = await fetch('/api/settings/upd', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope, daily, overnight }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, message: `⚠️ ${json.error || 'Gagal menyimpan tarif.'}` };
    applyUpdRates(json);
    refreshSettingsUpdFields();
    const label = scope === 'company' ? 'standar perusahaan' : scope === 'branch' ? `standar cabang ${json.branch || ''}`.trim() : 'tarif pribadi';
    return { ok: true, message: `✅ Tersimpan: ${label} — Lokal ${fmtRupiah(daily)}, Menginap ${fmtRupiah(overnight)}` };
  } catch {
    return { ok: false, message: '⚠️ Tidak dapat menghubungi server. Coba lagi saat sinyal stabil.' };
  }
}

async function resetRateScope(scope) {
  try {
    const res = await fetch(`/api/settings/upd?scope=${encodeURIComponent(scope)}`, { method: 'DELETE' });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, message: `⚠️ ${json.error || 'Gagal menghapus tarif.'}` };
    applyUpdRates(json);
    refreshSettingsUpdFields();
    return { ok: true, message: `↺ Dihapus. Berlaku sekarang: ${fmtRupiah(json.effective?.daily)} / ${fmtRupiah(json.effective?.overnight)} (${updRateSourceLabel(json)})` };
  } catch {
    return { ok: false, message: '⚠️ Tidak dapat menghubungi server.' };
  }
}

function initUpdAdminHandlers() {
  const fb = document.getElementById('settings-upd-admin-feedback');
  const showFb = (text) => {
    if (!fb) return;
    fb.textContent = text;
    fb.style.display = 'block';
    setTimeout(() => { fb.style.display = 'none'; }, 5000);
  };
  document.getElementById('btn-save-branch-rate')?.addEventListener('click', async () => {
    const r = await saveRateScope('branch',
      document.getElementById('setting-upd-branch-daily')?.value,
      document.getElementById('setting-upd-branch-overnight')?.value);
    showFb(r.message);
  });
  document.getElementById('btn-reset-branch-rate')?.addEventListener('click', async () => {
    const r = await resetRateScope('branch');
    showFb(r.message);
  });
  document.getElementById('btn-save-company-rate')?.addEventListener('click', async () => {
    const r = await saveRateScope('company',
      document.getElementById('setting-upd-company-daily')?.value,
      document.getElementById('setting-upd-company-overnight')?.value);
    showFb(r.message);
  });
}


// ==================== KUNCI API PROVIDER (ADMIN) ====================
// Section ini hanya tampil kalau server menyatakan akun ini admin (bp_login 30114027).
// Ganti key dikerjakan server lewat systemd unit; di sini cuma form + status.
let apiKeyStatus = null;
let aiModelStatus = null;
const AI_MODEL_LABELS = { fenrir: 'Fenrir', appverse: 'AppVerse', sumopod: 'Sumopod' };

function renderAiModelStatus() {
  const sel = document.getElementById('setting-ai-model');
  const summary = document.getElementById('settings-ai-model-summary');
  if (!sel || !aiModelStatus) return;
  if (aiModelStatus.provider && [...sel.options].some((o) => o.value === aiModelStatus.provider)) sel.value = aiModelStatus.provider;
  if (summary) {
    const found = (aiModelStatus.options || []).find((o) => o.id === sel.value);
    summary.textContent = found ? found.label : (AI_MODEL_LABELS[sel.value] || sel.value);
  }
}

async function loadAiModelSetting() {
  try {
    const res = await fetch('/api/admin/ai-model');
    if (!res.ok) return false;
    aiModelStatus = await res.json();
    renderAiModelStatus();
    return true;
  } catch { return false; }
}

function initAiModelHandlers() {
  const sel = document.getElementById('setting-ai-model');
  sel?.addEventListener('change', renderAiModelStatus);
  document.getElementById('btn-save-ai-model')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-save-ai-model');
    const fb = document.getElementById('settings-ai-model-feedback');
    const provider = sel?.value || 'fenrir';
    if (btn) btn.disabled = true;
    try {
      const res = await fetch('/api/admin/ai-model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Gagal menyimpan.');
      aiModelStatus = { ...(aiModelStatus || {}), provider: data.provider || provider };
      renderAiModelStatus();
      if (fb) {
        fb.style.display = '';
        fb.style.color = '#15803d';
        fb.textContent = `Model aktif: ${AI_MODEL_LABELS[provider] || provider} (berlaku untuk ST & ArusKas semua akun).`;
      }
    } catch (err) {
      if (fb) { fb.style.display = ''; fb.style.color = '#b91c1c'; fb.textContent = err.message || 'Gagal menyimpan.'; }
    } finally { if (btn) btn.disabled = false; }
  });
}

function apiKeySelectedProvider() {
  return document.getElementById('setting-api-provider')?.value || 'fenrir';
}

function refreshApiKeyCustomFields() {
  const box = document.getElementById('settings-api-custom-fields');
  if (!box) return;
  const isCustom = apiKeySelectedProvider() === 'custom';
  box.style.display = isCustom ? '' : 'none';
  const hint = document.getElementById('settings-api-hint');
  if (hint) {
    hint.textContent = isCustom
      ? 'Tempel base URL lengkap (mis. https://oni.lio.id/v1), lalu tekan Deteksi untuk membaca daftar model.'
      : (apiKeySelectedProvider() === 'fenrir'
        ? 'Boleh beberapa key dipisah koma; proxy memakai key hidup berikutnya.'
        : 'Satu key saja untuk provider ini.');
  }
  const keys = document.getElementById('setting-api-keys');
  if (keys) keys.placeholder = isCustom ? 'tempel key provider baru' : 'tempel key di sini';
}

function renderApiKeyStatus() {
  const box = document.getElementById('settings-api-key');
  if (!box) return;
  if (!apiKeyStatus?.providers) { box.style.display = 'none'; return; }
  box.style.display = '';
  const providerId = apiKeySelectedProvider();
  const provider = apiKeyStatus.providers.find((p) => p.id === providerId);
  const masks = apiKeyStatus.active?.[providerId] || [];
  const health = apiKeyStatus.health;
  const parts = [];
  parts.push(`${provider?.label || providerId}: ${masks.length ? masks.join(', ') : 'belum ada key'}`);
  if (health) {
    parts.push(health.ok ? `upstream OK (${health.status}, ${health.ms} ms)` : `upstream gagal (${health.error || health.status})`);
  }
  const lastOk = (apiKeyStatus.last || []).find((row) => row.provider === providerId);
  if (lastOk) parts.push(`terakhir ${lastOk.result} · ${lastOk.created_at}`);
  const el = document.getElementById('settings-api-active');
  if (el) el.textContent = parts.join(' · ');
  const summary = document.getElementById('settings-api-summary');
  if (summary) {
    const mask = masks[0] ? masks[0] : 'belum ada key';
    summary.textContent = `${provider?.label || providerId} · ${mask}`;
  }
  refreshApiKeyCustomFields();
}

async function loadApiKeyStatus() {
  try {
    const res = await fetch(`/api/admin/api-key?provider=${encodeURIComponent(apiKeySelectedProvider())}`);
    if (!res.ok) { apiKeyStatus = null; renderApiKeyStatus(); return false; }
    apiKeyStatus = await res.json();
    renderApiKeyStatus();
    return true;
  } catch {
    apiKeyStatus = null;
    renderApiKeyStatus();
    return false;
  }
}

function updateApiKeyBaseWarning() {
  const warn = document.getElementById('settings-api-base-warn');
  if (!warn) return;
  const base = document.getElementById('setting-api-base')?.value?.trim() || '';
  const isOni = /oni\.lio\.id/i.test(base);
  if (isOni) {
    warn.textContent = 'Untuk oni.lio.id sebaiknya pakai pilihan Fenrir: entri ini akan menimpa provider Oni.lio.id dan melewati antrean oni-queue-proxy.';
    warn.style.display = 'block';
  } else {
    warn.style.display = 'none';
  }
}

async function detectApiKeyModels() {
  const btn = document.getElementById('btn-detect-models');
  const feedback = document.getElementById('settings-api-feedback');
  const show = (text, ok) => {
    if (!feedback) return;
    feedback.textContent = text;
    feedback.style.background = ok ? '#f0fdf4' : '#fef2f2';
    feedback.style.borderColor = ok ? '#bbf7d0' : '#fecaca';
    feedback.style.color = ok ? '#15803d' : '#b91c1c';
    feedback.style.display = 'block';
  };
  const baseUrl = document.getElementById('setting-api-base')?.value?.trim() || '';
  const keys = document.getElementById('setting-api-keys')?.value?.trim() || '';
  if (!/^https?:\/\//.test(baseUrl)) return show('⚠️ Isi Base URL dulu (diawali https://).', false);
  if (!keys) return show('⚠️ Isi API key dulu supaya model bisa dibaca.', false);
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = '…'; }
  try {
    const res = await fetch('/api/admin/api-key/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl, keys }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      show(`⚠️ ${json.error || 'Gagal membaca daftar model.'}`, false);
      return;
    }
    const list = document.getElementById('settings-api-models');
    if (list) {
      list.innerHTML = '';
      for (const id of json.models) {
        const opt = document.createElement('option');
        opt.value = id;
        list.appendChild(opt);
      }
    }
    const modelInput = document.getElementById('setting-api-model');
    if (modelInput && !modelInput.value) modelInput.value = json.models[0];
    show(`✅ ${json.models.length} model terdeteksi dari ${json.baseUrl}. Pilih di kolom Model.`, true);
  } catch {
    show('⚠️ Tidak dapat menghubungi server. Coba lagi saat sinyal stabil.', false);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = label || 'Deteksi'; }
  }
}

function initApiKeyHandlers() {
  const select = document.getElementById('setting-api-provider');
  select?.addEventListener('change', () => {
    refreshApiKeyCustomFields();
    void loadApiKeyStatus();
  });
  document.getElementById('setting-api-base')?.addEventListener('input', updateApiKeyBaseWarning);
  document.getElementById('btn-detect-models')?.addEventListener('click', () => void detectApiKeyModels());
  const feedback = document.getElementById('settings-api-feedback');
  const showFb = (text, ok) => {
    if (!feedback) return;
    feedback.textContent = text;
    feedback.style.background = ok ? '#f0fdf4' : '#fef2f2';
    feedback.style.borderColor = ok ? '#bbf7d0' : '#fecaca';
    feedback.style.color = ok ? '#15803d' : '#b91c1c';
    feedback.style.display = 'block';
  };
  document.getElementById('btn-save-api-key')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-save-api-key');
    const provider = apiKeySelectedProvider();
    const keys = document.getElementById('setting-api-keys')?.value?.trim() || '';
    if (!keys) return showFb('⚠️ API key belum diisi.', false);
    // Konfirmasi tidak diketik lagi: server hanya memeriksa frasa API_KEY_CONFIRM,
    // jadi nilai tetap dikirim otomatis supaya tidak perlu kolom tambahan.
    const payload = { provider, keys, password: 'z' };
    if (provider === 'custom') {
      const baseUrl = document.getElementById('setting-api-base')?.value?.trim() || '';
      if (!/^https?:\/\//.test(baseUrl)) return showFb('⚠️ Base URL harus diawali http:// atau https://', false);
      payload.baseUrl = baseUrl;
      payload.model = document.getElementById('setting-api-model')?.value?.trim() || '';
    }
    const label = btn?.textContent;
    if (btn) { btn.disabled = true; btn.textContent = 'Menguji key…'; }
    try {
      const res = await fetch('/api/admin/api-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showFb(`⚠️ ${json.error || 'Gagal mengganti key.'}`, false);
      } else {
        const rejected = (json.rejected || []).length
          ? ` (ditolak: ${json.rejected.map((r) => `${r.mask} ${r.reason}`).join(', ')})`
          : '';
        showFb(`✅ ${json.message}${rejected}`, true);
        const keysEl = document.getElementById('setting-api-keys');
        if (keysEl) keysEl.value = '';
      }
      await loadApiKeyStatus();
    } catch {
      showFb('⚠️ Tidak dapat menghubungi server. Coba lagi saat sinyal stabil.', false);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = label || 'Simpan & Uji'; }
      setTimeout(() => { if (feedback) feedback.style.display = 'none'; }, 8000);
    }
  });
}


// ==================== APP INIT ====================
/**
 * Kirim job autofill. Kalau server menjawab NEEDS_CHECK (proses sebelumnya
 * terputus karena restart), user harus memverifikasi di BP NET dulu, lalu
 * boleh kirim ulang dengan force_retry supaya tidak jadi deklarasi ganda.
 */
async function startAutofillJobPost(url, payload) {
  const send = (body) => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let res = await send(payload);
  let data = await res.json().catch(() => ({}));
  if (res.status === 409 && data.code === 'NEEDS_CHECK') {
    const confirmed = await showAppDialog({
      title: 'Proses sebelumnya terputus',
      message: data.error || 'Proses sebelumnya terputus karena server restart dan mungkin sudah terkirim ke BP NET. Cek dulu di BP NET sebelum menjalankan ulang.',
      confirmText: 'Sudah dicek, jalankan ulang',
      cancelText: 'Batal',
      showCancel: true,
      danger: true,
    });
    if (!confirmed) return { ok: false, cancelled: true, data };
    res = await send({ ...payload, force_retry: true });
    data = await res.json().catch(() => ({}));
  }
  return { ok: res.ok, data };
}

// Minta penyimpanan persisten supaya antrean nota offline tidak dihapus browser
// saat disk menipis / Safari membersihkan storage situs.
async function requestPersistentStorage() {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted?.()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  setupEventListeners();
  initSpeechRecognition();
  ['quick-input-text', 'manual-notes', 'camera-notes-input', 'edit-exp-notes'].forEach(attachFuzzyNoteSuggest);
  const u = window.getStUser?.();
  if (!u?.id) return;
  void requestPersistentStorage();
  await loadInitialData();
  void syncUpdRatesFromServer();
  initUpdAdminHandlers();
  initApiKeyHandlers();
  void loadApiKeyStatus();
  initAiModelHandlers();
  void loadAiModelSetting();
  initRealtimeSse();
  triggerBackgroundAutoSync();
});

function parseAmountShorthand(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/\s+/g, '').replace(/^rp\.?/i, '');
  if (!s) return 0;
  const m = s.match(/^([\d.,]+)\s*(rb|ribu|k|jt|juta)?$/);
  if (!m) return Number(s.replace(/[^\d]/g, '')) || 0;
  let numStr = m[1];
  const unit = m[2] || '';
  if (unit) {
    numStr = numStr.replace(',', '.');
    const num = parseFloat(numStr) || 0;
    if (unit === 'rb' || unit === 'ribu' || unit === 'k') return Math.round(num * 1000);
    if (unit === 'jt' || unit === 'juta') return Math.round(num * 1000000);
  }
  return Number(numStr.replace(/[.,]/g, '')) || 0;
}

/**
 * Format input nominal otomatis dengan pemisah ribuan (.) saat mengetik angka,
 * sambil tetap mengizinkan input shorthand (100rb, 100k, 1.5jt) hingga blur.
 */
function attachSmartAmountInput(inputEl) {
  if (!inputEl || inputEl.dataset.smartAmountAttached) return;
  inputEl.dataset.smartAmountAttached = '1';

  inputEl.addEventListener('input', () => {
    const val = inputEl.value;
    if (!val || /[a-zA-Z,]/.test(val)) return;
    if (/^\d+\.\d{0,2}$/.test(val)) return;

    const selStart = inputEl.selectionStart ?? val.length;
    const digitsBeforeCursor = val.slice(0, selStart).replace(/\D/g, '').length;
    const formatted = formatNumberInputWithDots(val);
    if (formatted === val) return;

    inputEl.value = formatted;
    let newPos = 0;
    let seenDigits = 0;
    while (newPos < formatted.length && seenDigits < digitsBeforeCursor) {
      if (/\d/.test(formatted[newPos])) seenDigits++;
      newPos++;
    }
    inputEl.setSelectionRange(newPos, newPos);
  });

  inputEl.addEventListener('blur', () => {
    const parsed = parseAmountShorthand(inputEl.value);
    inputEl.value = parsed > 0 ? formatNumberInputWithDots(String(parsed)) : '';
  });
}

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i]);
  for (let j = 1; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

function getNoteSuggestionsList() {
  const defaults = [
    `UPD ${getUpdDailyRate()}`, `UPD FULL ${getUpdOvernightRate()}`,
    'BBM', 'Solar', 'Bensin', 'Pertalite', 'Pertamax',
    'Hotel', 'Penginapan', 'Laundry',
    'Taxi', 'Grab', 'Gojek', 'Sewa Transport', 'Tol', 'Parkir', 'Cuci Mobil',
    'Tiket Pesawat', 'Tiket Kapal',
    'Airport Tax', 'Wrapping Bagasi'
  ];
  const fromHistory = (allExpenses || []).map(e => (e.keterangan || '').trim()).filter(Boolean);
  return Array.from(new Set([...fromHistory, ...defaults])).slice(0, 50);
}

function attachFuzzyNoteSuggest(inputId) {
  // Dinonaktifkan sesuai permintaan: tidak menampilkan chip rekomendasi
  return;
}

function _disabledAttachFuzzyNoteSuggest(inputId) {
  const inp = document.getElementById(inputId);
  if (!inp || inp.dataset.fuzzyAttached) return;
  inp.dataset.fuzzyAttached = '1';
  const box = document.createElement('div');
  box.style.cssText = 'display:none;flex-wrap:wrap;gap:6px;margin-top:6px;';
  inp.parentNode.insertBefore(box, inp.nextSibling);

  const render = () => {
    const q = inp.value.trim().toLowerCase();
    if (!q) { box.style.display = 'none'; return; }
    const list = getNoteSuggestionsList();
    const matches = list
      .map(item => {
        const low = item.toLowerCase();
        if (low.includes(q)) return { item, score: 0 };
        const dist = Math.min(...low.split(/\s+/).map(w => levenshtein(q, w.slice(0, Math.max(q.length, w.length)))));
        return { item, score: dist };
      })
      .filter(x => x.score <= 2 && x.item.toLowerCase() !== q)
      .sort((a, b) => a.score - b.score)
      .slice(0, 5);

    if (matches.length === 0) { box.style.display = 'none'; return; }
    box.innerHTML = matches.map(m => `<button type="button" style="background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;font-size:11px;font-weight:700;padding:4px 9px;border-radius:999px;cursor:pointer;">${escapeHtml(m.item)}</button>`).join('');
    box.style.display = 'flex';
    box.querySelectorAll('button').forEach(btn => {
      btn.onclick = () => {
        inp.value = btn.textContent;
        box.style.display = 'none';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      };
    });
  };
  inp.addEventListener('input', render);
}

function updateExpenseNotesSuggestions() {
  const dl = document.getElementById('expense-notes-suggestions');
  if (!dl) return;
  const defaults = ['Makan Siang', 'Makan Malam', 'Sarapan', 'Hotel', 'BBM / Pertalite / Pertamax', 'Tol', 'Parkir', 'Taxi / Grab / Gojek', 'Laundry'];
  const fromHistory = (allExpenses || []).map(e => (e.keterangan || '').trim()).filter(Boolean);
  const unique = Array.from(new Set([...fromHistory, ...defaults])).slice(0, 50);
  dl.innerHTML = unique.map(v => `<option value="${v.replace(/"/g, '&quot;')}"></option>`).join('');
}

function showRealtimeToast(message, variant = 'info') {
  if (!message) return;
  const existing = document.getElementById('st-realtime-toast');
  if (existing) existing.remove();

  const colors = {
    info: { bg: '#0f172a', border: '#334155', text: '#f8fafc' },
    success: { bg: '#166534', border: '#22c55e', text: '#f0fdf4' },
    warn: { bg: '#991b1b', border: '#f87171', text: '#fef2f2' },
  };
  const palette = colors[variant] || colors.info;
  const toast = document.createElement('div');
  toast.id = 'st-realtime-toast';
  toast.textContent = message;
  toast.style.cssText = `position:fixed;bottom:84px;left:50%;transform:translateX(-50%);z-index:99998;max-width:90vw;padding:10px 14px;border-radius:12px;font-size:12px;font-weight:700;background:${palette.bg};color:${palette.text};border:1px solid ${palette.border};box-shadow:0 8px 24px rgba(0,0,0,.22);text-align:center;`;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 5000);
}

async function refreshLocalCacheFromServer() {
  const session = window.getStSession();
  if (!session) return;
  const stillActive = () => window.getStSession()?.id === session.id;
  try {
    const [woRes, stRes, pengRes] = await Promise.all([
      fetch('/api/wo?include_closed=true'),
      fetch('/api/st'),
      fetch('/api/pengajuan-st')
    ]);
    if (woRes.ok) {
      const wos = await woRes.json();
      if (!stillActive()) return;
      allMasterWos = wos;
      await window.stOffline?.cacheSet('wo_list', wos, session);
    }
    if (pengRes.ok) {
      const pengData = await pengRes.json();
      if (!stillActive()) return;
      cachedPengajuanList = Array.isArray(pengData.items) ? pengData.items : [];
      pengajuanProfileCache = pengData.profile || null;
      pengajuanFormSchemaCache = pengData.form_schema || null;
      const stSec = document.getElementById('st-inline-section');
      if (stSec && stSec.style.display !== 'none' && currentStFilter === 'pengajuan') {
        renderStPickerList(cachedStPickerList);
      }
    }
    if (stRes.ok) {
      const newList = await stRes.json();
      if (!stillActive()) return;
      await window.stOffline?.cacheSet('st_list', newList, session);
      if (!stillActive()) return;
      const prevSnapshot = JSON.stringify(cachedStPickerList || []);
      const nextSnapshot = JSON.stringify(newList || []);
      cachedStPickerList = newList;
      if (prevSnapshot !== nextSnapshot) {
        if (window.isViewingNonSt) {
          await loadNonStDetail();
        } else if (!currentSt && newList.length > 0) {
          await loadStDetail(newList[0].id);
        } else if (currentSt) {
          await loadStDetail(currentSt.id);
        }
      }
    }
  } catch (e) {}
}

let realtimeStream;
function initRealtimeSse() {
  if (realtimeStream || !window.getStSession()) return;
  realtimeStream = readRealtimeStream().catch(() => {}).finally(() => {
    realtimeStream = null;
    if (window.getStSession()) setTimeout(initRealtimeSse, 5000);
  });
}

async function readRealtimeStream() {
  const session = window.getStSession();
  const res = await fetch('/api/events', { headers: { Accept: 'text/event-stream' } });
  if (!res.ok || !res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (window.getStSession()?.id === session.id) {
      const { done, value } = await reader.read();
      if (done || window.getStSession()?.id !== session.id) break;
      buffer += decoder.decode(value, { stream: true });
      const messages = buffer.split('\n\n');
      buffer = messages.pop();
      for (const message of messages) {
        if (window.getStSession()?.id !== session.id) return;
        const event = message.match(/^event: (.+)$/m)?.[1];
        const data = message.match(/^data: (.+)$/m)?.[1];
        if (event && data) await handleRealtimeEvent(event, JSON.parse(data), session.id);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function handleRealtimeEvent(event, info, sessionId) {
  if (event === 'auth_expired') {
    showRealtimeToast(info.message || 'Sesi portal BP kedaluwarsa. Silakan Sync ulang.', 'warn');
    return;
  }
  if (event === 'job_update') return refreshLocalCacheFromServer();
  if (event !== 'sync_update') return;
  window.setStSetting('st_last_sync', String(Date.now()));
  await refreshLocalCacheFromServer();
  if (window.getStSession()?.id === sessionId) {
    if (Array.isArray(info.statusChanges) && info.statusChanges.length > 0) {
      const ch = info.statusChanges[0];
      const variant = ch.to === 'DECLINED' ? 'warn' : (ch.to === 'DECLARED' ? 'success' : 'info');
      showRealtimeToast(`🔔 Status ST ${ch.st_number}: ${ch.to}`, variant);
    } else if (Array.isArray(info.pengajuanStatusChanges) && info.pengajuanStatusChanges.length > 0) {
      const pch = info.pengajuanStatusChanges[0];
      const variant = pch.to === 'DECLINED' || pch.to === 'CANCELED' ? 'warn' : (pch.to === 'APPROVED' ? 'success' : 'info');
      showRealtimeToast(`📝 Pengajuan ${pch.st_number}: ${pch.to}`, variant);
    } else if (Array.isArray(info.newSts) && info.newSts.length > 0) {
      showRealtimeToast(`📋 ${info.newSts.length} Surat Tugas baru ditemukan`, 'success');
    } else if (Array.isArray(info.newPengajuan) && info.newPengajuan.length > 0) {
      showRealtimeToast(`📝 ${info.newPengajuan.length} Pengajuan ST baru tersinkron`, 'info');
    } else if (info.addedWoCount > 0) {
      showRealtimeToast(`🔧 ${info.addedWoCount} Work Order baru tersinkron`, 'info');
    } else if (Number(info.autoLinkedCount) > 0) {
      showRealtimeToast(`📎 ${info.autoLinkedCount} nota Non-ST ditautkan otomatis ke ST`, 'info');
    }
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    const u = window.getStUser?.();
    if (!u?.id) return;
    initRealtimeSse();
    triggerBackgroundAutoSync();
  }
});

async function triggerBackgroundAutoSync() {
  const u = window.getStUser?.();
  if (!u?.id) return;

  const COOLDOWN_MS = 5 * 60 * 1000; // 5 menit (fast sync)
  const lastSync = Number(window.getStSetting('st_last_sync') || 0);
  if (Date.now() - lastSync < COOLDOWN_MS) return;

  try {
    const res = await fetch('/api/sync?fast=1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fast: true })
    });
    if (!res.ok) return;
    window.setStSetting('st_last_sync', String(Date.now()));
    await refreshLocalCacheFromServer();
  } catch (err) {
    console.warn('[Auto-Sync] Gagal di background:', err?.message || err);
  }
}

async function loadInitialData() {
  renderOfflineSyncBanner();
  try {
    // Load Master WO, Pengajuan ST, & Tanggal Terdeklarasi cache (fallback ke cache lokal saat offline)
    try {
      const [woData, pengRes] = await Promise.all([
        window.stOffline
          ? window.stOffline.fetchJsonWithCache('/api/wo?include_closed=true', 'wo_list').then(r => r.data).catch(() => null)
          : fetch('/api/wo?include_closed=true').then(r => r.ok ? r.json() : null).catch(() => null),
        (navigator.onLine !== false ? fetch('/api/pengajuan-st').catch(() => null) : Promise.resolve(null)),
        refreshDeclaredDatesCache()
      ]);
      if (Array.isArray(woData)) allMasterWos = woData;
      if (pengRes && pengRes.ok) {
        const pengData = await pengRes.json();
        cachedPengajuanList = Array.isArray(pengData.items) ? pengData.items : [];
        pengajuanProfileCache = pengData.profile || null;
        pengajuanFormSchemaCache = pengData.form_schema || null;
      }
    } catch(e) {}

    // Ambil daftar ST untuk cache selector & default ST terbaru (fallback ke cache lokal saat offline)
    const rawList = window.stOffline
      ? (await window.stOffline.fetchJsonWithCache('/api/st', 'st_list')).data
      : await (async () => {
          const res = await fetch('/api/st');
          if (!res.ok) return null;
          return res.json();
        })();
    if (!rawList) {
      const badgeEl = document.getElementById('st-number-badge');
      if (badgeEl && badgeEl.textContent === 'Memuat ST...') badgeEl.textContent = 'Belum ada ST';
      const dateEl = document.getElementById('st-date-badge');
      if (dateEl && dateEl.textContent === 'Memuat...') dateEl.textContent = '—';
      return;
    }
    const list = Array.isArray(rawList) ? rawList : [];
    cachedStPickerList = list;
    const savedSelection = window.getStSetting('st_selected_id');
    if (savedSelection === 'non-st') {
      await loadNonStDetail();
    } else if (list.length > 0) {
      const savedStId = Number(savedSelection || 0);
      const savedSt = savedStId ? list.find(s => Number(s.id) === savedStId) : null;
      const activeSt = list.find(s => typeof isStFinished === 'function' ? !isStFinished(s) : true);
      const targetSt = savedSt || activeSt || list[0];
      await loadStDetail(targetSt.id);
    } else {
      currentSt = null;
      currentDays = [];
      allExpenses = [];
      document.getElementById('st-number-badge').textContent = 'Belum ada ST';
      document.getElementById('st-date-badge').textContent = '—';
      document.getElementById('st-title-display').textContent = 'Belum ada Surat Tugas aktif';
      document.getElementById('st-remain-val').textContent = fmtRp(0);
      document.getElementById('st-advance-val').textContent = fmtRp(0);
      document.getElementById('st-usage-label').textContent = fmtRp(0);
      document.getElementById('st-usage-pct').textContent = '0% terpakai';
      const fillEl = document.getElementById('st-usage-fill');
      if (fillEl) fillEl.style.width = '0%';
      const btnDeklarasi = document.getElementById('btn-deklarasi-action');
      if (btnDeklarasi) btnDeklarasi.style.display = 'none';
      await checkUnassignedExpenses();
      renderStHierarchy();
    }
    if (window.getCurrentInlinePage?.() === 'review') {
      window.syncReviewDefaultTab?.();
    }
  } catch (err) {
    console.error('Error load initial ST:', err);
    const badgeEl = document.getElementById('st-number-badge');
    if (badgeEl && badgeEl.textContent === 'Memuat ST...') badgeEl.textContent = 'Gagal memuat ST';
    const titleEl = document.getElementById('st-title-display');
    if (titleEl && /memuat/i.test(titleEl.textContent || '')) titleEl.textContent = 'Ketuk Daftar ST atau Muat Ulang';
    try { await checkUnassignedExpenses(); } catch {}
    try { renderStHierarchy(); } catch {}
  }
}

async function seedSampleData(stId) {
  try {
    const res = await fetch(`/api/st/${stId}`);
    const data = await res.json();
    const days = data.days;
    if (days.length >= 3) {
      // Day 1: 23 Sep (WO 6000073006)
      await fetch(`/api/daily-plan/${days[0].id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          wo_number: '6000073006',
          job_description: 'PS 2 MX5100 PT STEELINDO - BELITUNG',
          customer: 'PT STEELINDO WAHANA PERKASA',
          upd_amount: getUpdOvernightRate()
        })
      });
      await fetch('/api/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          st_id: stId,
          daily_plan_id: days[0].id,
          date: days[0].date,
          category: 'Hotel',
          amount: 315000,
          keterangan: 'Hotel Harmoni Belitung (Malam 1)',
          wo_number: '6000073006'
        })
      });
      await fetch('/api/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          st_id: stId,
          daily_plan_id: days[0].id,
          date: days[0].date,
          category: 'Taxi',
          amount: 300000,
          keterangan: 'Sewa Mobil Belitung',
          wo_number: '6000073006'
        })
      });

      // Day 2: 24 Sep (WO 6000073005)
      await fetch(`/api/daily-plan/${days[1].id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          wo_number: '6000073005',
          job_description: 'PS 2 MX5100 PT STEELINDO - BELITUNG',
          customer: 'PT STEELINDO WAHANA PERKASA',
          upd_amount: getUpdOvernightRate()
        })
      });
      await fetch('/api/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          st_id: stId,
          daily_plan_id: days[1].id,
          date: days[1].date,
          category: 'Hotel',
          amount: 315000,
          keterangan: 'Hotel Harmoni Belitung (Malam 2)',
          wo_number: '6000073005'
        })
      });
      await fetch('/api/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          st_id: stId,
          daily_plan_id: days[1].id,
          date: days[1].date,
          category: 'Taxi',
          amount: 300000,
          keterangan: 'Sewa Mobil Belitung',
          wo_number: '6000073005'
        })
      });

      // Day 3: 25 Sep (WO 6000073004)
      await fetch(`/api/daily-plan/${days[2].id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          wo_number: '6000073004',
          job_description: 'PS 2 MX5100 PT STEELINDO - BELITUNG',
          customer: 'PT STEELINDO WAHANA PERKASA',
          upd_amount: getUpdOvernightRate()
        })
      });
      await fetch('/api/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          st_id: stId,
          daily_plan_id: days[2].id,
          date: days[2].date,
          category: 'Hotel',
          amount: 315000,
          keterangan: 'Hotel Harmoni Belitung (Malam 3)',
          wo_number: '6000073004'
        })
      });
      await fetch('/api/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          st_id: stId,
          daily_plan_id: days[2].id,
          date: days[2].date,
          category: 'Fuel',
          amount: 350000,
          keterangan: 'SPBU 24.334 Tanjung Pandan',
          wo_number: '6000073004'
        })
      });
      await fetch('/api/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          st_id: stId,
          daily_plan_id: days[2].id,
          date: days[2].date,
          category: 'Taxi',
          amount: 300000,
          keterangan: 'Sewa Mobil Belitung',
          wo_number: '6000073004'
        })
      });
    }
  } catch (e) {
    console.log('Seed error:', e);
  }
}

function renderHomeExpenseList() {
  const container = document.getElementById('home-expense-list');
  if (!container) return;
  if (!allExpenses || allExpenses.length === 0) {
    container.innerHTML = `
      <div style="background:#ffffff; border:1px dashed #cbd5e1; border-radius:16px; padding:18px 14px; text-align:center; color:var(--muted); font-size:12px;">
        Belum ada pengeluaran tercatat untuk ST ini.
      </div>
    `;
    return;
  }
  const itemsHtml = allExpenses.map(exp => {
    const isOfflineItem = Boolean(exp._offlineQueueId);
    const declaredInfo = window.getDeclaredDateInfo?.(exp.date);
    const lockedBadge = declaredInfo
      ? `<span style="display:inline-block; margin-left:6px; font-size:10px; font-weight:750; background:#fcf0dc; color:#96580a; border:1px solid #f5d08a; padding:1px 6px; border-radius:6px;">🔒 Tidak bisa dideklarasikan</span>`
      : '';
    const offlineBadge = isOfflineItem ? getOfflineStatusBadgeHtml(exp) : '';
    const actionAttr = isOfflineItem
      ? `data-action="open-outbox" data-arg="${escapeHtml(exp._offlineQueueId)}"`
      : `data-action="open-edit-exp" data-arg="${Number(exp.id)}"`;
    return `
    <div ${actionAttr} style="background:${isOfflineItem ? '#fffdf5' : '#ffffff'}; border:1px ${isOfflineItem ? 'dashed #f59e0b' : 'solid var(--line)'}; border-radius:14px; padding:11px 13px; display:flex; justify-content:space-between; align-items:center; gap:10px; cursor:pointer; box-shadow:0 1px 3px rgba(0,0,0,0.02);">
      <div style="min-width:0; flex:1;">
        <div style="font-size:13px; font-weight:750; color:var(--ink); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(exp.description || exp.category || 'Pengeluaran')}${offlineBadge}${lockedBadge}</div>
        <div style="font-size:11px; color:var(--muted); margin-top:2px;">📅 ${escapeHtml(formatDmy(exp.date))} • ${escapeHtml(exp.category || 'Lainnya')}${exp.wo_number ? ' • WO ' + escapeHtml(exp.wo_number) : ''}</div>
      </div>
      <div style="font-size:13px; font-weight:800; color:var(--bp-orange-dark); white-space:nowrap;">${fmtRp(exp.amount || 0)}</div>
    </div>
  `;
  }).join('');
  container.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
      <span style="font-size:12px; font-weight:800; color:var(--ink); text-transform:uppercase; letter-spacing:0.3px;">📋 Daftar Pengeluaran (${allExpenses.length})</span>
    </div>
    <div style="display:flex; flex-direction:column; gap:8px;">${itemsHtml}</div>
  `;
}

let activeStLoadToken = 0;

async function loadStDetail(stId) {
  const loadToken = ++activeStLoadToken;
  window.isViewingNonSt = false;
  const balanceSec = document.querySelector('section.balance');
  if (balanceSec) {
    balanceSec.style.borderColor = '';
    balanceSec.style.background = '';
  }
  const badgeEl = document.getElementById('st-number-badge');
  if (badgeEl) {
    badgeEl.style.background = '';
    badgeEl.style.color = '';
    badgeEl.style.borderColor = '';
  }
  const remainLabelEl = document.querySelector('.balance-remain-label');
  if (remainLabelEl) remainLabelEl.textContent = 'Sisa Dana';
  const splitLabels = document.querySelectorAll('section.balance .balance-split .balance-col .label');
  if (splitLabels[0]) splitLabels[0].textContent = 'Uang Muka';
  if (splitLabels[1]) splitLabels[1].textContent = 'Terpakai';
  const fillEl = document.getElementById('st-usage-fill');
  if (fillEl) fillEl.style.background = '';
  const btnDeklarasiReset = document.getElementById('btn-deklarasi-action');
  if (btnDeklarasiReset) {
    btnDeklarasiReset.innerHTML = '<span>🚀</span><span>Ajukan Deklarasi ST</span>';
    btnDeklarasiReset.style.background = '';
    btnDeklarasiReset.onclick = null;
  }
  try {
    const data = window.stOffline
      ? (await window.stOffline.fetchJsonWithCache(`/api/st/${stId}`, `st_detail_${stId}`)).data
      : await (await fetch(`/api/st/${stId}`)).json();
    if (loadToken !== activeStLoadToken || window.isViewingNonSt) return;
    currentSt = data.st;
    currentDays = data.days;
    window.setStSetting('st_selected_id', String(currentSt.id));

    // Load all expenses for this ST + refresh declared dates (fallback cache lokal saat offline)
    const [serverExpenses] = await Promise.all([
      window.stOffline
        ? window.stOffline.fetchJsonWithCache(`/api/expenses?st_id=${stId}`, `st_expenses_${stId}`).then(r => r.data)
        : fetch(`/api/expenses?st_id=${stId}`).then(r => r.json()),
      refreshDeclaredDatesCache()
    ]);
    if (loadToken !== activeStLoadToken || window.isViewingNonSt) return;
    const pendingVirtual = await getPendingVirtualExpensesForSt(stId);
    if (loadToken !== activeStLoadToken || window.isViewingNonSt) return;
    allExpenses = [...pendingVirtual, ...(Array.isArray(serverExpenses) ? serverExpenses : [])];
    renderOfflineSyncBanner();

    // Top Balance Banner
    document.getElementById('st-number-badge').textContent = `ST # ${currentSt.st_number}`;
    document.getElementById('st-title-display').textContent = currentSt.title;
    document.getElementById('st-advance-val').textContent = fmtRp(currentSt.advance_money);

    // Calculate total including UPD of each day (hitung per tanggal agar tidak double-count & tidak menghilangkan hari lain)
    const finishedSt = isStFinished(currentSt);
    const updExpenseDates = new Set();
    allExpenses.forEach(e => {
      const desc = (e.description || e.keterangan || '').toUpperCase();
      const cat = (e.category || '').toUpperCase();
      if (desc.includes('UPD') || desc.includes('UPAH PERJALANAN DINAS') || cat.includes('UPD') || cat.includes('UPAH PERJALANAN DINAS')) {
        if (e.date) updExpenseDates.add(e.date);
      }
    });
    let grandTotalExpense = 0;
    if (!finishedSt) {
      currentDays.forEach(d => {
        if (!updExpenseDates.has(d.date)) {
          grandTotalExpense += (d.upd_amount || 0);
        }
      });
    }
    allExpenses.forEach(e => {
      grandTotalExpense += (e.amount || 0);
    });

    const remain = currentSt.advance_money - grandTotalExpense;
    const remainEl = document.getElementById('st-remain-val');
    remainEl.textContent = fmtRp(remain);
    remainEl.className = remain >= 0 ? 'balance-remain-val remain' : 'balance-remain-val';
    remainEl.style.color = remain < 0 ? '#fecaca' : '';

    const adv = Number(currentSt.advance_money) || 0;
    const rawPct = adv > 0 ? Math.round((grandTotalExpense / adv) * 100) : 0;
    const usageLabelEl = document.getElementById('st-usage-label');
    const usagePctEl = document.getElementById('st-usage-pct');
    const usageFillEl = document.getElementById('st-usage-fill');
    if (usageLabelEl) usageLabelEl.textContent = fmtRp(grandTotalExpense);
    if (usagePctEl) {
      usagePctEl.textContent = `${rawPct}% terpakai`;
      usagePctEl.style.color = remain < 0 ? '#fecaca' : '';
    }
    if (usageFillEl) {
      usageFillEl.style.width = `${Math.max(0, Math.min(100, rawPct))}%`;
      usageFillEl.style.background = remain < 0 ? '#fca5a5' : 'rgba(255, 255, 255, 0.92)';
    }

    if (currentDays.length > 0) {
      const sortedDates = currentDays.map(d => d.date).sort();
      const first = sortedDates[0];
      const last = sortedDates[sortedDates.length - 1];
      document.getElementById('st-date-badge').textContent = `${formatDayMonth(first)} – ${formatDayMonth(last)}`;
    } else if (allExpenses.length > 0) {
      const sortedExpDates = allExpenses.map(e => e.date).filter(Boolean).sort();
      if (sortedExpDates.length > 0) {
        document.getElementById('st-date-badge').textContent = `${formatDayMonth(sortedExpDates[0])} – ${formatDayMonth(sortedExpDates[sortedExpDates.length - 1])}`;
      }
    }
    if (currentDays.length > 0) {

  // Klik tanggal di kanan atas kartu ST untuk Extend Tanggal (Modern Calendar Picker)
  const stDateBadgeEl = document.getElementById('st-date-badge');
  if (stDateBadgeEl && !stDateBadgeEl.dataset.extendBound) {
    stDateBadgeEl.dataset.extendBound = '1';
    const wibNow = getWibNow();
    let extendCalYear = wibNow.getFullYear();
    let extendCalMonth = wibNow.getMonth();
    let extendSelectedEnd = '';
    let extendOccupied = [];
    let extendPreview = null;
    let extendPreviewTimer = null;
    let extendPreviewSeq = 0;

    // Tanggal resmi ST (dari BP) = lantai; pengguna boleh memilih end >= lantai ini.
    const getExtendFloor = () => (currentSt && (currentSt.official_end_date || currentSt.start_date)) || '';

    const renderExtendImpact = () => {
      const box = document.getElementById('extend-impact-box');
      if (!box) return;
      const currentEnd = currentSt?.end_date || '';
      const shrinking = Boolean(extendSelectedEnd && currentEnd && extendSelectedEnd < currentEnd);
      if (!shrinking) {
        box.style.display = 'none';
        box.textContent = '';
        return;
      }
      box.style.display = 'block';
      if (!extendPreview || extendPreview.new_end_date !== extendSelectedEnd) {
        box.textContent = 'Menghitung pengeluaran di hari yang dilepas…';
        return;
      }
      if (extendPreview.error) {
        box.textContent = extendPreview.error;
        return;
      }
      const parts = [];
      if (extendPreview.expense_count > 0) {
        parts.push(`${extendPreview.expense_count} pengeluaran (${fmtRp(extendPreview.expense_total)}) akan dilepas menjadi Non-ST`);
      } else {
        parts.push('Tidak ada pengeluaran di hari yang dilepas');
      }
      if (extendPreview.removed_plan_days > 0) {
        parts.push(`${extendPreview.removed_plan_days} hari rencana dihapus${extendPreview.plan_days_with_content > 0 ? ` (${extendPreview.plan_days_with_content} berisi WO/UPD)` : ''}`);
      }
      box.textContent = `Kembali ke ${fmtDmy(extendSelectedEnd)}: ${parts.join(' · ')}.`;
    };

    const requestExtendPreview = () => {
      if (!currentSt || !extendSelectedEnd) return;
      const target = extendSelectedEnd;
      const shrinking = Boolean(currentSt.end_date && target < currentSt.end_date);
      clearTimeout(extendPreviewTimer);
      if (!shrinking) {
        extendPreview = null;
        renderExtendImpact();
        return;
      }
      const seq = ++extendPreviewSeq;
      extendPreview = null;
      renderExtendImpact();
      extendPreviewTimer = setTimeout(async () => {
        let payload = null;
        try {
          const res = await fetch(`/api/st/${currentSt.id}/extend/preview`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ new_end_date: target })
          });
          const data = await res.json().catch(() => ({}));
          payload = res.ok ? data : { new_end_date: target, error: data.error || 'Gagal menghitung dampak.' };
        } catch {
          payload = { new_end_date: target, error: 'Gagal menghitung dampak (jaringan).' };
        }
        if (seq !== extendPreviewSeq) return;
        extendPreview = payload;
        renderExtendImpact();
      }, 220);
    };

    const fmtDmy = (iso) => formatDmy(iso);

    const isOccupiedByOther = (iso) => {
      for (const r of extendOccupied) {
        if (r.start_date <= iso && r.end_date >= iso) return r;
      }
      return null;
    };

    const renderExtendCalendar = () => {
      if (!currentSt) return;
      const startIso = currentSt.start_date;
      const floorIso = getExtendFloor() || startIso;
      const startEl = document.getElementById('extend-start-display');
      const endEl = document.getElementById('extend-end-display');
      const monthLabel = document.getElementById('extend-cal-month-label');
      const grid = document.getElementById('extend-cal-grid');
      if (startEl) startEl.textContent = fmtDmy(startIso);
      if (endEl) endEl.textContent = fmtDmy(extendSelectedEnd);

      const originEl = document.getElementById('extend-origin-note');
      if (originEl) {
        const extended = Boolean(currentSt.end_date && floorIso && currentSt.end_date > floorIso);
        originEl.textContent = extended
          ? `Tanggal resmi ST: ${fmtDmy(startIso)} – ${fmtDmy(floorIso)} · diperpanjang s/d ${fmtDmy(currentSt.end_date)}`
          : `Tanggal resmi ST: ${fmtDmy(startIso)} – ${fmtDmy(floorIso)}`;
      }

      const saveBtnEl = document.getElementById('btn-save-extend-st');
      if (saveBtnEl && !saveBtnEl.disabled) {
        const shrinking = Boolean(currentSt.end_date && extendSelectedEnd < currentSt.end_date);
        saveBtnEl.textContent = shrinking ? 'Kembalikan & Simpan' : 'Simpan Extend';
      }

      if (!grid || !monthLabel) return;

      const monthNames = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
      monthLabel.textContent = `${monthNames[extendCalMonth]} ${extendCalYear}`;

      const firstDay = new Date(extendCalYear, extendCalMonth, 1).getDay();
      const daysInMonth = new Date(extendCalYear, extendCalMonth + 1, 0).getDate();
      grid.innerHTML = '';

      for (let i = 0; i < firstDay; i++) {
        grid.appendChild(document.createElement('div'));
      }

      for (let d = 1; d <= daysInMonth; d++) {
        const mm = String(extendCalMonth + 1).padStart(2, '0');
        const dd = String(d).padStart(2, '0');
        const iso = `${extendCalYear}-${mm}-${dd}`;
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.textContent = d;

        const isBeforeStart = iso < startIso;
        const isBeforeFloor = !isBeforeStart && iso < floorIso;
        const conflict = isOccupiedByOther(iso);
        const isStart = iso === startIso;
        const isEnd = iso === extendSelectedEnd;
        const inRange = iso >= startIso && iso <= extendSelectedEnd;

        let style = 'padding:16px 0; border-radius:10px; border:none; font-size:16px; font-weight:600; cursor:pointer; transition:all 0.15s;';
        if (isBeforeStart) {
          style += 'background:transparent; color:var(--muted); opacity:0.35; cursor:not-allowed;';
          cell.disabled = true;
        } else if (isBeforeFloor) {
          // Bagian dari periode resmi ST — terkunci, tidak boleh dipangkas
          style += 'background:#f1f5f9; color:#94a3b8; cursor:not-allowed;';
          cell.disabled = true;
          cell.title = `Tanggal resmi ST tidak bisa dipangkas (s/d ${fmtDmy(floorIso)})`;
        } else if (conflict) {
          style += 'background:rgba(239,68,68,0.12); color:#dc2626; text-decoration:line-through; cursor:not-allowed;';
          cell.disabled = true;
          cell.title = `Terpakai di ST ${conflict.st_number} (${fmtDmy(conflict.start_date)} - ${fmtDmy(conflict.end_date)})`;
        } else if (isStart || isEnd) {
          style += 'background:var(--bp-orange); color:#fff; box-shadow:0 2px 6px var(--accent-glow);';
        } else if (inRange) {
          style += 'background:var(--bp-orange-soft); color:var(--bp-orange-dark);';
        } else {
          style += 'background:transparent; color:var(--text);';
        }
        cell.style.cssText = style;

        if (!cell.disabled) {
          cell.onclick = () => {
            extendSelectedEnd = iso;
            const errEl = document.getElementById('extend-st-error');
            if (errEl) errEl.style.display = 'none';
            renderExtendCalendar();
            requestExtendPreview();
          };
        }
        grid.appendChild(cell);
      }
    };

    const animateExtendGrid = (direction) => {
      const gridEl = document.getElementById('extend-cal-grid');
      if (!gridEl || typeof gridEl.animate !== 'function') return;
      const offset = direction > 0 ? 28 : -28;
      gridEl.animate(
        [
          { opacity: 0.45, transform: `translateX(${offset}px)` },
          { opacity: 1, transform: 'translateX(0)' }
        ],
        { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
    };

    const stepExtendMonth = (delta) => {
      extendCalMonth += delta;
      if (extendCalMonth > 11) { extendCalMonth = 0; extendCalYear++; }
      else if (extendCalMonth < 0) { extendCalMonth = 11; extendCalYear--; }
      renderExtendCalendar();
      animateExtendGrid(delta);
    };

    // Swipe gesture (touch & mouse drag) untuk pindah bulan (kiri = bulan berikutnya, kanan = bulan sebelumnya)
    const calContainer = document.getElementById('extend-calendar-container');
    if (calContainer && !calContainer.dataset.swipeBound) {
      calContainer.dataset.swipeBound = '1';
      let startX = 0;
      let startY = 0;
      let trackingMouse = false;

      calContainer.addEventListener('touchstart', (e) => {
        if (!e.changedTouches?.length) return;
        startX = e.changedTouches[0].clientX;
        startY = e.changedTouches[0].clientY;
      }, { passive: true });
      calContainer.addEventListener('touchend', (e) => {
        if (!e.changedTouches?.length) return;
        const dx = e.changedTouches[0].clientX - startX;
        const dy = e.changedTouches[0].clientY - startY;
        if (Math.abs(dx) < 36 || Math.abs(dx) <= Math.abs(dy)) return;
        stepExtendMonth(dx < 0 ? 1 : -1);
      }, { passive: true });

      calContainer.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        trackingMouse = true;
        startX = e.clientX;
        startY = e.clientY;
      });
      window.addEventListener('mouseup', (e) => {
        if (!trackingMouse) return;
        trackingMouse = false;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (Math.abs(dx) < 40 || Math.abs(dx) <= Math.abs(dy)) return;
        stepExtendMonth(dx < 0 ? 1 : -1);
      });
    }

    stDateBadgeEl.addEventListener('click', async () => {
      if (!currentSt || window.isViewingNonSt) return;
      extendSelectedEnd = currentSt.end_date || currentSt.start_date;
      const baseDate = new Date((extendSelectedEnd || currentSt.start_date) + 'T00:00:00');
      extendCalYear = baseDate.getFullYear();
      extendCalMonth = baseDate.getMonth();
      extendPreview = null;

      const errEl = document.getElementById('extend-st-error');
      if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }

      try {
        const occRes = await fetch(`/api/st/occupied-dates?exclude_st_id=${currentSt.id}`);
        const occData = occRes.ok ? await occRes.json() : {};
        extendOccupied = occData.occupied || [];
      } catch {
        extendOccupied = [];
      }

      renderExtendCalendar();
      renderExtendImpact();
      openModal('modal-extend-st');
    });

    const prevBtn = document.getElementById('extend-cal-prev');
    const nextBtn = document.getElementById('extend-cal-next');
    if (prevBtn) prevBtn.onclick = () => stepExtendMonth(-1);
    if (nextBtn) nextBtn.onclick = () => stepExtendMonth(1);

    const saveExtendBtn = document.getElementById('btn-save-extend-st');
    if (saveExtendBtn) {
      saveExtendBtn.addEventListener('click', async () => {
        if (!currentSt || !extendSelectedEnd) return;
        const errEl = document.getElementById('extend-st-error');
        const target = extendSelectedEnd;
        const shrinking = Boolean(currentSt.end_date && target < currentSt.end_date);
        const idleLabel = shrinking ? 'Kembalikan & Simpan' : 'Simpan Extend';
        const showError = (msg) => {
          if (errEl) {
            errEl.style.display = 'block';
            errEl.textContent = msg;
          }
        };
        const setIdle = () => {
          saveExtendBtn.disabled = false;
          saveExtendBtn.textContent = idleLabel;
        };

        saveExtendBtn.disabled = true;
        saveExtendBtn.textContent = 'Menyimpan...';
        if (errEl) errEl.style.display = 'none';

        try {
          // Saat memangkas periode: hitung dampak dulu, minta konfirmasi eksplisit
          if (shrinking) {
            let preview = null;
            try {
              const pr = await fetch(`/api/st/${currentSt.id}/extend/preview`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ new_end_date: target })
              });
              const pdata = await pr.json().catch(() => ({}));
              if (!pr.ok) {
                showError(pdata.error || 'Gagal menghitung dampak perubahan periode ST.');
                setIdle();
                return;
              }
              preview = pdata;
            } catch {
              showError('Terjadi kesalahan jaringan saat menghitung dampak.');
              setIdle();
              return;
            }

            const impactParts = [];
            if (preview.expense_count > 0) {
              impactParts.push(`${preview.expense_count} pengeluaran (${fmtRp(preview.expense_total)}) dilepas menjadi Non-ST`);
            }
            if (preview.removed_plan_days > 0) {
              impactParts.push(`${preview.removed_plan_days} hari rencana dihapus${preview.plan_days_with_content > 0 ? ` (${preview.plan_days_with_content} berisi WO/UPD)` : ''}`);
            }
            if (impactParts.length > 0) {
              const confirmed = await showAppConfirm({
                title: 'Kembalikan periode ST?',
                message: `Periode ST kembali sampai ${fmtDmy(target)}. Pengeluaran di hari setelahnya tidak dihapus, hanya dilepas ke Non-ST.`,
                meta: impactParts.join(' · '),
                tone: 'warning',
                confirmText: `Ya, kembali ke ${fmtDmy(target)}`,
                cancelText: 'Batal'
              });
              if (!confirmed) {
                setIdle();
                return;
              }
            }
          }

          const res = await fetch(`/api/st/${currentSt.id}/extend`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ new_end_date: target })
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            showError(data.error || 'Gagal memperbarui periode ST.');
            setIdle();
            return;
          }
          if (data.st) {
            currentSt.end_date = data.st.end_date;
            currentSt.official_end_date = data.st.official_end_date;
            currentSt.extend_end_date = data.st.extend_end_date;
            if (Array.isArray(cachedStPickerList)) {
              const idx = cachedStPickerList.findIndex(s => Number(s.id) === Number(currentSt.id));
              if (idx >= 0) cachedStPickerList[idx] = { ...cachedStPickerList[idx], ...data.st };
            }
          }
          closeModal('modal-extend-st');
          // Segarkan kartu ST, daftar hari, pengeluaran, dan kotak Non-ST tanpa perlu refresh manual
          if (typeof loadStDetail === 'function') await loadStDetail(currentSt.id);
          void refreshLocalCacheFromServer();
          if (data.moved_to_non_st > 0 || Number(data.auto_linked_count) > 0) {
            const parts = [];
            if (data.moved_to_non_st > 0) parts.push(`${data.moved_to_non_st} pengeluaran (${fmtRp(data.moved_total)}) dipindahkan ke Non-ST.`);
            if (Number(data.auto_linked_count) > 0) parts.push(`${data.auto_linked_count} nota Non-ST ikut ditautkan ke ST ini.`);
            void showAppNotice(parts.join(' '));
          }
        } catch (err) {
          showError('Terjadi kesalahan jaringan.');
        } finally {
          saveExtendBtn.disabled = false;
          saveExtendBtn.textContent = idleLabel;
        }
      });
    }
  }
    }

    const totalExpEl = document.getElementById('st-total-expense-val');
    if (totalExpEl) totalExpEl.textContent = `Total: ${fmtRp(grandTotalExpense)}`;

    const locked = isStLocked(currentSt);

    // Sembunyikan form Catat cepat jika ST sudah close atau ON_PROGRESS (belum di-unlock)
    const quickCard = document.querySelector('.home-quick-card');
    if (quickCard) {
      quickCard.style.display = locked ? 'none' : '';
    }

    updateExpenseNotesSuggestions();

    // Populate dropdowns in modals
    populateDateDropdowns();

    // Default semua tanggal terbuka saat memuat ST baru (termasuk tanggal deklarasi di luar range ST)
    if (window.__lastAutoExpandedStId !== currentSt.id || locked) {
      expandedDayIds = new Set(getAllStDayIds());
      window.__lastAutoExpandedStId = currentSt.id;
    }

    // Render 2-Level Hierarchy
    renderStHierarchy();

    // Check & update Unassigned Staging Box
    await checkUnassignedExpenses();

    // Audit read-only nota di luar periode (hasil import portal BP)
    void loadPeriodAudit(currentSt.id);

    // Bila halaman Review sedang terbuka, daftar kelengkapannya ikut disegarkan
    await window.refreshReviewListIfActive?.();

    // Sembunyikan tombol Deklarasikan ST jika ST sudah close atau ON_PROGRESS (belum di-unlock)
    const btnDeklarasi = document.getElementById('btn-deklarasi-action');
    if (btnDeklarasi) {
      btnDeklarasi.style.display = locked ? 'none' : '';
    }

    if (window.__deklarasiFixMode && typeof window.__runDeklarasiChecklist === 'function') {
      window.__deklarasiFixMode = false;
      setTimeout(() => window.__runDeklarasiChecklist(), 150);
    }
  } catch (err) {
    console.error('Error load ST detail:', err);
  }
}

async function loadNonStDetail() {
  ++activeStLoadToken;
  window.isViewingNonSt = true;
  currentSt = null;
  currentDays = [];
  allExpenses = [];
  window.setStSetting('st_selected_id', 'non-st');
  hidePeriodAuditBanner();
  try {
    await checkUnassignedExpenses();
    const list = Array.isArray(unassignedExpensesList) ? unassignedExpensesList : [];
    const totalNonSt = list.reduce((sum, item) => sum + (item.amount || 0), 0);

    const balanceSec = document.querySelector('section.balance');
    if (balanceSec) {
      balanceSec.style.borderColor = '';
      balanceSec.style.background = '';
    }

    const badgeEl = document.getElementById('st-number-badge');
    if (badgeEl) {
      badgeEl.textContent = 'Non-ST';
      badgeEl.style.background = '';
      badgeEl.style.color = '';
      badgeEl.style.borderColor = '';
    }

    const uniqueDates = [...new Set(list.map(i => i.date).filter(Boolean))].sort();
    const dateRangeText = uniqueDates.length > 1
      ? `${formatDayMonth(uniqueDates[0])} – ${formatDayMonth(uniqueDates[uniqueDates.length - 1])}`
      : (uniqueDates.length === 1 ? formatDayMonth(uniqueDates[0]) : 'Belum ada tanggal');

    const dateBadgeEl = document.getElementById('st-date-badge');
    if (dateBadgeEl) {
      dateBadgeEl.textContent = dateRangeText;
      dateBadgeEl.onclick = null;
    }

    const titleEl = document.getElementById('st-title-display');
    if (titleEl) titleEl.textContent = 'Pengeluaran Non-ST (Di Luar Periode ST)';

    const remainLabelEl = document.querySelector('.balance-remain-label');
    if (remainLabelEl) remainLabelEl.textContent = 'Total Pengeluaran Non-ST';

    const remainValEl = document.getElementById('st-remain-val');
    if (remainValEl) {
      remainValEl.textContent = fmtRp(totalNonSt);
      remainValEl.className = 'balance-remain-val';
      remainValEl.style.color = '';
    }

    const pctEl = document.getElementById('st-usage-pct');
    if (pctEl) pctEl.textContent = `${list.length} Nota • ${uniqueDates.length} Hari`;

    const fillEl = document.getElementById('st-usage-fill');
    if (fillEl) {
      fillEl.style.width = list.length > 0 ? '100%' : '0%';
      fillEl.style.background = '';
    }

    const splitLabels = document.querySelectorAll('section.balance .balance-split .balance-col .label');
    if (splitLabels[0]) splitLabels[0].textContent = 'Jumlah Nota';
    if (splitLabels[1]) splitLabels[1].textContent = 'Total Pengeluaran';

    const advEl = document.getElementById('st-advance-val');
    if (advEl) advEl.textContent = `${list.length} Nota (${uniqueDates.length} Hari)`;
    const usageEl = document.getElementById('st-usage-label');
    if (usageEl) usageEl.textContent = fmtRp(totalNonSt);

    const totalExpEl = document.getElementById('st-total-expense-val');
    if (totalExpEl) totalExpEl.textContent = `Total: ${fmtRp(totalNonSt)}`;

    const quickCard = document.querySelector('.home-quick-card');
    if (quickCard) quickCard.style.display = '';

    const btnDeklarasi = document.getElementById('btn-deklarasi-action');
    if (btnDeklarasi) {
      btnDeklarasi.style.display = '';
      btnDeklarasi.innerHTML = '<span>🔗</span><span>Tautkan ke ST</span>';
      btnDeklarasi.style.background = '';
      btnDeklarasi.onclick = (e) => {
        e.preventDefault();
        if (typeof openStagingModal === 'function') openStagingModal();
      };
    }

    // Default semua tanggal Non-ST terbuka saat dimuat
    list.forEach(item => {
      expandedDayIds.add('nonst-' + (item.date || 'Tanpa Tanggal'));
    });

    renderNonStHierarchy(list);
    await window.refreshReviewListIfActive?.();
  } catch (err) {
    console.error('Error load Non-ST detail:', err);
  }
}

function populateDateDropdowns() {
  const camSelect = document.getElementById('camera-date-select');
  const manSelect = document.getElementById('manual-date-select');
  const quickDateInput = document.getElementById('quick-input-date');
  const quickDateLabel = document.getElementById('quick-date-label');

  const todayStr = getTodayDateStr();

  // Set default selected date di Quick Bar ke HARI INI
  const currentVal = quickDateInput ? quickDateInput.value : '';
  const chosenDate = currentVal || todayStr;
  if (quickDateInput) quickDateInput.value = chosenDate;
  if (quickDateLabel) {
    quickDateLabel.textContent = `${dayNames[parseLocalIsoDate(chosenDate).getDay()]}, ${formatDmy(chosenDate)}`;
  }

  // Sinkronkan juga pilihan awal dropdown modal kamera & manual jika belum dipilih
  if (camSelect && (!camSelect.value || !currentVal)) camSelect.value = chosenDate;
  if (manSelect && (!manSelect.value || !currentVal)) updateManualDateLabel(chosenDate);
  if (camSelect && (!camSelect.value || !currentVal)) updateCameraDateLabel(chosenDate);

  // Update Label Quick WO Trigger
  updateQuickWoTriggerLabel();
  updateQuickUpdShortcutsUI();

  renderInteractiveDatePicker();
  renderInteractiveWoPicker();
}

function updateQuickWoTriggerLabel() {
  const quickDateInput = document.getElementById('quick-input-date');
  const quickWoInput = document.getElementById('quick-input-wo');
  const quickWoLabel = document.getElementById('quick-wo-label');
  if (!quickWoLabel) return;

  const activeDate = quickDateInput ? quickDateInput.value : '';
  const activeDay = currentDays.find(d => d.date === activeDate) || (currentDays.length > 0 ? currentDays[0] : null);
  const selectedWoVal = quickWoInput ? quickWoInput.value : '';

  // Langsung tampilkan angka WO saja tanpa tulisan "ikuti WO harian"
  const woNum = selectedWoVal || (activeDay && activeDay.wo_number ? activeDay.wo_number : '-');
  quickWoLabel.innerHTML = `<strong style="color:var(--ink); font-size:12.5px; font-weight:850; letter-spacing:0.2px;">${escapeHtml(woNum)}</strong>`;
}

function resetQuickDateToToday() {
  const todayStr = getTodayDateStr();
  const quickDateInput = document.getElementById('quick-input-date');
  const quickDateLabel = document.getElementById('quick-date-label');
  if (quickDateInput) quickDateInput.value = todayStr;
  if (quickDateLabel) {
    quickDateLabel.textContent = `${dayNames[parseLocalIsoDate(todayStr).getDay()]}, ${formatDmy(todayStr)}`;
  }
  updateQuickWoTriggerLabel();
  updateQuickUpdShortcutsUI();
}

// State Kalender Picker
let calendarViewYear = null;
let calendarViewMonth = null;
let datePickerTarget = 'quick'; // 'quick', 'edit-expense', or 'manual'

let calendarJumpYear = null;

function applyPickedDate(dateStr) {
  if (!dateStr) return;
  if (datePickerTarget === 'edit-expense') {
    updateEditExpDateLabel(dateStr);
    document.getElementById('edit-exp-date')?.dispatchEvent(new Event('change'));
  } else if (datePickerTarget === 'manual') {
    updateManualDateLabel(dateStr);
    syncManualWoForDate(dateStr);
  } else if (datePickerTarget === 'camera') {
    if (typeof markCameraFieldTouched === 'function') markCameraFieldTouched('date');
    updateCameraDateLabel(dateStr);
    syncCameraWoForDate(dateStr);
  } else {
    selectQuickDate(dateStr);
  }
  closeModal('modal-date-picker');
}

function toggleCalendarJumpPanel(show) {
  const panel = document.getElementById('calendar-jump-panel');
  const btn = document.getElementById('calendar-month-year');
  if (!panel) return;
  const willShow = typeof show === 'boolean' ? show : panel.style.display === 'none';
  panel.style.display = willShow ? 'block' : 'none';
  btn?.setAttribute('aria-expanded', String(willShow));
  if (willShow) {
    calendarJumpYear = calendarViewYear;
    renderCalendarJumpMonths();
  }
}

function renderCalendarJumpMonths() {
  const wrap = document.getElementById('cal-jump-months');
  const yearLabel = document.getElementById('cal-year-label');
  if (!wrap || calendarJumpYear === null) return;
  if (yearLabel) yearLabel.textContent = String(calendarJumpYear);
  wrap.innerHTML = monthNamesShort.map((name, idx) => {
    const selected = calendarJumpYear === calendarViewYear && idx === calendarViewMonth;
    return `<button type="button" class="cal-jump-month ${selected ? 'is-selected' : ''}" data-jump-month="${idx}">${name}</button>`;
  }).join('');
  wrap.querySelectorAll('[data-jump-month]').forEach(btn => {
    btn.addEventListener('click', () => {
      calendarViewYear = calendarJumpYear;
      calendarViewMonth = Number(btn.dataset.jumpMonth);
      toggleCalendarJumpPanel(false);
      renderInteractiveDatePicker();
    });
  });
}

async function guardSuspiciousExpenseDate(dateStr) {
  if (!dateStr) return dateStr;
  const st = currentSt;
  if (!st || !st.start_date || !st.end_date) return dateStr;
  if (dateStr >= st.start_date && dateStr <= st.end_date) return dateStr;

  const [yy, mm, dd] = String(dateStr).split('-');
  if (!yy || !mm || !dd) return dateStr;

  const candidateYears = new Set([st.start_date.slice(0, 4), st.end_date.slice(0, 4)]);
  for (const y2 of candidateYears) {
    if (y2 === yy) continue;
    const candidate = `${y2}-${mm}-${dd}`;
    const parsed = new Date(`${candidate}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== candidate) continue;
    if (candidate < st.start_date || candidate > st.end_date) continue;
    const useFix = await showAppConfirm({
      title: 'Tanggal Jauh dari ST?',
      message: `Tanggal ${formatFullDate(dateStr)} berada di luar periode ST ${st.st_number} (${fmtStagingPeriod(st)}). Maksudnya ${formatFullDate(candidate)}?`,
      tone: 'warning',
      confirmText: `Ya, ${formatShortDate(candidate)}`,
      cancelText: 'Tetap Simpan'
    });
    return useFix ? candidate : dateStr;
  }
  return dateStr;
}

function renderInteractiveDatePicker() {
  const container = document.getElementById('interactive-date-grid');
  const monthYearLabel = document.getElementById('calendar-month-year');
  const summaryDate = document.getElementById('cal-summary-date');
  const summaryTotal = document.getElementById('cal-summary-total');

  if (!container) return;
  container.innerHTML = '';

  let activeDate = document.getElementById('quick-input-date')?.value || getTodayDateStr();
  if (datePickerTarget === 'edit-expense') {
    activeDate = document.getElementById('edit-exp-date')?.value || activeDate;
  } else if (datePickerTarget === 'manual') {
    activeDate = document.getElementById('manual-date-select')?.value || activeDate;
  } else if (datePickerTarget === 'camera') {
    activeDate = document.getElementById('camera-date-select')?.value || activeDate;
  }
  const sortedAsc = [...currentDays].sort((a, b) => new Date(a.date) - new Date(b.date));

  // Inisialisasi view month/year jika belum ada
  if (calendarViewYear === null || calendarViewMonth === null) {
    const baseDate = activeDate ? new Date(activeDate) : (sortedAsc.length > 0 ? new Date(sortedAsc[0].date) : new Date());
    calendarViewYear = baseDate.getFullYear();
    calendarViewMonth = baseDate.getMonth();
  }

  const year = calendarViewYear;
  const month = calendarViewMonth;

  if (monthYearLabel) {
    monthYearLabel.textContent = `${monthNames[month]} ${year}`;
  }

  const stChip = document.getElementById('cal-chip-st');
  if (stChip) {
    stChip.disabled = !currentSt || !currentSt.start_date;
    stChip.title = currentSt?.st_number ? `Lompat ke periode ${currentSt.st_number}` : 'Belum ada ST aktif';
  }

  // Tampilkan ringkasan tanggal aktif
  const currentSelectedDay = currentDays.find(d => d.date === activeDate);
  const activeDeclaredInfo = window.getDeclaredDateInfo?.(activeDate);
  if (summaryDate && summaryTotal) {
    const selD = parseLocalIsoDate(activeDate);
    if (activeDeclaredInfo) {
      const dayExps = (unassignedExpensesList || []).filter(e => e.date === activeDate);
      let totalExpense = 0;
      dayExps.forEach(e => totalExpense += (e.amount || 0));

      summaryDate.innerHTML = `Terpilih: <strong>${dayNamesShort[selD.getDay()]}, ${formatDmy(activeDate)}</strong> <span style="font-size:10px; background:#fcf0dc; color:#96580a; border:1px solid #f5d08a; padding:1px 6px; border-radius:6px; font-weight:800; margin-left:4px;">🔒 Non-ST (${escapeHtml(activeDeclaredInfo.st_number || '')})</span>`;
      summaryTotal.textContent = fmtRp(totalExpense);
    } else if (currentSelectedDay) {
      const dayExps = allExpenses.filter(e => e.date === currentSelectedDay.date);
      let totalExpense = currentSelectedDay.upd_amount || 0;
      dayExps.forEach(e => totalExpense += e.amount);

      summaryDate.innerHTML = `Terpilih: <strong>${dayNamesShort[selD.getDay()]}, ${formatDmy(activeDate)}</strong> ${currentSelectedDay.wo_number ? `<span style="color:var(--muted); font-size:11px;">(WO: ${escapeHtml(currentSelectedDay.wo_number)})</span>` : ''}`;
      summaryTotal.textContent = fmtRp(totalExpense);
    } else {
      // Tanggal di luar ST (Non-ST / Staging)
      const dayExps = (unassignedExpensesList || []).filter(e => e.date === activeDate);
      let totalExpense = 0;
      dayExps.forEach(e => totalExpense += (e.amount || 0));

      summaryDate.innerHTML = `Terpilih: <strong>${dayNamesShort[selD.getDay()]}, ${formatDmy(activeDate)}</strong> <span style="font-size:10px; background:var(--bp-orange-soft); color:var(--bp-orange-dark); padding:1px 6px; border-radius:6px; font-weight:800; margin-left:4px;">Non-ST (Staging)</span>`;
      summaryTotal.textContent = fmtRp(totalExpense);
    }
  }

  // Cari tanggal awal bulan dan total hari di bulan ini
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const firstDayIndex = new Date(year, month, 1).getDay(); // 0 = Minggu

  // Kotak kosong sebelum hari pertama
  for (let i = 0; i < firstDayIndex; i++) {
    const emptyCell = document.createElement('div');
    emptyCell.style.cssText = 'height: 48px; border-radius: 12px; background: transparent;';
    container.appendChild(emptyCell);
  }

  // Buat map tanggal ST untuk lookup cepat
  const stDateMap = new Map();
  currentDays.forEach(day => {
    stDateMap.set(day.date, day);
  });

  // Render hari 1 sampai akhir bulan
  for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
    const dStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
    const stDay = stDateMap.get(dStr);
    const declaredInfo = window.getDeclaredDateInfo?.(dStr);
    const isPartOfSt = Boolean(stDay) && !declaredInfo;
    const isSelected = dStr === activeDate;

    const cell = document.createElement('button');
    cell.type = 'button';

    if (declaredInfo) {
      cell.disabled = false;
      cell.title = `Sudah dideklarasikan di ${declaredInfo.st_number} — hanya bisa dicatat sebagai Non-ST`;
      cell.style.cssText = `
        height: 56px;
        border-radius: 14px;
        border: ${isSelected ? '2.5px solid #96580a' : '1px solid #f5d08a'};
        background: ${isSelected ? '#fde68a' : '#fcf0dc'};
        color: #96580a;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 2px;
        cursor: pointer;
        transition: all 0.15s ease;
        padding: 4px 2px;
        box-shadow: ${isSelected ? '0 0 0 2px rgba(150, 88, 10, 0.25)' : 'none'};
      `;
      cell.innerHTML = `
        <span style="font-size: 14px; font-weight: ${isSelected ? '850' : '750'}; line-height: 1; color: #96580a;">${dayNum}</span>
        <span style="font-size: 7.5px; font-weight: 800; color: #96580a; background: rgba(255,255,255,0.65); padding: 1px 4px; border-radius: 4px; white-space: nowrap;">🔒 Non-ST</span>
      `;
      cell.onclick = () => applyPickedDate(dStr);
    } else if (isPartOfSt) {
      const dayExps = allExpenses.filter(e => e.date === dStr);
      let dayTotal = (stDay.upd_amount || 0);
      dayExps.forEach(e => dayTotal += e.amount);

      cell.style.cssText = `
        height: 56px;
        border-radius: 14px;
        border: ${isSelected ? '3px solid #fbbf24' : '1.5px solid #0284c7'};
        background: ${isSelected ? 'linear-gradient(135deg, #0369a1 0%, #0c4a6e 100%)' : 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)'};
        color: #ffffff;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 2px;
        cursor: pointer;
        transition: all 0.15s ease;
        box-shadow: ${isSelected ? '0 0 0 3px rgba(251, 191, 36, 0.45), 0 4px 14px rgba(2, 132, 199, 0.5)' : '0 2px 6px rgba(2, 132, 199, 0.3)'};
        position: relative;
        padding: 4px 2px;
      `;

      cell.innerHTML = `
        <span style="font-size: 15px; font-weight: 850; line-height: 1; color: #ffffff;">${dayNum}</span>
        <span style="font-size: 8.5px; font-weight: 800; background: rgba(255, 255, 255, 0.22); color: #ffffff; padding: 1px 5px; border-radius: 6px; white-space: nowrap; margin-top: 1px;">
          ${dayTotal > 0 ? (dayTotal >= 1000000 ? (dayTotal/1000000).toFixed(1) + 'M' : Math.round(dayTotal/1000) + 'k') : 'ST'}
        </span>
      `;

      cell.onclick = () => applyPickedDate(dStr);
    } else {
      // Hari di luar Surat Tugas (Abu-abu netral; jika dipilih tetap abu-abu dengan aksen border/ring tegas agar tidak menyerupai ST aktif)
      cell.disabled = false;
      cell.style.cssText = `
        height: 56px;
        border-radius: 14px;
        border: ${isSelected ? '2.5px solid #475569' : '1px solid #e2e8f0'};
        background: ${isSelected ? '#e2e8f0' : '#f8fafc'};
        color: ${isSelected ? '#0f172a' : '#94a3b8'};
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 2px;
        cursor: pointer;
        transition: all 0.15s ease;
        padding: 4px 2px;
        box-shadow: ${isSelected ? '0 0 0 2px rgba(100, 116, 139, 0.35)' : 'none'};
      `;
      cell.innerHTML = `
        <span style="font-size: 14px; font-weight: ${isSelected ? '850' : '650'}; line-height: 1; color: ${isSelected ? '#0f172a' : '#64748b'};">${dayNum}</span>
        <span style="font-size: 7.5px; font-weight: 750; color: ${isSelected ? '#334155' : '#94a3b8'}; background: ${isSelected ? '#cbd5e1' : 'transparent'}; padding: 1px 4px; border-radius: 4px; white-space: nowrap; text-transform: uppercase;">Non-ST</span>
      `;
      cell.onclick = () => applyPickedDate(dStr);
    }

    container.appendChild(cell);
  }
}

function updateQuickUpdShortcutsUI() {
  const dateVal = document.getElementById('quick-input-date')?.value;
  const day = currentDays.find(d => d.date === dateVal);
  const btnHalf = document.getElementById('btn-quick-upd-half');
  const btnFull = document.getElementById('btn-quick-upd-full');

  if (!btnHalf || !btnFull) return;

  const currentUpd = day ? (day.upd_amount || 0) : 0;

  if (currentUpd === getUpdDailyRate()) {
    btnHalf.style.border = '2px solid #2563eb';
    btnHalf.style.background = '#eff6ff';
    btnHalf.style.color = '#1d4ed8';

    btnFull.style.border = '1px solid #cbd5e1';
    btnFull.style.background = '#ffffff';
    btnFull.style.color = '#1e293b';
  } else if (currentUpd === getUpdOvernightRate()) {
    btnFull.style.border = '2px solid var(--bp-orange)';
    btnFull.style.background = 'var(--bp-orange-light)';
    btnFull.style.color = 'var(--bp-orange-dark)';

    btnHalf.style.border = '1px solid #cbd5e1';
    btnHalf.style.background = '#ffffff';
    btnHalf.style.color = '#1e293b';
  } else {
    btnHalf.style.border = '1px solid #cbd5e1';
    btnHalf.style.background = '#ffffff';
    btnHalf.style.color = '#1e293b';

    btnFull.style.border = '1px solid #cbd5e1';
    btnFull.style.background = '#ffffff';
    btnFull.style.color = '#1e293b';
  }
}

function selectQuickDate(dateStr) {
  const quickDateInput = document.getElementById('quick-input-date');
  const quickDateLabel = document.getElementById('quick-date-label');
  if (quickDateInput) quickDateInput.value = dateStr;
  
  const isToday = dateStr === getTodayDateStr();
  if (quickDateLabel) {
    quickDateLabel.textContent = `${dayNames[parseLocalIsoDate(dateStr).getDay()]}, ${formatDmy(dateStr)}`;
  }

  // Sinkronkan juga pilihan di modal kamera dan manual jika ada
  updateCameraDateLabel(dateStr);
  updateManualDateLabel(dateStr);

  updateQuickWoTriggerLabel();
  updateQuickUpdShortcutsUI();

  // Trigger preview update jika sedang ada teks
  const quickInput = document.getElementById('quick-input-text');
  if (quickInput && quickInput.value.trim()) {
    quickDateInput?.dispatchEvent(new Event('change'));
  }

  renderInteractiveDatePicker();
  renderInteractiveWoPicker();
}

function parseWoDateMs(dateStr) {
  if (!dateStr) return 0;
  const normalized = String(dateStr).trim().replace(' ', 'T');
  const ms = new Date(normalized).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function compareWoByTaskCreated(a, b) {
  const taskA = parseWoDateMs(a?.bp_created_at);
  const taskB = parseWoDateMs(b?.bp_created_at);
  if (taskA !== taskB) return taskB - taskA;
  const fallbackA = parseWoDateMs(a?.created_at || a?.updated_at);
  const fallbackB = parseWoDateMs(b?.created_at || b?.updated_at);
  if (fallbackA !== fallbackB) return fallbackB - fallbackA;
  return (b?.id || 0) - (a?.id || 0);
}

const WO_CUSTOMER_ENTITY_WORDS = new Set([
  'pt', 'cv', 'ud', 'pd', 'fa', 'nv', 'tbk', 'persero',
  'kop', 'koperasi', 'yayasan', 'firma', 'ltd', 'inc', 'corp'
]);

function getCustomerInitials(customerName) {
  const cleaned = (customerName || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned
    .split(/\s+/)
    .filter(w => w && !WO_CUSTOMER_ENTITY_WORDS.has(w) && !/^\d+$/.test(w))
    .map(w => w[0])
    .join('');
}

function getCustomerInitialMatchType(customerName, query) {
  const q = (query || '').toLowerCase().trim();
  if (!q || q.length > 5 || !/^[a-z]+$/.test(q)) return 0;
  const initials = getCustomerInitials(customerName);
  if (!initials) return 0;
  if (initials === q) return 2; // exact initials match
  if (initials.startsWith(q)) return 1; // prefix initials match
  return 0;
}

function matchesWoSearch(wo, query) {
  const q = (query || '').toLowerCase().trim();
  if (!q) return true;
  if (!wo) return false;
  return (wo.wo_number && wo.wo_number.toLowerCase().includes(q)) ||
         (wo.customer && wo.customer.toLowerCase().includes(q)) ||
         getCustomerInitialMatchType(wo.customer, q) > 0 ||
         (wo.job_description && wo.job_description.toLowerCase().includes(q)) ||
         (wo.unit_model && wo.unit_model.toLowerCase().includes(q)) ||
         (wo.serial_number && wo.serial_number.toLowerCase().includes(q));
}

function getWoSearchRank(wo, q) {
  const num = (wo?.wo_number || '').toLowerCase();
  const idx = num.lastIndexOf(q);
  if (idx !== -1) {
    return { tier: 0, dist: num.length - (idx + q.length) };
  }
  const initialMatch = getCustomerInitialMatchType(wo?.customer, q);
  if (initialMatch === 2) return { tier: 1, dist: 0 };
  if ((wo?.customer || '').toLowerCase().includes(q)) return { tier: 2, dist: 0 };
  if (initialMatch === 1) return { tier: 3, dist: 0 };
  return { tier: 4, dist: 0 };
}

function compareWoSearchPriority(a, b, q) {
  const cleanQ = (q || '').toLowerCase().trim();
  if (!cleanQ) return 0;
  const rankA = getWoSearchRank(a, cleanQ);
  const rankB = getWoSearchRank(b, cleanQ);
  if (rankA.tier !== rankB.tier) return rankA.tier - rankB.tier;
  return rankA.dist - rankB.dist;
}

function renderInteractiveWoPicker(filterKeyword = '') {
  const container = document.getElementById('interactive-wo-list');
  const countEl = document.getElementById('wo-picker-count');
  if (!container) return;
  container.innerHTML = '';

  const activeDate = document.getElementById('quick-input-date')?.value;
  const activeDay = currentDays.find(d => d.date === activeDate) || (currentDays.length > 0 ? currentDays[0] : null);
  const defaultWoNum = activeDay ? activeDay.wo_number : '';
  const selectedWoVal = document.getElementById('quick-input-wo')?.value || '';

  // 1. Opsi Default: Ikuti WO Harian
  const isDefaultSelected = !selectedWoVal;
  const defaultCard = document.createElement('div');
  defaultCard.style.cssText = `
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 14px;
    border-radius: 16px;
    border: 1.5px solid ${isDefaultSelected ? 'var(--bp-orange)' : 'var(--line)'};
    background: ${isDefaultSelected ? 'var(--bp-orange-light)' : '#ffffff'};
    cursor: pointer;
    box-shadow: ${isDefaultSelected ? '0 4px 14px var(--accent-glow-sm)' : '0 2px 6px rgba(0, 0, 0, 0.02)'};
  `;
  defaultCard.innerHTML = `
    <div style="display: flex; align-items: center; gap: 10px;">
      <div style="width: 36px; height: 36px; border-radius: 10px; background: ${isDefaultSelected ? 'var(--bp-orange)' : '#f1f5f9'}; color: ${isDefaultSelected ? '#fff' : '#64748b'}; display: flex; align-items: center; justify-content: center; font-size: 16px;">
        ⚡
      </div>
      <div>
        <div style="font-size: 13.5px; font-weight: 850; color: ${isDefaultSelected ? 'var(--bp-orange-dark)' : 'var(--ink)'};">
          Ikuti WO Harian Otomatis
        </div>
        <div style="font-size: 11.5px; color: var(--muted); margin-top: 2px;">
          Terkait tanggal dipilih: <strong>${defaultWoNum || 'Overhead (Tanpa WO)'}</strong>
        </div>
      </div>
    </div>
    <div>
      ${isDefaultSelected ? '<span style="font-weight:900; color:var(--bp-orange); font-size:16px;">✓</span>' : ''}
    </div>
  `;
  defaultCard.onclick = () => {
    selectQuickWo('');
    closeModal('modal-wo-picker');
  };

  // Opsi Tanpa WO (Overhead) di paling atas tepat di bawah search bar
  const isNoneSelected = selectedWoVal === 'NONE';
  const noneCard = document.createElement('div');
  noneCard.style.cssText = `padding: 12px 14px; border-radius: 14px; border: 1.5px solid ${isNoneSelected ? 'var(--bp-orange)' : 'var(--line)'}; background: ${isNoneSelected ? 'var(--bp-orange-light)' : '#ffffff'}; cursor: pointer; display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;`;
  noneCard.innerHTML = `
    <div style="display: flex; align-items: center; gap: 10px;">
      <div style="width: 36px; height: 36px; border-radius: 10px; background: ${isNoneSelected ? 'var(--bp-orange)' : '#f1f5f9'}; color: ${isNoneSelected ? '#fff' : '#64748b'}; display: flex; align-items: center; justify-content: center; font-size: 16px;">🚫</div>
      <div>
        <div style="font-size: 13.5px; font-weight: 850; color: ${isNoneSelected ? 'var(--bp-orange-dark)' : 'var(--ink)'};">Tanpa WO (Overhead)</div>
        <div style="font-size: 11.5px; color: var(--muted); margin-top: 2px;">Simpan pengeluaran tanpa nomor WO</div>
      </div>
    </div>
    <div>${isNoneSelected ? '<span style="font-weight:900; color:var(--bp-orange); font-size:16px;">✓</span>' : ''}</div>
  `;
  noneCard.onclick = () => {
    const woInp = document.getElementById('quick-input-wo');
    const woLbl = document.getElementById('quick-wo-label');
    if (woInp) woInp.value = 'NONE';
    if (woLbl) woLbl.textContent = 'Tanpa WO';
    closeModal('modal-wo-picker');
  };

  container.appendChild(noneCard);

  const effectiveSelectedWo = selectedWoVal === 'NONE' ? 'NONE' : (selectedWoVal || defaultWoNum || '');

  // 2. Filter & urutkan list WO: Terpilih paling atas -> Aktif terbaru -> Aktif terlama -> Close terbaru -> Close terlama
  const kw = filterKeyword.toLowerCase().trim();
  const filtered = allMasterWos
    .filter(w => matchesWoSearch(w, kw))
    .sort((a, b) => {
      const aSel = effectiveSelectedWo && a.wo_number === effectiveSelectedWo ? 1 : 0;
      const bSel = effectiveSelectedWo && b.wo_number === effectiveSelectedWo ? 1 : 0;
      if (aSel !== bSel) return bSel - aSel;
      const searchDiff = compareWoSearchPriority(a, b, kw);
      if (searchDiff !== 0) return searchDiff;
      const aActive = a.status === 'ACTIVE' ? 1 : 0;
      const bActive = b.status === 'ACTIVE' ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return compareWoByTaskCreated(a, b);
    });

  if (countEl) countEl.textContent = `${filtered.length} WO`;

  filtered.forEach(wo => {
    const isSelected = effectiveSelectedWo === wo.wo_number;
    const isActive = wo.status === 'ACTIVE';

    // Format spesifik sesuai permintaan: No WO - Pekerjaan - Unit/Material SN
    // Contoh: 4200066042 - TS Electrical - FB25-12 103219
    const jobText = wo.job_description || 'Servis Unit';
    const unitText = [wo.unit_model, wo.serial_number].filter(Boolean).join(' - ');
    const fullWoTitle = `${wo.wo_number} - ${jobText}${unitText ? ' - ' + unitText : ''}`;

    const card = document.createElement('div');
    card.style.cssText = `
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 14px;
      border-radius: 16px;
      border: 1.5px solid ${isSelected ? 'var(--bp-orange)' : 'var(--line)'};
      background: ${isSelected ? 'var(--bp-orange-light)' : '#ffffff'};
      cursor: pointer;
      box-shadow: ${isSelected ? '0 4px 14px var(--accent-glow-sm)' : '0 2px 6px rgba(0, 0, 0, 0.02)'};
    `;

    card.innerHTML = `
      <div style="display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1;">
        <div style="width: 38px; height: 38px; border-radius: 10px; background: ${isSelected ? 'var(--bp-orange)' : (isActive ? 'var(--bp-orange-light)' : '#f1f5f9')}; color: ${isSelected ? '#fff' : (isActive ? 'var(--bp-orange-dark)' : '#64748b')}; display: flex; align-items: center; justify-content: center; font-size: 16px; flex-shrink: 0;">
          🛠️
        </div>
        <div style="min-width: 0; flex: 1;">
          <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 2px;">
            <span style="font-size: 13.5px; font-weight: 850; color: ${isSelected ? 'var(--bp-orange-dark)' : 'var(--ink)'};">
              ${escapeHtml(wo.wo_number)}
            </span>
            <span style="font-size: 9.5px; padding: 1px 6px; border-radius: 6px; font-weight: 800; background: ${isActive ? '#dcfce7; color:#15803d;' : '#f1f5f9; color:#64748b;'}">
              ${isActive ? 'ACTIVE' : 'CLOSED'}
            </span>
          </div>
          <div style="font-size: 12px; font-weight: 700; color: #1e293b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
            ${escapeHtml(jobText)} ${unitText ? `<span style="color:var(--bp-orange); font-weight:800;">• ${escapeHtml(unitText)}</span>` : ''}
          </div>
          <div style="font-size: 10.5px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 1px;">
            🏢 ${escapeHtml(wo.customer || '-')}
          </div>
        </div>
      </div>
      <div style="margin-left: 8px; flex-shrink: 0;">
        ${isSelected ? '<span style="font-weight:900; color:var(--bp-orange); font-size:16px;">✓</span>' : '<span style="color:#cbd5e1; font-size:14px;">›</span>'}
      </div>
    `;

    card.onclick = () => {
      selectQuickWo(wo.wo_number);
      closeModal('modal-wo-picker');
    };

    container.appendChild(card);
  });
}

function selectQuickWo(woNumber) {
  const quickWoInput = document.getElementById('quick-input-wo');
  if (quickWoInput) quickWoInput.value = woNumber;

  updateQuickWoTriggerLabel();

  // Trigger preview update jika sedang ada input teks
  const quickInput = document.getElementById('quick-input-text');
  if (quickInput && quickInput.value.trim()) {
    quickWoInput?.dispatchEvent(new Event('change'));
  }

  renderInteractiveWoPicker();
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ==================== 2-LEVEL HIERARCHY RENDERING ====================
let expandedDayIds = new Set(['staging-group']); // Track expanded date accordion, default buka staging jika ada
let activeEditingExpenseId = null;
// Versi baris nota saat form edit dibuka (optimistic locking).
let editExpVersion = '';
let isBulkSelectMode = false;
let selectedExpenseIds = new Set();

function getAllVisibleExpenseIds() {
  const ids = [];
  if (Array.isArray(allExpenses)) {
    allExpenses.forEach(e => ids.push(e.id));
  }
  if (Array.isArray(unassignedExpensesList)) {
    unassignedExpensesList.forEach(e => ids.push(e.id));
  }
  return ids;
}

window.toggleBulkSelectMode = function(forceState) {
  isBulkSelectMode = typeof forceState === 'boolean' ? forceState : !isBulkSelectMode;
  if (!isBulkSelectMode) {
    selectedExpenseIds.clear();
  }
  const bar = document.getElementById('bulk-action-bar');
  const toggleBtn = document.getElementById('btn-toggle-bulk-mode');
  if (bar) bar.style.display = isBulkSelectMode ? 'flex' : 'none';
  if (toggleBtn) {
    toggleBtn.style.background = isBulkSelectMode ? '#dbeafe' : '#f1f5f9';
    toggleBtn.style.borderColor = isBulkSelectMode ? '#60a5fa' : '#cbd5e1';
    toggleBtn.style.color = isBulkSelectMode ? '#1d4ed8' : '#334155';
  }
  updateBulkActionBar();
  renderStHierarchy();
};

window.toggleSelectAllVisibleExpenses = function() {
  const visibleIds = getAllVisibleExpenseIds();
  const allSelected = visibleIds.length > 0 && visibleIds.every(id => selectedExpenseIds.has(id));
  if (allSelected) {
    selectedExpenseIds.clear();
  } else {
    visibleIds.forEach(id => selectedExpenseIds.add(id));
  }
  updateBulkActionBar();
  renderStHierarchy();
};

function updateBulkActionBar() {
  const countEl = document.getElementById('bulk-selected-count');
  const deleteBtn = document.getElementById('btn-bulk-delete');
  const selectAllBtn = document.getElementById('btn-bulk-select-all');
  const count = selectedExpenseIds.size;

  if (countEl) countEl.textContent = `${count} dipilih`;
  if (deleteBtn) {
    deleteBtn.disabled = count === 0;
    deleteBtn.style.opacity = count === 0 ? '0.5' : '1';
    deleteBtn.textContent = count > 0 ? `🗑️ Hapus (${count})` : '🗑️ Hapus Terpilih';
  }
  if (selectAllBtn) {
    const visibleIds = getAllVisibleExpenseIds();
    const allSelected = visibleIds.length > 0 && visibleIds.every(id => selectedExpenseIds.has(id));
    selectAllBtn.textContent = allSelected ? 'Batal Pilih Semua' : 'Pilih Semua';
  }
}

const BULK_LONG_PRESS_MS = 550;

function attachLongPress(el, { isDisabled, onTrigger, delay = BULK_LONG_PRESS_MS }) {
  if (!el) return;
  let timer = null;
  let startX = 0;
  let startY = 0;
  el.style.userSelect = 'none';
  el.style.webkitUserSelect = 'none';
  el.style.webkitTouchCallout = 'none';

  const start = (e) => {
    if (isDisabled && isDisabled()) return;
    if (e.type === 'mousedown' && e.button !== 0) return;
    if (e.touches && e.touches[0]) {
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    }
    el._longPressTriggered = false;
    timer = setTimeout(() => {
      timer = null;
      el._longPressTriggered = true;
      onTrigger();
    }, delay);
  };
  const cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const handleTouchMove = (e) => {
    if (!timer || !e.touches || !e.touches[0]) return;
    const dx = Math.abs(e.touches[0].clientX - startX);
    const dy = Math.abs(e.touches[0].clientY - startY);
    if (dx > 10 || dy > 10) {
      cancel();
    }
  };

  el.addEventListener('mousedown', start);
  el.addEventListener('mouseup', cancel);
  el.addEventListener('mouseleave', cancel);
  el.addEventListener('touchstart', start, { passive: true });
  el.addEventListener('touchend', cancel);
  el.addEventListener('touchcancel', cancel);
  el.addEventListener('touchmove', handleTouchMove, { passive: true });
  el.addEventListener('contextmenu', (e) => {
    if (el._longPressTriggered || timer) e.preventDefault();
  });
}

function attachLongPressBulkSelect(row, expId) {
  attachLongPress(row, {
    isDisabled: () => isBulkSelectMode,
    onTrigger: () => {
      selectedExpenseIds.add(expId);
      toggleBulkSelectMode(true);
    }
  });
}

window.executeBulkDelete = async function() {
  const ids = Array.from(selectedExpenseIds);
  if (ids.length === 0) return;
  const confirmed = await showAppConfirm({
    title: 'Hapus Pengeluaran?',
    message: `${ids.length} pengeluaran terpilih akan dihapus permanen.`,
    meta: 'Tindakan ini tidak dapat dibatalkan.',
    tone: 'danger',
    confirmText: 'Hapus',
    cancelText: 'Batal',
    danger: true
  });
  if (!confirmed) return;

  const delBtn = document.getElementById('btn-bulk-delete-selected');
  if (delBtn) delBtn.disabled = true;
  try {
    const res = await fetch('/api/expenses/bulk-delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menghapus pengeluaran');

    selectedExpenseIds.clear();
    toggleBulkSelectMode(false);
    if (window.isViewingNonSt) {
      await loadNonStDetail();
    } else if (currentSt && currentSt.id) {
      await loadStDetail(currentSt.id);
      await checkUnassignedExpenses();
    } else {
      await checkUnassignedExpenses();
      renderStHierarchy();
    }
  } catch (err) {
    await showAppAlert({
      title: 'Gagal Menghapus',
      message: err.message || 'Terjadi kesalahan saat menghapus pengeluaran.',
      tone: 'danger'
    });
  } finally {
    if (delBtn) delBtn.disabled = false;
  }
};

function getExtraExpenseDays() {
  const knownDates = new Set(currentDays.map(d => d.date));
  const extraDates = [...new Set(allExpenses.map(e => e.date).filter(d => d && !knownDates.has(d)))];
  return extraDates.map(d => ({ id: `extra-${d}`, date: d, upd_amount: 0, isExtraDate: true }));
}

function getAllStDayIds() {
  return [...currentDays.map(d => d.id), ...getExtraExpenseDays().map(d => d.id)];
}

function toggleAllDayAccordions(expand) {
  if (expand) {
    expandedDayIds = new Set(window.isViewingNonSt
      ? unassignedExpensesList.map(item => 'nonst-' + (item.date || 'Tanpa Tanggal'))
      : getAllStDayIds());
  } else {
    expandedDayIds.clear();
  }
  renderStHierarchy();
}

function renderStHierarchy() {
  if (window.isViewingNonSt) {
    renderNonStHierarchy(unassignedExpensesList);
    return;
  }
  const container = document.getElementById('st-hierarchy-container');
  container.innerHTML = '';

  const locked = isStLocked(currentSt);
  const finished = isStFinished(currentSt);
  const onProgress = isStOnProgress(currentSt);

  const dayHasContent = (day) => {
    const dayExps = allExpenses.filter(e => e.date === day.date);
    const hasUpdExp = dayExps.some(e => {
      const desc = (e.description || '').toUpperCase();
      const cat = (e.category || '').toUpperCase();
      return desc.includes('UPD') || desc.includes('UPAH PERJALANAN DINAS') || cat.includes('UPD') || cat.includes('UPAH PERJALANAN DINAS');
    });
    const skipPlanUpd = locked || hasUpdExp;
    return dayExps.length > 0 || (!skipPlanUpd && (day.upd_amount || 0) > 0);
  };

  const visibleDays = [...currentDays.filter(dayHasContent), ...getExtraExpenseDays()]
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const headTitle = 'Pengeluaran';
  const unlockBtnHtml = onProgress
    ? `<button type="button" data-action="toggle-unlock-st" data-arg="${Number(currentSt.id)}" style="background:${locked ? '#fef3c7' : '#dcfce7'}; border:1px solid ${locked ? '#fcd34d' : '#86efac'}; border-radius:8px; padding:6px 10px; min-height:36px; font-size:10.5px; font-weight:750; color:${locked ? '#92400e' : '#166534'}; cursor:pointer;">
        ${locked ? '🔓 Unlock' : '🔒 Kunci'}
      </button>`
    : '';

  const unifiedList = document.createElement('div');
  unifiedList.className = 'st-days-unified';
  const allExpanded = visibleDays.length > 0 && visibleDays.every(d => expandedDayIds.has(d.id));
  const toggleAllBtnHtml = visibleDays.length > 0
    ? `<button type="button" class="st-days-unified-action" data-action="toggle-all-accordions" data-arg="${!allExpanded}">
        ${allExpanded ? 'Ringkas' : 'Lihat semua'}
      </button>`
    : '';
  const unifiedHead = document.createElement('div');
  unifiedHead.className = 'st-days-unified-head';
  unifiedHead.innerHTML = `
    <div class="st-days-unified-title-wrap">
      <span class="st-days-unified-title">${headTitle}</span>
      <span class="st-days-unified-count">${visibleDays.length} Hari</span>
    </div>
    <div style="display:flex; align-items:center; gap:6px;">
      ${unlockBtnHtml}
      ${toggleAllBtnHtml}
    </div>
  `;
  unifiedList.appendChild(unifiedHead);
  if (visibleDays.length === 0 && currentSt) {
    const emptyBox = document.createElement('div');
    emptyBox.style.cssText = 'padding:18px 14px; text-align:center; color:var(--muted); font-size:12px;';
    const firstDay = currentDays[0];
    emptyBox.innerHTML = `
      <div style="font-weight:700; color:#475569; margin-bottom:4px;">Belum ada pengeluaran tercatat</div>
      <div style="font-size:11px; margin-bottom:${!locked && firstDay ? '10px' : '0'};">Tanggal tanpa pengeluaran disembunyikan agar rincian ST tetap rapi.</div>
      ${!locked && firstDay ? `<button type="button" data-action="quick-add-exp" data-date="${escapeHtml(firstDay.date)}" data-plan-id="${Number(firstDay.id)}" style="border:1px solid var(--bp-orange-border); background:var(--bp-orange-light); color:var(--bp-orange-dark); font-size:11.5px; font-weight:800; padding:8px 14px; min-height:40px; border-radius:10px; cursor:pointer;">+ Tambah Pengeluaran</button>` : ''}
    `;
    unifiedList.appendChild(emptyBox);
  }
  container.appendChild(unifiedList);

  visibleDays.forEach((day) => {
    const d = new Date(`${day.date}T00:00:00`);
    const dayExps = allExpenses.filter(e => e.date === day.date);

    const hasDayUpdExpense = dayExps.some(e => {
      const desc = (e.description || '').toUpperCase();
      const cat = (e.category || '').toUpperCase();
      return desc.includes('UPD') || desc.includes('UPAH PERJALANAN DINAS') || cat.includes('UPD') || cat.includes('UPAH PERJALANAN DINAS');
    });
    const skipDailyPlanUpd = locked || hasDayUpdExpense;

    // Calculate Total for this specific Date (UPD + Expenses, hindari double-count jika UPD sudah ada di expenses / ST close)
    let dayTotal = skipDailyPlanUpd ? 0 : (day.upd_amount || 0);
    dayExps.forEach(e => dayTotal += e.amount);

    const hasContent = dayExps.length > 0 || (!skipDailyPlanUpd && (day.upd_amount || 0) > 0);
    const isExpanded = hasContent && expandedDayIds.has(day.id);

    // Date Row inside Unified Timeline Panel
    const card = document.createElement('div');
    card.className = `date-group ${hasContent ? 'has-tx' : 'date-group--empty'} ${isExpanded ? 'expanded' : ''}`;

    // 1. Level 1: Tanggal Header (Expandable hanya jika ada transaksi/UPD; hari kosong tetap ringkas 1 baris)
    const header = document.createElement('div');
    header.className = 'date-group-header';
    if (hasContent) {
      header.onclick = (e) => {
        if (e.target.closest('[data-stop-prop="1"]')) return;
        toggleDayAccordion(day.id);
      };
    }

    const addIconBtnHtml = !locked
      ? `<button type="button" title="Tambah Nota / Pengeluaran" aria-label="Tambah Nota" data-action="quick-add-exp" data-stop-prop="1" data-date="${escapeHtml(day.date)}" data-plan-id="${day.isExtraDate ? '' : Number(day.id)}" style="min-width:36px; min-height:36px; border-radius:9px; border:1px solid #cbd5e1; background:#f8fafc; color:var(--bp-orange); font-size:16px; font-weight:750; line-height:1; display:inline-flex; align-items:center; justify-content:center; cursor:pointer; margin-left:8px;">+</button>`
      : '';

    const chevronHtml = hasContent
      ? '<span class="date-chevron">▶</span>'
      : '';

    header.innerHTML = `
      <div class="date-header-left">
        ${chevronHtml}
        <div class="date-badge">${dayNames[d.getDay()]}, ${formatDmy(day.date)}</div>
      </div>
      <div class="date-right-box" style="display:flex; align-items:center;">
        <div class="date-total">${fmtRp(dayTotal)}</div>
        ${addIconBtnHtml}
      </div>
    `;
    card.appendChild(header);

    if (hasContent) {
      // Collapsible Body
      const collapseBody = document.createElement('div');
      collapseBody.className = 'date-collapse-body';

      // 2. Level 2: List Pengeluaran pada Hari Ini (Termasuk UPD)
      const txList = document.createElement('div');
      txList.className = 'tx-list';

      // Item UPD (Harian) - WO melekat pada baris UPD ini (lewati jika sudah ada UPD di expenses / ST sudah close)
      if (day.upd_amount > 0 && !skipDailyPlanUpd) {
        const updRow = document.createElement('div');
        updRow.className = 'tx-item';
        updRow.title = 'Klik untuk mengatur WO atau tarif UPD hari ini';
        updRow.onclick = (e) => {
          e.stopPropagation();
          openEditDayWoModal(day.id);
        };

        updRow.innerHTML = `
          <div class="tx-left">
            <div class="tx-icon-box" aria-hidden="true">${stExpenseIcon("UPD")}</div>
            <div class="tx-copy">
              <div class="tx-name">UPD · ${day.wo_number ? escapeHtml(day.wo_number) : 'Tanpa WO'}</div>
              <div class="tx-desc">${escapeHtml(day.job_description || (Number(day.upd_amount) === getUpdOvernightRate() ? 'Menginap' : 'Lokal'))}</div>
            </div>
          </div>
          <div class="tx-right">
            <div class="tx-val">${fmtRp(day.upd_amount)}</div>
            <span class="tag-auto" style="cursor:pointer;" title="Klik untuk edit">✏️ Edit</span>
          </div>
        `;
        txList.appendChild(updRow);
      }

      // Item-Item Pengeluaran Riil (WO melekat langsung pada masing-masing item pengeluaran)
      dayExps.forEach(exp => {
        const isOfflineItem = Boolean(exp._offlineQueueId);
        const isSelected = !isOfflineItem && selectedExpenseIds.has(exp.id);
        const row = document.createElement('div');
        row.className = `tx-item${isOfflineItem ? ' is-offline-queued' : ''}`;
        if (isBulkSelectMode && isSelected) {
          row.style.background = '#eff6ff';
          row.style.borderColor = '#93c5fd';
        }
        row.title = isOfflineItem
          ? 'Klik untuk melihat/mengelola pengeluaran tertunda di HP'
          : (isBulkSelectMode ? 'Klik untuk memilih/membatalkan' : 'Klik untuk mengedit atau menghapus pengeluaran ini');
        if (!isOfflineItem) {
          attachLongPressBulkSelect(row, exp.id);
        }
        row.onclick = (e) => {
          if (e.target.closest('[data-stop-prop="1"], a')) return;
          e.stopPropagation();
          if (isOfflineItem) {
            openOfflineOutboxModal(exp._offlineQueueId);
            return;
          }
          if (row._longPressTriggered) {
            row._longPressTriggered = false;
            return;
          }
          if (isBulkSelectMode) {
            if (selectedExpenseIds.has(exp.id)) selectedExpenseIds.delete(exp.id);
            else selectedExpenseIds.add(exp.id);
            updateBulkActionBar();
            renderStHierarchy();
            return;
          }
          openEditExpenseModal(exp);
        };

        const icon = catIcons[exp.category] || '🧾';
        const receiptHtml = exp.receipt_path
          ? `<a href="${authUploadUrl(exp.receipt_path)}" target="_blank" rel="noopener noreferrer" data-stop-prop="1" class="tag-nota" title="Lihat nota" aria-label="Lihat nota"><span aria-hidden="true">📷</span><span>Nota</span></a>`
          : (exp._hasLocalReceipt
              ? '<span class="tag-nota" title="Foto nota tersimpan aman di HP">📷 Di HP</span>'
              : '<span style="font-size:10px; color:var(--muted);">Tanpa Nota</span>');

        const itemTitle = `${displayCategory(exp.category)} · ${exp.wo_number ? String(exp.wo_number) : 'Tanpa WO'}`;
        const itemMeta = getExpenseDetailText(exp);
        const offlineBadge = isOfflineItem ? getOfflineStatusBadgeHtml(exp) : '';

        const checkboxHtml = (isBulkSelectMode && !isOfflineItem)
          ? `<input type="checkbox" ${isSelected ? 'checked' : ''} data-stop-prop="1" data-action="bulk-toggle-exp" data-arg="${Number(exp.id)}" style="width:20px; height:20px; accent-color:#2563eb; cursor:pointer; flex-shrink:0;" />`
          : '';

        row.innerHTML = `
          <div class="tx-left">
            ${checkboxHtml}
            <div class="tx-icon-box" aria-hidden="true">${stExpenseIcon(exp.category)}</div>
            <div class="tx-copy">
              <div class="tx-name">${escapeHtml(itemTitle)}${offlineBadge}</div>
              <div class="tx-desc">${escapeHtml(itemMeta)}</div>
            </div>
          </div>
          <div class="tx-right">
            <div class="tx-amount-row"><div class="tx-val">${fmtRp(exp.amount)}</div><div>${receiptHtml}</div></div>
          </div>
        `;
        txList.appendChild(row);
      });

      collapseBody.appendChild(txList);
      card.appendChild(collapseBody);
    }

    (unifiedList || container).appendChild(card);
  });

}

function getExpenseDetailText(exp) {
  const wo = exp.wo_number
    ? allMasterWos.find(item => String(item.wo_number) === String(exp.wo_number))
    : null;
  const job = String(wo?.job_description || exp.job_description || '').trim();
  const notes = String(exp.keterangan || exp.description || '').trim();
  return [...new Set([job, notes].filter(Boolean))].join(' · ');
}

function renderNonStHierarchy(list) {
  const container = document.getElementById("st-hierarchy-container");
  if (!container) return;
  container.innerHTML = "";

  if (!list || list.length === 0) {
    container.innerHTML = `
      <div class="st-days-unified">
        <div class="st-days-unified-head"><span class="st-days-unified-title">Pengeluaran</span></div>
        <div style="padding:18px 14px; text-align:center; color:var(--muted); font-size:12px;">
          <div style="font-weight:700; color:#475569; margin-bottom:4px;">Tidak ada pengeluaran Non-ST</div>
          <div style="font-size:11px;">Semua nota sudah ditautkan ke ST.</div>
        </div>
      </div>`;
    return;
  }

  // Kelompokkan per tanggal (terbaru dulu)
  const byDate = {};
  list.forEach(item => {
    const d = item.date || "Tanpa Tanggal";
    if (!byDate[d]) byDate[d] = [];
    byDate[d].push(item);
  });
  const sortedDates = Object.keys(byDate).sort((a, b) => b.localeCompare(a));

  const unifiedList = document.createElement("div");
  unifiedList.className = "st-days-unified";
  const allExpanded = sortedDates.every(date => expandedDayIds.has('nonst-' + date));

  const unifiedHead = document.createElement("div");
  unifiedHead.className = "st-days-unified-head";
  unifiedHead.innerHTML = `
    <div class="st-days-unified-title-wrap">
      <span class="st-days-unified-title">Pengeluaran</span>
      <span class="st-days-unified-count">${sortedDates.length} Hari</span>
    </div>
    <button type="button" class="st-days-unified-action" data-action="toggle-all-accordions" data-arg="${!allExpanded}">
      ${allExpanded ? 'Ringkas' : 'Lihat semua'}
    </button>
  `;
  unifiedList.appendChild(unifiedHead);

  sortedDates.forEach(dateStr => {
    const items = byDate[dateStr];
    const dayTotal = items.reduce((s, x) => s + (x.amount || 0), 0);
    const groupKey = "nonst-" + dateStr;
    const isExpanded = expandedDayIds.has(groupKey);

    const card = document.createElement("div");
    card.className = `date-group has-tx ${isExpanded ? "expanded" : ""}`;
    const date = parseLocalIsoDate(dateStr);
    const dateLabel = date
      ? `${dayNames[date.getDay()]}, ${formatDmy(dateStr)}`
      : dateStr;

    const header = document.createElement("div");
    header.className = "date-group-header";
    header.onclick = () => toggleDayAccordion(groupKey);
    header.innerHTML = `
      <div class="date-header-left">
        <span class="date-chevron">▶</span>
        <div class="date-badge">
          ${escapeHtml(dateLabel)}
        </div>
      </div>
      <div class="date-right-box" style="display:flex; align-items:center;">
        <div class="date-total">${fmtRp(dayTotal)}</div>
      </div>
    `;
    card.appendChild(header);

    const body = document.createElement("div");
    body.className = "date-collapse-body";
    const txList = document.createElement("div");
    txList.className = "tx-list";

    items.forEach(exp => {
      const isOfflineItem = Boolean(exp._offlineQueueId);
      const row = document.createElement("div");
      row.className = `tx-item${isOfflineItem ? ' is-offline-queued' : ''}`;
      row.onclick = (e) => {
        if (e.target.closest('[data-stop-prop="1"], a')) return;
        if (isOfflineItem) {
          openOfflineOutboxModal(exp._offlineQueueId);
          return;
        }
        if (typeof openEditExpenseModal === "function") openEditExpenseModal(exp);
      };
      const icon = (typeof catIcons !== "undefined" && catIcons[exp.category]) ? catIcons[exp.category] : "🧾";
      const receiptHtml = exp.receipt_path
        ? `<a href="${authUploadUrl(exp.receipt_path)}" target="_blank" rel="noopener noreferrer" data-stop-prop="1" class="tag-nota" title="Lihat nota" aria-label="Lihat nota"><span aria-hidden="true">📷</span><span>Nota</span></a>`
        : (exp._hasLocalReceipt
            ? '<span class="tag-nota" title="Foto nota tersimpan aman di HP">📷 Di HP</span>'
            : '<span style="font-size:10px; color:var(--muted);">Tanpa Nota</span>');
      const itemTitle = `${typeof displayCategory === "function" ? displayCategory(exp.category) : (exp.category || "Lainnya")} · ${exp.wo_number ? String(exp.wo_number) : 'Tanpa WO'}`;
      const itemMeta = getExpenseDetailText(exp);
      const offlineBadge = isOfflineItem ? getOfflineStatusBadgeHtml(exp) : '';

      row.innerHTML = `
        <div class="tx-left">
          <div class="tx-icon-box" aria-hidden="true">${stExpenseIcon(exp.category)}</div>
          <div class="tx-copy">
            <div class="tx-name">${escapeHtml(itemTitle)}${offlineBadge}</div>
            <div class="tx-desc">${escapeHtml(itemMeta)}</div>
          </div>
        </div>
        <div class="tx-right">
          <div class="tx-amount-row"><div class="tx-val">${fmtRp(exp.amount || 0)}</div><div>${receiptHtml}</div></div>
        </div>
      `;
      txList.appendChild(row);
    });

    body.appendChild(txList);
    card.appendChild(body);
    unifiedList.appendChild(card);
  });

  container.appendChild(unifiedList);
}

let manualSelectedFile = null;

function updateCameraDateLabel(dateStr) {
  const inp = document.getElementById('camera-date-select');
  const label = document.getElementById('camera-date-label');
  const badge = document.getElementById('camera-date-badge');
  const target = dateStr || getTodayDateStr();
  if (inp) inp.value = target;

  if (label) {
    const d = parseLocalIsoDate(target);
    label.textContent = `${dayNamesShort[d.getDay()]}, ${formatDmy(target)}`;
  }

  const declaredInfo = window.getDeclaredDateInfo?.(target);
  renderDeclaredDateBanner(document.getElementById('camera-date-declared-notice'), declaredInfo);

  if (badge) {
    const isStDay = !declaredInfo && currentDays.some(d => d.date === target);
    const matchedOtherSt = !declaredInfo && !isStDay && Array.isArray(cachedStPickerList)
      ? cachedStPickerList.find(st => st.start_date && st.end_date && target >= st.start_date && target <= st.end_date)
      : null;
    if (declaredInfo) {
      badge.style.display = 'inline-block';
      badge.style.background = '#fcf0dc';
      badge.style.color = '#96580a';
      badge.textContent = '🔒 Non-ST';
    } else if (isStDay) {
      badge.style.display = 'inline-block';
      badge.style.background = '#dbeafe';
      badge.style.color = '#1d4ed8';
      badge.textContent = 'ST Aktif';
    } else if (matchedOtherSt) {
      badge.style.display = 'inline-block';
      badge.style.background = '#dcfce7';
      badge.style.color = '#15803d';
      badge.textContent = `ST ${matchedOtherSt.st_number || 'Lain'}`;
    } else {
      badge.style.display = 'inline-block';
      badge.style.background = '#fef3c7';
      badge.style.color = '#b45309';
      badge.textContent = 'Non-ST';
    }
  }

  syncCameraUpdNotice();
}

function applySelectedWoToCamera(woNumber, woLabel, isManualPick = false) {
  if (isManualPick && typeof markCameraFieldTouched === 'function') {
    markCameraFieldTouched('wo');
  }
  const inp = document.getElementById('camera-wo-input');
  const lbl = document.getElementById('camera-wo-label');
  if (inp) inp.value = woNumber || '';
  if (lbl) lbl.textContent = woLabel || (woNumber ? `WO: ${woNumber}` : 'Tanpa WO (Overhead / Perjalanan)');
}

function syncCameraWoForDate(dateStr) {
  if (typeof isCameraFieldTouched === 'function' && isCameraFieldTouched('wo')) {
    return;
  }
  const day = currentDays.find(d => d.date === dateStr);
  if (day && day.wo_number) {
    const woCatalog = (typeof allMasterWos !== 'undefined' && Array.isArray(allMasterWos)) ? allMasterWos : [];
    const matchingWo = woCatalog.find(w => w.wo_number === day.wo_number);
    const label = matchingWo
      ? `${matchingWo.wo_number} - ${matchingWo.job_description || matchingWo.customer || ''}`
      : `WO: ${day.wo_number}${day.job_description ? ' - ' + day.job_description : ''}`;
    applySelectedWoToCamera(day.wo_number, label, false);
  } else {
    applySelectedWoToCamera('', 'Tanpa WO (Overhead / Perjalanan)', false);
  }
}

let quickUpdPopupTarget = 'quick';

function openQuickUpdPopup(target = 'quick') {
  quickUpdPopupTarget = target;
  const m = document.getElementById('modal-quick-upd');
  if (!m) return;
  const dailyRate = getUpdDailyRate();
  const overnightRate = getUpdOvernightRate();
  const dailyPriceEl = document.getElementById('modal-upd-daily-price');
  const overPriceEl = document.getElementById('modal-upd-overnight-price');
  if (dailyPriceEl) dailyPriceEl.textContent = fmtRp(dailyRate);
  if (overPriceEl) overPriceEl.textContent = fmtRp(overnightRate);

  const curInputId = target === 'camera'
    ? 'camera-amount-input'
    : (target === 'manual' ? 'manual-amount'
      : (target === 'split' ? 'split-total'
        : (target === 'edit' ? 'edit-exp-amount' : 'quick-input-text')));
  const curAmt = parseAmountShorthand(document.getElementById(curInputId)?.value || '0') || 0;
  document.getElementById('btn-modal-upd-daily')?.classList.toggle('active', curAmt === dailyRate);
  document.getElementById('btn-modal-upd-overnight')?.classList.toggle('active', curAmt === overnightRate);

  m.style.display = 'flex';
  openModal('modal-quick-upd');
}

function setCameraCategory(cat) {
  const hidden = document.getElementById('camera-cat-select');
  if (hidden) hidden.value = cat;
  document.querySelectorAll('#camera-cat-grid .cat-btn').forEach(b => {
    b.classList.toggle('selected', b.dataset.cat === cat);
  });
  syncCameraUpdNotice();
}

function updateManualDateLabel(dateStr) {
  const inp = document.getElementById('manual-date-select');
  const label = document.getElementById('manual-date-label');
  const badge = document.getElementById('manual-date-badge');
  const target = dateStr || getTodayDateStr();
  if (inp) inp.value = target;

  if (label) {
    const d = parseLocalIsoDate(target);
    label.textContent = `${dayNamesShort[d.getDay()]}, ${formatDmy(target)}`;
  }

  const declaredInfo = window.getDeclaredDateInfo?.(target);
  const warningEl = document.getElementById('manual-date-warning');
  const isStDay = !declaredInfo && currentDays.some(d => d.date === target);
  if (warningEl) {
    if (declaredInfo) {
      warningEl.textContent = formatDeclaredNoticeText(declaredInfo);
      warningEl.style.display = 'block';
    } else if (!isStDay) {
      warningEl.textContent = '⚠️ Tanggal ini di luar periode ST (dicatat sebagai Non-ST)';
      warningEl.style.display = 'block';
    } else {
      warningEl.style.display = 'none';
    }
  }

  if (badge) {
    const todayStr = getTodayDateStr();
    if (declaredInfo) {
      badge.style.display = 'inline-block';
      badge.style.background = '#fcf0dc';
      badge.style.color = '#96580a';
      badge.textContent = '🔒 Non-ST';
    } else if (isStDay) {
      badge.style.display = 'inline-block';
      badge.style.background = '#dbeafe';
      badge.style.color = '#1d4ed8';
      badge.textContent = 'ST Aktif';
    } else if (target < todayStr) {
      badge.style.display = 'inline-block';
      badge.style.background = '#fef3c7';
      badge.style.color = '#b45309';
      badge.textContent = 'Tanggal Lewat';
    } else {
      badge.style.display = 'inline-block';
      badge.style.background = '#f1f5f9';
      badge.style.color = '#475569';
      badge.textContent = 'Luar ST';
    }
  }
}

function syncManualWoForDate(dateStr) {
  const day = currentDays.find(d => d.date === dateStr);
  if (day && day.wo_number) {
    applySelectedWoToManual(day.wo_number, `WO #${day.wo_number}`);
  }
}

function setManualReceiptFile(file, sourceLabel) {
  if (!file) return;
  manualSelectedFile = file;

  const box = document.getElementById('manual-file-preview-box');
  const img = document.getElementById('manual-img-preview');
  const pdfIcon = document.getElementById('manual-pdf-icon');
  const srcLbl = document.getElementById('manual-file-source-label');
  const nameLbl = document.getElementById('manual-file-name');

  if (box) box.style.display = 'flex';
  if (srcLbl) srcLbl.textContent = `Sumber: ${sourceLabel}`;
  if (nameLbl) nameLbl.textContent = file.name || 'file-nota';

  if (file.type && file.type.startsWith('image/')) {
    if (pdfIcon) pdfIcon.style.display = 'none';
    const reader = new FileReader();
    reader.onload = (e) => {
      if (img) {
        img.src = e.target.result;
        img.style.display = 'block';
      }
    };
    reader.readAsDataURL(file);
  } else {
    if (img) {
      img.style.display = 'none';
      img.src = '';
    }
    if (pdfIcon) pdfIcon.style.display = 'inline';
  }
}

function clearManualReceiptFile() {
  manualSelectedFile = null;
  const camInp = document.getElementById('manual-file-camera');
  const galInp = document.getElementById('manual-file-gallery');
  const box = document.getElementById('manual-file-preview-box');
  const img = document.getElementById('manual-img-preview');
  if (camInp) camInp.value = '';
  if (galInp) galInp.value = '';
  if (img) { img.src = ''; img.style.display = 'none'; }
  if (box) box.style.display = 'none';
}

window.openQuickAddExpense = function(targetDate, dayId) {
  const selectedBtn = document.querySelector('#manual-cat-grid .cat-btn.selected');
  if (selectedBtn) selectedManualCategory = selectedBtn.dataset.cat;

  const day = currentDays.find(d => d.id === dayId) || currentDays.find(d => d.date === targetDate);
  updateManualDateLabel(targetDate || getTodayDateStr());
  document.getElementById('manual-amount').value = '';
  document.getElementById('manual-notes').value = '';
  const woNum = day ? (day.wo_number || '') : '';
  applySelectedWoToManual(woNum, woNum ? `WO #${woNum}` : '');
  clearManualReceiptFile();
  openModal('modal-manual');
};

function toggleDayAccordion(dayId) {
  if (expandedDayIds.has(dayId)) {
    expandedDayIds.delete(dayId);
  } else {
    expandedDayIds.add(dayId);
  }
  renderStHierarchy();
}

// ==================== EDIT EXPENSE MODAL ====================
function updateEditExpWoCard(woNum, isExplicit = false) {
  const inp = document.getElementById('edit-exp-wo');
  const display = document.getElementById('edit-exp-wo-display');
  const hint = document.getElementById('edit-exp-wo-hint');
  if (!inp || !display) return;

  const finalWo = (woNum !== undefined && woNum !== null) ? woNum : (inp.value || '');
  inp.value = finalWo;

  if (finalWo) {
    const matchedWo = allMasterWos.find(w => w.wo_number === finalWo);
    display.innerHTML = `<span style="color:var(--bp-orange-dark); font-weight:850;">WO #${escapeHtml(finalWo)}</span>`;
    if (matchedWo && matchedWo.customer) {
      hint.textContent = `${matchedWo.customer} • ${matchedWo.job_description || '-'}`;
    } else {
      hint.textContent = 'Ketuk untuk mengganti WO';
    }
  } else {
    display.textContent = 'Tanpa WO (Overhead)';
    hint.textContent = 'Biaya umum / tidak dibebankan ke unit';
  }
}

function setEditExpCategory(cat) {
  const inp = document.getElementById('edit-exp-cat');
  if (inp) inp.value = cat;

  document.querySelectorAll('.edit-cat-chip').forEach(chip => {
    if (chip.dataset.cat === cat) {
      chip.style.borderColor = 'var(--bp-orange)';
      chip.style.background = 'var(--bp-orange-light)';
      chip.style.color = 'var(--bp-orange-dark)';
    } else {
      chip.style.borderColor = 'var(--line)';
      chip.style.background = '#ffffff';
      chip.style.color = '#334155';
    }
  });
  syncEditUpdNotice();
}

function formatNumberInputWithDots(rawStr) {
  const num = rawStr.replace(/\D/g, '');
  if (!num) return '';
  return Number(num).toLocaleString('id-ID');
}

function updateEditExpDateLabel(dateStr) {
  const label = document.getElementById('edit-exp-date-label');
  const inp = document.getElementById('edit-exp-date');
  if (!label || !inp) return;

  const target = dateStr || getTodayDateStr();
  inp.value = target;
  const d = parseLocalIsoDate(target);
  label.textContent = d
    ? `${dayNamesShort[d.getDay()]}, ${formatDmy(target)}`
    : target;

  syncEditUpdNotice();
}

let editExpSelectedFile = null;

function openEditExpenseModal(expOrId) {
  const exp = (expOrId && typeof expOrId === 'object')
    ? expOrId
    : (
        (Array.isArray(currentExpenses) && currentExpenses.find(e => Number(e.id) === Number(expOrId))) ||
        (Array.isArray(allExpenses) && allExpenses.find(e => Number(e.id) === Number(expOrId))) ||
        (Array.isArray(unassignedExpensesList) && unassignedExpensesList.find(e => Number(e.id) === Number(expOrId))) ||
        null
      );
  if (!exp) {
    void showAppAlert({
      title: 'Data Tidak Ditemukan',
      message: 'Data pengeluaran tidak ditemukan. Muat ulang daftar lalu coba lagi.',
      tone: 'warning'
    });
    return;
  }
  activeEditingExpenseId = exp.id;
  editExpVersion = exp.updated_at || '';
  editExpSelectedFile = null;

  // Set Tanggal
  updateEditExpDateLabel(exp.date);

  // Set Kategori Chips
  setEditExpCategory(exp.category);

  // Set Nominal dengan auto titik pemisah ribuan
  const amountStr = String(exp.amount || 0);
  document.getElementById('edit-exp-amount').value = amountStr;
  document.getElementById('edit-exp-amount-display').value = formatNumberInputWithDots(amountStr);

  document.getElementById('edit-exp-notes').value = exp.keterangan || '';
  document.getElementById('edit-exp-file-camera').value = '';
  document.getElementById('edit-exp-file-gallery').value = '';
  const editFileDocReset = document.getElementById('edit-exp-file-file');
  if (editFileDocReset) editFileDocReset.value = '';

  // Inisialisasi Pilihan ST di Modal Edit Expense (hanya ST Open + ST saat ini jika sudah selesai)
  const stSelect = document.getElementById('edit-exp-st-select');
  if (stSelect) {
    stSelect.innerHTML = '<option value="">📦 Non-ST (Simpan di Staging)</option>';
    const eligibleSts = Array.isArray(cachedStPickerList)
      ? cachedStPickerList.filter(st => !isStFinished(st) || (exp.st_id && Number(st.id) === Number(exp.st_id)))
      : [];
    if (eligibleSts.length > 0) {
      eligibleSts.forEach(st => {
        const opt = document.createElement('option');
        opt.value = st.id;
        opt.textContent = `📋 ${st.st_number} (${st.title})`;
        stSelect.appendChild(opt);
      });
    } else if (currentSt && (!isStFinished(currentSt) || (exp.st_id && Number(currentSt.id) === Number(exp.st_id)))) {
      const opt = document.createElement('option');
      opt.value = currentSt.id;
      opt.textContent = `📋 ${currentSt.st_number} (${currentSt.title})`;
      stSelect.appendChild(opt);
    }
    stSelect.value = exp.st_id ? String(exp.st_id) : '';
  }
  syncEditExpDeclaredLock(exp.date);
  syncEditUpdNotice();

  // Inisialisasi WO
  const initialWo = exp.wo_number || '';
  updateEditExpWoCard(initialWo, true);

  // Nota Preview Box
  const notaText = document.getElementById('edit-exp-current-nota');
  const notaImg = document.getElementById('edit-exp-img-preview');
  revokeProtectedBlobUrl(notaImg);
  if (exp.receipt_path) {
    const authedNotaUrl = authUploadUrl(exp.receipt_path);
    const isPdf = /\.pdf($|\?)/i.test(exp.receipt_path);
    notaText.innerHTML = `Nota tersimpan: <a href="${authedNotaUrl}" target="_blank" rel="noopener noreferrer" style="color:var(--bp-orange); font-weight:800; text-decoration:underline;">${isPdf ? 'Lihat PDF 📄' : 'Lihat Nota 📷'}</a>`;
    if (isPdf) {
      notaImg.dataset.protectedReqId = String((Number(notaImg.dataset.protectedReqId || 0) || 0) + 1);
      notaImg.style.display = 'none';
      notaImg.src = '';
    } else {
      notaImg.style.display = 'block';
      void loadProtectedImage(notaImg, exp.receipt_path);
    }
  } else {
    notaText.innerHTML = '<span style="color:var(--muted); font-weight:600;">Belum ada foto nota</span>';
    notaImg.dataset.protectedReqId = String((Number(notaImg.dataset.protectedReqId || 0) || 0) + 1);
    notaImg.style.display = 'none';
    notaImg.src = '';
  }

  openModal('modal-edit-expense');
}

function syncEditWoUpdOptions(currentVal) {
  const daily = getUpdDailyRate();
  const overnight = getUpdOvernightRate();
  const sel = document.getElementById('input-wo-upd');
  const btnOvernight = document.getElementById('btn-upd-overnight');
  const btnDaily = document.getElementById('btn-upd-daily');
  if (btnOvernight) {
    const sub = btnOvernight.querySelector('div');
    if (sub) sub.textContent = `${fmtRp(overnight)} / hari`;
  }
  if (btnDaily) {
    const sub = btnDaily.querySelector('div');
    if (sub) sub.textContent = `${fmtRp(daily)} / hari`;
  }
  if (sel) {
    const options = [
      { val: overnight, label: `${fmtRp(overnight)} (UPD Menginap / Luar Kota)` },
      { val: daily, label: `${fmtRp(daily)} (UPD Tidak Menginap / Lokal)` },
      { val: 0, label: 'Rp 0 (Tanpa UPD)' }
    ];
    const numCur = Number(currentVal);
    if (Number.isFinite(numCur) && numCur > 0 && numCur !== overnight && numCur !== daily) {
      options.unshift({ val: numCur, label: `${fmtRp(numCur)} (Nilai Tersimpan)` });
    }
    sel.innerHTML = options.map(o => `<option value="${o.val}">${o.label}</option>`).join('');
  }
}

// Make openEditDayWoModal accessible globally
window.openEditDayWoModal = function(dayId) {
  const day = currentDays.find(d => d.id === dayId);
  if (!day) return;
  activeEditingDayId = dayId;

  const d = parseLocalIsoDate(day.date);
  document.getElementById('modal-edit-wo-date-label').textContent = d
    ? `Tanggal: ${dayNames[d.getDay()]}, ${formatDmy(day.date)}`
    : `Tanggal: ${formatDmy(day.date)}`;

  document.getElementById('input-wo-number').value = day.wo_number || '';
  document.getElementById('input-wo-customer').value = day.customer || '';
  document.getElementById('input-wo-desc').value = day.job_description || '';
  
  const updVal = day.upd_amount !== undefined ? day.upd_amount : getUpdOvernightRate();
  syncEditWoUpdOptions(updVal);
  document.getElementById('input-wo-upd').value = String(updVal);
  updateUpdSegButtons(updVal);

  updateEditWoTriggerCard(day.wo_number);

  openModal('modal-edit-wo');
};

function updateUpdSegButtons(val) {
  const btnOvernight = document.getElementById('btn-upd-overnight');
  const btnDaily = document.getElementById('btn-upd-daily');
  const numericVal = parseInt(val, 10);
  const overnightRate = getUpdOvernightRate();
  const dailyRate = getUpdDailyRate();

  if (btnOvernight && btnDaily) {
    if (numericVal === overnightRate) {
      btnOvernight.style.borderColor = '#2563eb';
      btnOvernight.style.background = '#eff6ff';
      btnDaily.style.borderColor = '#cbd5e1';
      btnDaily.style.background = '#fff';
    } else if (numericVal === dailyRate) {
      btnDaily.style.borderColor = '#2563eb';
      btnDaily.style.background = '#eff6ff';
      btnOvernight.style.borderColor = '#cbd5e1';
      btnOvernight.style.background = '#fff';
    } else {
      btnOvernight.style.borderColor = '#cbd5e1';
      btnOvernight.style.background = '#fff';
      btnDaily.style.borderColor = '#cbd5e1';
      btnDaily.style.background = '#fff';
    }
  }
}

function updateEditWoTriggerCard(woNumber) {
  const numEl = document.getElementById('display-selected-wo-num');
  const subEl = document.getElementById('display-selected-wo-subtitle');
  if (!numEl || !subEl) return;

  if (woNumber) {
    const found = allMasterWos.find(w => w.wo_number === woNumber);
    numEl.textContent = `WO #${woNumber}`;
    if (found) {
      const unitText = [found.unit_model, found.serial_number].filter(Boolean).join(' - ');
      subEl.textContent = `${found.job_description || 'Servis Lapangan'}${unitText ? ' - ' + unitText : ''}`;
    } else {
      subEl.textContent = document.getElementById('input-wo-desc').value || 'Ketuk untuk mengganti WO';
    }
  } else {
    numEl.textContent = '(Belum Ada WO)';
    subEl.textContent = 'Ketuk untuk memilih dari master WO';
  }
}

let activeWoPickerTarget = 'edit-day'; // 'edit-day', 'manual', 'edit-expense', 'split-day-*', 'header-search'
let woPickerReturnModalId = null;
let woPickerOriginPage = 'home';

async function openWoPickerFor(target, returnModalId = null) {
  activeWoPickerTarget = target;
  woPickerReturnModalId = returnModalId;
  if (typeof window.getCurrentInlinePage === 'function') {
    const curPage = window.getCurrentInlinePage();
    if (curPage && curPage !== 'wo') woPickerOriginPage = curPage;
  }
  if (returnModalId) {
    closeModal(returnModalId);
  }
  const searchInp = document.getElementById('full-wo-search');
  if (searchInp) searchInp.value = '';
  if (!Array.isArray(allMasterWos) || allMasterWos.length === 0) {
    try {
      const res = await fetch('/api/wo?include_closed=true');
      if (res.ok) {
        const data = await res.json();
        allMasterWos = Array.isArray(data) ? data : [];
      } else {
        allMasterWos = [];
      }
    } catch (e) {
      allMasterWos = [];
    }
  }
  renderFullWoPickerList('');
  showInlinePage('wo');
  window.history.pushState({ woPickerOpen: true }, '');
}

function closeWoPickerAndReturn() {
  if (activeWoPickerTarget === 'pengajuan') {
    showInlinePage('pengajuan', { preserveScroll: true });
    return;
  }
  if (activeWoPickerTarget && activeWoPickerTarget.startsWith('lembur-row-')) {
    showInlinePage('lembur', { preserveScroll: true });
    return;
  }
  if (activeWoPickerTarget && (activeWoPickerTarget === 'split-all' || activeWoPickerTarget.startsWith('split-day-'))) {
    showInlinePage(woPickerOriginPage || 'home', { preserveScroll: true });
    if (woPickerReturnModalId) {
      const modalToRestore = woPickerReturnModalId;
      woPickerReturnModalId = null;
      openModal(modalToRestore);
    }
    if (typeof window.setCatatMode === 'function') {
      window.setCatatMode('bulk', { animate: false });
    }
    return;
  }
  showInlinePage(woPickerOriginPage || 'home', { preserveScroll: true });
  if (woPickerReturnModalId) {
    const modalToRestore = woPickerReturnModalId;
    woPickerReturnModalId = null;
    openModal(modalToRestore);
  }
}

function renderFullWoPickerList(filterKeyword = '') {
  const container = document.getElementById('full-wo-items-container');
  const countEl = document.getElementById('full-wo-count');
  if (!container) return;
  container.innerHTML = '';

  const woInputIdByTarget = {
    manual: 'manual-wo',
    pengajuan: 'pengajuan-wo-number',
    camera: 'camera-wo-input',
    'edit-expense': 'edit-exp-wo',
    voice: 'voice-edit-wo'
  };
  let currentSelectedNum = '';
  if (activeWoPickerTarget.startsWith('lembur-row-')) {
    currentSelectedNum = getLemburRowWoNumber(Number(activeWoPickerTarget.replace('lembur-row-', '')));
  } else if (activeWoPickerTarget.startsWith('split-day-')) {
    const dayId = activeWoPickerTarget.replace('split-day-', '');
    currentSelectedNum = document.querySelector(`input[data-split-wo-for="${dayId}"]`)?.value?.trim() || '';
  } else if (activeWoPickerTarget.startsWith('multi-')) {
    // WO picker dari mode banyak-nota: "multi-all" atau "multi-<idx>".
    const pref = document.querySelector('input[data-multi-wo-value]')?.value || '';
    currentSelectedNum = pref;
  } else {
    const targetId = woInputIdByTarget[activeWoPickerTarget] || 'input-wo-number';
    currentSelectedNum = document.getElementById(targetId)?.value?.trim() || '';
  }

  // Opsi 1: Kosongkan / Tanpa WO
  const emptyCard = document.createElement('div');
  emptyCard.style.cssText = `
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 14px;
    border-radius: 16px;
    border: 1.5px solid ${!currentSelectedNum ? 'var(--bp-orange)' : 'var(--line)'};
    background: ${!currentSelectedNum ? 'var(--bp-orange-light)' : '#ffffff'};
    cursor: pointer;
    box-shadow: 0 2px 6px rgba(0,0,0,0.02);
  `;
  emptyCard.innerHTML = `
    <div style="display:flex; align-items:center; gap:10px;">
      <div style="width:36px; height:36px; border-radius:10px; background:#f1f5f9; display:flex; align-items:center; justify-content:center; font-size:16px;">
        ⚪
      </div>
      <div>
        <div style="font-size:13.5px; font-weight:850; color:var(--ink);">Tanpa WO (Overhead / Perjalanan)</div>
        <div style="font-size:11px; color:var(--muted); margin-top:1px;">Biaya tidak dibebankan ke unit customer</div>
      </div>
    </div>
    ${!currentSelectedNum ? '<span style="font-weight:900; color:var(--bp-orange); font-size:16px;">✓</span>' : ''}
  `;
  emptyCard.onclick = () => {
    if (activeWoPickerTarget === 'manual') {
      applySelectedWoToManual('', '');
    } else if (activeWoPickerTarget === 'pengajuan') {
      applySelectedWoToPengajuan(null);
    } else if (activeWoPickerTarget.startsWith('lembur-row-')) {
      applySelectedWoToLemburRow(Number(activeWoPickerTarget.replace('lembur-row-', '')), null);
    } else if (activeWoPickerTarget === 'camera') {
      applySelectedWoToCamera('', '', true);
    } else if (activeWoPickerTarget === 'edit-expense') {
      updateEditExpWoCard('', true);
    } else if (activeWoPickerTarget === 'voice') {
      applySelectedWoToVoice('');
    } else if (activeWoPickerTarget === 'split-all') {
      applySelectedWoToAllSplitDays('');
    } else if (activeWoPickerTarget.startsWith('split-day-')) {
      const dayId = activeWoPickerTarget.replace('split-day-', '');
      applySelectedWoToSplitDay(dayId, '');
    } else if (activeWoPickerTarget.startsWith('multi-')) {
      applySelectedWoToMultiItem(activeWoPickerTarget, '');
    } else if (activeWoPickerTarget === 'edit-day') {
      applySelectedWoToDay('', '', '');
    }
    closeWoPickerAndReturn();
  };
  container.appendChild(emptyCard);

  // Filter list
  const q = (filterKeyword || '').toLowerCase().trim();
  const woList = Array.isArray(allMasterWos) ? allMasterWos : [];
  const filtered = woList.filter(item => matchesWoSearch(item, q)).sort((a, b) => {
    const searchDiff = compareWoSearchPriority(a, b, q);
    if (searchDiff !== 0) return searchDiff;
    return compareWoByTaskCreated(a, b);
  });

  if (countEl) countEl.textContent = `${filtered.length} WO`;

  filtered.forEach(wo => {
    const isSelected = currentSelectedNum && currentSelectedNum === wo.wo_number;
    const isActive = wo.status === 'ACTIVE';

    const jobText = wo.job_description || 'Servis Lapangan';
    const unitText = [wo.unit_model, wo.serial_number].filter(Boolean).join(' - ');
    // Format lengkap: 4200066042 - TS Electrical - FB25-12 103219
    const fullWoTitle = `${wo.wo_number} - ${jobText}${unitText ? ' - ' + unitText : ''}`;

    const card = document.createElement('div');
    card.style.cssText = `
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 14px;
      border-radius: 16px;
      border: 1.5px solid ${isSelected ? 'var(--bp-orange)' : 'var(--line)'};
      background: ${isSelected ? 'var(--bp-orange-light)' : '#ffffff'};
      cursor: pointer;
      box-shadow: ${isSelected ? '0 4px 14px var(--accent-glow-sm)' : '0 2px 6px rgba(0, 0, 0, 0.02)'};
      transition: all 0.15s ease;
    `;

    card.innerHTML = `
      <div style="display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1;">
        <div style="width: 38px; height: 38px; border-radius: 10px; background: ${isSelected ? 'var(--bp-orange)' : (isActive ? 'var(--bp-orange-light)' : '#f1f5f9')}; color: ${isSelected ? '#fff' : (isActive ? 'var(--bp-orange-dark)' : '#64748b')}; display: flex; align-items: center; justify-content: center; font-size: 16px; flex-shrink: 0;">
          🛠️
        </div>
        <div style="min-width: 0; flex: 1;">
          <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 2px;">
            <span style="font-size: 13.5px; font-weight: 850; color: ${isSelected ? 'var(--bp-orange-dark)' : 'var(--ink)'};">
              ${escapeHtml(wo.wo_number)}
            </span>
            <span style="font-size: 9.5px; padding: 1px 6px; border-radius: 6px; font-weight: 800; background: ${isActive ? '#dcfce7; color:#15803d;' : '#f1f5f9; color:#64748b;'}">
              ${isActive ? 'ACTIVE' : 'CLOSED'}
            </span>
            ${isSelected ? '<span style="font-size:9.5px; background:var(--bp-orange); color:#fff; padding:1px 6px; border-radius:6px; font-weight:800;">DIPILIH</span>' : ''}
          </div>
          <div style="font-size: 12px; font-weight: 750; color: #1e293b; line-height: 1.35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
            ${escapeHtml(jobText)} ${unitText ? `<span style="color:var(--bp-orange); font-weight:800;">- ${escapeHtml(unitText)}</span>` : ''}
          </div>
          <div style="font-size: 10.5px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 1px;">
            🏢 ${escapeHtml(wo.customer || '-')}
          </div>
        </div>
      </div>
      <div style="margin-left: 8px; flex-shrink: 0;">
        ${isSelected ? '<span style="font-weight:900; color:var(--bp-orange); font-size:16px;">✓</span>' : '<span style="color:#cbd5e1; font-size:14px;">›</span>'}
      </div>
    `;

    card.onclick = () => {
      if (activeWoPickerTarget === 'manual') {
        applySelectedWoToManual(wo.wo_number, `${wo.wo_number} - ${jobText}${unitText ? ' - ' + unitText : ''}`);
      } else if (activeWoPickerTarget === 'pengajuan') {
        applySelectedWoToPengajuan(wo);
      } else if (activeWoPickerTarget.startsWith('lembur-row-')) {
        applySelectedWoToLemburRow(Number(activeWoPickerTarget.replace('lembur-row-', '')), wo);
      } else if (activeWoPickerTarget === 'camera') {
        applySelectedWoToCamera(wo.wo_number, `${wo.wo_number} - ${jobText}${unitText ? ' - ' + unitText : ''}`, true);
      } else if (activeWoPickerTarget === 'edit-expense') {
        updateEditExpWoCard(wo.wo_number, true);
      } else if (activeWoPickerTarget === 'voice') {
        voiceFieldDirty.wo = true;
        applySelectedWoToVoice(wo.wo_number, `${wo.wo_number} - ${jobText}${unitText ? ' - ' + unitText : ''}`);
      } else if (activeWoPickerTarget === 'split-all') {
        applySelectedWoToAllSplitDays(wo.wo_number);
      } else if (activeWoPickerTarget.startsWith('split-day-')) {
        const dayId = activeWoPickerTarget.replace('split-day-', '');
        applySelectedWoToSplitDay(dayId, wo.wo_number);
      } else if (activeWoPickerTarget.startsWith('multi-')) {
        applySelectedWoToMultiItem(activeWoPickerTarget, wo.wo_number);
      } else if (activeWoPickerTarget === 'edit-day') {
        applySelectedWoToDay(wo.wo_number, normalizeCustomerFullName(wo.customer || ''), `${jobText}${unitText ? ' - ' + unitText : ''}`);
      }
      closeWoPickerAndReturn();
    };

    container.appendChild(card);
  });
}

function applySelectedWoToVoice(woNum, fullDetail = '') {
  const inp = document.getElementById('voice-edit-wo');
  const btn = document.getElementById('voice-wo-picker-btn');
  const lbl = document.getElementById('voice-wo-picker-label');
  const cleanWo = String(woNum || '').trim();
  if (inp) inp.value = cleanWo;
  if (parsedVoiceExpense) parsedVoiceExpense.wo_number = cleanWo;
  if (lbl) lbl.textContent = cleanWo ? (fullDetail || cleanWo) : 'Pilih WO...';
  if (btn) btn.classList.toggle('has-wo', Boolean(cleanWo));
}

function applySelectedWoToManual(woNum, fullDetail) {
  const inp = document.getElementById('manual-wo');
  const label = document.getElementById('manual-wo-label');
  if (inp) inp.value = woNum;
  if (label) {
    if (woNum) {
      label.innerHTML = `<strong style="color:var(--ink);">${escapeHtml(woNum)}</strong> <span style="font-size:11px; color:var(--muted); font-weight:600;">• ${escapeHtml(fullDetail.split(' - ')[1] || '')}</span>`;
    } else {
      label.textContent = 'Tanpa WO (Overhead)';
    }
  }
}

function applySelectedWoToDay(woNum, customer, jobDesc) {
  document.getElementById('input-wo-number').value = woNum;
  document.getElementById('input-wo-customer').value = customer;
  document.getElementById('input-wo-desc').value = jobDesc;
  updateEditWoTriggerCard(woNum);
}

// ==================== 1. VOICE RECOGNITION ====================
let voiceSilenceTimer = null;
let voiceGraceTimer = null;
let voiceLastTranscript = '';
let voiceLastAlternatives = [];
let voiceHasFinalResult = false;
let voiceStoppingIntentionally = false;
const VOICE_HOLD_MS = 600;
const VOICE_SILENCE_TIMEOUT_MS = 5000;
const VOICE_INCOMPLETE_GRACE_MS = 1800;

function clearVoiceSilenceTimer() {
  if (voiceSilenceTimer) {
    clearTimeout(voiceSilenceTimer);
    voiceSilenceTimer = null;
  }
}

function clearVoiceGraceTimer() {
  if (voiceGraceTimer) {
    clearTimeout(voiceGraceTimer);
    voiceGraceTimer = null;
  }
}

function setVoiceUiActive(active) {
  const fabBtn = document.getElementById('nav-tab-quick-capture');
  if (fabBtn) fabBtn.classList.toggle('is-voice-active', Boolean(active));
  const micAnim = document.getElementById('mic-pulse-anim');
  if (micAnim) micAnim.style.animation = active ? 'pulseMic 1.5s infinite' : 'none';
  const titleEl = document.getElementById('voice-status-title');
  if (titleEl && active) titleEl.textContent = 'Mendengarkan...';
}

function resetVoiceSilenceTimer() {
  clearVoiceSilenceTimer();
  voiceSilenceTimer = setTimeout(() => {
    if (isListeningVoice) {
      stopVoiceListening('silence');
    }
  }, VOICE_SILENCE_TIMEOUT_MS);
}

function stopVoiceListening(reason = 'manual') {
  clearVoiceSilenceTimer();
  clearVoiceGraceTimer();
  const wasListening = isListeningVoice;
  isListeningVoice = false;
  setVoiceUiActive(false);

  if (speechRecognizer && wasListening) {
    voiceStoppingIntentionally = true;
    try {
      speechRecognizer.stop();
    } catch (_) {
      voiceStoppingIntentionally = false;
    }
  }

  if ((reason === 'silence' || reason === 'grace' || reason === 'toggle') && !voiceHasFinalResult) {
    const trimmed = voiceLastTranscript.trim();
    if (trimmed) {
      voiceHasFinalResult = true;
      parseVoiceInput(trimmed, voiceLastAlternatives);
    } else {
      closeModal('modal-voice');
    }
  } else if (reason === 'manual' && !voiceHasFinalResult) {
    closeModal('modal-voice');
  }
}

function initSpeechRecognition() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    speechRecognizer = null;
    return;
  }

  speechRecognizer = new SpeechRecognition();
  speechRecognizer.lang = 'id-ID';
  speechRecognizer.continuous = true;
  speechRecognizer.interimResults = true;
  speechRecognizer.maxAlternatives = 3;

  speechRecognizer.onspeechstart = () => {
    if (isListeningVoice) {
      resetVoiceSilenceTimer();
      clearVoiceGraceTimer();
    }
  };

  speechRecognizer.onsoundstart = () => {
    if (isListeningVoice) resetVoiceSilenceTimer();
  };

  speechRecognizer.onresult = (event) => {
    if (!isListeningVoice) return;
    resetVoiceSilenceTimer();
    clearVoiceGraceTimer();

    let finalPart = '';
    let interimPart = '';
    const altFinals = ['', ''];
    const altInterims = ['', ''];

    for (let i = 0; i < event.results.length; i++) {
      const res = event.results[i];
      const t0 = res[0]?.transcript || '';
      const t1 = res[1]?.transcript || t0;
      const t2 = res[2]?.transcript || t0;
      if (res.isFinal) {
        finalPart += t0 + ' ';
        altFinals[0] += t1 + ' ';
        altFinals[1] += t2 + ' ';
      } else {
        interimPart += t0 + ' ';
        altInterims[0] += t1 + ' ';
        altInterims[1] += t2 + ' ';
      }
    }

    const combined = (finalPart + interimPart).trim();
    const combinedAlts = [
      combined,
      (altFinals[0] + altInterims[0]).trim(),
      (altFinals[1] + altInterims[1]).trim()
    ].filter(Boolean);

    if (combined) {
      voiceLastTranscript = combined;
      voiceLastAlternatives = [...new Set(combinedAlts)];
      const transcriptEl = document.getElementById('voice-transcript');
      if (transcriptEl) {
        transcriptEl.innerHTML = `Terdengar: <strong>"${escapeHtml(combined)}"</strong>`;
      }
    }

    const finalClean = finalPart.trim();
    if (finalClean && !interimPart.trim()) {
      const parser = window.STVoiceParser;
      const picked = parser
        ? parser.pickBestVoiceTranscript(finalClean, voiceLastAlternatives, {
            todayStr: getTodayDateStr(),
            dailyRate: typeof getUpdDailyRate === 'function' ? getUpdDailyRate() : 79500,
            overnightRate: typeof getUpdOvernightRate === 'function' ? getUpdOvernightRate() : 132500
          })
        : null;
      const hasCompleteData = picked
        ? (picked.candidate.expense.amount > 0 || picked.candidate.parsed.isUpdShortcut)
        : true;

      if (hasCompleteData) {
        voiceHasFinalResult = true;
        stopVoiceListening('final');
        parseVoiceInput(picked ? picked.text : finalClean, picked ? picked.alternatives : voiceLastAlternatives);
      } else {
        // Beri jeda singkat jika pembicara baru menyebut kategori lalu menjeda sebelum nominal
        voiceGraceTimer = setTimeout(() => {
          if (isListeningVoice && !voiceHasFinalResult) {
            stopVoiceListening('grace');
          }
        }, VOICE_INCOMPLETE_GRACE_MS);
      }
    }
  };

  speechRecognizer.onerror = (event) => {
    clearVoiceSilenceTimer();
    clearVoiceGraceTimer();
    isListeningVoice = false;
    setVoiceUiActive(false);
    if (voiceStoppingIntentionally && event.error === 'aborted') {
      voiceStoppingIntentionally = false;
      return;
    }
    if (event.error === 'no-speech') {
      closeModal('modal-voice');
      return;
    }
    const titleEl = document.getElementById('voice-status-title');
    const transcriptEl = document.getElementById('voice-transcript');
    const retryBtn = document.getElementById('btn-retry-voice');
    if (titleEl) titleEl.textContent = 'Gagal Mendengar';
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
      if (transcriptEl) {
        transcriptEl.textContent = event.error === 'service-not-allowed'
          ? 'Layanan pengenal suara browser tidak tersedia. Coba Chrome dengan koneksi internet, lalu pastikan layanan Google dan izin mikrofon aktif.'
          : 'Izin mikrofon ditolak. Izinkan mikrofon untuk situs ini di pengaturan browser Android, lalu ketuk “Coba lagi”.';
      }
      if (retryBtn) {
        retryBtn.textContent = 'Izinkan & Coba';
        retryBtn.style.display = 'inline-flex';
      }
    } else {
      if (transcriptEl) transcriptEl.textContent = 'Gagal mendengar suara: ' + event.error;
      if (retryBtn) {
        retryBtn.textContent = 'Ulangi';
        retryBtn.style.display = 'inline-flex';
      }
    }
  };

  speechRecognizer.onend = () => {
    clearVoiceSilenceTimer();
    clearVoiceGraceTimer();
    isListeningVoice = false;
    voiceStoppingIntentionally = false;
    setVoiceUiActive(false);

    const parseVisible = document.getElementById('voice-parse-result')?.style.display !== 'none';
    const retryVisible = document.getElementById('btn-retry-voice')?.style.display !== 'none';
    if (!voiceHasFinalResult && voiceLastTranscript.trim() && !parseVisible && !retryVisible) {
      voiceHasFinalResult = true;
      parseVoiceInput(voiceLastTranscript.trim(), voiceLastAlternatives);
    } else if (!voiceHasFinalResult && !voiceLastTranscript.trim() && !parseVisible && !retryVisible) {
      closeModal('modal-voice');
    }
  };
}

// Wrapper helper agar kompatibel dengan modul STVoiceParser
function parseTextToExpense(text, options = {}) {
  const parser = window.STVoiceParser;
  if (parser && typeof parser.parseTextToExpense === 'function') {
    return parser.parseTextToExpense(text, {
      dailyRate: typeof getUpdDailyRate === 'function' ? getUpdDailyRate() : 79500,
      overnightRate: typeof getUpdOvernightRate === 'function' ? getUpdOvernightRate() : 132500,
      ...options
    });
  }
  return { category: options.fallbackCategory || 'Fuel', amount: 0, keterangan: String(text || '').trim(), isUpdShortcut: false, matchedCategory: false };
}

function isVoiceLocalParseClear(text, parsed) {
  const parser = window.STVoiceParser;
  if (parser && typeof parser.isVoiceLocalParseClear === 'function') {
    return parser.isVoiceLocalParseClear(text, parsed);
  }
  return Boolean(parsed && parsed.amount > 0 && parsed.matchedCategory);
}

let parsedVoiceExpense = null;
// Kolom suara yang sudah diedit manual oleh pengguna. Hasil pemeriksaan
// otomatis tidak boleh menimpa kolom ini: koreksi otomatis hanya mengisi
// kolom yang belum disentuh pengguna.
let voiceFieldDirty = { category: false, amount: false, notes: false, date: false, wo: false };
let voiceAiSeq = 0;
const VOICE_AUTO_AI_KEY = 'st_voice_auto_ai';

function isVoiceAutoAiEnabled() {
  try { return localStorage.getItem(VOICE_AUTO_AI_KEY) === '1'; } catch { return false; }
}

function setVoiceAutoAiEnabled(on) {
  try {
    if (on) localStorage.setItem(VOICE_AUTO_AI_KEY, '1');
    else localStorage.removeItem(VOICE_AUTO_AI_KEY);
  } catch { /* penyimpanan lokal tidak tersedia */ }
}

function resetVoiceFieldDirty() {
  voiceFieldDirty = { category: false, amount: false, notes: false, date: false, wo: false };
}

function setVoiceSourceBadge(sourceMode) {
  const badgeEl = document.getElementById('voice-source-badge');
  if (!badgeEl) return;
  badgeEl.style.display = 'inline-block';
  badgeEl.classList.remove('is-ai', 'is-local');
  if (sourceMode === 'ai') {
    badgeEl.textContent = '✨ Dirapikan';
    badgeEl.classList.add('is-ai');
  } else if (sourceMode === 'ai-loading') {
    badgeEl.textContent = '✨ Memeriksa...';
    badgeEl.classList.add('is-ai');
  } else {
    badgeEl.textContent = '⚡ Lokal';
    badgeEl.classList.add('is-local');
  }
}

function setVoiceNote(text) {
  const noteEl = document.getElementById('voice-ai-note');
  if (!noteEl) return;
  if (text) {
    noteEl.textContent = text;
    noteEl.style.display = 'block';
  } else {
    noteEl.style.display = 'none';
  }
}

// expense: hasil parse; sourceMode 'local' | 'ai' | 'ai-loading';
// opts.respectDirty = true -> kolom yang sudah diedit manual tidak ditimpa.
function renderVoiceParseResult(expense, sourceMode = 'local', aiNote = '', opts = {}) {
  parsedVoiceExpense = { ...(parsedVoiceExpense || {}), ...expense };

  const resBox = document.getElementById('voice-parse-result');
  const titleEl = document.getElementById('voice-status-title');
  const confirmBtn = document.getElementById('btn-confirm-voice');
  const retryBtn = document.getElementById('btn-retry-voice');

  if (titleEl) titleEl.textContent = 'Konfirmasi Data Suara';
  setVoiceSourceBadge(sourceMode);

  const respect = Boolean(opts.respectDirty);
  const catEl = document.getElementById('voice-edit-category');
  const amtEl = document.getElementById('voice-edit-amount');
  const dateEl = document.getElementById('voice-edit-date');
  const notesEl = document.getElementById('voice-edit-notes');

  if (catEl && !(respect && voiceFieldDirty.category)) catEl.value = expense.category || 'Fuel';
  if (amtEl && !(respect && voiceFieldDirty.amount)) amtEl.value = expense.amount > 0 ? String(expense.amount) : '';
  if (dateEl && !(respect && voiceFieldDirty.date)) dateEl.value = expense.date || getTodayDateStr();
  if (!(respect && voiceFieldDirty.wo)) applySelectedWoToVoice(expense.wo_number || '');
  if (notesEl && !(respect && voiceFieldDirty.notes)) notesEl.value = expense.keterangan || '';

  setVoiceNote(aiNote);

  if (resBox) resBox.style.display = 'block';
  if (confirmBtn) confirmBtn.style.display = 'inline-flex';
  if (retryBtn) retryBtn.style.display = 'inline-flex';
}

async function parseVoiceInput(text, alternatives = []) {
  const seq = ++voiceAiSeq;
  const todayStr = getTodayDateStr();
  const parser = window.STVoiceParser;
  const picked = parser
    ? parser.pickBestVoiceTranscript(text, alternatives, {
        todayStr,
        dailyRate: typeof getUpdDailyRate === 'function' ? getUpdDailyRate() : 79500,
        overnightRate: typeof getUpdOvernightRate === 'function' ? getUpdOvernightRate() : 132500
      })
    : {
        text,
        alternatives: [text],
        candidate: {
          expense: {
            category: 'Fuel',
            amount: 0,
            keterangan: String(text || '').trim() || 'Fuel',
            wo_number: '',
            date: todayStr
          },
          parsed: { category: 'Fuel', amount: 0, matchedCategory: false, isUpdShortcut: false },
          textForExpense: text
        }
      };

  const localExpense = picked.candidate.expense;
  const parsed = picked.candidate.parsed;
  const transcriptEl = document.getElementById('voice-transcript');
  if (transcriptEl && picked.text && picked.text !== text) {
    transcriptEl.innerHTML = `Terdengar: <strong>"${escapeHtml(picked.text)}"</strong>`;
  }

  resetVoiceFieldDirty();
  // Hasil lokal tampil seketika (bisa langsung dikoreksi manual); bila lolos
  // pemeriksaan otomatis, kolom yang belum diedit akan diperbarui otomatis.
  renderVoiceParseResult(localExpense, 'local');

  if (!window.getStSession()?.aiEnabled || !navigator.onLine) return;

  const localClear = isVoiceLocalParseClear(picked.candidate.textForExpense || picked.text, parsed);
  let autoCheck = isVoiceAutoAiEnabled();
  if (!autoCheck) {
    const wantCheck = await showAppConfirm({
      title: 'Periksa ulang transkrip?',
      message: 'Transkrip suara dikirim ke layanan pemeriksaan perusahaan supaya salah dengar/typo dibetulkan otomatis. Pilihan ini diingat di perangkat ini; kolom yang Anda edit manual tidak akan ditimpa.',
      tone: 'info',
      confirmText: 'Periksa Otomatis',
      cancelText: 'Pakai Lokal'
    });
    if (!wantCheck) return;
    if (seq !== voiceAiSeq) return;
    setVoiceAutoAiEnabled(true);
    autoCheck = true;
  }
  if (!autoCheck) return;

  setVoiceSourceBadge('ai-loading');
  setVoiceNote('Sedang memeriksa kalimat...');
  try {
    const voiceFetch = window.stOffline
      ? (u, opts) => window.stOffline.fetchWithTimeout(u, opts, 8000)
      : fetch;
    const res = await voiceFetch('/api/voice/parse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: picked.text,
        alternatives: picked.alternatives,
        defaultDate: localExpense.date,
        consent: true,
      })
    });
    if (!res.ok) throw new Error('Pemeriksaan suara HTTP ' + res.status);
    const aiData = await res.json();
    if (seq !== voiceAiSeq) return;
    if (aiData && aiData.success) {
      const revisedExpense = {
        category: aiData.category || localExpense.category,
        amount: aiData.amount > 0 ? aiData.amount : localExpense.amount,
        keterangan: aiData.keterangan || localExpense.keterangan,
        wo_number: aiData.wo_number || localExpense.wo_number,
        date: aiData.date || localExpense.date
      };
      const manuallyEdited = Object.values(voiceFieldDirty).some(Boolean);
      const note = aiData.note || (manuallyEdited ? 'Kolom yang Anda edit manual dipertahankan.' : '');
      renderVoiceParseResult(revisedExpense, 'ai', note, { respectDirty: manuallyEdited });
      return;
    }
  } catch (err) {
    console.warn('[VoiceParse] Fallback ke lokal:', err.message);
  }

  if (seq !== voiceAiSeq) return;
  setVoiceSourceBadge('local');
  setVoiceNote('Pemeriksaan otomatis tidak tersedia — silakan cek/lengkapi data sebelum simpan.');
}

// ==================== EVENT LISTENERS ====================
function setupEventListeners() {
  // Setup Quick Catat Cepat (CashFlow Style with Date & WO)
  const quickInput = document.getElementById('quick-input-text');
  const quickPreviewBox = document.getElementById('quick-preview-box');

  const updateQuickPreview = () => {
    const text = quickInput.value.trim();
    if (!text) {
      quickPreviewBox.style.display = 'none';
      return;
    }

    const parsed = parseTextToExpense(text);
    const activeCat = selectedQuickCategory || '⚠️ Pilih Kategori';
    const catColor = selectedQuickCategory ? '#15803d' : '#b45309';
    const dateVal = document.getElementById('quick-input-date')?.value || getTodayDateStr();
    const woVal = document.getElementById('quick-input-wo')?.value || '';
    const day = currentDays.find(d => d.date === dateVal);
    const finalWo = woVal || (day ? day.wo_number : '-');

    const qWarn = document.getElementById('quick-date-warning');
    if (qWarn && dateVal) {
      const outOfRange = currentSt && currentSt.start_date && currentSt.end_date &&
        (dateVal < currentSt.start_date || dateVal > currentSt.end_date);
      qWarn.style.display = outOfRange ? 'block' : 'none';
    }

    quickPreviewBox.style.display = 'block';
    quickPreviewBox.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <span style="font-weight:800; color:${catColor};">${activeCat} &bull; ${fmtRp(parsed.amount)}</span>
        <span style="font-size:10px; color:#64748b; font-weight:700;">WO: ${finalWo || '-'}</span>
      </div>
      <div style="font-size:11px; color:#334155; margin-top:2px;">"${parsed.keterangan || text}" &bull; ${formatShortDate(dateVal)}</div>
    `;
  };

  const setQuickUpdType = (amount) => {
    quickUpdAmount = amount;
    const btnOvernight = document.getElementById('btn-quick-upd-overnight');
    const btnDaily = document.getElementById('btn-quick-upd-daily');
    if (btnOvernight && btnDaily) {
      const isOvernight = amount === getUpdOvernightRate();
      btnOvernight.style.border = isOvernight ? '2px solid #2563eb' : '1px solid #cbd5e1';
      btnOvernight.style.background = isOvernight ? '#eff6ff' : '#fff';
      btnOvernight.style.color = isOvernight ? '#1d4ed8' : '#475569';
      btnDaily.style.border = !isOvernight ? '2px solid #2563eb' : '1px solid #cbd5e1';
      btnDaily.style.background = !isOvernight ? '#eff6ff' : '#fff';
      btnDaily.style.color = !isOvernight ? '#1d4ed8' : '#475569';
    }
    if (quickInput) {
      quickInput.value = Number(amount || 0).toLocaleString('id-ID');
      updateQuickPreview();
    }
  };

  document.getElementById('btn-quick-upd-overnight')?.addEventListener('click', () => setQuickUpdType(getUpdOvernightRate()));
  document.getElementById('btn-quick-upd-daily')?.addEventListener('click', () => setQuickUpdType(getUpdDailyRate()));
  const closeQuickUpdModal = () => {
    const m = document.getElementById('modal-quick-upd');
    if (m) m.style.display = 'none';
    closeModal('modal-quick-upd');
  };
  const applyModalUpdChoice = (amount) => {
    const formatted = Number(amount || 0).toLocaleString('id-ID');
    if (quickUpdPopupTarget === 'camera') {
      const inp = document.getElementById('camera-amount-input');
      if (inp) {
        inp.value = formatted;
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      }
      cameraUserTouched.amount = true;
      setCameraAiPill('amount', false);
    } else if (quickUpdPopupTarget === 'manual') {
      const inp = document.getElementById('manual-amount');
      if (inp) {
        inp.value = formatted;
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      }
    } else if (quickUpdPopupTarget === 'split') {
      const inp = document.getElementById('split-total');
      if (inp) {
        inp.value = formatted;
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      }
    } else if (quickUpdPopupTarget === 'edit') {
      const hiddenInp = document.getElementById('edit-exp-amount');
      const dispInp = document.getElementById('edit-exp-amount-display');
      if (hiddenInp) hiddenInp.value = String(amount);
      if (dispInp) {
        dispInp.value = formatted;
        dispInp.dispatchEvent(new Event('input', { bubbles: true }));
      }
    } else {
      setQuickUpdType(amount);
    }
    closeQuickUpdModal();
  };
  document.getElementById('btn-modal-upd-overnight')?.addEventListener('click', () => {
    applyModalUpdChoice(getUpdOvernightRate());
  });
  document.getElementById('btn-modal-upd-daily')?.addEventListener('click', () => {
    applyModalUpdChoice(getUpdDailyRate());
  });
  document.getElementById('btn-close-quick-upd')?.addEventListener('click', closeQuickUpdModal);
  document.getElementById('modal-quick-upd')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeQuickUpdModal();
  });
  const quickUpdModalEl = document.getElementById('modal-quick-upd');
  if (quickUpdModalEl) {
    let startX = 0;
    let startY = 0;
    quickUpdModalEl.addEventListener('touchstart', (e) => {
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    }, { passive: true });
    quickUpdModalEl.addEventListener('touchend', (e) => {
      const dx = Math.abs(e.changedTouches[0].clientX - startX);
      const dy = e.changedTouches[0].clientY - startY;
      if (dy > 50 || dx > 60) closeQuickUpdModal();
    }, { passive: true });
  }

  document.getElementById('btn-quick-receipt')?.addEventListener('click', () => {
    const m = document.getElementById('modal-quick-receipt-source');
    if (m) m.style.display = 'flex';
  });
  document.getElementById('btn-close-quick-receipt-source')?.addEventListener('click', () => {
    const m = document.getElementById('modal-quick-receipt-source');
    if (m) m.style.display = 'none';
  });
  document.getElementById('btn-quick-source-camera')?.addEventListener('click', () => {
    const m = document.getElementById('modal-quick-receipt-source');
    if (m) m.style.display = 'none';
    document.getElementById('quick-receipt-camera')?.click();
  });
  document.getElementById('btn-quick-source-gallery')?.addEventListener('click', () => {
    const m = document.getElementById('modal-quick-receipt-source');
    if (m) m.style.display = 'none';
    document.getElementById('quick-receipt-gallery')?.click();
  });
  const updateQuickReceiptBtnState = (file) => {
    const btn = document.getElementById('btn-quick-receipt');
    const lbl = document.getElementById('quick-receipt-label');
    if (lbl) lbl.textContent = file ? `✓ ${file.name}` : 'Foto Nota';
    if (btn) {
      btn.style.borderColor = file ? 'var(--bp-orange)' : '';
      btn.style.background = file ? 'var(--bp-orange-light)' : '';
      btn.style.color = file ? 'var(--bp-orange-dark)' : '';
    }
  };
  const handleQuickReceiptFile = (e) => {
    const file = e.target.files?.[0] || null;
    quickSelectedFile = file;
    updateQuickReceiptBtnState(file);
  };
  document.getElementById('quick-receipt-camera')?.addEventListener('change', handleQuickReceiptFile);
  document.getElementById('quick-receipt-gallery')?.addEventListener('change', handleQuickReceiptFile);

  document.querySelectorAll('#quick-cat-grid .cat-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#quick-cat-grid .cat-btn').forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
      selectedQuickCategory = btn.dataset.cat;
      if (quickInput) quickInput.value = '';
      if (selectedQuickCategory === 'Upah Perjalanan Dinas') {
        openQuickUpdPopup('quick');
      }
      updateQuickPreview();
    });
  });

  document.getElementById('btn-quick-unit-rb')?.addEventListener('click', () => {
    if (!quickInput) return;
    const raw = quickInput.value.trim();
    if (!raw) { quickInput.focus(); return; }
    const val = parseAmountShorthand(raw + 'rb');
    if (val > 0) {
      quickInput.value = val.toLocaleString('id-ID');
      updateQuickPreview();
    }
    quickInput.focus();
  });

  document.getElementById('btn-quick-unit-jt')?.addEventListener('click', () => {
    if (!quickInput) return;
    const raw = quickInput.value.trim();
    if (!raw) { quickInput.focus(); return; }
    const val = parseAmountShorthand(raw + 'jt');
    if (val > 0) {
      quickInput.value = val.toLocaleString('id-ID');
      updateQuickPreview();
    }
    quickInput.focus();
  });

  if (quickInput) {
    quickInput.addEventListener('input', () => {
      const digitsOnly = quickInput.value.replace(/[^\d]/g, '');
      quickInput.value = digitsOnly ? Number(digitsOnly).toLocaleString('id-ID') : '';
      updateQuickPreview();
    });
    document.getElementById('quick-input-date')?.addEventListener('change', () => {
      const dVal = document.getElementById('quick-input-date')?.value;
      const qWarn = document.getElementById('quick-date-warning');
      if (qWarn && dVal) {
        const outOfRange = currentSt && currentSt.start_date && currentSt.end_date &&
          (dVal < currentSt.start_date || dVal > currentSt.end_date);
        qWarn.style.display = outOfRange ? 'block' : 'none';
      }
      updateQuickPreview();
    });
    document.getElementById('quick-input-wo')?.addEventListener('change', updateQuickPreview);

    quickInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        document.getElementById('btn-quick-save').click();
      }
    });
  }

  // Modern Date Picker Modal Trigger & Navigasi Bulan (Prev/Next)
  document.getElementById('btn-open-date-picker')?.addEventListener('click', () => {
    datePickerTarget = 'quick';
    const activeDate = document.getElementById('quick-input-date')?.value;
    if (activeDate) {
      const d = new Date(activeDate);
      calendarViewYear = d.getFullYear();
      calendarViewMonth = d.getMonth();
    }
    renderInteractiveDatePicker();
    openModal('modal-date-picker');
  });

  document.getElementById('btn-close-date-picker')?.addEventListener('click', () => {
    closeModal('modal-date-picker');
  });

  document.getElementById('calendar-month-year')?.addEventListener('click', () => toggleCalendarJumpPanel());
  document.getElementById('cal-year-prev')?.addEventListener('click', () => {
    if (calendarJumpYear === null) return;
    calendarJumpYear -= 1;
    renderCalendarJumpMonths();
  });
  document.getElementById('cal-year-next')?.addEventListener('click', () => {
    if (calendarJumpYear === null) return;
    calendarJumpYear += 1;
    renderCalendarJumpMonths();
  });
  document.getElementById('cal-chip-today')?.addEventListener('click', () => {
    const today = getTodayDateStr();
    const d = new Date(`${today}T00:00:00`);
    calendarViewYear = d.getFullYear();
    calendarViewMonth = d.getMonth();
    applyPickedDate(today);
  });
  document.getElementById('cal-chip-st')?.addEventListener('click', () => {
    if (!currentSt || !currentSt.start_date) {
      void showAppAlert({
        title: 'Belum Ada ST',
        message: 'Tidak ada Surat Tugas aktif. Pilih ST terlebih dahulu.',
        tone: 'info'
      });
      return;
    }
    const d = new Date(`${currentSt.start_date}T00:00:00`);
    calendarViewYear = d.getFullYear();
    calendarViewMonth = d.getMonth();
    toggleCalendarJumpPanel(false);
    renderInteractiveDatePicker();
  });
  document.getElementById('btn-cal-prev')?.addEventListener('click', () => {
    if (calendarViewMonth === 0) {
      calendarViewMonth = 11;
      calendarViewYear--;
    } else {
      calendarViewMonth--;
    }
    renderInteractiveDatePicker();
  });

  document.getElementById('btn-cal-next')?.addEventListener('click', () => {
    if (calendarViewMonth === 11) {
      calendarViewMonth = 0;
      calendarViewYear++;
    } else {
      calendarViewMonth++;
    }
    renderInteractiveDatePicker();
  });

  // Modern WO Picker Modal Trigger & Search
  document.getElementById('btn-open-wo-picker')?.addEventListener('click', () => {
    const searchInp = document.getElementById('wo-picker-search');
    if (searchInp) searchInp.value = '';
    renderInteractiveWoPicker('');
    openModal('modal-wo-picker');
  });

  document.getElementById('btn-close-wo-picker')?.addEventListener('click', () => {
    closeModal('modal-wo-picker');
  });

  document.getElementById('wo-picker-search')?.addEventListener('input', (e) => {
    renderInteractiveWoPicker(e.target.value);
  });

  // Quick Action Buttons
  let voiceOpenSeq = 0;
  const handleOpenVoice = async () => {
    const mySeq = ++voiceOpenSeq;
    clearVoiceSilenceTimer();
    clearVoiceGraceTimer();
    voiceLastTranscript = '';
    voiceLastAlternatives = [];
    voiceHasFinalResult = false;
    voiceStoppingIntentionally = false;
    parsedVoiceExpense = null;
    voiceAiSeq++;
    resetVoiceFieldDirty();

    openModal('modal-voice');
    document.getElementById('voice-parse-result').style.display = 'none';
    document.getElementById('btn-confirm-voice').style.display = 'none';
    document.getElementById('btn-retry-voice').style.display = 'none';
    const badgeEl = document.getElementById('voice-source-badge');
    if (badgeEl) badgeEl.style.display = 'none';
    const noteEl = document.getElementById('voice-ai-note');
    if (noteEl) noteEl.style.display = 'none';

    const transcriptEl = document.getElementById('voice-transcript');
    if (!speechRecognizer) {
      if (transcriptEl) transcriptEl.textContent = 'Input suara belum didukung browser ini. Coba buka ST-BP di Chrome Android versi terbaru.';
      document.getElementById('voice-status-title').textContent = 'Browser belum mendukung';
      document.getElementById('btn-retry-voice').style.display = 'inline-flex';
      return;
    }
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      if (transcriptEl) transcriptEl.textContent = 'Browser tidak menyediakan akses mikrofon. Buka ST-BP melalui HTTPS di Chrome Android.';
      document.getElementById('voice-status-title').textContent = 'Mikrofon tidak tersedia';
      document.getElementById('btn-retry-voice').style.display = 'inline-flex';
      return;
    }
    if (transcriptEl) transcriptEl.textContent = 'Meminta izin mikrofon…';
    let audioStream;
    try {
      audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (mySeq !== voiceOpenSeq || !document.getElementById('modal-voice')?.classList.contains('open')) return;
      if (transcriptEl) {
        const messages = {
          NotAllowedError: 'Izin mikrofon ditolak. Izinkan mikrofon untuk situs ini di pengaturan browser Android, lalu ketuk “Coba lagi”.',
          PermissionDeniedError: 'Izin mikrofon ditolak. Izinkan mikrofon untuk situs ini di pengaturan browser Android, lalu ketuk “Coba lagi”.',
          NotFoundError: 'Mikrofon tidak ditemukan pada perangkat ini.',
          NotReadableError: 'Mikrofon sedang dipakai aplikasi lain. Tutup aplikasi tersebut lalu coba lagi.'
        };
        transcriptEl.textContent = messages[err.name] || `Mikrofon gagal dibuka (${err.name || 'error'}). Periksa izin situs dan pengaturan perangkat.`;
      }
      document.getElementById('voice-status-title').textContent = 'Mikrofon tidak dapat dibuka';
      document.getElementById('btn-retry-voice').style.display = 'inline-flex';
      return;
    }
    audioStream.getTracks().forEach(track => track.stop());
    if (mySeq !== voiceOpenSeq || !document.getElementById('modal-voice')?.classList.contains('open')) return;
    if (transcriptEl) transcriptEl.textContent = 'Silakan bicara: sebutkan pengeluaran, nominal, dan No WO…';
    setVoiceUiActive(true);

    try {
      speechRecognizer.start();
      isListeningVoice = true;
      resetVoiceSilenceTimer();
    } catch (e) {
      console.warn('Voice start failed:', e?.name || 'unknown');
      isListeningVoice = false;
      setVoiceUiActive(false);
      if (transcriptEl) transcriptEl.textContent = 'Perekaman belum bisa dimulai. Ketuk “Coba lagi” atau muat ulang halaman.';
      document.getElementById('voice-status-title').textContent = 'Gagal memulai rekaman';
      const retryBtn = document.getElementById('btn-retry-voice');
      if (retryBtn) retryBtn.style.display = 'inline-flex';
    }
  };

  let selectedCameraFile = null;
  let cameraScanSeq = 0;
  // 1 = user sudah mengetik "lanjut" untuk file yang sedang terpasang (nota ganda).
  let selectedDuplicateAck = 0;
  const cameraUserTouched = { amount: false, category: false, date: false, wo: false, notes: false };

  window.markCameraFieldTouched = (field) => {
    if (field && Object.prototype.hasOwnProperty.call(cameraUserTouched, field)) {
      cameraUserTouched[field] = true;
    }
  };
  window.isCameraFieldTouched = (field) => Boolean(cameraUserTouched[field]);

  const setCameraAiPill = (field, visible) => {
    const el = document.getElementById(`camera-${field}-ai-pill`);
    if (el) el.style.display = visible ? 'inline-block' : 'none';
  };

  const resetCameraFilePreview = () => {
    selectedCameraFile = null;
    cameraScanSeq += 1;
    const previewBox = document.getElementById('camera-preview-box');
    const aiStatusEl = document.getElementById('camera-ai-status');
    const hintsEl = document.getElementById('camera-ai-hints');
    const amountEl = document.getElementById('camera-amount-input');
    const camLbl = document.getElementById('btn-source-camera-label');
    const galLbl = document.getElementById('btn-source-gallery-label');
    if (previewBox) previewBox.style.display = 'none';
    if (aiStatusEl) { aiStatusEl.style.display = 'none'; aiStatusEl.textContent = ''; }
    if (hintsEl) { hintsEl.style.display = 'none'; hintsEl.innerHTML = ''; }
    if (amountEl) amountEl.classList.remove('ai-scanning');
    if (camLbl) camLbl.textContent = 'Foto Struk';
    if (galLbl) galLbl.textContent = 'Dari Galeri';
    document.getElementById('camera-file-capture').value = '';
    document.getElementById('camera-file-gallery').value = '';
    const fileInputEl = document.getElementById('camera-file-file');
    if (fileInputEl) fileInputEl.value = '';
  };

  let currentCatatMode = 'quick';
  let bulkPaneInitializedForOpen = false;
  let catatHeightAnimTimer = null;

  const setCatatMode = (mode = 'quick', options = {}) => {
    const nextMode = mode === 'bulk' ? 'bulk' : 'quick';
    const animate = options.animate !== false;
    const prevMode = currentCatatMode;
    const changed = prevMode !== nextMode;

    const sheetEl = document.getElementById('catat-modal-sheet');
    const switchEl = document.getElementById('catat-mode-switch');
    const btnQuick = document.getElementById('btn-entry-quick');
    const btnBulk = document.getElementById('btn-entry-bulk');
    const paneQuick = document.getElementById('catat-pane-quick');
    const paneBulk = document.getElementById('catat-pane-bulk');
    const footerQuick = document.getElementById('catat-footer-quick');
    const footerBulk = document.getElementById('catat-footer-bulk');
    const titleEl = document.getElementById('catat-header-title');
    const subEl = document.getElementById('catat-header-sub');
    const bodyEl = document.getElementById('catat-sheet-body');
    const stageEl = document.getElementById('catat-panes-stage');

    if (nextMode === 'bulk' && !bulkPaneInitializedForOpen) {
      bulkPaneInitializedForOpen = true;
      if (typeof window.__initBulkPaneFresh === 'function') {
        window.__initBulkPaneFresh({ syncFromQuick: Boolean(options.syncFromQuick) });
      }
    }

    currentCatatMode = nextMode;
    if (sheetEl) sheetEl.dataset.activeMode = nextMode;
    if (switchEl) switchEl.dataset.mode = nextMode;

    if (btnQuick) {
      const active = nextMode === 'quick';
      btnQuick.classList.toggle('is-active', active);
      btnQuick.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    if (btnBulk) {
      const active = nextMode === 'bulk';
      btnBulk.classList.toggle('is-active', active);
      btnBulk.setAttribute('aria-selected', active ? 'true' : 'false');
    }

    if (titleEl) titleEl.textContent = nextMode === 'bulk' ? 'Bulk Input' : 'Catat Cepat';
    if (subEl) {
      subEl.textContent = nextMode === 'bulk'
        ? 'Catat pengeluaran seragam multi-hari'
        : 'Foto struk isi otomatis — tetap bebas edit manual';
    }

    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const shouldAnimate = animate && changed && !reducedMotion && bodyEl && stageEl;

    if (catatHeightAnimTimer) {
      clearTimeout(catatHeightAnimTimer);
      catatHeightAnimTimer = null;
    }

    let startHeight = 0;
    if (shouldAnimate) {
      startHeight = bodyEl.getBoundingClientRect().height;
      bodyEl.style.height = `${startHeight}px`;
    } else if (bodyEl) {
      bodyEl.style.height = '';
    }

    if (paneQuick && paneBulk) {
      paneQuick.classList.remove('is-entering-right', 'is-entering-left');
      paneBulk.classList.remove('is-entering-right', 'is-entering-left');

      const isBulk = nextMode === 'bulk';
      paneQuick.classList.toggle('is-active', !isBulk);
      paneQuick.setAttribute('aria-hidden', isBulk ? 'true' : 'false');
      paneBulk.classList.toggle('is-active', isBulk);
      paneBulk.setAttribute('aria-hidden', isBulk ? 'false' : 'true');

      if (shouldAnimate) {
        const targetPane = isBulk ? paneBulk : paneQuick;
        targetPane.classList.add(isBulk ? 'is-entering-right' : 'is-entering-left');
      }
    }

    if (footerQuick && footerBulk) {
      const isBulk = nextMode === 'bulk';
      footerQuick.classList.toggle('is-active', !isBulk);
      footerQuick.setAttribute('aria-hidden', isBulk ? 'true' : 'false');
      footerBulk.classList.toggle('is-active', isBulk);
      footerBulk.setAttribute('aria-hidden', isBulk ? 'false' : 'true');
    }

    if (bodyEl) bodyEl.scrollTop = 0;

    if (shouldAnimate) {
      const sheetMax = Math.floor(window.innerHeight * 0.92);
      const sheetOuter = sheetEl ? sheetEl.getBoundingClientRect().height : 0;
      const chromeHeight = Math.max(0, sheetOuter - startHeight);
      const maxBodyHeight = Math.max(180, sheetMax - chromeHeight);
      const targetHeight = Math.min(stageEl.scrollHeight + 8, maxBodyHeight);
      requestAnimationFrame(() => {
        bodyEl.style.height = `${targetHeight}px`;
      });
      catatHeightAnimTimer = setTimeout(() => {
        bodyEl.style.height = '';
        catatHeightAnimTimer = null;
      }, 240);
    }
  };
  window.setCatatMode = setCatatMode;

  const handleOpenCamera = (initialMode = 'quick') => {
    bulkPaneInitializedForOpen = false;
    Object.keys(cameraUserTouched).forEach((k) => { cameraUserTouched[k] = false; });
    resetCameraFilePreview();
    setCameraAiPill('amount', false);
    setCameraAiPill('cat', false);
    document.getElementById('camera-amount-input').value = '';
    document.getElementById('camera-notes-input').value = '';
    const saveBtn = document.getElementById('btn-save-camera');
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = '💾 Simpan';
    }
    const activeDate = document.getElementById('quick-input-date')?.value || getTodayDateStr();
    updateCameraDateLabel(activeDate);
    syncCameraWoForDate(activeDate);
    setCameraCategory('Fuel');
    setCatatMode(initialMode === 'bulk' ? 'bulk' : 'quick', { animate: false });
    openModal('modal-camera');
  };
  window.openCatatModal = handleOpenCamera;

  const quickCaptureFab = document.getElementById('nav-tab-quick-capture');
  if (quickCaptureFab) {
    let fabHoldTimer = null;
    let fabLongPressTriggered = false;
    let fabHandledVoiceToggle = false;
    let fabStartX = 0;
    let fabStartY = 0;

    const clearFabHold = () => {
      if (fabHoldTimer) {
        clearTimeout(fabHoldTimer);
        fabHoldTimer = null;
      }
      quickCaptureFab.classList.remove('is-holding');
    };

    quickCaptureFab.addEventListener('pointerdown', (e) => {
      if (e.button && e.button !== 0) return;
      fabLongPressTriggered = false;
      fabHandledVoiceToggle = false;
      fabStartX = e.clientX;
      fabStartY = e.clientY;

      if (isListeningVoice) {
        fabHandledVoiceToggle = true;
        stopVoiceListening('toggle');
        return;
      }

      quickCaptureFab.classList.add('is-holding');
      fabHoldTimer = setTimeout(() => {
        fabHoldTimer = null;
        fabLongPressTriggered = true;
        quickCaptureFab.classList.remove('is-holding');
        if (navigator.vibrate) navigator.vibrate(30);
        handleOpenVoice();
      }, VOICE_HOLD_MS);
    });

    quickCaptureFab.addEventListener('pointermove', (e) => {
      if (!fabHoldTimer) return;
      if (Math.hypot(e.clientX - fabStartX, e.clientY - fabStartY) > 10) {
        clearFabHold();
      }
    });
    quickCaptureFab.addEventListener('pointerup', clearFabHold);
    quickCaptureFab.addEventListener('pointercancel', clearFabHold);
    quickCaptureFab.addEventListener('pointerleave', clearFabHold);
    quickCaptureFab.addEventListener('contextmenu', (e) => e.preventDefault());

    quickCaptureFab.addEventListener('click', (e) => {
      if (fabLongPressTriggered || fabHandledVoiceToggle) {
        e.preventDefault();
        e.stopPropagation();
        fabLongPressTriggered = false;
        fabHandledVoiceToggle = false;
        return;
      }
      if (isListeningVoice) {
        e.preventDefault();
        stopVoiceListening('toggle');
        return;
      }
      handleOpenCamera();
    });
  }
  document.getElementById('btn-quick-voice')?.addEventListener('click', handleOpenVoice);
  document.getElementById('btn-input-voice')?.addEventListener('click', handleOpenVoice);

  document.getElementById('btn-quick-camera')?.addEventListener('click', handleOpenCamera);
  document.getElementById('btn-input-camera')?.addEventListener('click', handleOpenCamera);

  // Shortcut UPD: 79.500 (UPD Standar) & 132.500 (UPD FULL / Menginap)
  const applyQuickUpd = async (amount, label) => {
    const dateVal = document.getElementById('quick-input-date')?.value || getTodayDateStr();
    const woVal = document.getElementById('quick-input-wo')?.value || '';
    const day = currentDays.find(d => d.date === dateVal);
    
    if (!currentSt) {
      void showAppNotice('Pilih Surat Tugas tujuan terlebih dahulu.');
      return;
    }

    try {
      const declaredInfo = window.getDeclaredDateInfo?.(dateVal);
      if (day && !declaredInfo) {
        // Tanggal sudah ada di dalam ST aktif
        await fetch(`/api/daily-plan/${day.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            wo_number: woVal || day.wo_number,
            job_description: day.job_description,
            customer: day.customer,
            upd_amount: amount
          })
        });
        await loadStDetail(currentSt.id);
      } else {
        // Tanggal belum ada di ST aktif -> simpan murni sebagai expense non-ST kategori UPD di Staging
        await saveExpenseWithOfflineFallback({
          endpoint: '/api/expenses',
          fields: {
            is_non_st: '1',
            date: dateVal,
            category: 'Upah Perjalanan Dinas',
            amount,
            keterangan: label || 'UPD Non-ST',
            wo_number: woVal || '',
          },
          meta: { date: dateVal, category: 'Upah Perjalanan Dinas', amount, keterangan: label || 'UPD Non-ST', wo_number: woVal || '', is_non_st: true }
        });
        await checkUnassignedExpenses();
      }
      resetQuickDateToToday();
    } catch (e) {
      console.error('Gagal update UPD:', e);
      await showAppAlert({
        title: 'UPD Tidak Tersimpan',
        message: e?.message || 'Terjadi kesalahan saat menyimpan UPD.',
        tone: 'danger'
      });
    }
  };

  document.getElementById('btn-quick-upd-half')?.addEventListener('click', () => {
    const rate = getUpdDailyRate();
    applyQuickUpd(rate, `UPD ${rate.toLocaleString('id-ID')}`);
  });

  document.getElementById('btn-quick-upd-full')?.addEventListener('click', () => {
    const rate = getUpdOvernightRate();
    applyQuickUpd(rate, `UPD Menginap ${rate.toLocaleString('id-ID')}`);
  });

  document.getElementById('btn-quick-save')?.addEventListener('click', async () => {
    const text = quickInput.value.trim();
    if (!text) {
      void showAppNotice('Masukkan nominal pengeluaran.');
      quickInput.focus();
      return;
    }

    const parsed = parseTextToExpense(text, { fallbackCategory: selectedQuickCategory || '' });

    const dateVal = document.getElementById('quick-input-date')?.value || getTodayDateStr();
    const woVal = document.getElementById('quick-input-wo')?.value || '';
    const day = currentDays.find(d => d.date === dateVal);
    const assignedWo = woVal || (day ? day.wo_number : '');

    // Jika shortcut UPD (upd / ups / upd full)
    if (parsed.isUpdShortcut) {
      if (!currentSt) {
        void showAppNotice('Pilih Surat Tugas tujuan terlebih dahulu.');
        return;
      }
      try {
        const declaredInfo = window.getDeclaredDateInfo?.(dateVal);
        if (day && !declaredInfo) {
          // Tanggal sudah ada dalam ST
          await fetch(`/api/daily-plan/${day.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              wo_number: assignedWo,
              job_description: day.job_description,
              customer: day.customer,
              upd_amount: parsed.updAmount
            })
          });
          await loadStDetail(currentSt.id);
        } else {
          // Tanggal di luar ST aktif -> simpan murni sebagai expense non-ST (kategori UPD) di Staging
          await saveExpenseWithOfflineFallback({
            endpoint: '/api/expenses',
            fields: {
              is_non_st: '1',
              date: dateVal,
              category: 'Upah Perjalanan Dinas',
              amount: parsed.updAmount,
              keterangan: parsed.keterangan || 'UPD Non-ST',
              wo_number: assignedWo,
            },
            meta: { date: dateVal, category: 'Upah Perjalanan Dinas', amount: parsed.updAmount, keterangan: parsed.keterangan || 'UPD Non-ST', wo_number: assignedWo, is_non_st: true }
          });
          await checkUnassignedExpenses();
        }
        quickInput.value = '';
        quickPreviewBox.style.display = 'none';
        resetQuickDateToToday();
      } catch (e) {
        console.error('Gagal update UPD:', e);
        await showAppAlert({
          title: 'UPD Tidak Tersimpan',
          message: e?.message || 'Terjadi kesalahan saat menyimpan UPD.',
          tone: 'danger'
        });
      }
      return;
    }

    if (!selectedQuickCategory) {
      void showAppNotice('Pilih ikon kategori di atas terlebih dahulu.');
      return;
    }

    const quickAmount = parseAmountShorthand(text) || parsed.amount;
    if (!quickAmount || quickAmount <= 0) {
      void showAppNotice('Nominal belum terdeteksi. Masukkan angka nominal pengeluaran.');
      quickInput.focus();
      return;
    }

    if (selectedQuickCategory !== 'Upah Perjalanan Dinas' && !quickSelectedFile) {
      const saveWithoutReceipt = await showAppConfirm({
        title: 'Simpan Tanpa Nota?',
        message: 'Foto nota belum dilampirkan untuk pengeluaran ini.',
        tone: 'warning',
        confirmText: 'Tetap Simpan',
        cancelText: 'Lampirkan Nota'
      });
      if (!saveWithoutReceipt) {
        return;
      }
    }

    const declaredInfo = window.getDeclaredDateInfo?.(dateVal);
    const isUnassigned = !currentSt || !day || Boolean(declaredInfo);
    const quickFields = {
      date: dateVal,
      category: selectedQuickCategory,
      amount: quickAmount,
      keterangan: parsed.keterangan || selectedQuickCategory,
      wo_number: assignedWo,
    };
    if (!isUnassigned) {
      quickFields.st_id = currentSt.id;
      quickFields.daily_plan_id = day.id;
    } else {
      quickFields.is_non_st = '1';
    }

    try {
      await saveExpenseWithOfflineFallback({
        endpoint: '/api/expenses',
        fields: quickFields,
        receiptFile: quickSelectedFile,
        meta: {
          date: dateVal,
          category: selectedQuickCategory,
          amount: quickAmount,
          keterangan: parsed.keterangan || selectedQuickCategory,
          wo_number: assignedWo,
          st_number: !isUnassigned ? currentSt?.st_number : '',
          is_non_st: isUnassigned,
        }
      });
    } catch (err) {
      void showAppNotice(err?.message || 'Gagal menyimpan pengeluaran.');
      return;
    }
    quickInput.value = '';
    quickSelectedFile = null;
    updateQuickReceiptBtnState(null);
    quickPreviewBox.style.display = 'none';
    resetQuickDateToToday();
    await refreshActiveViewAfterExpenseChange();
  });

  // Voice Modal
  const btnInpVoice = document.getElementById('btn-input-voice');
  if (btnInpVoice) btnInpVoice.onclick = handleOpenVoice;

  // Tandai kolom yang diedit manual supaya hasil pemeriksaan otomatis tidak
  // menimpanya.
  [
    ['voice-edit-category', 'category'],
    ['voice-edit-amount', 'amount'],
    ['voice-edit-notes', 'notes'],
    ['voice-edit-date', 'date'],
  ].forEach(([id, key]) => {
    const el = document.getElementById(id);
    if (!el) return;
    const mark = () => { voiceFieldDirty[key] = true; };
    el.addEventListener('input', mark);
    el.addEventListener('change', mark);
  });

  document.getElementById('btn-confirm-voice').onclick = async () => {
    const confirmBtn = document.getElementById('btn-confirm-voice');
    if (confirmBtn?.disabled) return;
    const category = document.getElementById('voice-edit-category')?.value || parsedVoiceExpense?.category || 'Fuel';
    const amount = parseInt(document.getElementById('voice-edit-amount')?.value || '0', 10) || 0;
    const targetDate = document.getElementById('voice-edit-date')?.value || parsedVoiceExpense?.date || getTodayDateStr();
    const wo_number = (document.getElementById('voice-edit-wo')?.value || '').trim();
    const keterangan = (document.getElementById('voice-edit-notes')?.value || parsedVoiceExpense?.keterangan || '').trim();

    if (amount <= 0) {
      void showAppNotice('Nominal harus lebih dari 0.');
      document.getElementById('voice-edit-amount')?.focus();
      return;
    }

    const day = currentDays.find(d => d.date === targetDate);
    const declaredInfo = window.getDeclaredDateInfo?.(targetDate);
    const isStBound = Boolean(currentSt && !window.isViewingNonSt && day && !declaredInfo);
    const voiceFields = {
      date: targetDate,
      category,
      amount,
      keterangan,
      wo_number
    };
    if (isStBound) {
      voiceFields.st_id = currentSt.id;
      voiceFields.daily_plan_id = day.id;
    } else {
      voiceFields.is_non_st = '1';
    }
    const prevText = confirmBtn ? confirmBtn.textContent : '';
    if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = 'Menyimpan...'; }
    try {
      await saveExpenseWithOfflineFallback({
        endpoint: '/api/expenses',
        fields: voiceFields,
        meta: {
          date: targetDate,
          category,
          amount,
          keterangan,
          wo_number,
          st_number: isStBound ? currentSt?.st_number : '',
          is_non_st: !isStBound,
        }
      });
      voiceOpenSeq++;
      stopVoiceListening('manual');
      closeModal('modal-voice');
      await refreshActiveViewAfterExpenseChange();
    } catch (err) {
      void showAppNotice('Gagal menyimpan: ' + (err?.message || 'Terjadi kesalahan.'));
    } finally {
      if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = prevText; }
    }
  };

  document.getElementById('voice-wo-picker-btn')?.addEventListener('click', () => {
    openWoPickerFor('voice', 'modal-voice');
  });

  document.getElementById('btn-retry-voice').onclick = async () => {
    const retryBtn = document.getElementById('btn-retry-voice');
    if (retryBtn) retryBtn.textContent = 'Ulangi';
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(t => t.stop());
      } catch (err) {
        const transcriptEl = document.getElementById('voice-transcript');
        if (transcriptEl) {
          transcriptEl.textContent = 'Izin mikrofon ditolak (' + (err.name || 'NotAllowedError') + '). Aktifkan izin Mikrofon di pengaturan browser lalu coba lagi.';
        }
        return;
      }
    }
    handleOpenVoice();
  };

  document.getElementById('btn-cancel-voice').onclick = () => {
    voiceOpenSeq++;
    stopVoiceListening('manual');
    closeModal('modal-voice');
  };

  // Upload Nota: 2 Pilihan (1. Kamera Langsung vs 2. Galeri)
  const inputCapture = document.getElementById('camera-file-capture');
  const inputGallery = document.getElementById('camera-file-gallery');

  // Gambar yang dikirim ke AI dibatasi LEBAR-nya, bukan sisi terpanjang.
  // Nota/tiket/screenshot yang tinggi (rasio > 1.7) dulu menyusut jadi ~560px
  // lebar sehingga angka kecil ("2.349.100", tahun "2026") salah baca atau
  // hilang. Sekarang: lebar tetap, halaman panjang dipotong jadi beberapa
  // bagian yang saling menimpa sedikit.
  const buildAiImages = (file, options = {}) => {
    const maxWidth = Number(options.maxWidth) || 1400;
    const quality = Number(options.quality) || 0.8;
    const maxBands = Math.max(1, Math.min(3, Number(options.maxBands) || 3));
    const ratioLimit = Number(options.ratioLimit) || 1.7;
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const srcW = img.naturalWidth || img.width;
          const srcH = img.naturalHeight || img.height;
          if (!srcW || !srcH) { reject(new Error('Gambar nota tidak bisa dibaca.')); return; }
          const width = Math.min(srcW, maxWidth);
          const ratio = srcH / srcW;
          const bands = ratio > ratioLimit ? Math.min(maxBands, Math.ceil(ratio / ratioLimit)) : 1;
          const bandHeight = Math.ceil(srcH / bands);
          const overlap = bands > 1 ? Math.round(bandHeight * 0.08) : 0;
          const images = [];
          for (let i = 0; i < bands; i++) {
            const y0 = Math.max(0, i * bandHeight - overlap);
            const y1 = Math.min(srcH, (i + 1) * bandHeight + overlap);
            const h = Math.max(1, Math.round((y1 - y0) * (width / srcW)));
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = h;
            const ctx = canvas.getContext('2d', { alpha: false });
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, width, h);
            ctx.drawImage(img, 0, y0, srcW, y1 - y0, 0, 0, width, h);
            images.push(canvas.toDataURL('image/jpeg', quality).split(',')[1]);
          }
          resolve(images);
        };
        img.onerror = reject;
        img.src = e.target.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  };

  const appendCameraAiHint = (label, onApply) => {
    const hintsEl = document.getElementById('camera-ai-hints');
    if (!hintsEl) return;
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'quick-ai-hint-chip';
    chip.textContent = label;
    chip.onclick = () => {
      onApply();
      chip.remove();
      if (!hintsEl.children.length) hintsEl.style.display = 'none';
    };
    hintsEl.appendChild(chip);
    hintsEl.style.display = 'flex';
  };

  const RECEIPT_AI_CATEGORIES = ['Fuel', 'Hotel', 'Taxi', 'Ticket', 'Airport Tax', 'Upah Perjalanan Dinas'];

  // Kirim satu atau beberapa gambar (halaman PDF) ke layanan scan nota.
  // Melempar error agar pemanggil bisa membedakan gagal jaringan vs nota tidak terbaca.
  const requestReceiptScan = async (base64Data) => {
    const list = (Array.isArray(base64Data) ? base64Data : [base64Data]).filter(Boolean);
    const scanFetch = window.stOffline
      ? (u, opts) => window.stOffline.fetchWithTimeout(u, opts, 45000)
      : fetch;
    const res = await scanFetch('/api/receipts/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ images: list, mimeType: 'image/jpeg', consent: true })
    });
    const parsed = await res.json().catch(() => ({}));
    if (!res.ok || !parsed?.success) {
      throw new Error(parsed?.error || `Gagal membaca nota (HTTP ${res.status})`);
    }
    return parsed;
  };

  const normalizeReceiptScan = (parsed) => {
    const total = Number(parsed?.total);
    const nights = Number(parsed?.nights);
    const isIsoDay = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
    return {
      total: Number.isFinite(total) && total > 0 ? Math.round(total) : null,
      hasAmount: parsed?.hasAmount !== false,
      category: RECEIPT_AI_CATEGORIES.includes(parsed?.category) ? parsed.category : null,
      // Keterangan singkat sesuai isi nota ("Tol", "Parkir", "Tambal Ban").
      label: typeof parsed?.label === 'string' && parsed.label.trim() ? parsed.label.trim().slice(0, 60) : null,
      date: isIsoDay(parsed?.receiptDate) ? parsed.receiptDate : null,
      // Nota penginapan/sewa: malam pertama (check-in). Tanggal kwitansi bisa
      // jatuh di check-out, jadi pembagian tidak boleh mulai dari sana.
      checkIn: isIsoDay(parsed?.checkIn) ? parsed.checkIn : null,
      // Nota penginapan/sewa: jumlah malam untuk memecah total ke tiap tanggal.
      nights: Number.isSafeInteger(nights) && nights > 1 && nights <= 60 ? nights : null,
      // Server sudah mencoba model cadangan: jangan ulang dengan resolusi lebih
      // tinggi, biayanya dobel dan detail gambar tidak bertambah.
      triedFallback: parsed?.triedFallback === true,
      // true = dua model sama-sama meragukan tanggal/nominal: minta pengguna cek.
      needsReview: parsed?.needsReview === true,
      reviewIssues: Array.isArray(parsed?.reviewIssues) ? parsed.reviewIssues : [],
    };
  };

  // Bagian yang perlu dicek manual ("tanggal", "nominal") tanpa duplikat.
  const reviewWarningParts = (issues) => {
    const map = { tahun: 'tanggal', tanggal: 'tanggal', nominal: 'nominal', kosong: 'isi nota' };
    const seen = [];
    for (const key of issues || []) {
      const text = map[key] || String(key);
      if (text && !seen.includes(text)) seen.push(text);
    }
    return seen.join('/');
  };

  // Bagian status "✨ Terbaca" tanpa duplikat: label nota sering sama dengan nama
  // kategori (mis. "Hotel • Rp 800.000 • Hotel"). Urutan tetap, duplikat dibuang.
  const scanStatusParts = (list) => {
    const seen = new Set();
    return (list || []).filter((value) => {
      if (!value) return false;
      const key = String(value).toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };

  // Tanggal pembebanan untuk nota N malam: check-in + (N-1) hari berikutnya.
  // 2 malam mulai 20 Nov -> 20 & 21 Nov (checkout 22 Nov tidak ikut dibebani).
  const buildStayDates = (startIso, nights) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(startIso || ''))) return [];
    const count = Math.max(1, Math.min(60, Number(nights) || 1));
    const [y, m, d] = startIso.split('-').map(Number);
    const dates = [];
    for (let i = 0; i < count; i++) {
      const dt = new Date(Date.UTC(y, m - 1, d + i));
      dates.push(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`);
    }
    return dates;
  };

  const analyzeReceiptWithAI = async (file, sourceName, scanSeq) => {
    const statusEl = document.getElementById('camera-ai-status');
    const amountInput = document.getElementById('camera-amount-input');
    const hintsEl = document.getElementById('camera-ai-hints');
    if (hintsEl) { hintsEl.style.display = 'none'; hintsEl.innerHTML = ''; }

    const setStatus = (msg, tone = 'neutral') => {
      if (!statusEl || scanSeq !== cameraScanSeq) return;
      const styles = {
        loading: { bg: 'var(--bp-orange-light)', border: 'var(--bp-orange-border)', color: 'var(--bp-orange-deep)' },
        success: { bg: '#f0fdf4', border: '#bbf7d0', color: '#166534' },
        neutral: { bg: '#f8fafc', border: '#cbd5e1', color: '#334155' },
      };
      const st = styles[tone] || styles.neutral;
      statusEl.style.display = 'block';
      statusEl.style.background = st.bg;
      statusEl.style.borderColor = st.border;
      statusEl.style.color = st.color;
      statusEl.textContent = msg;
    };

    const isPdfFile = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
    const docIcon = isPdfFile ? '📄' : '📷';
    const docLabel = isPdfFile ? 'PDF' : 'Nota';

    if (!file.type.startsWith('image/') && !isPdfFile) {
      setStatus('📄 File non-gambar terpasang. Silakan isi data secara manual.');
      return;
    }

    if (!navigator.onLine) {
      setStatus('📡 Mode offline. Silakan isi nominal & kategori manual.');
      return;
    }

    // Tanpa dialog konfirmasi: nota langsung dibaca AI. Pengisian manual hanya
    // jadi jalan terakhir bila AI benar-benar tidak bisa membaca.
    let activeSession = window.getStSession();
    if (!activeSession?.aiEnabled && navigator.onLine) {
      activeSession = await window.refreshStSessionMeta?.() || window.getStSession();
    }
    if (activeSession && activeSession.aiEnabled === false) {
      setStatus(`${docIcon} Pembacaan otomatis sedang nonaktif. Silakan isi manual.`);
      return;
    }

    setStatus(isPdfFile ? '🔍 Menyiapkan halaman PDF...' : '🔍 Membaca nota...', 'loading');
    amountInput?.classList.add('ai-scanning');

    // Tampilkan halaman PDF yang dirender sebagai preview supaya user tahu
    // halaman mana yang dibaca AI.
    const showPdfPreview = (pageFile) => {
      const imgPreview = document.getElementById('camera-img-preview');
      if (!imgPreview || !pageFile) return;
      try {
        if (imgPreview._pdfPreviewUrl) URL.revokeObjectURL(imgPreview._pdfPreviewUrl);
        const url = URL.createObjectURL(pageFile);
        imgPreview._pdfPreviewUrl = url;
        imgPreview.src = url;
        imgPreview.style.display = 'block';
      } catch { /* preview opsional */ }
    };

    const fillAmount = (value) => {
      if (!amountInput) return;
      const current = amountInput.value.trim();
      if (!cameraUserTouched.amount || !current) {
        amountInput.value = value.toLocaleString('id-ID');
        setCameraAiPill('amount', true);
        return;
      }
      if (parseAmountShorthand(current) !== value) {
        appendCameraAiHint(`✨ Pakai nominal nota: Rp ${value.toLocaleString('id-ID')}`, () => {
          amountInput.value = value.toLocaleString('id-ID');
          setCameraAiPill('amount', true);
        });
      }
    };

    try {
      // PDF: teks kecil (tanggal pemesanan, biaya admin) baru terbaca benar
      // pada ~1400px, jadi render resolusi tinggi. Bila perangkat kehabisan
      // memori / render gagal, turunkan resolusi dulu sebelum menyerah.
      // Halaman yang dikirim: halaman 1 + halaman terakhir (total invoice
      // sering ada di halaman akhir).
      let pdfFiles = null;
      if (isPdfFile) {
        setStatus('🔍 Membaca PDF nota...', 'loading');
        for (const width of [2200, 1600, 1100]) {
          try {
            pdfFiles = await window.ReceiptPdfRender.receiptPageFiles(file, { maxWidth: width, quality: 0.92 });
            if (scanSeq !== cameraScanSeq) return;
            if (pdfFiles?.length) break;
          } catch (renderErr) {
            console.warn(`Render halaman PDF gagal pada lebar ${width}:`, renderErr);
            pdfFiles = null;
          }
        }
        if (!pdfFiles?.length) {
          if (scanSeq !== cameraScanSeq) return;
          setStatus('📄 PDF tidak bisa dibuka di perangkat ini. Silakan isi nominal, kategori, dan tanggal manual.');
          return;
        }
        showPdfPreview(pdfFiles[0]);
        if (file.size > 4.5 * 1024 * 1024) selectedCameraFile = pdfFiles[0];
      }

      const plans = isPdfFile
        ? [
            { aiWidth: 1400, aiQuality: 0.82, files: pdfFiles },
            { aiWidth: 1800, aiQuality: 0.85, files: null, renderWidth: 2600 },
          ]
        : [
            { aiWidth: 1400, aiQuality: 0.8, files: null },
            { aiWidth: 1800, aiQuality: 0.85, files: null },
          ];
      let result = null;


      for (let attempt = 0; attempt < plans.length; attempt++) {
        const plan = plans[attempt];
        let scanFiles = plan.files;

        if (isPdfFile && !scanFiles) {
          try {
            scanFiles = await window.ReceiptPdfRender.receiptPageFiles(file, { maxWidth: plan.renderWidth, quality: 0.95 });
          } catch (renderErr) {
            console.warn('Render ulang PDF gagal, memakai hasil pertama:', renderErr);
            continue;
          }
          if (scanSeq !== cameraScanSeq) return;
          if (!scanFiles?.length) continue;
          setStatus('🔍 Mencoba membaca ulang PDF dengan resolusi lebih tinggi...', 'loading');
        } else if (isPdfFile && attempt > 0) {
          setStatus('🔍 Mencoba membaca ulang PDF dengan resolusi lebih tinggi...', 'loading');
        } else if (!isPdfFile && attempt > 0) {
          setStatus('🔍 Mencoba membaca ulang nota dengan resolusi lebih tinggi...', 'loading');
        }

        const base64List = [];
        const fileList = scanFiles || [file];
        // Server menerima maksimal 3 gambar per scan: bila ada 2 halaman,
        // tiap halaman dikirim utuh (1 potongan); 1 halaman boleh dipotong.
        const maxBands = fileList.length > 1 ? 1 : 3;
        for (const scanFile of fileList) {
          const parts = await buildAiImages(scanFile, {
            maxWidth: plan.aiWidth,
            quality: plan.aiQuality,
            maxBands
          });
          for (const part of parts) {
            if (base64List.length >= 3) break;
            base64List.push(part);
          }
          if (scanSeq !== cameraScanSeq) return;
        }
        const parsed = await requestReceiptScan(base64List);
        if (scanSeq !== cameraScanSeq) return;
        result = normalizeReceiptScan(parsed);
        // Model cadangan sudah dipakai server: percobaan resolusi berikutnya
        // tidak akan menambah detail, jadi berhenti di sini.
        if (result.triedFallback) break;
        if (result.total) break;
      }

      const scanResult = result || { total: null, category: null, date: null, checkIn: null, label: null };
      const { total, category, label } = scanResult;
      // Nota penginapan 1 malam: tanggal kwitansi = check-out, jadi pakai check-in.
      const date = scanResult.checkIn || scanResult.date;
      const amountMissing = result ? result.hasAmount === false : false;
      // Dua model sama-sama meragukan tanggal/nominal: beri tanda cek manual.
      const reviewHint = result?.needsReview
        ? ` · ⚠️ cek ${reviewWarningParts(result.reviewIssues) || 'isian'}`
        : '';

      if (total) fillAmount(total);

      // Keterangan singkat dari nota ("Tol", "Parkir", "Tambal Ban"): isi otomatis
      // hanya bila kolom masih kosong dan user belum mengetik. Bila sudah ada
      // tulisan user, jangan ditimpa — tawarkan lewat chip.
      const camNotesEl = document.getElementById('camera-notes-input');
      if (label && camNotesEl) {
        const currentNotes = camNotesEl.value.trim();
        if (!currentNotes || !cameraUserTouched.notes) {
          camNotesEl.value = label;
          cameraUserTouched.notes = false;
        } else if (currentNotes.toLowerCase() !== label.toLowerCase()) {
          appendCameraAiHint(`✨ Pakai keterangan nota: ${label}`, () => {
            camNotesEl.value = label;
            cameraUserTouched.notes = false;
          });
        }
      }

      if (category) {
        const currentCat = document.getElementById('camera-cat-select')?.value;
        if (!cameraUserTouched.category) {
          setCameraCategory(category);
          setCameraAiPill('cat', true);
        } else if (currentCat !== category) {
          appendCameraAiHint(`✨ Pakai kategori nota: ${category}`, () => {
            setCameraCategory(category);
            setCameraAiPill('cat', true);
          });
        }
      }

      if (date) {
        const currentDate = document.getElementById('camera-date-select')?.value;
        if (!cameraUserTouched.date) {
          updateCameraDateLabel(date);
          syncCameraWoForDate(date);
        } else if (currentDate !== date) {
          appendCameraAiHint(`✨ Pakai tanggal nota: ${formatShortDate(date)}`, () => {
            updateCameraDateLabel(date);
            syncCameraWoForDate(date);
          });
        }
      }

      if (!total && !category && !date) {
        setStatus(`${docIcon} ${docLabel} kurang jelas (${sourceName}). Silakan lengkapi manual.`);
      } else if (!total && amountMissing) {
        const readParts = scanStatusParts([label, category, date ? formatShortDate(date) : null]);
        setStatus(`📄 Dokumen ini tidak memuat nominal${readParts.length ? ` (terbaca: ${readParts.join(' • ')})` : ''}. Isi nominal manual.`);
      } else if (!total) {
        setStatus(`✨ Terbaca: ${scanStatusParts([label, category, date ? formatShortDate(date) : null]).join(' • ')} · nominal belum terbaca, isi manual.${reviewHint}`, 'success');
      } else {
        const summaryParts = scanStatusParts([label, category, `Rp ${total.toLocaleString('id-ID')}`, date ? formatShortDate(date) : null]);
        setStatus(`✨ Terbaca: ${summaryParts.join(' • ')}${reviewHint}`, 'success');
      }
    } catch (err) {
      if (scanSeq !== cameraScanSeq) return;
      const rawMsg = String(err?.message || '');
      const isNetworkError = /failed to fetch|network|load failed|offline|timeout|abort|terlalu lama/i.test(rawMsg);
      const fallbackMsg = isPdfFile ? `PDF tidak terbaca (${sourceName})` : `Nota tidak terbaca (${sourceName})`;
      const reason = isNetworkError
        ? 'Koneksi ke layanan pembacaan gagal / sinyal hilang'
        : (rawMsg || fallbackMsg);
      setStatus(`${docIcon} ${reason}. Silakan isi manual.`);
    } finally {
      if (scanSeq === cameraScanSeq) {
        amountInput?.classList.remove('ai-scanning');
      }
    }
  };

  // Peringatan dini: setelah AI selesai membaca (atau gagal membaca), file yang
  // baru dipasang dicek ke server. Tidak menambah waktu tunggu karena berjalan
  // setelah scan selesai; penolakan final tetap di endpoint simpan.
  const checkCameraDuplicateReceipt = async (scanSeq) => {
    if (scanSeq !== cameraScanSeq) return;
    const file = selectedCameraFile;
    if (!file) return;
    const hash = await computeReceiptSha256(file);
    if (!hash || scanSeq !== cameraScanSeq) return;
    const dateVal = document.getElementById('camera-date-select')?.value || '';
    const categoryVal = document.getElementById('camera-cat-select')?.value || '';
    const amountVal = parseAmountShorthand(document.getElementById('camera-amount-input')?.value || '');
    try {
      const res = await window.stOffline
        ? await window.stOffline.fetchWithTimeout('/api/expenses/receipt-check', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ hash, date: dateVal, category: categoryVal, amount: Number(amountVal) || 0 }),
          }, 12000)
        : await fetch('/api/expenses/receipt-check', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ hash, date: dateVal, category: categoryVal, amount: Number(amountVal) || 0 }),
          });
      if (!res || !res.ok) return;
      const data = await res.json().catch(() => ({}));
      if (!data?.duplicate || !data.detail || scanSeq !== cameraScanSeq) return;
      const proceed = await showDuplicateReceiptSheet(data.detail);
      if (scanSeq !== cameraScanSeq) return;
      if (!proceed) {
        clearCameraAttachment();
        void showAppNotice('Input nota dibatalkan. Nota ini sudah tersimpan sebelumnya.');
        return;
      }
      selectedDuplicateAck = 1;
    } catch (_) {
      // Pre-check opsional: kalau gagal, server tetap menolak saat simpan.
    }
  };

  const clearCameraAttachment = () => {
    selectedCameraFile = null;
    selectedDuplicateAck = 0;
    cameraScanSeq += 1;
    const previewBox = document.getElementById('camera-preview-box');
    if (previewBox) previewBox.style.display = 'none';
    const imgPreview = document.getElementById('camera-img-preview');
    if (imgPreview) {
      if (imgPreview._pdfPreviewUrl) { try { URL.revokeObjectURL(imgPreview._pdfPreviewUrl); } catch {} }
      imgPreview._pdfPreviewUrl = null;
      imgPreview.src = '';
      imgPreview.style.display = 'none';
    }
    const nameEl = document.getElementById('camera-file-name');
    if (nameEl) nameEl.textContent = '';
    ['camera-file-capture', 'camera-file-gallery', 'camera-file-file'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    const camLbl = document.getElementById('btn-source-camera-label');
    if (camLbl) camLbl.textContent = 'Foto Struk';
    const galLbl = document.getElementById('btn-source-gallery-label');
    if (galLbl) galLbl.textContent = 'Dari Galeri';
    const statusEl = document.getElementById('camera-ai-status');
    if (statusEl) { statusEl.style.display = 'none'; statusEl.textContent = ''; }
    if (!cameraUserTouched.amount) {
      const amountEl = document.getElementById('camera-amount-input');
      if (amountEl) amountEl.value = '';
      setCameraAiPill('amount', false);
    }
    setCameraAiPill('cat', false);
  };

  const handleSelectedFile = (file, sourceName) => {
    if (!file) return;
    selectedCameraFile = file;
    selectedDuplicateAck = 0;
    cameraScanSeq += 1;
    const currentSeq = cameraScanSeq;

    // Berkas baru = nota baru: buang nominal/pill hasil berkas sebelumnya agar
    // saat AI gagal, field kosong (bukan angka nota lama) yang terlihat.
    if (!cameraUserTouched.amount) {
      const amountEl = document.getElementById('camera-amount-input');
      if (amountEl) amountEl.value = '';
      setCameraAiPill('amount', false);
    }
    setCameraAiPill('cat', false);

    const previewBox = document.getElementById('camera-preview-box');
    const imgPreview = document.getElementById('camera-img-preview');
    const camLbl = document.getElementById('btn-source-camera-label');
    const galLbl = document.getElementById('btn-source-gallery-label');
    if (previewBox) previewBox.style.display = 'flex';
    if (camLbl) camLbl.textContent = 'Foto Ulang';
    if (galLbl) galLbl.textContent = sourceName === 'File' ? 'Ganti File' : 'Ganti Galeri';
    document.getElementById('camera-file-name').textContent = `Bukti (${sourceName}): ${file.name}`;

    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = (e) => {
        if (currentSeq !== cameraScanSeq) return;
        if (imgPreview) {
          imgPreview.src = e.target.result;
          imgPreview.style.display = 'block';
        }
        analyzeReceiptWithAI(file, sourceName, currentSeq)
          .finally(() => { void checkCameraDuplicateReceipt(currentSeq); });
      };
      reader.readAsDataURL(file);
    } else {
      if (imgPreview) {
        imgPreview.src = '';
        imgPreview.style.display = 'none';
      }
      analyzeReceiptWithAI(file, sourceName, currentSeq)
        .finally(() => { void checkCameraDuplicateReceipt(currentSeq); });
    }
  };

  document.getElementById('btn-source-camera')?.addEventListener('click', () => {
    inputCapture?.click();
  });

  document.getElementById('btn-source-gallery')?.addEventListener('click', () => {
    inputGallery?.click();
  });

  // Nota PDF / file lain: langsung ke file browser, tanpa opsi kamera.
  const inputFile = document.getElementById('camera-file-file');
  document.getElementById('btn-source-file')?.addEventListener('click', () => {
    inputFile?.click();
  });

  inputFile?.addEventListener('change', () => {
    if (inputFile.files.length > 0) {
      handleSelectedFile(inputFile.files[0], 'File');
    }
  });

  document.getElementById('btn-retake-camera')?.addEventListener('click', () => {
    inputCapture?.click();
  });

  document.getElementById('btn-regallery-camera')?.addEventListener('click', () => {
    inputGallery?.click();
  });

  document.getElementById('btn-clear-camera-file')?.addEventListener('click', () => {
    resetCameraFilePreview();
  });

  inputCapture?.addEventListener('change', () => {
    if (inputCapture.files.length > 0) {
      handleSelectedFile(inputCapture.files[0], 'Kamera');
    }
  });

  inputGallery?.addEventListener('change', () => {
    // Beberapa nota sekaligus dari galeri → tampilkan daftar multi (pola yang
    // sama dengan Bulk Input), bukan form satu nota.
    if (inputGallery.files.length > 1) {
      if (typeof window.startMultiNotaFromQuick === 'function') {
        window.startMultiNotaFromQuick(Array.from(inputGallery.files));
      }
      return;
    }
    if (inputGallery.files.length > 0) {
      handleSelectedFile(inputGallery.files[0], 'Galeri');
    }
  });

  const btnInpCamera = document.getElementById('btn-input-camera');
  if (btnInpCamera) btnInpCamera.onclick = handleOpenCamera;

  const camAmountInput = document.getElementById('camera-amount-input');
  attachSmartAmountInput(camAmountInput);
  camAmountInput?.addEventListener('input', () => {
    cameraUserTouched.amount = Boolean(camAmountInput.value.trim());
    setCameraAiPill('amount', false);
  });

  const camNotesInput = document.getElementById('camera-notes-input');
  camNotesInput?.addEventListener('input', () => {
    cameraUserTouched.notes = Boolean(camNotesInput.value.trim());
  });

  document.getElementById('btn-camera-open-date')?.addEventListener('click', () => {
    const curDate = document.getElementById('camera-date-select')?.value || getTodayDateStr();
    if (curDate) {
      const d = new Date(curDate + 'T00:00:00');
      calendarViewYear = d.getFullYear();
      calendarViewMonth = d.getMonth();
    }
    datePickerTarget = 'camera';
    renderInteractiveDatePicker();
    openModal('modal-date-picker');
  });

  document.querySelectorAll('#camera-cat-grid .cat-btn').forEach(btn => {
    btn.onclick = () => {
      cameraUserTouched.category = true;
      setCameraAiPill('cat', false);
      setCameraCategory(btn.dataset.cat);
      if (btn.dataset.cat === 'UPD' || btn.dataset.cat === 'Upah Perjalanan Dinas') {
        openQuickUpdPopup('camera');
      }
    };
  });

  document.getElementById('btn-trigger-camera-wo')?.addEventListener('click', () => {
    openWoPickerFor('camera', 'modal-camera');
  });

  document.getElementById('btn-cancel-camera').onclick = () => closeModal('modal-camera');
  document.getElementById('btn-close-camera-x')?.addEventListener('click', () => closeModal('modal-camera'));

  document.getElementById('btn-save-camera').onclick = async () => {
    const saveBtn = document.getElementById('btn-save-camera');
    // Mode banyak-nota aktif di Catat Cepat → simpan parsial per nota (bulk).
    const quickMulti = document.getElementById('multi-nota-list');
    if (quickMulti && quickMulti.style.display !== 'none' && quickMulti.querySelector('.multi-card')) {
      await window.__multiSaveAll?.();
      return;
    }
    const amount = parseAmountShorthand(document.getElementById('camera-amount-input').value);
    if (!amount || parseInt(amount) <= 0) {
      void showAppNotice('Masukkan nominal pengeluaran terlebih dahulu.');
      document.getElementById('camera-amount-input')?.focus();
      return;
    }

    const dateVal = document.getElementById('camera-date-select').value || getTodayDateStr();
    const day = currentDays.find(d => d.date === dateVal);
    const categoryVal = document.getElementById('camera-cat-select').value || 'Fuel';
    const notesVal = document.getElementById('camera-notes-input').value.trim();

    const declaredInfo = window.getDeclaredDateInfo?.(dateVal);
    const isStBound = Boolean(day && currentSt && !declaredInfo);
    const woNumberVal = document.getElementById('camera-wo-input').value.trim() || (day ? day.wo_number : '');
    const cameraFields = {
      date: dateVal,
      category: categoryVal,
      amount,
      keterangan: notesVal,
      wo_number: woNumberVal,
    };
    if (isStBound) {
      cameraFields.st_id = currentSt.id;
      cameraFields.daily_plan_id = day.id;
    } else {
      cameraFields.is_non_st = '1';
    }
    // User sudah mengetik "lanjut" pada peringatan nota ganda untuk file ini.
    if (selectedDuplicateAck) cameraFields.allow_duplicate = '1';

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Menyimpan...';
    }

    try {
      await saveExpenseWithOfflineFallback({
        endpoint: '/api/expenses',
        fields: cameraFields,
        receiptFile: selectedCameraFile,
        meta: {
          date: dateVal,
          category: categoryVal,
          amount,
          keterangan: notesVal,
          wo_number: woNumberVal,
          st_number: isStBound ? currentSt?.st_number : '',
          is_non_st: !isStBound,
        }
      });

      closeModal('modal-camera');
      selectedDuplicateAck = 0;
      await refreshActiveViewAfterExpenseChange();
    } catch (err) {
      void showAppNotice(err?.message || 'Gagal menyimpan pengeluaran.');
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = '💾 Simpan';
      }
    }
  };

  // Manual Modal
  const btnInpManual = document.getElementById('btn-input-manual');
  if (btnInpManual) {
    btnInpManual.onclick = () => {
      const selectedBtn = document.querySelector('#manual-cat-grid .cat-btn.selected');
      if (selectedBtn) selectedManualCategory = selectedBtn.dataset.cat;

      const activeQuickDate = document.getElementById('quick-input-date')?.value || getTodayDateStr();
      updateManualDateLabel(activeQuickDate);

      document.getElementById('manual-amount').value = '';
      document.getElementById('manual-notes').value = '';
      
      const matchingDay = currentDays.find(d => d.date === activeQuickDate) || currentDays[0];
      const defaultWo = matchingDay ? (matchingDay.wo_number || '') : '';
      applySelectedWoToManual(defaultWo, defaultWo ? `WO #${defaultWo}` : '');
      
      clearManualReceiptFile();
      openModal('modal-manual');
    };
  }

  attachSmartAmountInput(document.getElementById('manual-amount'));

  document.getElementById('btn-manual-open-date')?.addEventListener('click', () => {
    const curDate = document.getElementById('manual-date-select')?.value || getTodayDateStr();
    if (curDate) {
      const d = new Date(curDate + 'T00:00:00');
      calendarViewYear = d.getFullYear();
      calendarViewMonth = d.getMonth();
    }
    datePickerTarget = 'manual';
    renderInteractiveDatePicker();
    openModal('modal-date-picker');
  });

  const manualFileCamera = document.getElementById('manual-file-camera');
  const manualFileGallery = document.getElementById('manual-file-gallery');
  document.getElementById('btn-manual-source-camera')?.addEventListener('click', () => manualFileCamera?.click());
  document.getElementById('btn-manual-source-gallery')?.addEventListener('click', () => manualFileGallery?.click());
  manualFileCamera?.addEventListener('change', () => {
    if (manualFileCamera.files.length > 0) setManualReceiptFile(manualFileCamera.files[0], 'Foto Langsung');
  });
  manualFileGallery?.addEventListener('change', () => {
    if (manualFileGallery.files.length > 0) setManualReceiptFile(manualFileGallery.files[0], 'Galeri / File');
  });
  document.getElementById('btn-manual-clear-file')?.addEventListener('click', clearManualReceiptFile);

  document.getElementById('btn-cancel-manual').onclick = () => closeModal('modal-manual');

  document.querySelectorAll('#manual-cat-grid .cat-btn').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('#manual-cat-grid .cat-btn').forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
      selectedManualCategory = btn.dataset.cat;
      if (selectedManualCategory === 'UPD' || selectedManualCategory === 'Upah Perjalanan Dinas') {
        openQuickUpdPopup('manual');
      }
    };
  });

  // Toggle UPD Menginap vs Tidak Menginap di Modal Atur WO
  document.getElementById('btn-upd-overnight')?.addEventListener('click', () => {
    const rate = getUpdOvernightRate();
    document.getElementById('input-wo-upd').value = String(rate);
    updateUpdSegButtons(rate);
  });

  document.getElementById('btn-upd-daily')?.addEventListener('click', () => {
    const rate = getUpdDailyRate();
    document.getElementById('input-wo-upd').value = String(rate);
    updateUpdSegButtons(rate);
  });

  document.getElementById('input-wo-upd')?.addEventListener('change', (e) => {
    updateUpdSegButtons(e.target.value);
  });

  document.getElementById('btn-save-manual').onclick = async () => {
    if (!selectedManualCategory) {
      void showAppNotice('Pilih kategori terlebih dahulu.');
      return;
    }

    const amount = parseAmountShorthand(document.getElementById('manual-amount').value);
    if (!amount || parseInt(amount) <= 0) {
      void showAppNotice('Masukkan nominal yang valid');
      return;
    }

    const dateVal = document.getElementById('manual-date-select').value || getTodayDateStr();
    const woVal = document.getElementById('manual-wo').value.trim();
    const notesVal = document.getElementById('manual-notes').value.trim();

    if (!woVal && !notesVal) {
      void showAppNotice('Keterangan wajib diisi jika belum ada WO.');
      return;
    }

    const day = currentDays.find(d => d.date === dateVal);
    const declaredInfo = window.getDeclaredDateInfo?.(dateVal);
    const isStBound = Boolean(day && currentSt && !declaredInfo);
    const manualFields = {
      date: dateVal,
      category: selectedManualCategory,
      amount,
      wo_number: woVal,
      keterangan: notesVal,
    };
    if (isStBound) {
      manualFields.st_id = currentSt.id;
      manualFields.daily_plan_id = day.id;
    } else {
      manualFields.is_non_st = '1';
    }

    const saveBtn = document.getElementById('btn-save-manual');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Menyimpan...'; }

    try {
      await saveExpenseWithOfflineFallback({
        endpoint: '/api/expenses',
        fields: manualFields,
        receiptFile: manualSelectedFile,
        meta: {
          date: dateVal,
          category: selectedManualCategory,
          amount,
          keterangan: notesVal,
          wo_number: woVal,
          st_number: isStBound ? currentSt?.st_number : '',
          is_non_st: !isStBound,
        }
      });
      closeModal('modal-manual');
      await refreshActiveViewAfterExpenseChange();
    } catch (err) {
      void showAppNotice('Gagal menyimpan: ' + (err?.message || 'Terjadi kesalahan.'));
    } finally {
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Simpan'; }
    }
  };

  const updateSettingsAccountCard = (userObj) => {
    const avatarEl = document.getElementById('settings-user-avatar');
    const nameEl = document.getElementById('settings-user-name');
    const metaEl = document.getElementById('settings-user-meta');
    if (!userObj) return;

    const rawName = (userObj.fullname || '').trim();
    const validName = rawName && rawName !== 'Mekanik Lapangan' && !/^BP\//i.test(rawName) ? rawName : '';
    const nrp = (userObj.nrp || userObj.bp_login || userObj.username || '').trim();
    const dept = (userObj.dept || '').trim();
    const displayName = validName || nrp || 'Mekanik';

    if (nameEl) nameEl.textContent = displayName;
    if (metaEl) {
      const parts = [];
      if (nrp) parts.push(`NRP ${nrp}`);
      if (dept) parts.push(dept);
      metaEl.textContent = parts.length > 0 ? parts.join(' • ') : 'Akun terhubung';
    }
    if (avatarEl) {
      const words = displayName.split(/\s+/).filter(Boolean);
      const initials = words.length >= 2
        ? (words[0][0] + words[1][0]).toUpperCase()
        : displayName.slice(0, 2).toUpperCase();
      avatarEl.textContent = initials || 'BP';
    }
  };

  const THEME_PRESETS = [
    {
      id: 'bp-official',
      name: 'Bina Pertiwi',
      subtitle: 'Navy & Biru Logo',
      primary: '#1a2450',
      secondary: '#0058a8',
      accentDot: '#20aa4a',
      metaColor: '#1a2450'
    },
    {
      id: 'emerald',
      name: 'Emerald Forest',
      subtitle: 'Hijau Tenang',
      primary: '#065f46',
      secondary: '#059669',
      accentDot: '#34d399',
      metaColor: '#065f46'
    },
    {
      id: 'slate',
      name: 'Midnight Slate',
      subtitle: 'Monokrom Elegan',
      primary: '#0f172a',
      secondary: '#334155',
      accentDot: '#94a3b8',
      metaColor: '#0f172a'
    },
    {
      id: 'indigo',
      name: 'Royal Indigo',
      subtitle: 'Modern FinTech',
      primary: '#312e81',
      secondary: '#4f46e5',
      accentDot: '#a5b4fc',
      metaColor: '#312e81'
    },
    {
      id: 'ocean',
      name: 'Ocean Cyan',
      subtitle: 'Biru Segar',
      primary: '#0c4a6e',
      secondary: '#0284c7',
      accentDot: '#38bdf8',
      metaColor: '#0c4a6e'
    },
    {
      id: 'orange',
      name: 'Classic Orange',
      subtitle: 'Tema Sebelumnya',
      primary: '#f25c05',
      secondary: '#c84400',
      accentDot: '#fed7aa',
      metaColor: '#f25c05'
    }
  ];

  const getSavedThemeId = () => {
    try {
      const saved = localStorage.getItem('st_theme') || 'bp-official';
      return THEME_PRESETS.some((t) => t.id === saved) ? saved : 'bp-official';
    } catch {
      return 'bp-official';
    }
  };

  const applyAppTheme = (themeId, persist = true) => {
    const preset = THEME_PRESETS.find((t) => t.id === themeId) || THEME_PRESETS[0];
    if (preset.id === 'bp-official') {
      document.documentElement.removeAttribute('data-theme');
    } else {
      document.documentElement.setAttribute('data-theme', preset.id);
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', preset.metaColor);
    if (persist) {
      try { localStorage.setItem('st_theme', preset.id); } catch {}
    }
  };

  applyAppTheme(getSavedThemeId(), false);

  const renderSettingsPage = () => {
    updateSettingsAccountCard(window.getStUser?.());
    fetch('/api/user/bp-account')
      .then((r) => (r.ok ? r.json() : null))
      .then((freshUser) => {
        if (!freshUser || !freshUser.id) return;
        updateSettingsAccountCard(freshUser);
        try {
          const cur = window.getStUser?.() || {};
          if (Number(cur.id) === Number(freshUser.id)) {
            localStorage.setItem('st_user', JSON.stringify({ ...cur, ...freshUser }));
          }
        } catch {}
      })
      .catch(() => {});

    const dailyInput = document.getElementById('setting-upd-daily');
    const overnightInput = document.getElementById('setting-upd-overnight');
    if (dailyInput) dailyInput.value = getUpdDailyRate().toLocaleString('id-ID');
    if (overnightInput) overnightInput.value = getUpdOvernightRate().toLocaleString('id-ID');
    updateUpdRateLabels();
    void syncUpdRatesFromServer();
    void initExportStSection();
  };

  const setTopNavActive = (activeId) => {
    ['btn-st-list', 'btn-lembur-page'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('active', id === activeId);
    });
  };

  let currentInlinePage = 'home';
  const inlinePageScrollState = {};

  const getInlineSectionConfig = () => ({
    home: { el: document.querySelector('.main-content'), display: 'block' },
    review: { el: document.getElementById('review-inline-section'), display: 'block' },
    st: { el: document.getElementById('st-inline-section'), display: 'flex' },
    pengajuan: { el: document.getElementById('pengajuan-inline-section'), display: 'block' },
    lembur: { el: document.getElementById('lembur-inline-section'), display: 'block' },
    wo: { el: document.getElementById('wo-inline-section'), display: 'flex' },
    settings: { el: document.getElementById('settings-inline-section'), display: 'block' },
  });

  window.getCurrentInlinePage = () => currentInlinePage;

  const showInlinePage = (pageName, options = {}) => {
    const sections = getInlineSectionConfig();
    const prevCfg = sections[currentInlinePage];
    if (prevCfg?.el && prevCfg.el.style.display !== 'none') {
      inlinePageScrollState[currentInlinePage] = {
        scrollTop: prevCfg.el.scrollTop || 0,
        windowY: window.scrollY || 0,
      };
    }

    currentInlinePage = pageName;
    try { window.setStSetting('st_active_page', pageName); } catch {}
    try { window.setStSetting('st_page_ts', String(Date.now())); } catch {}

    Object.values(sections).forEach((cfg) => {
      if (cfg.el) cfg.el.style.display = 'none';
    });

    document.getElementById('nav-tab-home')?.classList.toggle('active', pageName === 'home');
    document.getElementById('nav-tab-review')?.classList.toggle('active', pageName === 'review');
    document.getElementById('nav-tab-settings')?.classList.toggle('active', pageName === 'settings');
    document.getElementById('nav-tab-lembur')?.classList.toggle('active', pageName === 'lembur');
    setTopNavActive(
      (pageName === 'st' || pageName === 'pengajuan')
        ? 'btn-st-list'
        : pageName === 'lembur'
          ? 'btn-lembur-page'
          : null
    );

    const targetCfg = sections[pageName];
    if (!targetCfg?.el) return;
    if (pageName === 'settings') renderSettingsPage();
    targetCfg.el.style.display = targetCfg.display;

    if (options.preserveScroll) {
      const saved = inlinePageScrollState[pageName] || { scrollTop: 0, windowY: 0 };
      targetCfg.el.scrollTop = saved.scrollTop;
      if (saved.windowY > 0) window.scrollTo(0, saved.windowY);
      requestAnimationFrame(() => {
        targetCfg.el.scrollTop = saved.scrollTop;
        if (saved.windowY > 0) window.scrollTo(0, saved.windowY);
      });
    } else {
      targetCfg.el.scrollTop = 0;
    }
  };
  window.showInlinePage = showInlinePage;

  document.getElementById('nav-tab-settings')?.addEventListener('click', () => {
    showInlinePage('settings');
  });
  document.getElementById('nav-tab-lembur')?.addEventListener('click', () => openLemburPage());
  document.getElementById('btn-entry-quick')?.addEventListener('click', () => {
    setCatatMode('quick', { animate: true });
  });
  document.getElementById('btn-entry-bulk')?.addEventListener('click', () => {
    setCatatMode('bulk', { animate: true, syncFromQuick: true });
  });

  ['setting-upd-daily', 'setting-upd-overnight'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', () => {
        const raw = el.value.replace(/\D/g, '');
        el.value = raw ? parseInt(raw, 10).toLocaleString('id-ID') : '';
      });
    }
  });

  document.getElementById('btn-save-upd-settings')?.addEventListener('click', async () => {
    const dailyVal = parseInt((document.getElementById('setting-upd-daily')?.value || '').replace(/\D/g, ''), 10);
    const overnightVal = parseInt((document.getElementById('setting-upd-overnight')?.value || '').replace(/\D/g, ''), 10);
    const fb = document.getElementById('settings-upd-feedback');
    const showFb = (text) => {
      if (!fb) return;
      fb.textContent = text;
      fb.style.display = 'block';
      setTimeout(() => { fb.style.display = 'none'; }, 4000);
    };
    if (!(dailyVal >= 1000) || !(overnightVal >= 1000)) {
      showFb('⚠️ Tarif tidak valid. Isi angka minimal 1.000.');
      return;
    }
    try {
      const res = await fetch('/api/settings/upd', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ daily: dailyVal, overnight: overnightVal })
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showFb(`⚠️ Gagal menyimpan ke server: ${err.error || res.status}. Tarif disimpan di perangkat saja.`);
        saveUpdRates(dailyVal, overnightVal);
        refreshSettingsUpdFields();
        return;
      }
      const info = await res.json();
      applyUpdRates(info);
      refreshSettingsUpdFields();
      showFb(`✅ Tersimpan di server: Lokal ${fmtRupiah(getUpdDailyRate())} | Menginap ${fmtRupiah(getUpdOvernightRate())}`);
    } catch {
      saveUpdRates(dailyVal, overnightVal);
      refreshSettingsUpdFields();
      showFb('⚠️ Offline. Tarif disimpan di perangkat dan akan dipakai saat membuat UPD.');
    }
  });

  document.getElementById('btn-reset-upd-settings')?.addEventListener('click', async () => {
    const fb = document.getElementById('settings-upd-feedback');
    const showFb = (text) => {
      if (!fb) return;
      fb.textContent = text;
      fb.style.display = 'block';
      setTimeout(() => { fb.style.display = 'none'; }, 4000);
    };
    try {
      const res = await fetch('/api/settings/upd', { method: 'DELETE' });
      if (!res.ok) throw new Error(String(res.status));
      const info = await res.json();
      applyUpdRates(info);
      refreshSettingsUpdFields();
      showFb(`↺ Kembali ke ${updRateSourceLabel(info)}: Lokal ${fmtRupiah(getUpdDailyRate())} | Menginap ${fmtRupiah(getUpdOvernightRate())}`);
    } catch {
      const saved = saveUpdRates(getUpdDailyRate(), getUpdOvernightRate());
      refreshSettingsUpdFields();
      showFb(`↺ Gagal menghubungi server. Tarif perangkat tetap ${fmtRupiah(saved.daily)} & ${fmtRupiah(saved.overnight)}.`);
    }
  });


  document.querySelector('.brand-wrap')?.addEventListener('click', () => {
    showInlinePage('home');
  });

  // ST Picker Handlers (Inline Page)
  document.getElementById('btn-pwa-refresh')?.addEventListener('click', async () => {
    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        await reg?.update().catch(() => {});
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch {}
    window.location.reload();
  });

  document.getElementById('btn-st-list').onclick = async () => {
    renderStPickerList(Array.isArray(cachedStPickerList) ? cachedStPickerList : []);
    if (typeof filterStPicker === 'function') filterStPicker(currentStMainTab);
    showInlinePage('st');
    try {
      const [sts, pengRes] = await Promise.all([
        window.stOffline
          ? window.stOffline.fetchJsonWithCache('/api/st', 'st_list').then(r => r.data)
          : fetch('/api/st').then(async (r) => {
              if (!r.ok) throw new Error('HTTP ' + r.status);
              return r.json();
            }),
        fetch('/api/pengajuan-st').catch(() => null)
      ]);
      if (pengRes && pengRes.ok) {
        const pengData = await pengRes.json();
        cachedPengajuanList = Array.isArray(pengData.items) ? pengData.items : [];
        pengajuanProfileCache = pengData.profile || null;
        pengajuanFormSchemaCache = pengData.form_schema || null;
      }
      renderStPickerList(Array.isArray(sts) ? sts : []);
      if (typeof filterStPicker === 'function') filterStPicker(currentStMainTab);
    } catch {}
  };

  document.getElementById('btn-open-pengajuan-form')?.addEventListener('click', () => {
    openPengajuanForm(null);
  });
  initPengajuanModule();

  // Master WO Search Handlers dari tombol icon header
  document.getElementById('btn-master-wo')?.addEventListener('click', () => {
    openWoPickerFor('header-search');
  });

  // Nav Tab Home: tampilkan Rincian ST & sembunyikan halaman lain
  document.getElementById('nav-tab-home')?.addEventListener('click', () => {
    showInlinePage('home');
  });

  document.getElementById('btn-close-st-picker')?.addEventListener('click', () => {
    showInlinePage('home');
  });

  // Edit WO Modal
  const closeEditWo = () => closeModal('modal-edit-wo');
  document.getElementById('btn-cancel-edit-wo').onclick = closeEditWo;
  document.getElementById('btn-back-edit-wo')?.addEventListener('click', closeEditWo);

  // Trigger buka Full WO List Modal dari Card WO di Atur WO
  document.getElementById('btn-trigger-wo-list')?.addEventListener('click', () => {
    openWoPickerFor('edit-day', 'modal-edit-wo');
  });

  // Trigger buka Full WO List dari Input Manual
  document.getElementById('btn-trigger-manual-wo')?.addEventListener('click', () => {
    openWoPickerFor('manual', 'modal-manual');
  });

  document.getElementById('btn-back-full-wo')?.addEventListener('click', closeWoPickerAndReturn);

  document.getElementById('btn-close-full-wo')?.addEventListener('click', closeWoPickerAndReturn);

  document.getElementById('full-wo-search')?.addEventListener('input', (e) => {
    renderFullWoPickerList(e.target.value);
  });

  // Swipe gesture untuk menutup Modal Full WO List
  const fullWoSheet = document.querySelector('#modal-full-wo-list .modal-sheet');
  if (fullWoSheet) {
    let touchStartX = 0, touchStartY = 0, touchDeltaX = 0, touchDeltaY = 0;
    fullWoSheet.addEventListener('touchstart', (e) => {
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      touchDeltaX = 0;
      touchDeltaY = 0;
    }, { passive: true });
    fullWoSheet.addEventListener('touchmove', (e) => {
      touchDeltaX = e.touches[0].clientX - touchStartX;
      touchDeltaY = e.touches[0].clientY - touchStartY;
    }, { passive: true });
    fullWoSheet.addEventListener('touchend', () => {
      if (Math.abs(touchDeltaX) > 75 && Math.abs(touchDeltaX) > Math.abs(touchDeltaY) * 1.3) {
        showInlinePage('home');
      }
    }, { passive: true });
  }

  // Duplicate #modal-edit-wo horizontal swipe listener removed; handled globally by initGlobalModalSwipeGestures

  document.getElementById('btn-save-edit-wo').onclick = async () => {
    if (!activeEditingDayId) return;
    const updVal = parseInt(document.getElementById('input-wo-upd').value, 10);
    if (!Number.isFinite(updVal) || updVal < 0) {
      void showAppNotice('Nominal UPD harian tidak valid.');
      return;
    }

    const saveBtn = document.getElementById('btn-save-edit-wo');
    const oldText = saveBtn ? saveBtn.textContent : '';
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Menyimpan...';
    }

    try {
      const res = await fetch(`/api/daily-plan/${activeEditingDayId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          wo_number: document.getElementById('input-wo-number').value.trim(),
          customer: document.getElementById('input-wo-customer').value.trim(),
          job_description: document.getElementById('input-wo-desc').value.trim(),
          upd_amount: updVal
        })
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        void showAppNotice('Gagal update WO harian: ' + (errJson.error || res.statusText));
        return;
      }

      closeModal('modal-edit-wo');
      await loadStDetail(currentSt.id);
    } catch (err) {
      console.error('Error save edit wo:', err);
      void showAppNotice('Terjadi kesalahan koneksi saat menyimpan WO.');
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = oldText;
      }
    }
  };

  // Split & Bulk Input Modal
  let splitSelectedFile = null;
  let splitScanSeq = 0;
  // Keterangan singkat hasil pembacaan nota ("Tol", "Parkir", "Tambal Ban").
  // Dipakai sebagai keterangan semua baris; kosong = pakai nama kategori.
  let splitAiLabel = null;

  const setSplitAiStatus = (msg, tone = 'neutral') => {
    const el = document.getElementById('split-ai-status');
    if (!el) return;
    if (tone === 'reset' || !msg) { el.style.display = 'none'; el.textContent = ''; return; }
    const styles = {
      loading: { bg: 'var(--bp-orange-light)', border: 'var(--bp-orange-border)', color: 'var(--bp-orange-deep)' },
      success: { bg: '#f0fdf4', border: '#bbf7d0', color: '#166534' },
      neutral: { bg: '#f8fafc', border: '#cbd5e1', color: '#334155' },
    };
    const st = styles[tone] || styles.neutral;
    el.style.display = 'block';
    el.style.background = st.bg;
    el.style.borderColor = st.border;
    el.style.color = st.color;
    el.textContent = msg;
  };

  const fillSplitTotal = (value) => {
    const el = document.getElementById('split-total');
    if (!el || !(value > 0)) return;
    el.value = formatNumberInputWithDots(String(value));
    el.dispatchEvent(new Event('input'));
    // Ditandai sesudah dispatch: handler input menandainya sebagai "diketik user".
    splitAmountAiFilled = true;
  };

  const clearSplitTotalIfAiFilled = () => {
    if (!splitAmountAiFilled) return;
    splitAmountAiFilled = false;
    const el = document.getElementById('split-total');
    if (!el) return;
    el.value = '';
    el.dispatchEvent(new Event('input'));
  };

  // Nota di Bulk Input dibaca AI persis seperti Catat Cepat: nominal total,
  // kategori, dan tanggal diisi otomatis, sisanya tetap bisa diedit manual.
  const analyzeSplitReceipt = async (file, sourceName) => {
    splitScanSeq += 1;
    const scanSeq = splitScanSeq;
    if (!file) return;
    const isPdfFile = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
    if (!String(file.type || '').startsWith('image/') && !isPdfFile) {
      setSplitAiStatus('📄 File non-gambar terpasang. Isi nominal, kategori, dan tanggal manual.');
      return;
    }
    if (!navigator.onLine) {
      setSplitAiStatus('📡 Mode offline. Isi nominal, kategori, dan tanggal manual.');
      return;
    }
    let activeSession = window.getStSession();
    if (!activeSession?.aiEnabled && navigator.onLine) {
      activeSession = await window.refreshStSessionMeta?.() || window.getStSession();
    }
    if (activeSession && activeSession.aiEnabled === false) {
      setSplitAiStatus('🔍 Pembacaan otomatis sedang nonaktif. Isi nominal, kategori, dan tanggal manual.');
      return;
    }

    setSplitAiStatus(isPdfFile ? '🔍 Membaca PDF nota...' : '🔍 Membaca nota...', 'loading');
    try {
      let fileList = [file];
      if (isPdfFile) {
        let pdfFiles = null;
        for (const width of [2200, 1600, 1100]) {
          try {
            pdfFiles = await window.ReceiptPdfRender.receiptPageFiles(file, { maxWidth: width, quality: 0.92 });
            if (scanSeq !== splitScanSeq) return;
            if (pdfFiles?.length) break;
          } catch (renderErr) {
            console.warn(`Bulk: render halaman PDF gagal pada lebar ${width}:`, renderErr);
            pdfFiles = null;
          }
        }
        if (!pdfFiles?.length) {
          setSplitAiStatus('📄 PDF tidak bisa dibuka di perangkat ini. Isi nominal, kategori, dan tanggal manual.');
          return;
        }
        fileList = pdfFiles;
      }

      const maxBands = fileList.length > 1 ? 1 : 3;
      const base64List = [];
      for (const scanFile of fileList) {
        const parts = await buildAiImages(scanFile, { maxWidth: 1400, quality: 0.8, maxBands });
        for (const part of parts) {
          if (base64List.length >= 3) break;
          base64List.push(part);
        }
        if (scanSeq !== splitScanSeq) return;
      }

      const parsed = await requestReceiptScan(base64List);
      if (scanSeq !== splitScanSeq) return;
      const { total, category, date, nights, checkIn, label } = normalizeReceiptScan(parsed);
      const stayStart = checkIn || date;
      // Keterangan untuk semua baris: jenis pengeluaran menurut nota, bukan nama kategori.
      splitAiLabel = label || null;
      let statusHasOutsideNotice = false;

      if (total) {
        // Nota memuat total kuitansi, jadi mode "total" yang membagi rata ke
        // tanggal terpilih — bukan nominal per hari yang akan terlipat.
        setSplitMode('total');
        const amtLabel = document.getElementById('split-amount-label');
        if (amtLabel) amtLabel.textContent = 'Nominal Total Nota (Rp)';
        fillSplitTotal(total);
      }
      if (category) setSplitCat(category, { fromScan: true });
      if (stayStart) {
        // Nota N malam: bebani check-in + (N-1) hari berikutnya, lalu total
        // dibagi N oleh updateSplitCalc. WO tiap tanggal diambil dari hari ST
        // yang bersangkutan (renderWoCards), jadi ikut menyesuaikan.
        const stayDates = buildStayDates(stayStart, nights);
        const picked = stayDates.length ? stayDates : [stayStart];
        window.__gotoSplitMonth?.(stayStart);
        window.__setSplitDates?.(picked);
        const stDateSet = new Set((currentDays || []).map((d) => d.date));
        const outside = picked.filter((iso) => !stDateSet.has(iso));
        if (outside.length) {
          // Tetap boleh disimpan sebagai Non-ST, tapi user harus tahu sebelum menekan Simpan.
          statusHasOutsideNotice = true;
          setSplitAiStatus(
            `✨ Terbaca: ${scanStatusParts([label, `Rp ${(total || 0).toLocaleString('id-ID')}`, category, formatShortDate(stayStart), nights > 1 ? `${nights} malam` : null]).join(' • ')} — ⚠️ ${outside.length} tanggal di luar periode ST (otomatis Non-ST).`,
            'success'
          );
        }
      }

      if (!total && !category && !date) {
        setSplitAiStatus(`📷 ${isPdfFile ? 'PDF' : 'Nota'} kurang jelas (${sourceName}). Lengkapi manual.`);
        return;
      }
      if (!total) {
        const readParts = scanStatusParts([label, category, date ? formatShortDate(date) : null]);
        setSplitAiStatus(`✨ Terbaca: ${readParts.join(' • ')} · nominal belum terbaca, isi manual.`, 'success');
        return;
      }
      const stayLabel = nights > 1 ? `${nights} malam` : null;
      const summary = scanStatusParts([label, `Rp ${total.toLocaleString('id-ID')}`, category, stayStart ? formatShortDate(stayStart) : null, stayLabel]);
      const perDayLabel = nights > 1 ? ` — dibagi ${nights} malam${total % nights ? ' (sisa pembulatan di hari awal)' : ''}` : ' — total dibagi ke tanggal yang dipilih';
      // Status "di luar periode ST" sudah lebih informatif; jangan ditimpa.
      if (!statusHasOutsideNotice) setSplitAiStatus(`✨ Terbaca: ${summary.join(' • ')}${perDayLabel}.`, 'success');
    } catch (err) {
      if (scanSeq !== splitScanSeq) return;
      const rawMsg = String(err?.message || '');
      const isNetworkError = /failed to fetch|network|load failed|offline|timeout|abort|terlalu lama/i.test(rawMsg);
      const reason = isNetworkError ? 'Koneksi ke layanan pembacaan gagal / sinyal hilang' : (rawMsg || 'Nota tidak terbaca');
      setSplitAiStatus(`📷 ${reason}. Silakan isi manual.`);
    }
  };

  const setSplitMode = (mode) => {
    const inp = document.getElementById('split-mode');
    if (inp) inp.value = mode;
    document.querySelectorAll('.split-mode-btn').forEach(btn => {
      const active = btn.dataset.mode === mode;
      btn.style.background = active ? '#ffffff' : 'transparent';
      btn.style.color = active ? 'var(--bp-orange-dark)' : '#64748b';
      btn.style.fontWeight = active ? '850' : '800';
      btn.style.boxShadow = active ? '0 1px 3px rgba(0,0,0,0.08)' : 'none';
    });
    const amtLabel = document.getElementById('split-amount-label');
    if (amtLabel) amtLabel.textContent = 'Nominal Per Hari (Rp)';
    const saveBtn = document.getElementById('btn-save-split');
    if (saveBtn) saveBtn.textContent = 'Simpan Bulk';
    const totalInp = document.getElementById('split-total');
    if (totalInp) totalInp.dispatchEvent(new Event('input'));
  };

  document.querySelectorAll('.split-mode-btn').forEach(btn => {
    btn.onclick = () => setSplitMode(btn.dataset.mode);
  });

  const setSplitCat = (cat, options = {}) => {
    const inp = document.getElementById('split-cat');
    if (inp) inp.value = cat;
    // Ganti kategori manual = label nota lama ("Tol") tidak relevan lagi.
    if (!options.fromScan) splitAiLabel = null;
    document.querySelectorAll('.split-cat-chip').forEach(btn => {
      btn.classList.toggle('is-selected', btn.dataset.cat === cat);
    });
    const notaSection = document.getElementById('split-nota-section');
    if (notaSection) {
      notaSection.style.display = cat === 'Upah Perjalanan Dinas' ? 'none' : '';
    }
  };

  document.querySelectorAll('.split-cat-chip').forEach(btn => {
    btn.onclick = () => {
      setSplitCat(btn.dataset.cat);
      if (btn.dataset.cat === 'UPD' || btn.dataset.cat === 'Upah Perjalanan Dinas') {
        openQuickUpdPopup('split');
      }
    };
  });

  const handleSplitFileChange = (file, options = {}) => {
    splitSelectedFile = file || null;
    const label = document.getElementById('split-nota-label');
    const preview = document.getElementById('split-img-preview');
    if (!splitSelectedFile) {
      splitScanSeq += 1;
      setSplitAiStatus('', 'reset');
      if (label) label.textContent = 'Belum ada foto nota';
      if (preview) { preview.src = ''; preview.style.display = 'none'; }
      return;
    }
    // Nota baru = nominal & keterangan nota lama tidak berlaku lagi.
    if (!options.skipScan) {
      clearSplitTotalIfAiFilled();
      splitAiLabel = null;
    }
    if (label) label.textContent = splitSelectedFile.type === 'application/pdf' || /\.pdf$/i.test(splitSelectedFile.name || '')
      ? `📄 ${splitSelectedFile.name}`
      : splitSelectedFile.name;
    if (preview && splitSelectedFile.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = (e) => {
        preview.src = e.target.result;
        preview.style.display = 'block';
      };
      reader.readAsDataURL(splitSelectedFile);
    } else if (preview) {
      preview.src = '';
      preview.style.display = 'none';
    }
    // Langsung dibaca AI tanpa dialog tambahan, sama seperti Catat Cepat.
    // Berkas yang diwarisi dari Catat Cepat sudah pernah dibaca, jadi dilewati.
    if (!options.skipScan) void analyzeSplitReceipt(splitSelectedFile, 'Bulk');
  };

  document.getElementById('btn-split-nota-camera').onclick = () => {
    document.getElementById('split-file-camera').click();
  };
  document.getElementById('btn-split-nota-gallery').onclick = () => {
    document.getElementById('split-file-gallery').click();
  };
  // Nota PDF / file lain: langsung ke file browser, tanpa opsi kamera.
  document.getElementById('btn-split-nota-file').onclick = () => {
    document.getElementById('split-file-file').click();
  };
  document.getElementById('split-file-camera').onchange = (e) => {
    const files = multiCollectFiles(e.target);
    if (files.length > 1) { multiStart(e.target); return; }
    handleSplitFileChange(e.target.files[0]);
  };
  document.getElementById('split-file-gallery').onchange = (e) => {
    const files = multiCollectFiles(e.target);
    if (files.length > 1) { multiStart(e.target); return; }
    handleSplitFileChange(e.target.files[0]);
  };
  document.getElementById('split-file-file').onchange = (e) => {
    const files = multiCollectFiles(e.target);
    if (files.length > 1) { multiStart(e.target); return; }
    handleSplitFileChange(e.target.files[0]);
  };

  // ===== MODE BANYAK NOTA =====
  // Tiap nota jadi satu baris pengeluaran (tanggal dari notanya sendiri).
  // Kategori wajib seragam; nota beda kategori di-skip dan harus diinput manual.
  // Nota hotel multi-malam dipecah per hari. Simpan parsial: yang siap langsung
  // tersimpan, sisanya ditawari isi manual (selalu ada tombol Batal).
  let multiItems = [];
  let multiScanSeq = 0;
  let multiBatchCat = '';
  let multiSaving = false;

  const multiFmtRp = (n) => `Rp ${Math.round(Number(n) || 0).toLocaleString('id-ID')}`;
  const multiFmtDate = (iso) => {
    const s = String(iso || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '-';
    const [y, m, d] = s.split('-');
    return `${d}-${m}-${y}`;
  };
  const multiIsPdf = (file) => file?.type === 'application/pdf' || /\.pdf$/i.test(file?.name || '');
  const multiFileHash = async (file) => {
    try {
      const buf = await file.arrayBuffer();
      const dig = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(dig)).map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch { return ''; }
  };

  // Baca satu nota via AI (dipakai ulang dari alur bulk klasik), dengan
  // mempertahankan urutan scan (seq) agar hasil lama tidak menimpa baru.
  const multiReadFile = async (file, seq) => {
    let fileList = [file];
    if (multiIsPdf(file)) {
      let pdfFiles = null;
      for (const width of [2200, 1600, 1100]) {
        try {
          pdfFiles = await window.ReceiptPdfRender.receiptPageFiles(file, { maxWidth: width, quality: 0.92 });
          if (pdfFiles?.length) break;
        } catch { pdfFiles = null; }
      }
      if (!pdfFiles?.length) throw new Error('PDF tidak bisa dibuka di perangkat ini.');
      fileList = pdfFiles;
    }
    const maxBands = fileList.length > 1 ? 1 : 3;
    const base64List = [];
    for (const scanFile of fileList) {
      const parts = await buildAiImages(scanFile, { maxWidth: 1400, quality: 0.8, maxBands });
      for (const part of parts) {
        if (base64List.length >= 3) break;
        base64List.push(part);
      }
    }
    if (seq !== multiScanSeq) throw Object.assign(new Error('cancelled'), { cancelled: true });
    const parsed = await requestReceiptScan(base64List);
    if (seq !== multiScanSeq) throw Object.assign(new Error('cancelled'), { cancelled: true });
    return normalizeReceiptScan(parsed);
  };

  // Scan semua nota dalam batch, BERURUTAN (bukan paralel) agar ringan di sisi
  // server dan urutan hasil stabil. Kategori batch diambil dari nota pertama
  // yang berhasil terbaca.
  const multiScanAll = async () => {
    const seq = ++multiScanSeq;
    const list = multiItems;
    let anchor = null;
    for (const item of list) {
      if (seq !== multiScanSeq) return;
      if (item.status === 'skipped') continue;
      item.status = 'reading';
      renderMultiList();
      let parsed = null;
      let lastErr = '';
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          parsed = await multiReadFile(item.file, seq);
          break;
        } catch (err) {
          if (err?.cancelled) return;
          lastErr = String(err?.message || 'Nota tidak terbaca');
          if (attempt === 0) await new Promise((r) => setTimeout(r, 800));
        }
      }
      if (seq !== multiScanSeq) return;
      if (!parsed || (!parsed.total && !parsed.date && !parsed.category)) {
        item.status = 'failed';
        item.error = lastErr || 'Nota tidak terbaca';
      } else if (anchor && parsed.category && parsed.category !== anchor) {
        item.status = 'skipped';
        item.error = `beda kategori (${parsed.category}) — input ulang manual`;
      } else if (!anchor && parsed.category) {
        anchor = parsed.category;
        multiBatchCat = anchor;
        await multiCheckServerDuplicate(item, parsed, seq);
      } else {
        await multiCheckServerDuplicate(item, parsed, seq);
      }
      renderMultiList();
    }
  };

  // Cek "sudah pernah dideklarasikan?" langsung ke server (hash file + tanggal +
  // kategori + nominal). File kembar → status duplicate (diblokir saat simpan);
  // yang mirip (tanggal+nominal sama, file beda) hanya diberi peringatan kuning.
  const multiCheckServerDuplicate = async (item, parsed, seq) => {
    item.parsed = parsed;
    item.status = 'ok';
    item.duplicateInfo = null;
    try {
      const hash = await multiFileHash(item.file);
      const body = {
        hash,
        date: parsed.checkIn || parsed.date || '',
        category: multiBatchCat || parsed.category || '',
        amount: parsed.total || 0,
      };
      const res = await fetch('/api/expenses/receipt-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (seq !== multiScanSeq) return;
      const data = await res.json().catch(() => ({}));
      if (data?.duplicate && data?.detail) {
        item.duplicateInfo = data.detail;
        if (data.detail.match_type === 'file') {
          item.status = 'duplicate';
          item.error = data.detail.error || 'Nota sudah pernah diinput';
        }
      }
    } catch { /* server cek gagal → lanjut, server masih menjaga saat simpan */ }
  };

  const multiCollectFiles = (input) => {
    const files = Array.from(input?.files || []);
    return files.filter((f) => f && (String(f.type || '').startsWith('image/') || multiIsPdf(f)));
  };

  const multiStart = async (input) => {
    const files = multiCollectFiles(input);
    if (input) input.value = '';
    if (!files.length) return;
    if (files.length === 1) {
      // Satu file: jalur lama (form bulk klasik) tetap dipakai.
      setMultiMode(false);
      handleSplitFileChange(files[0]);
      return;
    }
    setMultiMode(true);
    // Dedupe identik 100% (hash sama) — sesuai aturan anti nota ganda.
    const seen = new Set();
    multiItems = [];
    for (const f of files) {
      const hash = await multiFileHash(f);
      if (hash && seen.has(hash)) {
        multiItems.push({ file: f, status: 'skipped', error: 'identik dengan nota lain di pilihan ini', parsed: null, thumb: '' });
      } else {
        if (hash) seen.add(hash);
        multiItems.push({ file: f, status: 'pending', error: '', parsed: null, thumb: '' });
      }
    }
    multiBatchCat = '';
    renderMultiList();
    multiScanAll();
  };

  // Mode multi = sembunyikan form bulk klasik, tampilkan daftar banyak-nota.
  const setMultiMode = (on) => {
    const ids = ['split-cat-chips-grid', 'split-total', 'split-calendar-container', 'split-calc-preview', 'split-apply-all-wo-bar', 'split-days-container', 'split-nota-box'];
    ids.forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.style.display = on ? 'none' : '';
    });
    const notaSection = document.getElementById('split-nota-section');
    const label = notaSection?.querySelector('.quick-field-label');
    if (label) label.textContent = on ? '📷 Foto Nota (bisa pilih beberapa)' : '📷 Foto Nota';
    const list = document.getElementById('multi-nota-list');
    if (list) {
      if (on) {
        multiItems = [];
        multiBatchCat = '';
        renderMultiList();
        list.style.display = 'flex';
      } else {
        multiScanSeq += 1;
        list.style.display = 'none';
        list.innerHTML = '';
      }
    }
    const saveBtn = document.getElementById('btn-save-split');
    if (saveBtn && on) saveBtn.textContent = 'Simpan Nota';
    if (saveBtn && !on) saveBtn.textContent = 'Simpan Bulk';
  };
  window.__setMultiMode = setMultiMode;

  // Jalur multi-nota dari Catat Cepat: galeri multi-pilih → array File langsung.
  // Daftar multi-nota hidup di pane Bulk, jadi pane harus ikut berpindah —
  // tanpa ini layar Catat Cepat tampak kosong setelah memilih banyak nota.
  window.startMultiNotaFromQuick = (files) => {
    const list = (files || []).filter((f) => f && (String(f.type || '').startsWith('image/') || f.type === 'application/pdf'));
    if (!list.length) return;
    if (list.length === 1) { handleSelectedFile(list[0]); return; }
    if (typeof window.setCatatMode === 'function') {
      window.setCatatMode('bulk', { animate: true });
    }
    setMultiMode(true);
    multiItems = [];
    const seen = new Set();
    (async () => {
      for (const f of list) {
        const hash = await multiFileHash(f);
        if (hash && seen.has(hash)) {
          multiItems.push({ file: f, status: 'skipped', error: 'identik dengan nota lain di pilihan ini', parsed: null, thumb: '' });
        } else {
          if (hash) seen.add(hash);
          multiItems.push({ file: f, status: 'pending', error: '', parsed: null, thumb: '' });
        }
      }
      multiBatchCat = '';
      renderMultiList();
      multiScanAll();
    })();
  };

  const multiRowHtml = (item, idx) => {
    const st = item.status;
    const name = escapeHtml(item.file?.name || 'Nota');
    let thumbHtml = '<div class="multi-thumb">🧾</div>';
    if (item.thumb) thumbHtml = `<img class="multi-thumb" src="${item.thumb}" alt="">`;
    let mid = '', right = '', extra = '';
    if (st === 'pending' || st === 'reading') {
      mid = `<div class="multi-t">${name}</div><div class="multi-s">${st === 'reading' ? '🔍 membaca…' : '⏳ menunggu…'}</div>`;
    } else if (st === 'ok') {
      const p = item.parsed || {};
      mid = `<div class="multi-t">${escapeHtml(p.label || multiBatchCat || 'Nota')}</div>
        <div class="multi-s">${p.nights > 1 ? `${p.nights} malam · dipecah per hari` : '1 tanggal'}</div>
        <span class="multi-badge multi-badge--ok">✓ terbaca</span>`;
      right = `<b>${p.total ? multiFmtRp(p.total) : '—'}</b><span class="multi-d">${multiFmtDate(p.date)}</span>`;
    } else if (st === 'failed') {
      mid = `<div class="multi-t multi-t--warn">Nota tidak terbaca</div><div class="multi-s">sudah diulang otomatis 1×</div>`;
      extra = `<button type="button" class="multi-fix-btn" data-multi-fix="${idx}">Isi Manual</button>`;
    } else if (st === 'duplicate') {
      const info = item.duplicateInfo || {};
      const when = info.date ? multiFmtDate(info.date) : '';
      const amt = info.amount ? multiFmtRp(info.amount) : '';
      mid = `<div class="multi-t multi-t--warn">⚠️ Sudah pernah diinput</div>
        <div class="multi-s">${when || amt ? `${when} · ${amt} · ` : ''}sudah ada di data — tidak bisa disimpan dua kali</div>`;
      extra = '';
    } else if (st === 'skipped') {
      mid = `<div class="multi-t">${name}</div><div class="multi-s">⚠️ di-skip — ${escapeHtml(item.error || 'beda kategori')}, input ulang manual</div>`;
    }
    return `<div class="multi-row multi-row--${st}">
      ${thumbHtml}
      <div class="multi-mid">${mid}</div>
      ${right ? `<div class="multi-amt">${right}</div>` : ''}
      ${extra}
    </div>
    ${st === 'ok' ? `
    <div class="multi-sub">
      ${item.parsed?.nights > 1 ? `<span class="multi-chip">📅 ${multiFmtDate(item.parsed.checkIn || item.parsed.date)} → ${multiFmtDate(item.parsed.checkOut || '')}</span>` : ''}
      <button type="button" class="multi-wo-link ${item.woNumber ? 'is-set' : ''}" data-multi-wo="${idx}">${item.woNumber ? `WO ${escapeHtml(item.woNumber)}` : '＋ Pilih WO'}</button>
    </div>` : ''}`;
  };

  const renderMultiList = () => {
    const list = document.getElementById('multi-nota-list');
    if (!list || list.style.display === 'none') return;
    const okItems = multiItems.filter((i) => i.status === 'ok');
    const skipped = multiItems.filter((i) => i.status === 'skipped').length;
    const failed = multiItems.filter((i) => i.status === 'failed' || i.status === 'duplicate').length;
    const total = okItems.reduce((s, i) => s + (Number(i.parsed?.total) || 0), 0);
    const reading = multiItems.filter((i) => i.status === 'pending' || i.status === 'reading').length;
    let html = '';
    if (okItems.length) {
      html += `<div class="multi-card multi-summary">
        <span class="multi-chip multi-chip--cat">${escapeHtml(displayCategory(multiBatchCat || 'Hotel'))}</span>
        <div class="multi-sum-tot"><b>${multiFmtRp(total)}</b><span>${okItems.length} nota</span></div>
      </div>`;
    }
    if (skipped || failed) {
      html += `<div class="multi-card multi-notice">⚠️ ${skipped ? `${skipped} nota di-skip (beda kategori / identik)` : ''}${skipped && failed ? ' · ' : ''}${failed ? `${failed} nota perlu diisi manual` : ''}</div>`;
    }
    html += `<div class="multi-card">${multiItems.map((it, i) => multiRowHtml(it, i)).join('')}</div>`;
    if (okItems.length) {
      html += `<div class="multi-card multi-wo-card">
        <span class="multi-wo-title">Nomor WO</span>
        <button type="button" class="multi-wo-link" data-multi-wo="all">Samakan WO Semua</button>
      </div>`;
    }
    list.innerHTML = html;
    list.querySelectorAll('[data-multi-fix]').forEach((btn) => {
      btn.onclick = () => multiOpenManualForm(Number(btn.dataset.multiFix));
    });
    list.querySelectorAll('[data-multi-wo]').forEach((btn) => {
      btn.onclick = () => {
        openWoPickerFor(btn.dataset.multiWo === 'all' ? 'multi-all' : `multi-${btn.dataset.multiWo}`, 'modal-camera');
      };
    });
  };
  window.__renderMultiList = renderMultiList;

  // Popup isi manual untuk nota gagal/kembar: tanggal + nominal + keterangan.
  // Tombol Batal membuang baris ini tanpa menyimpan apa pun.
  const multiOpenManualForm = (idx) => {
    const item = multiItems[idx];
    if (!item) return;
    const wrap = document.createElement('div');
    wrap.className = 'multi-manual-backdrop';
    wrap.innerHTML = `
      <div class="multi-manual-sheet">
        <div class="multi-manual-handle"></div>
        <div class="multi-manual-ic">🧾</div>
        <h4>Isi Nota Manual</h4>
        <p class="multi-manual-sub">${escapeHtml(item.file?.name || 'Nota')} — tidak terbaca otomatis</p>
        <label>Tanggal</label>
        <input type="date" class="multi-manual-date" value="${multiBatchCat ? '' : ''}">
        <label>Nominal (Rp)</label>
        <input type="text" inputmode="numeric" class="multi-manual-amt" placeholder="0">
        <label>Keterangan</label>
        <input type="text" class="multi-manual-note" value="${escapeHtml(multiBatchCat || '')}">
        <div class="multi-manual-btns">
          <button type="button" class="multi-manual-cancel">Batal</button>
          <button type="button" class="multi-manual-save">Simpan Nota Ini</button>
        </div>
      </div>`;
    document.body.appendChild(wrap);
    wrap.querySelector('.multi-manual-cancel').onclick = () => wrap.remove();
    wrap.querySelector('.multi-manual-save').onclick = () => {
      const date = wrap.querySelector('.multi-manual-date').value;
      const amt = parseInt((wrap.querySelector('.multi-manual-amt').value || '').replace(/\D/g, ''), 10) || 0;
      const note = wrap.querySelector('.multi-manual-note').value.trim();
      if (!date || amt <= 0) {
        void showAppNotice('Isi tanggal dan nominal lebih dari 0.');
        return;
      }
      item.status = 'ok';
      item.parsed = { total: amt, category: multiBatchCat || 'Hotel', date, nights: null, checkIn: null, checkOut: null, label: note || null };
      wrap.remove();
      renderMultiList();
    };
  };
  window.__multiOpenManualForm = multiOpenManualForm;

  // Simpan parsial: kirim satu per satu; yang berhasil langsung tersimpan.
  // Nota multi-malam memakai endpoint split (1 file nota, banyak tanggal).
  const multiSaveAll = async () => {
    if (multiSaving) return;
    // Yang identik dengan data lama TIDAK boleh ikut tersimpan (server juga
    // menolak). Sisanya (ok) dikirim satu per satu.
    const ready = multiItems.filter((i) => i.status === 'ok' && i.parsed);
    if (!ready.length) {
      const dup = multiItems.filter((i) => i.status === 'duplicate').length;
      void showAppNotice(dup
        ? 'Semua nota sudah pernah diinput — tidak ada yang bisa disimpan.'
        : 'Belum ada nota yang siap disimpan.');
      return;
    }
    const cat = multiBatchCat || ready[0].parsed.category || 'Hotel';
    multiSaving = true;
    // Peta tanggal→hari ST dibangun lokal: `dayByIso` hanya ada di scope
    // render kalender, bukan di sini (dulu bikin ReferenceError → tombol simpan
    // gagal diam-diam).
    const multiDayFor = (iso) => (Array.isArray(currentDays) ? currentDays : []).find((d) => d.date === iso) || null;
    const saveBtn = document.getElementById('btn-save-split');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Menyimpan…'; }
    const results = { saved: 0, failed: [] };
    try {
      for (const item of ready) {
        const p = item.parsed;
        const date = p.checkIn || p.date;
        const nights = Number(p.nights) > 1 ? Number(p.nights) : 0;
        const day = multiDayFor(date);
        const wo = item.woNumber || day?.wo_number || '';
        const keterangan = p.label || cat;
        try {
          if (nights > 1) {
            const dates = buildStayDates(date, nights);
            const base = Math.floor(p.total / dates.length);
            const rest = p.total - base * dates.length;
            const splits = dates.map((d, i) => ({
              st_id: currentSt?.id || null,
              is_non_st: !currentSt?.id,
              daily_plan_id: multiDayFor(d)?.id || null,
              date: d,
              amount: base + (i < rest ? 1 : 0),
              wo_number: multiDayFor(d)?.wo_number || wo,
              keterangan,
            }));
            await saveExpenseWithOfflineFallback({
              endpoint: '/api/expenses/split',
              fields: { st_id: currentSt?.id || '', category: cat, splits_json: JSON.stringify(splits), keterangan },
              receiptFile: item.file,
              meta: { date, category: cat, amount: p.total, keterangan, st_number: currentSt?.st_number || '', is_non_st: !currentSt?.id },
            });
          } else {
            await saveExpenseWithOfflineFallback({
              endpoint: '/api/expenses',
              fields: {
                st_id: currentSt?.id || '',
                is_non_st: currentSt?.id ? '' : 'true',
                daily_plan_id: day?.id || '',
                date,
                category: cat,
                amount: p.total,
                keterangan,
                wo_number: wo,
              },
              receiptFile: item.file,
              meta: { date, category: cat, amount: p.total, keterangan, st_number: currentSt?.st_number || '', is_non_st: !currentSt?.id },
            });
          }
          results.saved += 1;
          item.status = 'saved';
        } catch (err) {
          if (err?.cancelled) { item.status = 'failed'; item.error = 'dibatalkan'; continue; }
          item.status = err?.code === 'DUPLICATE_RECEIPT' ? 'duplicate' : 'failed';
          item.error = err?.message || 'Gagal menyimpan';
          results.failed.push(item);
        }
        renderMultiList();
      }
    } finally {
      multiSaving = false;
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Simpan Nota'; }
    }
    if (results.saved) await refreshActiveViewAfterExpenseChange();
    if (!results.failed.length) {
      closeModal('modal-camera');
      showRealtimeToast(`✅ ${results.saved} nota tersimpan.`, 'success');
      return;
    }
    const failedNames = results.failed.map((i) => `• ${i.file?.name || 'Nota'} — ${i.error || 'gagal'}`).join('\n');
    const proceed = await showAppConfirm({
      title: `${results.saved} nota tersimpan`,
      message: `${results.saved ? 'Yang berhasil sudah masuk.\n\n' : ''}Belum tersimpan:\n${failedNames}\n\nIsi manual sekarang?`,
      confirmText: 'Isi Manual',
      cancelText: 'Batal',
    });
    if (!proceed) return;
    const first = multiItems.findIndex((i) => i.status === 'failed' || i.status === 'duplicate');
    if (first >= 0) multiOpenManualForm(first);
  };
  window.__multiSaveAll = multiSaveAll;

  // WO dipilih dari picker (inline page). Nilai disimpan per item, render ulang.
  window.__multiApplyWoOne = (idx, woNum) => {
    const item = multiItems[idx];
    if (!item) return;
    item.woNumber = woNum || '';
    renderMultiList();
  };
  window.__multiApplyWoAll = (woNum) => {
    multiItems.forEach((i) => { if (i.status === 'ok') i.woNumber = woNum || ''; });
    renderMultiList();
  };

  window.__initBulkPaneFresh = ({ syncFromQuick = false } = {}) => {
    setSplitMode('bulk');
    splitScanSeq += 1;
    setSplitAiStatus('', 'reset');
    setMultiMode(false);
    const quickCat = document.getElementById('camera-cat-select')?.value;
    const initialCat = (syncFromQuick && cameraUserTouched?.category && quickCat) ? quickCat : 'Hotel';
    setSplitCat(initialCat);
    renderSplitDaysList();
    const totalEl = document.getElementById('split-total');
    if (totalEl) {
      const quickAmt = syncFromQuick ? parseAmountShorthand(document.getElementById('camera-amount-input')?.value || '') : '';
      totalEl.value = quickAmt ? formatNumberInputWithDots(String(quickAmt)) : '';
      totalEl.dispatchEvent(new Event('input'));
    }
    const camFileInp = document.getElementById('split-file-camera');
    const galFileInp = document.getElementById('split-file-gallery');
    const docFileInp = document.getElementById('split-file-file');
    if (camFileInp) camFileInp.value = '';
    if (galFileInp) galFileInp.value = '';
    if (docFileInp) docFileInp.value = '';
    handleSplitFileChange(syncFromQuick && selectedCameraFile ? selectedCameraFile : null, { skipScan: Boolean(syncFromQuick && selectedCameraFile) });
  };

  const navTabSplit = document.getElementById('nav-tab-split');
  if (navTabSplit) {
    navTabSplit.onclick = () => handleOpenCamera('bulk');
  }

  document.getElementById('btn-split-apply-all-wo')?.addEventListener('click', () => {
    openWoPickerFor('split-all', 'modal-camera');
  });

  document.getElementById('btn-cancel-split').onclick = () => closeModal('modal-camera');

  document.getElementById('btn-save-split').onclick = async () => {
    // Mode banyak-nota aktif → jalur simpan parsial (per nota).
    const multiList = document.getElementById('multi-nota-list');
    if (multiList && multiList.style.display !== 'none') {
      await multiSaveAll();
      return;
    }
    const mode = document.getElementById('split-mode')?.value || 'bulk';
    const cat = document.getElementById('split-cat').value;
    const totalAmount = parseInt((document.getElementById('split-total').value || '').replace(/\D/g, ''), 10) || 0;
    const checkedBoxes = document.querySelectorAll('.split-day-box:checked');

    if (totalAmount <= 0) {
      void showAppNotice(mode === 'bulk' ? 'Masukkan nominal per hari' : 'Masukkan nominal total kuitansi asli');
      return;
    }
    if (checkedBoxes.length === 0) {
      void showAppNotice('Pilih minimal 1 tanggal pembebanan');
      return;
    }

    // Mode total: sisa pembulatan ditaruh di tanggal paling awal supaya jumlah
    // seluruh baris tetap sama dengan total nota (800.000 / 3 tidak boleh jadi
    // 799.998). Mode bulk: nominal per hari memang sama rata.
    const splitAmounts = (() => {
      const rows = Array.from(checkedBoxes);
      const count = rows.length;
      if (mode === 'bulk') return rows.map(() => totalAmount);
      const base = Math.floor(totalAmount / count);
      const rest = totalAmount - base * count;
      return rows.map((_, idx) => base + (idx < rest ? 1 : 0));
    })();
    const splits = [];

    checkedBoxes.forEach((cb, idx) => {
      const isNonSt = cb.dataset.nonSt === '1';
      const rawDayId = cb.dataset.dayId;
      const dayId = isNonSt ? null : parseInt(rawDayId);
      const day = isNonSt ? null : currentDays.find(d => d.id === dayId);
      const customWoInp = document.querySelector(`input[data-split-wo-for="${rawDayId}"]`);
      const assignedWo = customWoInp ? customWoInp.value.trim() : (day ? (day.wo_number || '') : '');
      const amount = splitAmounts[idx];

      splits.push({
        st_id: isNonSt ? null : currentSt.id,
        is_non_st: isNonSt,
        daily_plan_id: day ? day.id : null,
        date: cb.dataset.date,
        amount,
        wo_number: assignedWo,
        keterangan: cat === 'Upah Perjalanan Dinas'
          ? (amount >= 100000 ? 'UPD FULL' : 'UPD')
          : (splitAiLabel || cat)
      });
    });

    const splitFields = {
      st_id: currentSt?.id || '',
      category: cat,
      splits_json: JSON.stringify(splits),
      keterangan: cat === 'Upah Perjalanan Dinas' ? 'UPD' : (splitAiLabel || cat),
    };
    const splitReceipt = (splitSelectedFile && cat !== 'Upah Perjalanan Dinas') ? splitSelectedFile : null;

    const saveBtn = document.getElementById('btn-save-split');
    if (saveBtn) saveBtn.disabled = true;
    try {
      await saveExpenseWithOfflineFallback({
        endpoint: '/api/expenses/split',
        fields: splitFields,
        receiptFile: splitReceipt,
        meta: {
          date: splits[0]?.date || '',
          category: cat,
          amount: splits.reduce((sum, s) => sum + Number(s.amount || 0), 0),
          keterangan: splitFields.keterangan,
          st_number: currentSt?.st_number || '',
          is_non_st: !currentSt?.id,
        }
      });
      closeModal('modal-camera');
      await refreshActiveViewAfterExpenseChange();
    } catch (err) {
      void showAppNotice(err?.message || 'Gagal menyimpan pengeluaran.');
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  };

  // Menu Review (Tab ST vs Non-ST, dikelompokkan per kategori + Indikator Per Item)
  let reviewFilterIncomplete = false;
  let reviewTab = 'st'; // 'st' | 'nonst'

  const getExpenseCompleteness = (exp, plan, stNeedsWo = true) => {
    const catLower = (exp.category || '').trim().toLowerCase();
    const needsReceipt = catLower !== 'upd' && catLower !== 'upah perjalanan dinas';
    const receiptSrc = exp.receipt_path || exp.receipt_url || '';
    const hasReceipt = !needsReceipt || !!receiptSrc;
    const hasWo = !stNeedsWo || !!(exp.wo_number || plan?.wo_number);
    const missing = [];
    if (!hasWo) missing.push('WO');
    if (!hasReceipt) missing.push('Nota');
    return {
      complete: missing.length === 0,
      missing,
      receiptSrc,
      woText: exp.wo_number || plan?.wo_number || ''
    };
  };

  const renderReviewItemRow = (exp, plan, showDateInsteadOfCategory, stNeedsWo = true) => {
    const status = getExpenseCompleteness(exp, plan, stNeedsWo);
    const dotColor = status.complete ? '#22c55e' : '#ef4444';
    const pillBg = status.complete ? '#dcfce7' : '#fee2e2';
    const pillColor = status.complete ? '#166534' : '#991b1b';
    const statusLabel = status.complete ? 'Lengkap' : `Kurang ${status.missing.join(' & ')}`;
    const primaryLabel = showDateInsteadOfCategory ? formatDateDmy(exp.date) : displayCategory(exp.category);
    const subParts = [];
    const rawDesc = (exp.keterangan || exp.description || '').trim();
    if (rawDesc && !/^Bulk\s+/i.test(rawDesc)) subParts.push(rawDesc);
    if (status.woText) subParts.push(`WO: ${status.woText}`);
    const subText = subParts.join(' • ');
    const receiptLinkHtml = status.receiptSrc
      ? ` <a href="${authUploadUrl(status.receiptSrc)}" target="_blank" rel="noopener noreferrer" data-stop-prop="1" title="Lihat Nota" style="text-decoration:none; margin-left:4px;">📷</a>`
      : '';

    const isNonSt = !!(exp._isNonSt || !exp.st_id);
    const declaredInfo = isNonSt ? window.getDeclaredDateInfo?.(exp.date) : null;
    const rowBg = declaredInfo ? '#fcf0dc' : (isNonSt ? '#fff7ed' : '#f8fafc');
    const rowBorder = declaredInfo ? '#f5d08a' : (isNonSt ? '#fdba74' : '#e2e8f0');
    const nonStBadgeHtml = isNonSt
      ? (declaredInfo
          ? ` <span title="Sudah dideklarasikan di ${escapeHtml(declaredInfo.st_number || '')}" style="font-size:9px; font-weight:800; background:#fde68a; color:#96580a; padding:1px 5px; border-radius:4px; margin-left:4px; vertical-align:middle;">🔒 Tidak bisa dideklarasikan</span>`
          : ' <span style="font-size:9px; font-weight:800; background:#ffedd5; color:#c2410c; padding:1px 5px; border-radius:4px; margin-left:4px; vertical-align:middle;">Non-ST</span>')
      : '';

    return `
      <div class="review-item-row" data-exp-id="${exp.id}" style="display:flex; justify-content:space-between; align-items:center; gap:10px; padding:8px 10px; border-radius:10px; background:${rowBg}; border:1px solid ${rowBorder}; cursor:pointer; transition:background 0.15s;">
        <div style="min-width:0; flex:1;">
          <div style="font-size:12.5px; font-weight:700; color:#0f172a; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
            ${escapeHtml(primaryLabel)}${nonStBadgeHtml}${receiptLinkHtml}
          </div>
          ${subText ? `<div style="font-size:11px; color:#64748b; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-top:1px;">${escapeHtml(subText)}</div>` : ''}
        </div>
        <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">
          <span style="font-size:12px; font-weight:700; color:#0f172a;">Rp ${Number(exp.amount || 0).toLocaleString('id-ID')}</span>
          <span title="${statusLabel}" style="display:inline-flex; align-items:center; gap:4px; font-size:10px; font-weight:700; padding:3px 7px; border-radius:999px; background:${pillBg}; color:${pillColor}; white-space:nowrap;">
            <span style="width:7px; height:7px; border-radius:50%; background:${dotColor}; display:inline-block;"></span>
            ${status.complete ? 'OK' : status.missing.join('/')}
          </span>
        </div>
      </div>
    `;
  };

  let reviewBulkMode = false;
  const reviewSelectedIds = new Set();

  const renderReviewModal = async () => {
    const container = document.getElementById('review-daily-list');
    const isNonStTab = reviewTab === 'nonst';
    if (!currentSt && !isNonStTab) {
      container.innerHTML = '<div style="padding:16px; color:var(--muted); text-align:center;">Pilih Surat Tugas terlebih dahulu.</div>';
      return;
    }
    const [stRes, expRes, unassignedRes] = await Promise.all([
      currentSt ? fetch(`/api/st/${currentSt.id}`) : Promise.resolve(null),
      currentSt ? fetch(`/api/expenses?st_id=${currentSt.id}`) : Promise.resolve(null),
      fetch('/api/expenses?unassigned=true')
    ]);
    const stData = stRes && stRes.ok ? await stRes.json() : {};
    const plans = stData.days || [];
    const stExpenses = expRes && expRes.ok ? await expRes.json() : [];
    const unassignedExpenses = unassignedRes.ok ? await unassignedRes.json() : [];
    const expenses = [
      ...stExpenses,
      ...unassignedExpenses.map(e => ({ ...e, _isNonSt: true }))
    ];
    currentExpenses = expenses;
    container.innerHTML = '';

    const stNeedsWo = isNonStTab
      ? true
      : (currentSt
          ? (stData?.wo_required !== 0 && stData?.wo_required !== false && currentSt?.wo_required !== 0 && currentSt?.wo_required !== false)
          : true);
    const planByDate = new Map(plans.map(p => [p.date, p]));
    const updExpenseDates = new Set(stExpenses.filter(e => e.category === 'Upah Perjalanan Dinas').map(e => e.date));
    let totalItems = expenses.length;
    let completeItems = 0;
    let totalAllExp = 0;
    let totalNonStExp = 0;

    expenses.forEach(e => {
      if (e._isNonSt) {
        totalNonStExp += Number(e.amount) || 0;
      } else {
        totalAllExp += Number(e.amount) || 0;
      }
      if (getExpenseCompleteness(e, planByDate.get(e.date), stNeedsWo).complete) {
        completeItems++;
      }
    });
    plans.forEach(p => {
      if (!updExpenseDates.has(p.date)) {
        totalAllExp += Number(p.upd_amount) || 0;
      }
    });

    const summaryBadge = document.getElementById('review-summary-badge');
    const progressBar = document.getElementById('review-progress-bar');
    const summarySub = document.getElementById('review-summary-sub');
    const pct = totalItems ? Math.round((completeItems / totalItems) * 100) : 0;
    if (summaryBadge) summaryBadge.textContent = `${completeItems} / ${totalItems} Item Lengkap`;
    if (progressBar) progressBar.style.width = `${pct}%`;
    if (summarySub) {
      summarySub.textContent = totalNonStExp > 0
        ? `Total ST: Rp ${totalAllExp.toLocaleString('id-ID')} • Non-ST: Rp ${totalNonStExp.toLocaleString('id-ID')}`
        : `Total pengeluaran tercatat: Rp ${totalAllExp.toLocaleString('id-ID')}`;
    }

    let renderedGroups = 0;
    const tabExpenses = isNonStTab
      ? unassignedExpenses.map(e => ({ ...e, _isNonSt: true }))
      : stExpenses;

    {
      // Group by Category
      const expByCat = new Map();
      tabExpenses.forEach(e => {
        const cat = e.category || 'Lainnya';
        if (!expByCat.has(cat)) expByCat.set(cat, []);
        expByCat.get(cat).push(e);
      });
      const updPlans = isNonStTab
        ? []
        : plans.filter(p => (Number(p.upd_amount) || 0) > 0 && !updExpenseDates.has(p.date));
      const allCats = Array.from(expByCat.keys()).sort();
      if (allCats.length === 0 && updPlans.length === 0) {
        const emptyMsg = isNonStTab
          ? 'Belum ada pengeluaran Non-ST tercatat.'
          : 'Belum ada pengeluaran ST tercatat.';
        container.innerHTML = `<div style="padding:16px; color:var(--muted); text-align:center;">${emptyMsg}</div>`;
        return;
      }

      if (updPlans.length > 0 && !reviewFilterIncomplete) {
        renderedGroups++;
        const updTotal = updPlans.reduce((s, p) => s + (Number(p.upd_amount) || 0), 0);
        const updCard = document.createElement('div');
        updCard.style.cssText = 'border:1px solid var(--bp-orange-border); border-radius:16px; padding:12px 14px; background:var(--bp-orange-light); box-shadow:0 1px 4px rgba(15,23,42,0.04);';
        updCard.innerHTML = `
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; gap:8px;">
            <strong style="font-size:13.5px; color:var(--bp-orange-dark);">💼 UPD (Uang Perjalanan Dinas)</strong>
            <span style="font-size:12.5px; font-weight:800; color:var(--bp-orange-dark); font-variant-numeric:tabular-nums;">Rp ${updTotal.toLocaleString('id-ID')}</span>
          </div>
          <div style="display:flex; flex-direction:column; gap:6px;">
            ${updPlans.map(p => {
              const updKey = `upd-${p.id}`;
              const updChecked = reviewSelectedIds.has(updKey);
              return `
              <div class="review-upd-row" data-upd-key="${updKey}" style="display:flex; justify-content:space-between; align-items:center; padding:8px 10px; border-radius:10px; background:#ffffff; border:1px solid var(--line); cursor:pointer;">
                <div style="display:flex; align-items:center; gap:8px;">
                  ${reviewBulkMode ? `<input type="checkbox" class="review-bulk-cb" ${updChecked ? 'checked' : ''} style="width:18px; height:18px; accent-color:#ef4444; flex-shrink:0; cursor:pointer;" />` : ''}
                  <div>
                    <div style="font-size:12px; font-weight:700; color:#0f172a;">${formatDmy(p.date)}</div>
                    <div style="font-size:11px; color:#64748b;">${escapeHtml(p.job_description || (Number(p.upd_amount) === getUpdOvernightRate() ? 'Menginap' : 'Lokal'))}</div>
                  </div>
                </div>
                <div style="font-size:12px; font-weight:800; color:var(--bp-orange-dark); font-variant-numeric:tabular-nums;">Rp ${(Number(p.upd_amount) || 0).toLocaleString('id-ID')}</div>
              </div>
            `;
            }).join('')}
          </div>
        `;
        container.appendChild(updCard);
      }

      allCats.forEach(cat => {
        const catExps = expByCat.get(cat) || [];
        const filteredExps = reviewFilterIncomplete
          ? catExps.filter(e => !getExpenseCompleteness(e, planByDate.get(e.date), stNeedsWo).complete)
          : catExps;

        if (filteredExps.length === 0) return;
        renderedGroups++;

        const stCatTotal = catExps.filter(e => !e._isNonSt).reduce((s, e) => s + (Number(e.amount) || 0), 0);
        const nonStCatTotal = catExps.filter(e => e._isNonSt).reduce((s, e) => s + (Number(e.amount) || 0), 0);
        const catTotalHtml = nonStCatTotal > 0 && stCatTotal === 0
          ? `<span style="font-size:12px; font-weight:800; color:#c2410c; font-variant-numeric:tabular-nums;">Non-ST Rp ${nonStCatTotal.toLocaleString('id-ID')}</span>`
          : (nonStCatTotal > 0
            ? `<div style="text-align:right;"><span style="font-size:12.5px; font-weight:800; color:#0f172a; font-variant-numeric:tabular-nums;">Rp ${stCatTotal.toLocaleString('id-ID')}</span><div style="font-size:10px; font-weight:750; color:#c2410c;">+ Non-ST Rp ${nonStCatTotal.toLocaleString('id-ID')}</div></div>`
            : `<span style="font-size:12.5px; font-weight:800; color:#0f172a; font-variant-numeric:tabular-nums;">Rp ${stCatTotal.toLocaleString('id-ID')}</span>`);
        const itemsHtml = filteredExps
          .sort((a, b) => (a.date || '').localeCompare(b.date || ''))
          .map(e => renderReviewItemRow(e, planByDate.get(e.date), true, stNeedsWo))
          .join('');

        const card = document.createElement('div');
        card.style.cssText = 'border:1px solid #e2e8f0; border-radius:16px; padding:12px 14px; background:#ffffff; box-shadow:0 1px 4px rgba(15,23,42,0.04);';
        card.innerHTML = `
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; gap:8px;">
            <strong style="font-size:13.5px; color:#0f172a;">
              <span>${stExpenseIcon(cat)} ${escapeHtml(displayCategory(cat))}</span>
              <span style="font-size:11px; font-weight:600; color:#64748b;">(${filteredExps.length} item)</span>
            </strong>
            <div style="display:flex; align-items:center; gap:8px;">
              ${catTotalHtml}
              <button type="button" class="review-cat-add-btn" data-cat="${escapeHtml(cat)}" title="Tambah ${escapeHtml(cat)}" style="width:26px; height:26px; border-radius:8px; border:1px solid #cbd5e1; background:#f8fafc; color:#0f172a; font-size:16px; font-weight:700; line-height:1; display:inline-flex; align-items:center; justify-content:center; cursor:pointer;">+</button>
            </div>
          </div>
          <div style="display:flex; flex-direction:column; gap:6px;">
            ${itemsHtml}
          </div>
        `;
        const addBtn = card.querySelector('.review-cat-add-btn');
        if (addBtn) {
          addBtn.onclick = (e) => {
            e.stopPropagation();
            const catButtons = document.querySelectorAll('#manual-cat-grid .cat-btn');
            const catBtn = Array.from(catButtons).find(b => b.dataset.cat === cat);
            if (catBtn) {
              catButtons.forEach(b => b.classList.remove('selected'));
              catBtn.classList.add('selected');
              selectedManualCategory = catBtn.dataset.cat;
            }
            if (typeof window.openQuickAddExpense === 'function') {
              window.openQuickAddExpense(getTodayDateStr());
            }
            if (cat === 'UPD' || cat === 'Upah Perjalanan Dinas') {
              openQuickUpdPopup('manual');
            }
          };
        }
        container.appendChild(card);
      });
    }

    if (renderedGroups === 0) {
      container.innerHTML = '<div style="padding:20px; color:#166534; background:#f0fdf4; border:1px solid #bbf7d0; border-radius:14px; text-align:center; font-size:12.5px; font-weight:750;">Semua item pengeluaran sudah lengkap</div>';
    }

    const updateReviewBulkUI = () => {
      const actionsEl = document.getElementById('review-bulk-actions');
      const delBtn = document.getElementById('btn-review-bulk-delete');
      if (actionsEl) actionsEl.style.display = reviewBulkMode ? 'flex' : 'none';
      if (delBtn) delBtn.textContent = `Hapus (${reviewSelectedIds.size})`;
    };

    const enterReviewBulkMode = (initialKey) => {
      reviewBulkMode = true;
      reviewSelectedIds.clear();
      if (initialKey !== undefined && initialKey !== null) {
        reviewSelectedIds.add(initialKey);
      }
      updateReviewBulkUI();
      renderReviewModal();
    };

    const cancelReviewBulkMode = () => {
      if (!reviewBulkMode) return false;
      reviewBulkMode = false;
      reviewSelectedIds.clear();
      updateReviewBulkUI();
      renderReviewModal();
      return true;
    };
    window.isReviewBulkModeActive = () => reviewBulkMode;
    window.cancelReviewBulkMode = cancelReviewBulkMode;

    container.querySelectorAll('.review-item-row').forEach(row => {
      const expId = Number(row.dataset.expId);
      if (reviewBulkMode && expId) {
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'review-bulk-cb';
        cb.checked = reviewSelectedIds.has(expId);
        cb.style.cssText = 'width:18px; height:18px; accent-color:#ef4444; margin-right:8px; flex-shrink:0; cursor:pointer;';
        cb.onclick = (e) => {
          e.stopPropagation();
          if (cb.checked) reviewSelectedIds.add(expId);
          else reviewSelectedIds.delete(expId);
          updateReviewBulkUI();
        };
        row.prepend(cb);
      }
      if (!reviewBulkMode && expId) {
        attachLongPress(row, {
          isDisabled: () => reviewBulkMode,
          onTrigger: () => enterReviewBulkMode(expId)
        });
      }
      row.onclick = (e) => {
        if (e.target.closest('[data-stop-prop="1"], a')) return;
        if (row._longPressTriggered) {
          row._longPressTriggered = false;
          return;
        }
        if (reviewBulkMode && expId) {
          if (reviewSelectedIds.has(expId)) reviewSelectedIds.delete(expId);
          else reviewSelectedIds.add(expId);
          const cb = row.querySelector('.review-bulk-cb');
          if (cb) cb.checked = reviewSelectedIds.has(expId);
          updateReviewBulkUI();
          return;
        }
        if (expId && typeof openEditExpenseModal === 'function') {
          openEditExpenseModal(expId);
        }
      };
    });

    container.querySelectorAll('.review-upd-row').forEach(row => {
      const updKey = row.dataset.updKey;
      if (!updKey) return;
      const cb = row.querySelector('.review-bulk-cb');
      if (cb) {
        cb.onclick = (e) => {
          e.stopPropagation();
          if (cb.checked) reviewSelectedIds.add(updKey);
          else reviewSelectedIds.delete(updKey);
          updateReviewBulkUI();
        };
      }
      if (!reviewBulkMode) {
        attachLongPress(row, {
          isDisabled: () => reviewBulkMode,
          onTrigger: () => enterReviewBulkMode(updKey)
        });
      }
      row.onclick = (e) => {
        if (e.target.closest('[data-stop-prop="1"], a')) return;
        if (row._longPressTriggered) { row._longPressTriggered = false; return; }
        if (reviewBulkMode) {
          if (reviewSelectedIds.has(updKey)) reviewSelectedIds.delete(updKey);
          else reviewSelectedIds.add(updKey);
          if (cb) cb.checked = reviewSelectedIds.has(updKey);
          updateReviewBulkUI();
        }
      };
    });

    // Long-press (>500ms) pada header grup (kategori / tanggal) untuk masuk mode bulk
    container.querySelectorAll(':scope > div > div:first-child').forEach(headerEl => {
      attachLongPress(headerEl, {
        isDisabled: () => reviewBulkMode,
        onTrigger: () => enterReviewBulkMode(null)
      });
    });

    const bulkCancelBtn = document.getElementById('btn-review-bulk-cancel');
    const bulkAllBtn = document.getElementById('btn-review-bulk-all');
    const bulkDeleteBtn = document.getElementById('btn-review-bulk-delete');
    if (bulkCancelBtn) {
      bulkCancelBtn.onclick = () => cancelReviewBulkMode();
    }
    if (bulkAllBtn) {
      bulkAllBtn.onclick = () => {
        container.querySelectorAll('.review-item-row').forEach(row => {
          const id = Number(row.dataset.expId);
          if (id) reviewSelectedIds.add(id);
          const cb = row.querySelector('.review-bulk-cb');
          if (cb) cb.checked = true;
        });
        container.querySelectorAll('.review-upd-row').forEach(row => {
          const updKey = row.dataset.updKey;
          if (updKey) reviewSelectedIds.add(updKey);
          const cb = row.querySelector('.review-bulk-cb');
          if (cb) cb.checked = true;
        });
        updateReviewBulkUI();
      };
    }
    if (bulkDeleteBtn) {
      bulkDeleteBtn.onclick = async () => {
        if (reviewSelectedIds.size === 0) {
          void showAppNotice('Pilih minimal 1 item untuk dihapus.');
          return;
        }
        const deleteConfirmed = await showAppConfirm({
          title: 'Hapus Item?',
          message: `${reviewSelectedIds.size} item pengeluaran terpilih akan dihapus.`,
          meta: 'Tindakan ini tidak dapat dibatalkan.',
          tone: 'danger',
          confirmText: 'Hapus',
          cancelText: 'Batal',
          danger: true
        });
        if (!deleteConfirmed) return;
        bulkDeleteBtn.disabled = true;
        bulkDeleteBtn.textContent = 'Menghapus...';
        try {
          await Promise.all(
            Array.from(reviewSelectedIds).map(id => {
              if (typeof id === 'string' && id.startsWith('upd-')) {
                const planId = id.replace('upd-', '');
                const plan = plans.find(p => String(p.id) === String(planId));
                return fetch(`/api/daily-plan/${planId}`, {
                  method: 'PUT',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    wo_number: plan?.wo_number || '',
                    job_description: plan?.job_description || '',
                    customer: plan?.customer || '',
                    upd_amount: 0
                  })
                });
              }
              return fetch(`/api/expenses/${id}`, { method: 'DELETE' });
            })
          );
          reviewBulkMode = false;
          reviewSelectedIds.clear();
          updateReviewBulkUI();
          await renderReviewModal();
          if (window.isViewingNonSt) {
            await loadNonStDetail();
          } else {
            if (currentSt) await loadStDetail(currentSt.id);
            await checkUnassignedExpenses();
          }
        } catch (err) {
          void showAppNotice('Gagal menghapus beberapa item.');
        } finally {
          bulkDeleteBtn.disabled = false;
        }
      };
    }

    container.querySelectorAll('.review-edit-wo').forEach(btn => {
      btn.onclick = async () => {
        const date = btn.dataset.date;
        const currentWo = btn.dataset.wo || '';
        const dateLbl = document.getElementById('wo-picker-date-label');
        if (dateLbl) dateLbl.textContent = `Tanggal: ${formatDmy(date)} (Saat ini: ${currentWo || 'Tanpa WO'})`;
        const searchInp = document.getElementById('review-wo-picker-search');
        const listEl = document.getElementById('review-wo-picker-list');
        if (searchInp) searchInp.value = '';
        listEl.innerHTML = '<div style="padding:16px; text-align:center; color:var(--muted);">Memuat daftar WO...</div>';
        openModal('modal-review-wo-picker');

        const woRes = await fetch('/api/wo');
        const wos = woRes.ok ? await woRes.json() : [];

        const saveWo = async (woNum) => {
          const res = await fetch('/api/daily-plan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ st_id: currentSt.id, date, wo_number: woNum })
          });
          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            void showAppNotice(errData.error || 'Gagal menyimpan jadwal harian.');
            return;
          }
          closeModal('modal-review-wo-picker');
          renderReviewModal();
        };

        const renderWoList = (query = '') => {
          const q = query.trim().toLowerCase();
          const filtered = wos.filter(w => matchesWoSearch(w, q));
          filtered.sort((a, b) => {
            const searchDiff = q ? compareWoSearchPriority(a, b, q) : 0;
            if (searchDiff !== 0) return searchDiff;
            return compareWoByTaskCreated(a, b);
          });
          listEl.innerHTML = '';
          if (q && !filtered.some(w => w.wo_number.toLowerCase() === q)) {
            const customBtn = document.createElement('div');
            customBtn.style.cssText = 'border:1.5px dashed #0284c7; background:#f0f9ff; border-radius:12px; padding:10px 12px; cursor:pointer;';
            customBtn.innerHTML = `<div style="font-size:13px; font-weight:700; color:#0369a1;">+ Gunakan "${escapeHtml(query.trim())}" sebagai No. WO</div>`;
            customBtn.onclick = () => saveWo(query.trim());
            listEl.appendChild(customBtn);
          }
          if (filtered.length === 0 && !q) {
            listEl.innerHTML = '<div style="padding:16px; text-align:center; color:var(--muted);">Belum ada data WO. Ketik No. WO di atas.</div>';
            return;
          }
          filtered.forEach(w => {
            const isSelected = w.wo_number === currentWo;
            const unitInfo = [w.unit_model, w.serial_number ? `SN: ${w.serial_number}` : ''].filter(Boolean).join(' • ');
            const item = document.createElement('div');
            item.style.cssText = `border:${isSelected ? '2px solid #0284c7' : '1px solid #e2e8f0'}; background:${isSelected ? '#f0f9ff' : '#ffffff'}; border-radius:12px; padding:10px 12px; cursor:pointer; display:flex; flex-direction:column; gap:3px;`;
            item.innerHTML = `
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <strong style="font-size:13px; color:#0f172a;">${escapeHtml(w.wo_number)}</strong>
                ${isSelected ? '<span style="font-size:10px; background:#0284c7; color:#fff; padding:2px 7px; border-radius:999px; font-weight:700;">TERPILIH</span>' : ''}
              </div>
              <div style="font-size:12px; font-weight:600; color:#334155;">${escapeHtml(w.customer || '-')}</div>
              ${unitInfo ? `<div style="font-size:11px; color:#0369a1; font-weight:600;">${escapeHtml(unitInfo)}</div>` : ''}
              <div style="font-size:11px; color:var(--muted);">${escapeHtml(w.job_description || '-')}</div>
            `;
            item.onclick = () => saveWo(w.wo_number);
            listEl.appendChild(item);
          });
        };

        renderWoList();
        if (searchInp) searchInp.oninput = (e) => renderWoList(e.target.value);
        const closeWoBtn = document.getElementById('btn-close-review-wo-picker');
        if (closeWoBtn) closeWoBtn.onclick = () => closeModal('modal-review-wo-picker');
      };
    });

    container.querySelectorAll('.review-add-exp').forEach(btn => {
      btn.onclick = () => {
        const date = btn.dataset.date;
        closeModal('modal-review');
        const dateInp = document.getElementById('edit-exp-date');
        if (dateInp) {
          dateInp.value = date;
          dateInp.dispatchEvent(new Event('change'));
        }
        const dateLbl = document.getElementById('edit-exp-date-label');
        if (dateLbl) dateLbl.textContent = formatDmy(date);
        openModal('modal-edit-expense');
      };
    });

    if (renderedGroups === 0) {
      container.innerHTML = '<div style="padding:16px; color:var(--muted); text-align:center;">Semua tanggal sudah lengkap!</div>';
    }
  };

  const navReviewBtn = document.getElementById('nav-tab-review');
  const reviewSection = document.getElementById('review-inline-section');
  const updateReviewFilterUI = () => {
    const allBtn = document.getElementById('review-filter-all');
    const incBtn = document.getElementById('review-filter-incomplete');
    if (allBtn && incBtn) {
      allBtn.style.background = !reviewFilterIncomplete ? '#ffffff' : 'transparent';
      allBtn.style.color = !reviewFilterIncomplete ? '#0f172a' : '#475569';
      allBtn.style.boxShadow = !reviewFilterIncomplete ? '0 1px 3px rgba(0,0,0,0.08)' : 'none';
      incBtn.style.background = reviewFilterIncomplete ? '#ffffff' : 'transparent';
      incBtn.style.color = reviewFilterIncomplete ? '#0f172a' : '#475569';
      incBtn.style.boxShadow = reviewFilterIncomplete ? '0 1px 3px rgba(0,0,0,0.08)' : 'none';
    }
  };
  const updateReviewViewUI = () => {
    const stBtn = document.getElementById('review-view-st');
    const nonStBtn = document.getElementById('review-view-nonst');
    if (stBtn && nonStBtn) {
      stBtn.style.background = reviewTab === 'st' ? '#ffffff' : 'transparent';
      stBtn.style.color = reviewTab === 'st' ? '#0f172a' : '#475569';
      stBtn.style.boxShadow = reviewTab === 'st' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none';
      nonStBtn.style.background = reviewTab === 'nonst' ? '#ffffff' : 'transparent';
      nonStBtn.style.color = reviewTab === 'nonst' ? '#0f172a' : '#475569';
      nonStBtn.style.boxShadow = reviewTab === 'nonst' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none';
    }
  };
  const getDefaultReviewTab = () => (
    (window.isViewingNonSt || (!currentSt && window.getStSetting('st_selected_id') === 'non-st'))
      ? 'nonst'
      : 'st'
  );
  window.syncReviewDefaultTab = () => {
    reviewTab = getDefaultReviewTab();
    updateReviewViewUI();
    updateReviewFilterUI();
    renderReviewModal();
  };
  // Daftar Review ikut segar tiap data pengeluaran berubah (dipanggil dari
  // loadStDetail / loadNonStDetail) — tanpa ini item baru baru muncul setelah
  // pindah halaman lalu kembali ke Review.
  window.refreshReviewListIfActive = async () => {
    const section = document.getElementById('review-inline-section');
    if (!section || section.style.display === 'none') return;
    await renderReviewModal();
  };
  if (navReviewBtn) navReviewBtn.onclick = () => {
    reviewTab = getDefaultReviewTab();
    showInlinePage('review');
    updateReviewViewUI();
    updateReviewFilterUI();
    renderReviewModal();
  };
  const closeReviewBtn = document.getElementById('btn-close-review');
  if (closeReviewBtn) closeReviewBtn.onclick = () => {
    document.getElementById('nav-tab-home')?.click();
  };
  const viewStBtn = document.getElementById('review-view-st');
  if (viewStBtn) viewStBtn.onclick = () => { reviewTab = 'st'; updateReviewViewUI(); renderReviewModal(); };
  const viewNonStBtn = document.getElementById('review-view-nonst');
  if (viewNonStBtn) viewNonStBtn.onclick = () => { reviewTab = 'nonst'; updateReviewViewUI(); renderReviewModal(); };
  const filterAllBtn = document.getElementById('review-filter-all');
  if (filterAllBtn) filterAllBtn.onclick = () => { reviewFilterIncomplete = false; updateReviewFilterUI(); renderReviewModal(); };
  const filterIncBtn = document.getElementById('review-filter-incomplete');
  if (filterIncBtn) filterIncBtn.onclick = () => { reviewFilterIncomplete = true; updateReviewFilterUI(); renderReviewModal(); };

  // Rekap WO Modal (dihapus dari navigasi)
  const navRekapBtn = document.getElementById('nav-tab-rekap');
  if (navRekapBtn) navRekapBtn.onclick = async () => {
    openModal('modal-rekap');
    const res = await fetch(`/api/st/${currentSt.id}/analysis`);
    const data = await res.json();
    const container = document.getElementById('rekap-wo-list');
    container.innerHTML = '';

    if (data.by_wo.length === 0) {
      container.innerHTML = '<div style="padding:16px; color:var(--muted); text-align:center;">Belum ada beban tercatat.</div>';
      return;
    }

    data.by_wo.forEach(item => {
      const row = document.createElement('div');
      row.className = 'tx-item';
      row.innerHTML = `
        <div class="tx-left">
          <div class="tx-icon-box" style="background:#fef3c7; color:#b45309;">🛠️</div>
          <div>
            <div class="tx-name">${escapeHtml(item.wo || '-')}</div>
            <div class="tx-desc">${item.count_items} item pengeluaran</div>
          </div>
        </div>
        <div class="tx-right">
          <div class="tx-val">${fmtRp(item.total_amount)}</div>
        </div>
      `;
      container.appendChild(row);
    });
  };

  const btnCloseRekap = document.getElementById('btn-close-rekap');
  if (btnCloseRekap) btnCloseRekap.onclick = () => closeModal('modal-rekap');

  // Event Listeners untuk Form Edit Pengeluaran Modern
  const amountDisplay = document.getElementById('edit-exp-amount-display');
  const amountHidden = document.getElementById('edit-exp-amount');

  if (amountDisplay && amountHidden) {
    amountDisplay.addEventListener('input', (e) => {
      const rawNum = e.target.value.replace(/\D/g, '');
      amountHidden.value = rawNum || '0';
      e.target.value = formatNumberInputWithDots(rawNum);
    });
  }

  // Pilih Kategori via Chips
  document.querySelectorAll('.edit-cat-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      setEditExpCategory(chip.dataset.cat);
      if (chip.dataset.cat === 'UPD' || chip.dataset.cat === 'Upah Perjalanan Dinas') {
        openQuickUpdPopup('edit');
      }
    });
  });

  // Pilih Tanggal via Kalender dari Edit Expense
  document.getElementById('btn-edit-exp-open-date')?.addEventListener('click', () => {
    const curDate = document.getElementById('edit-exp-date')?.value;
    if (curDate) {
      const d = new Date(curDate);
      calendarViewYear = d.getFullYear();
      calendarViewMonth = d.getMonth();
    }
    // Ganti target kalender ke modal edit expense
    datePickerTarget = 'edit-expense';
    renderInteractiveDatePicker();
    openModal('modal-date-picker');
  });

  // Upload Foto Nota di Edit Expense (Kamera vs Galeri)
  const editFileCamera = document.getElementById('edit-exp-file-camera');
  const editFileGallery = document.getElementById('edit-exp-file-gallery');
  const editNotaBoxText = document.getElementById('edit-exp-current-nota');
  const editNotaImg = document.getElementById('edit-exp-img-preview');

  const handleEditNotaFileSelected = (file, src) => {
    if (!file) return;
    editExpSelectedFile = file;

    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
    if (isPdf) {
      editNotaImg.style.display = 'none';
      editNotaImg.src = '';
      editNotaBoxText.innerHTML = `PDF Baru (${escapeHtml(src)}): <strong>${escapeHtml(file.name)}</strong>`;
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      editNotaImg.style.display = 'block';
      editNotaImg.src = e.target.result;
      editNotaBoxText.innerHTML = `Foto Baru (${escapeHtml(src)}): <strong>${escapeHtml(file.name)}</strong>`;
    };
    reader.readAsDataURL(file);
  };

  document.getElementById('btn-edit-nota-camera')?.addEventListener('click', () => editFileCamera?.click());
  document.getElementById('btn-edit-nota-gallery')?.addEventListener('click', () => editFileGallery?.click());

  // Nota PDF / file lain: langsung ke file browser, tanpa opsi kamera.
  const editFileDoc = document.getElementById('edit-exp-file-file');
  document.getElementById('btn-edit-nota-file')?.addEventListener('click', () => editFileDoc?.click());

  editFileCamera?.addEventListener('change', () => {
    if (editFileCamera.files.length > 0) handleEditNotaFileSelected(editFileCamera.files[0], 'Kamera');
  });

  editFileGallery?.addEventListener('change', () => {
    if (editFileGallery.files.length > 0) handleEditNotaFileSelected(editFileGallery.files[0], 'Galeri');
  });

  editFileDoc?.addEventListener('change', () => {
    if (editFileDoc.files.length > 0) handleEditNotaFileSelected(editFileDoc.files[0], 'File');
  });

  // Trigger WO Selector di Modal Edit Expense
  document.getElementById('btn-trigger-edit-wo-picker')?.addEventListener('click', () => {
    openWoPickerFor('edit-expense', 'modal-edit-expense');
  });

  // Saat tanggal di Edit Expense diganti, pertahankan WO yang sudah dipilih & cek kunci tanggal deklarasi
  document.getElementById('edit-exp-date')?.addEventListener('change', (e) => {
    const curVal = document.getElementById('edit-exp-wo')?.value;
    updateEditExpWoCard(curVal, true);
    syncEditExpDeclaredLock(e.target.value);
  });

  // Edit Expense Save & Delete
  document.getElementById('btn-cancel-edit-expense').onclick = () => closeModal('modal-edit-expense');

  document.getElementById('btn-save-edit-expense').onclick = async () => {
    if (!activeEditingExpenseId) return;

    const amount = document.getElementById('edit-exp-amount').value;
    if (!amount || parseInt(amount) <= 0) {
      await showAppAlert({ title: 'Nominal Belum Valid', message: 'Masukkan nominal pengeluaran yang lebih dari Rp 0.', tone: 'warning' });
      return;
    }

    const saveBtn = document.getElementById('btn-save-edit-expense');
    const oldBtnText = saveBtn ? saveBtn.textContent : '';
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Menyimpan...';
    }

    try {
      const rawEditDate = document.getElementById('edit-exp-date').value;
      const guardedEditDate = await guardSuspiciousExpenseDate(rawEditDate);
      if (guardedEditDate && guardedEditDate !== rawEditDate) {
        document.getElementById('edit-exp-date').value = guardedEditDate;
        updateEditExpDateLabel(guardedEditDate);
      }

      const formData = new FormData();
      formData.append('date', document.getElementById('edit-exp-date').value);
      formData.append('category', document.getElementById('edit-exp-cat').value);
      formData.append('amount', amount);
      formData.append('wo_number', document.getElementById('edit-exp-wo').value.trim());
      formData.append('keterangan', document.getElementById('edit-exp-notes').value.trim());
      formData.append('st_id', document.getElementById('edit-exp-st-select')?.value || '');
      // Sertakan versi yang dipegang form; server menolak bila sudah berubah.
      formData.append('expected_updated_at', editExpVersion || '');

      if (editExpSelectedFile) {
        formData.append('receipt', await compressReceiptImage(editExpSelectedFile));
      }

      let res = await fetch(`/api/expenses/${activeEditingExpenseId}`, {
        method: 'PUT',
        body: formData
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        // Nota sudah diubah dari perangkat lain: jangan timpa, muat ulang.
        if (errJson.code === 'VERSION_CONFLICT') {
          await showAppAlert({
            title: 'Data sudah berubah',
            message: errJson.error || 'Nota ini sudah diubah dari perangkat lain. Data akan dimuat ulang.',
            tone: 'warning'
          });
          closeModal?.('modal-edit-expense');
          if (currentSt?.id) void loadStDetail(currentSt.id);
          return;
        }
        // Nota yang diganti ternyata sudah dipakai pengeluaran lain.
        if (errJson.code === 'DUPLICATE_RECEIPT') {
          const proceed = await showDuplicateReceiptSheet(errJson.detail || null);
          if (!proceed) return;
          formData.append('allow_duplicate', '1');
          res = await fetch(`/api/expenses/${activeEditingExpenseId}`, { method: 'PUT', body: formData });
          if (!res.ok) {
            const retryErr = await res.json().catch(() => ({}));
            await showAppAlert({
              title: 'Gagal Menyimpan',
              message: retryErr.error || 'Nota gagal disimpan.',
              tone: 'danger'
            });
            return;
          }
        }
        const periodCode = errJson.code === 'OUT_OF_PERIOD' || errJson.code === 'BEFORE_START';
        if (periodCode && formData.get('st_id')) {
          const saveAsNonSt = await showAppConfirm({
            title: 'Tanggal di Luar Periode ST',
            message: `${errJson.error || 'Tanggal berada di luar periode ST.'}\n\nSimpan perubahan ini sebagai Non-ST?`,
            tone: 'warning',
            confirmText: 'Jadikan Non-ST',
            cancelText: 'Batal'
          });
          if (saveAsNonSt) {
            formData.delete('st_id');
            formData.append('st_id', '');
            res = await fetch(`/api/expenses/${activeEditingExpenseId}`, { method: 'PUT', body: formData });
            if (!res.ok) {
              const retryErr = await res.json().catch(() => ({}));
              await showAppAlert({
                title: 'Gagal Menyimpan',
                message: retryErr.error || 'Tidak dapat menyimpan sebagai Non-ST.',
                tone: 'danger'
              });
              return;
            }
            showRealtimeToast('📎 Nota dipindahkan ke Non-ST.', 'info');
          }
        }
        if (!res.ok) {
          await showAppAlert({
            title: 'Gagal Menyimpan',
            message: errJson.error || res.statusText || 'Terjadi kesalahan saat memperbarui pengeluaran.',
            tone: 'danger'
          });
          return;
        }
      }

      const okBody = await res.json().catch(() => ({}));
      if (okBody?.upd_notice?.reminder) {
        showRealtimeToast(`ℹ️ UPD tanggal ini sudah ada ${okBody.upd_notice.existing_count} baris · ST tanpa WO, tetap tersimpan.`, 'info');
      }

      closeModal('modal-edit-expense');
      if (window.isViewingNonSt) {
        await loadNonStDetail();
      } else if (currentSt) {
        await loadStDetail(currentSt.id);
        await checkUnassignedExpenses();
      } else {
        await checkUnassignedExpenses();
      }
      if (document.getElementById('review-inline-section')?.style.display !== 'none') {
        await renderReviewModal();
      }
    } catch (err) {
      console.error('Error save edit expense:', err);
      await showAppAlert({
        title: 'Koneksi Bermasalah',
        message: 'Terjadi kesalahan koneksi saat menyimpan pengeluaran.',
        tone: 'danger'
      });
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = oldBtnText;
      }
    }
  };

  document.getElementById('edit-exp-st-select')?.addEventListener('change', syncEditUpdNotice);

  document.getElementById('btn-delete-expense').onclick = async () => {
    if (!activeEditingExpenseId) return;
    const confirmed = await showAppConfirm({
      title: 'Hapus Pengeluaran?',
      message: 'Pengeluaran ini akan dihapus permanen dan tidak dapat dikembalikan.',
      tone: 'danger',
      confirmText: 'Hapus',
      cancelText: 'Batal',
      danger: true
    });
    if (!confirmed) return;

    const delBtn = document.getElementById('btn-delete-expense');
    if (delBtn?.disabled) return;
    const oldDelText = delBtn ? delBtn.textContent : '';
    if (delBtn) { delBtn.disabled = true; delBtn.textContent = 'Menghapus...'; }
    try {
      const res = await fetch(`/api/expenses/${activeEditingExpenseId}`, {
        method: 'DELETE'
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        await showAppAlert({
          title: 'Gagal Menghapus',
          message: errJson.error || res.statusText || 'Tidak dapat menghapus pengeluaran.',
          tone: 'danger'
        });
        return;
      }

      closeModal('modal-edit-expense');
      if (window.isViewingNonSt) {
        await loadNonStDetail();
      } else if (currentSt) {
        await loadStDetail(currentSt.id);
        await checkUnassignedExpenses();
      } else {
        await checkUnassignedExpenses();
      }
      if (document.getElementById('review-inline-section')?.style.display !== 'none') {
        await renderReviewModal();
      }
    } catch {
      await showAppAlert({
        title: 'Koneksi Bermasalah',
        message: 'Terjadi kesalahan koneksi saat menghapus pengeluaran.',
        tone: 'danger'
      });
    } finally {
      if (delBtn) { delBtn.disabled = false; delBtn.textContent = oldDelText; }
    }
  };

  function formatDateDmy(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(String(iso))) return iso || '-';
    const [y, m, d] = String(iso).slice(0, 10).split('-');
    return `${d}-${m}-${y}`;
  }

  function getDeklarasiMissingItems() {
    const stNeedsWo = currentSt && currentSt.wo_required !== 0 && currentSt.wo_required !== false;
    if (!stNeedsWo) return { missingWo: [], missingReceipt: [] };

    const stExps = (allExpenses || []).map(exp => ({ ...exp, dayDate: exp.date }));
    const missingWo = stExps.filter(exp => !exp.wo_number || !String(exp.wo_number).trim());
    const missingReceipt = stExps.filter(exp => {
      const cat = (exp.category || '').trim();
      const desc = (exp.keterangan || exp.description || '').trim();
      const isUpd = /\bupd\b|upah\s*perjalanan\s*dinas/i.test(cat) || /\bupd\b|upah\s*perjalanan\s*dinas/i.test(desc);
      return !isUpd && !exp.receipt_path && !exp.receipt_url;
    });
    return { missingWo, missingReceipt };
  }

  async function ensureStOutboxClearedBeforeDeclare(stId) {
    if (navigator.onLine === false) {
      void showAppNotice('Deklarasi ST membutuhkan koneksi internet. Pengeluaran yang sudah dicatat tetap aman tersimpan di HP dan akan otomatis diunggah saat sinyal kembali.');
      return false;
    }
    if (!window.stOffline || !stId) return true;
    const pendingBefore = await window.stOffline.getPendingForSt(stId);
    if (pendingBefore.length === 0) return true;

    showRealtimeToast(`⏳ Mengunggah ${pendingBefore.length} pengeluaran tertunda sebelum deklarasi...`, 'info');
    await window.stOffline.flushOutbox({ manual: true });
    await refreshActiveViewAfterExpenseChange();
    const pendingAfter = await window.stOffline.getPendingForSt(stId);
    if (pendingAfter.length > 0) {
      void showAppNotice(`Masih ada ${pendingAfter.length} pengeluaran ST ini yang belum terunggah ke server. Periksa antrean terlebih dahulu sebelum deklarasi.`);
      openOfflineOutboxModal();
      return false;
    }
    return true;
  }

  async function runDeklarasiWithChecklist() {
    if (!currentSt || !currentSt.id) return;
    if (!(await ensureStOutboxClearedBeforeDeclare(currentSt.id))) return;
    let missingWo = [];
    let missingReceipt = [];
    try {
      const res = await fetch(`/api/st/${currentSt.id}/check-completeness`);
      if (res.ok) {
        const data = await res.json();
        missingWo = data.missingWo || [];
        missingReceipt = data.missingReceipt || [];
      } else {
        ({ missingWo, missingReceipt } = getDeklarasiMissingItems());
      }
    } catch (_) {
      ({ missingWo, missingReceipt } = getDeklarasiMissingItems());
    }

    if (missingWo.length > 0 || missingReceipt.length > 0) {
      showDeklarasiWarningModal(
        { missingWo, missingReceipt },
        () => startDeklarasiAutofill(),
        (expId) => {
          window.__deklarasiFixMode = true;
          openEditExpenseModal(expId);
        }
      );
      return;
    }
    startDeklarasiAutofill();
  }
  window.__runDeklarasiChecklist = runDeklarasiWithChecklist;

  // Deklarasi Button (event delegation agar selalu aktif)
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('#btn-deklarasi-action');
    if (!btn) return;
    if (!currentSt || window.isViewingNonSt || isStFinished(currentSt)) return;
    if (!(await ensureStOutboxClearedBeforeDeclare(currentSt.id))) return;
    showDeklarasiConfirmModal(() => runDeklarasiWithChecklist());
  });

  function showDeklarasiConfirmModal(onConfirm) {
    const existing = document.getElementById('modal-deklarasi-confirm');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.id = 'modal-deklarasi-confirm';
    modal.className = 'modal-overlay active';
    modal.style.zIndex = '9999';
    modal.style.display = 'flex';
    modal.style.opacity = '1';
    modal.style.pointerEvents = 'auto';
    modal.style.alignItems = 'center';
    modal.style.justifyContent = 'center';
    modal.innerHTML = `
      <div class="modal-card" style="max-width:400px; width:92%; padding:20px; border-radius:16px; background:#fff; box-shadow:0 20px 50px rgba(0,0,0,0.2);">
        <h3 style="margin:0 0 8px 0; font-size:16px; font-weight:800; color:#0f172a;">Konfirmasi Deklarasi</h3>
        <p style="margin:0 0 12px 0; font-size:13px; color:#475569; line-height:1.5;">
          Ketik <strong>ya</strong> untuk melanjutkan:
        </p>
        <input type="text" id="input-deklarasi-confirm" placeholder="Ketik ya..." autocomplete="off"
          style="width:100%; box-sizing:border-box; padding:10px 12px; border:1px solid #cbd5e1; border-radius:10px; font-size:14px; margin-bottom:14px; outline:none;" />
        <div style="display:flex; gap:8px; justify-content:flex-end;">
          <button type="button" id="btn-cancel-deklarasi-confirm" style="padding:9px 14px; border:1px solid #cbd5e1; border-radius:10px; background:#fff; color:#334155; font-weight:700; font-size:13px; cursor:pointer;">Batal</button>
          <button type="button" id="btn-proceed-deklarasi-confirm" disabled style="padding:9px 16px; border:none; border-radius:10px; background:#94a3b8; color:#fff; font-weight:700; font-size:13px; cursor:not-allowed;">Lanjutkan</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    const inputEl = document.getElementById('input-deklarasi-confirm');
    const proceedBtn = document.getElementById('btn-proceed-deklarasi-confirm');
    const cancelBtn = document.getElementById('btn-cancel-deklarasi-confirm');

    const isConfirmed = () => ['yes', 'ya'].includes(inputEl.value.trim().toLowerCase());

    inputEl.addEventListener('input', () => {
      const valid = isConfirmed();
      proceedBtn.disabled = !valid;
      proceedBtn.style.background = valid ? '#0f172a' : '#94a3b8';
      proceedBtn.style.cursor = valid ? 'pointer' : 'not-allowed';
    });

    cancelBtn.onclick = () => modal.remove();
    proceedBtn.onclick = () => {
      if (!isConfirmed()) return;
      modal.remove();
      onConfirm();
    };
    setTimeout(() => inputEl.focus(), 50);
  }

  async function startDeklarasiAutofill(autoSubmit = false) {
    if (!currentSt || !currentSt.id) return;
    if (!(await ensureStOutboxClearedBeforeDeclare(currentSt.id))) return;

    const existing = document.getElementById('modal-deklarasi-progress');
    if (existing) {
      if (typeof existing._cleanup === 'function') existing._cleanup();
      else existing.remove();
    }

    const stExps = (allExpenses || []).map(exp => ({ ...exp, dayDate: exp.date }));
    const stNeedsWo = currentSt && currentSt.wo_required !== 0 && currentSt.wo_required !== false;
    const missingWo = stNeedsWo ? stExps.filter(e => !e.wo_number || !String(e.wo_number).trim()) : [];
    const missingReceipt = stExps.filter(e => {
      const cat = (e.category || '').trim();
      const desc = (e.keterangan || e.description || '').trim();
      const isUpd = /\bupd\b|upah\s*perjalanan\s*dinas/i.test(cat) || /\bupd\b|upah\s*perjalanan\s*dinas/i.test(desc);
      return !isUpd && !e.receipt_path && !e.receipt_url;
    });
    const emptyKet = stExps.filter(e => !(e.keterangan || e.description || '').trim());

    const modal = document.createElement('div');
    modal.id = 'modal-deklarasi-progress';
    modal.className = 'modal-overlay active';
    modal.style.zIndex = '9999';
    modal.style.display = 'flex';
    modal.style.opacity = '1';
    modal.style.pointerEvents = 'auto';
    modal.style.alignItems = 'center';
    modal.style.justifyContent = 'center';
    modal.innerHTML = `
      <div class="modal-card" style="max-width:720px; width:94%; max-height:90vh; display:flex; flex-direction:column; padding:22px; border-radius:18px; background:#ffffff; box-shadow:0 24px 60px rgba(15,23,42,0.22); border:1px solid #e2e8f0;">
        <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
          <div style="display:flex; align-items:center; gap:10px;">
            <span style="display:inline-flex; align-items:center; justify-content:center; width:34px; height:34px; border-radius:10px; background:${autoSubmit ? '#ecfdf5' : '#eff6ff'}; font-size:17px;">${autoSubmit ? '✅' : '🚀'}</span>
            <div>
              <h3 style="margin:0; font-size:16px; font-weight:800; color:#0f172a;">${autoSubmit ? 'Submit Deklarasi Bitrix24' : 'Preview Autofill Deklarasi'}</h3>
              <div style="font-size:12px; color:#64748b;">ST <strong>${escapeHtml(currentSt.st_number)}</strong> — ${autoSubmit ? 'Mengirim &amp; Submit final ke Bitrix24' : 'Periksa hasil isian sebelum Submit'}</div>
            </div>
          </div>
          <button type="button" id="btn-close-deklarasi-progress" style="border:none; background:#f1f5f9; color:#475569; width:30px; height:30px; border-radius:999px; cursor:pointer; font-weight:700;">✕</button>
        </div>
        <div id="deklarasi-progress-status" style="padding:11px 14px; border-radius:10px; background:#f8fafc; border:1px solid #e2e8f0; font-size:13px; font-weight:600; color:#1e293b; margin-bottom:12px;">
          Mengirim permintaan ke antrean...
        </div>
        <div id="deklarasi-reminder-box" style="display:none; margin-bottom:12px; padding:12px 14px; border-radius:12px; background:#fffbeb; border:1px solid #fde68a; font-size:12.5px; color:#92400e;"></div>
        <div id="deklarasi-progress-screenshot" style="display:none; margin-bottom:14px; overflow-y:auto; max-height:46vh; border:1px solid #e2e8f0; border-radius:12px; background:#f8fafc; padding:8px;"></div>
        <div style="display:flex; gap:10px; justify-content:flex-end; margin-top:auto;">
          <button type="button" id="btn-ok-deklarasi-progress" style="display:none; padding:10px 16px; border:1px solid #cbd5e1; border-radius:10px; background:#ffffff; color:#334155; font-weight:700; font-size:13px; cursor:pointer;">Tutup</button>
          <button type="button" id="btn-confirm-submit-deklarasi" style="display:none; padding:10px 18px; border:none; border-radius:10px; background:#059669; color:#ffffff; font-weight:700; font-size:13px; cursor:pointer; box-shadow:0 4px 12px rgba(5,150,105,0.25);">Konfirmasi &amp; Submit ke Bitrix</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    let pollTimer = null;
    const closeModal = () => {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      modal.remove();
    };
    modal._cleanup = closeModal;
    document.getElementById('btn-close-deklarasi-progress').onclick = closeModal;
    document.getElementById('btn-ok-deklarasi-progress').onclick = closeModal;

    const statusEl = document.getElementById('deklarasi-progress-status');
    const reminderEl = document.getElementById('deklarasi-reminder-box');
    const screenshotEl = document.getElementById('deklarasi-progress-screenshot');
    const okBtn = document.getElementById('btn-ok-deklarasi-progress');
    const submitConfirmBtn = document.getElementById('btn-confirm-submit-deklarasi');

    submitConfirmBtn.onclick = () => {
      closeModal();
      startDeklarasiAutofill(true);
    };

    try {
      const { ok, data } = await startAutofillJobPost(`/api/st/${currentSt.id}/declare`, { autoSubmit });
      if (!ok) {
        statusEl.style.background = '#fef2f2';
        statusEl.style.borderColor = '#fecaca';
        statusEl.style.color = '#991b1b';
        statusEl.textContent = data.error || 'Gagal memulai deklarasi.';
        okBtn.style.display = 'inline-block';
        return;
      }

      if (data.period_warnings?.out_of_period_count) {
        showRealtimeToast(`⚠️ ${data.period_warnings.out_of_period_count} nota di luar periode ST ikut terdeklarasi.`, 'warn');
      }

      const renderJobScreenshot = (shotPath, title, borderColor, titleColor) => {
        if (!shotPath) return;
        const rawShotUrl = shotPath.startsWith('/') ? shotPath : `/uploads/screenshots/${shotPath.split('/').pop()}`;
        const shotUrl = authUploadUrl(rawShotUrl);
        screenshotEl.style.display = 'block';
        screenshotEl.innerHTML = `
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <span style="font-size:12px; font-weight:700; color:${titleColor};">${title}</span>
            <a href="${shotUrl}" data-buka-penuh="1" target="_blank" rel="noopener noreferrer" style="font-size:12px; font-weight:700; color:#2563eb; text-decoration:none;">Buka ukuran penuh ↗</a>
          </div>
          <a href="${shotUrl}" data-buka-penuh="1" target="_blank" rel="noopener noreferrer" style="display:block;">
            <img src="${shotUrl}" alt="Preview Deklarasi" style="width:100%; height:auto; border-radius:8px; border:1px solid ${borderColor};" />
          </a>`;
      };

      const jobId = data.jobId;
      statusEl.textContent = 'Job masuk antrean. Menunggu proses autofill...';

      pollTimer = setInterval(async () => {
        try {
          const jobRes = await fetch(`/api/jobs/${jobId}`);
          if (jobRes.status === 401 || jobRes.status === 404) {
            clearInterval(pollTimer);
            pollTimer = null;
            return;
          }
          if (!jobRes.ok) return;
          const job = await jobRes.json();

          statusEl.textContent = job.progress || `Status: ${job.status}`;

          if (job.status === 'completed') {
            clearInterval(pollTimer);
            statusEl.style.background = '#f0fdf4';
            statusEl.style.borderColor = '#bbf7d0';
            statusEl.style.color = '#166534';
            statusEl.textContent = autoSubmit
              ? 'Deklarasi berhasil disubmit ke Bitrix24!'
              : (job.progress || 'Preview form selesai (belum disubmit). Silakan periksa screenshot di bawah.');

            if (!autoSubmit) {
              const reminders = [];
              if (missingWo.length > 0) reminders.push(`• <strong>${missingWo.length}</strong> pengeluaran tanpa Nomor WO (otomatis diisi <code>0</code>)`);
              if (missingReceipt.length > 0) reminders.push(`• <strong>${missingReceipt.length}</strong> pengeluaran non-UPD tanpa Nota/Kuitansi`);
              if (emptyKet.length > 0) reminders.push(`• <strong>${emptyKet.length}</strong> pengeluaran keterangan kosong (memakai fallback WO)`);
              if (reminders.length > 0) {
                reminderEl.style.display = 'block';
                reminderEl.innerHTML = `<div style="font-weight:800; margin-bottom:4px;">💡 Reminder Data (Non-Blocking):</div>${reminders.join('<br>')}`;
              }
              submitConfirmBtn.style.display = 'inline-block';
            }

            renderJobScreenshot(job.screenshot_path, '📸 Preview Form Bitrix24', '#cbd5e1', '#475569');
            okBtn.style.display = 'inline-block';
          } else if (job.status === 'failed' || job.status === 'needs_check') {
            clearInterval(pollTimer);
            statusEl.style.background = '#fef2f2';
            statusEl.style.borderColor = '#fecaca';
            statusEl.style.color = '#991b1b';
            statusEl.textContent = job.error_message || job.progress || 'Autofill gagal.';
            renderJobScreenshot(job.screenshot_path, '📸 Bukti Kondisi Form Saat Gagal', '#fecaca', '#991b1b');
            okBtn.style.display = 'inline-block';
          }
        } catch (err) {
          // Ignore transient polling error
        }
      }, 2000);
    } catch (err) {
      statusEl.style.background = '#fef2f2';
      statusEl.style.borderColor = '#fecaca';
      statusEl.style.color = '#991b1b';
      statusEl.textContent = 'Terjadi kesalahan jaringan saat menghubungi server.';
      okBtn.style.display = 'inline-block';
    }
  }

  function showDeklarasiWarningModal({ missingWo, missingReceipt }, onProceed, onEditItem) {
    const existing = document.getElementById('modal-deklarasi-warning');
    if (existing) existing.remove();

    const renderSection = (title, badgeColor, badgeBg, badgeLabel, items) => {
      if (!items.length) return '';
      const listHtml = items.map(e => `
        <div class="deklarasi-missing-item" data-exp-id="${e.id || ''}" style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:9px 11px; background:#f8fafc; border-radius:8px; border:1px solid #e2e8f0; font-size:12.5px; cursor:pointer; transition:background 0.15s;">
          <div style="min-width:0;">
            <div style="font-weight:700; color:#1e293b; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(formatDateDmy(e.dayDate))} — ${escapeHtml(e.category || e.description || 'Pengeluaran')}</div>
            ${e.keterangan ? `<div style="font-size:11.5px; color:#64748b; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(e.keterangan)}</div>` : ''}
          </div>
          <span style="flex-shrink:0; font-size:11px; font-weight:700; color:${badgeColor}; background:${badgeBg}; padding:3px 8px; border-radius:999px;">${badgeLabel} • Edit →</span>
        </div>
      `).join('');
      return `
        <div style="margin-bottom:14px;">
          <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:8px;">
            <span style="font-size:12.5px; font-weight:700; color:#0f172a;">${title}</span>
            <span style="font-size:11px; font-weight:700; color:${badgeColor}; background:${badgeBg}; padding:2px 8px; border-radius:999px;">${items.length} item</span>
          </div>
          <div style="display:flex; flex-direction:column; gap:6px; max-height:140px; overflow-y:auto;">${listHtml}</div>
        </div>
      `;
    };

    const overlay = document.createElement('div');
    overlay.id = 'modal-deklarasi-warning';
    overlay.style.cssText = 'position:fixed; inset:0; z-index:9999; background:rgba(15,23,42,0.45); backdrop-filter:blur(4px); display:flex; align-items:center; justify-content:center; padding:16px;';
    overlay.innerHTML = `
      <div style="background:#ffffff; width:100%; max-width:420px; border-radius:18px; padding:20px; box-shadow:0 20px 40px rgba(15,23,42,0.18); border:1px solid #e2e8f0;">
        <div style="display:flex; align-items:center; gap:10px; margin-bottom:12px;">
          <div style="width:36px; height:36px; border-radius:10px; background:#fef3c7; color:#d97706; display:flex; align-items:center; justify-content:center; font-size:18px;">⚠️</div>
          <div>
            <div style="font-size:15px; font-weight:800; color:#0f172a;">Kelengkapan Data Deklarasi</div>
            <div style="font-size:12px; color:#64748b;">Beberapa item belum lengkap, tetap lanjutkan?</div>
          </div>
        </div>
        ${renderSection('Belum memiliki Nomor WO', '#b45309', '#fef3c7', 'Tanpa WO', missingWo)}
        ${renderSection('Belum memiliki Nota / Kuitansi', '#0369a1', '#e0f2fe', 'Tanpa Nota', missingReceipt)}
        <div style="display:flex; gap:10px; margin-top:16px;">
          <button id="btn-warn-cancel" style="flex:1; padding:10px 14px; border-radius:10px; border:1px solid #cbd5e1; background:#ffffff; color:#334155; font-size:13px; font-weight:700; cursor:pointer;">Lengkapi Dulu</button>
          <button id="btn-warn-proceed" style="flex:1; padding:10px 14px; border-radius:10px; border:none; background:#0284c7; color:#ffffff; font-size:13px; font-weight:700; cursor:pointer;">Tetap Kirim</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    const itemMap = new Map([...missingWo, ...missingReceipt].filter(e => e && e.id).map(e => [Number(e.id), e]));
    overlay.querySelectorAll('.deklarasi-missing-item').forEach(el => {
      el.onclick = () => {
        const expId = Number(el.dataset.expId);
        const expObj = itemMap.get(expId);
        overlay.remove();
        if (onEditItem && expObj) onEditItem(expObj);
      };
    });
    document.getElementById('btn-warn-cancel').onclick = () => overlay.remove();
    document.getElementById('btn-warn-proceed').onclick = () => {
      overlay.remove();
      onProceed();
    };
  }

  // Staging Area Handlers
  document.getElementById('btn-open-staging-modal')?.addEventListener('click', openStagingModal);
  document.getElementById('btn-open-period-audit')?.addEventListener('click', openPeriodAuditSheet);
  document.getElementById('btn-close-staging')?.addEventListener('click', () => closeModal('modal-staging'));
  document.getElementById('btn-submit-staging-assign')?.addEventListener('click', submitStagingAssign);
  document.getElementById('btn-staging-auto-link')?.addEventListener('click', autoLinkStagingExpenses);
  document.getElementById('staging-st-picker-btn')?.addEventListener('click', openStagingStPicker);
  document.getElementById('btn-close-staging-picker')?.addEventListener('click', () => closeModal('modal-staging-st-picker'));
  document.getElementById('btn-close-date-fix')?.addEventListener('click', () => closeModal('modal-date-fix'));

  // Sync WO & ST Bina Pertiwi Handlers (Read-only akun; ganti akun satu pintu di menu Pengaturan)
  const btnSyncBp = document.getElementById('btn-sync-bp');
  if (btnSyncBp) {
    btnSyncBp.onclick = async () => {
      openModal('modal-bp-sync');
      const statusBox = document.getElementById('bp-sync-status');
      const gotoSettingsBtn = document.getElementById('bp-sync-goto-settings');
      if (statusBox) statusBox.style.display = 'none';
      if (gotoSettingsBtn) gotoSettingsBtn.style.display = 'none';

      const connectedCard = document.getElementById('bp-connected-card');
      const connectedName = document.getElementById('bp-connected-name');
      const badge = document.getElementById('bp-account-badge');
      const syncBtn = document.getElementById('btn-do-bp-sync');

      try {
        const res = await fetch('/api/user/bp-account');
        const user = await res.json();
        if (user.bp_login) {
          if (connectedCard) connectedCard.style.display = 'block';
          const validFullname = user.fullname && user.fullname !== 'Mekanik Lapangan' && !/^BP\//i.test(user.fullname.trim())
            ? user.fullname.trim()
            : '';
          const nrpText = user.nrp || user.bp_login;
          if (connectedName) {
            connectedName.textContent = validFullname && nrpText && validFullname !== nrpText
              ? `${validFullname} (${nrpText})`
              : (validFullname || nrpText);
          }
          if (badge) {
            badge.textContent = 'Siap Sync';
            badge.style.background = '#dcfce7';
            badge.style.color = '#15803d';
          }
          if (syncBtn) syncBtn.disabled = false;
        } else {
          if (connectedCard) connectedCard.style.display = 'none';
          if (badge) {
            badge.textContent = 'Belum Login';
            badge.style.background = '#fee2e2';
            badge.style.color = '#dc2626';
          }
          if (statusBox) {
            statusBox.style.display = 'block';
            statusBox.style.background = '#fef2f2';
            statusBox.style.color = '#dc2626';
            statusBox.innerText = 'Sesi akun BP belum terhubung. Silakan login ulang melalui menu Pengaturan.';
          }
          if (gotoSettingsBtn) gotoSettingsBtn.style.display = 'block';
          if (syncBtn) syncBtn.disabled = true;
        }
      } catch (err) {}
    };
  }

  document.getElementById('bp-sync-goto-settings')?.addEventListener('click', () => {
    closeModal('modal-bp-sync');
    showInlinePage('settings');
  });

  document.getElementById('btn-close-bp-sync').onclick = () => {
    closeModal('modal-bp-sync');
  };

  document.getElementById('btn-do-bp-sync').onclick = async () => {
    const statusBox = document.getElementById('bp-sync-status');
    const gotoSettingsBtn = document.getElementById('bp-sync-goto-settings');
    const syncBtn = document.getElementById('btn-do-bp-sync');

    syncBtn.disabled = true;
    syncBtn.innerText = '⏳ Menghubungkan ke BP...';
    if (gotoSettingsBtn) gotoSettingsBtn.style.display = 'none';
    statusBox.style.display = 'block';
    statusBox.style.background = '#e0f2fe';
    statusBox.style.color = '#0369a1';
    statusBox.innerText = 'Memeriksa sesi login & mengambil data ST dan WO...';

    try {
      const res = await fetch('/api/wo/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(90000)
          : undefined
      });

      const data = await res.json();

      if (!res.ok || data.error) {
        throw new Error(data.error || 'Gagal sinkronisasi');
      }

      if (Array.isArray(data.surat_tugas)) cachedStPickerList = data.surat_tugas;
      if (Array.isArray(data.pengajuan_st)) cachedPengajuanList = data.pengajuan_st;

      statusBox.style.background = '#dcfce7';
      statusBox.style.color = '#15803d';
      statusBox.innerText = `✅ ${data.message || 'Sinkronisasi berhasil!'}`;

      // Refresh master cache WO, ST & Pengajuan
      try {
        const [woRes, pengRes] = await Promise.all([
          fetch('/api/wo?include_closed=true'),
          fetch('/api/pengajuan-st').catch(() => null)
        ]);
        if (woRes.ok) allMasterWos = await woRes.json();
        if (pengRes && pengRes.ok) {
          const pengData = await pengRes.json();
          cachedPengajuanList = Array.isArray(pengData.items) ? pengData.items : [];
          pengajuanProfileCache = pengData.profile || null;
          pengajuanFormSchemaCache = pengData.form_schema || null;
        }
      } catch(e) {}

      // Refresh data tampilan
      if (window.isViewingNonSt) {
        await loadNonStDetail();
      } else if (currentSt) {
        await loadStDetail(currentSt.id);
      } else {
        await loadInitialData();
      }
      if (document.getElementById('st-inline-section')?.style.display !== 'none') {
        try {
          const stRes = await fetch('/api/st');
          if (stRes.ok) renderStPickerList(await stRes.json());
        } catch {}
      }
      if (document.getElementById('pengajuan-inline-section')?.style.display !== 'none') {
        renderPengajuanProfileAndSchema();
      }

      setTimeout(() => {
        closeModal('modal-bp-sync');
      }, 1500);

    } catch (err) {
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      const errMsg = isTimeout
        ? 'Waktu sinkronisasi habis (>90 detik). Server portal BP sedang lambat, silakan coba lagi.'
        : (err.message || 'Gagal sinkronisasi');
      statusBox.style.background = '#fee2e2';
      statusBox.style.color = '#dc2626';
      statusBox.innerText = `❌ Error: ${errMsg}`;
      if (gotoSettingsBtn && /kredensial|login|sesi|password|expired|ditolak/i.test(errMsg)) {
        gotoSettingsBtn.style.display = 'block';
      }
    } finally {
      syncBtn.disabled = false;
      syncBtn.innerText = '🚀 Mulai Tarik Data';
    }
  };
}

let cachedStPickerList = [];
let cachedPengajuanList = [];
let pengajuanProfileCache = null;
let pengajuanFormSchemaCache = null;
let currentStFilter = 'active';
let currentStMainTab = 'deklarasi';
let deklarasiSubFilter = 'active';
let pengajuanSubFilter = 'PENDING';
let stPickerSearchBound = false;

window.setDeklarasiSubFilter = function(sub) {
  deklarasiSubFilter = sub === 'declared' ? 'declared' : 'active';
  currentStFilter = deklarasiSubFilter;
  document.querySelectorAll('.deklarasi-sub-chip').forEach((btn) => {
    const active = btn.dataset.sub === deklarasiSubFilter;
    btn.style.borderColor = active ? 'var(--bp-orange)' : '#e2e8f0';
    btn.style.background = active ? 'var(--bp-orange-light)' : '#ffffff';
    btn.style.color = active ? 'var(--bp-orange-dark)' : '#475569';
    btn.style.fontWeight = active ? '800' : '700';
  });
  renderStPickerList(cachedStPickerList);
};

// ==================== EKSPOR DEKLARASI (ZIP: Excel + nota) ====================
// Fitur di halaman Pengaturan: pilih satu/beberapa ST (bawaan = ST yang sedang
// terbuka) lalu unduh ZIP berisi Rincian_Deklarasi.xlsx + foto/PDF nota.
let exportStCache = [];
let exportStSelectedIds = new Set();
let exportStSummary = null;
let exportStBound = false;
let exportStUserTouched = false;
let exportStSummarySeq = 0;
let exportStPickDraft = new Set();

function exportStHeaders() {
  const session = window.getStSession?.();
  return session?.id ? { 'X-ST-Session': session.id } : {};
}

function fmtExportBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

function exportStStatusLabel(st) {
  return isStFinished(st) ? 'Deklarasi' : 'Aktif';
}

function exportStSelectedList() {
  return Array.from(exportStSelectedIds)
    .map((id) => exportStCache.find((st) => Number(st.id) === Number(id)) || { id, st_number: `ST #${id}` })
    .filter(Boolean);
}

function renderExportStChips() {
  const wrap = document.getElementById('export-st-chips');
  if (!wrap) return;
  const items = exportStSelectedList();
  if (items.length === 0) {
    wrap.innerHTML = '';
    return;
  }
  wrap.innerHTML = items.map((st) => `
    <span class="export-st-chip">
      <span class="export-st-chip-label">${escapeHtml(st.st_number || `ST #${st.id}`)}</span>
      <button type="button" class="export-st-chip-x" data-export-st-remove="${Number(st.id)}" aria-label="Hapus ${escapeHtml(st.st_number || '')}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </span>
  `).join('');
  wrap.querySelectorAll('[data-export-st-remove]').forEach((btn) => {
    btn.addEventListener('click', () => {
      exportStUserTouched = true;
      exportStSelectedIds.delete(Number(btn.dataset.exportStRemove));
      renderExportStSection();
      void refreshExportStSummary();
    });
  });
}

function renderExportStSummaryText() {
  const box = document.getElementById('export-st-summary');
  const downloadBtn = document.getElementById('btn-export-st-download');
  const titleEl = document.getElementById('export-st-picker-title');
  const metaEl = document.getElementById('export-st-picker-meta');
  const count = exportStSelectedIds.size;

  if (titleEl) titleEl.textContent = count > 0 ? `${count} Surat Tugas dipilih` : 'Pilih Surat Tugas';
  if (metaEl) metaEl.textContent = count > 0 ? 'Ketuk untuk ganti pilihan' : 'Belum ada ST dipilih';
  if (downloadBtn) downloadBtn.disabled = count === 0 || downloadBtn.dataset.loading === '1';
  exportStPickCount(count);

  if (!box) return;
  if (count === 0) {
    box.textContent = 'Pilih ST untuk melihat isi ekspor.';
    return;
  }
  const t = exportStSummary?.totals;
  if (!t) {
    box.textContent = 'Menghitung isi ekspor…';
    return;
  }
  const parts = [
    `${t.st} ST`,
    `${t.expenses} baris`,
    `${t.files} nota (${fmtExportBytes(t.bytes)})`,
  ];
  if (t.missing > 0) parts.push(`${t.missing} file tidak tersedia`);
  box.innerHTML = `<span>${escapeHtml(parts.join(' · '))}</span>`;
  if (t.missing > 0) {
    box.innerHTML += '<span class="export-st-warn">File yang sudah tidak ada di server tetap tercatat di Excel dengan status “Tidak tersedia”.</span>';
  }
}

function renderExportStSection() {
  renderExportStChips();
  renderExportStSummaryText();
}

async function refreshExportStSummary() {
  const seq = ++exportStSummarySeq;
  const ids = Array.from(exportStSelectedIds);
  if (ids.length === 0) {
    exportStSummary = null;
    renderExportStSection();
    return;
  }
  try {
    const res = await fetch(`/api/st/export-summary?ids=${ids.join(',')}`, {
      credentials: 'same-origin',
      headers: exportStHeaders(),
    });
    if (!res.ok) throw new Error(`Ringkasan gagal (${res.status})`);
    const data = await res.json();
    if (seq !== exportStSummarySeq) return;
    exportStSummary = data;
  } catch {
    if (seq !== exportStSummarySeq) return;
    exportStSummary = null;
    renderExportStSummaryText();
    const box = document.getElementById('export-st-summary');
    if (box) box.textContent = 'Ringkasan isi ekspor belum bisa dimuat. Coba lagi.';
    return;
  }
  renderExportStSection();
}

function exportStPickCount(n) {
  const countEl = document.getElementById('export-st-picked-count');
  if (countEl) countEl.textContent = `${n} dipilih`;
  const applyBtn = document.getElementById('btn-export-st-apply');
  if (applyBtn) applyBtn.textContent = n > 0 ? `Terapkan (${n})` : 'Terapkan';
  if (applyBtn) applyBtn.disabled = n === 0;
}

function exportStPeriodShort(st) {
  const start = String(st?.start_date || '');
  const end = String(st?.end_date || '');
  if (!start && !end) return '-';
  const p = (iso) => {
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? { y: m[1], mo: Number(m[2]), d: Number(m[3]) } : null;
  };
  const a = p(start);
  const b = p(end) || a;
  if (!a || !b) return fmtStagingPeriod(st);
  const mon = (n) => (monthNamesShort[n - 1] || '');
  if (a.mo === b.mo && a.y === b.y) return `${a.d}–${b.d} ${mon(b.mo)} ${b.y.slice(2)}`;
  return `${a.d} ${mon(a.mo)} – ${b.d} ${mon(b.mo)} ${b.y.slice(2)}`;
}

function renderExportStPickerList() {
  const list = document.getElementById('export-st-picker-list');
  if (!list) return;
  const query = (document.getElementById('export-st-search')?.value || '').trim().toLowerCase();
  const sts = exportStCache
    .slice()
    .filter((st) => {
      if (!query) return true;
      return `${st.st_number || ''} ${st.title || ''}`.toLowerCase().includes(query);
    })
    .sort((a, b) => {
      const endCmp = String(b.end_date || '').localeCompare(String(a.end_date || ''));
      if (endCmp !== 0) return endCmp;
      return Number(b.id || 0) - Number(a.id || 0);
    });

  exportStPickCount(exportStPickDraft.size);

  if (sts.length === 0) {
    list.innerHTML = `<div class="exp-empty">${exportStCache.length === 0
      ? 'Belum ada Surat Tugas.<br>Sinkronkan data ST dari portal BP dulu.'
      : 'Tidak ada ST yang cocok.<br>Coba kata kunci lain.'}</div>`;
    return;
  }

  list.innerHTML = sts.map((st) => {
    const selected = exportStPickDraft.has(Number(st.id));
    const finished = isStFinished(st);
    const rows = Number(st.total_expenses) > 0
      ? `${Number(st.total_days) || 0} hari`
      : '0 nota';
    return `
      <button type="button" class="exp-card ${selected ? 'is-selected' : ''}" data-export-pick-id="${Number(st.id)}" aria-pressed="${selected ? 'true' : 'false'}">
        <span class="exp-check" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 13 4.5 4.5L19 7"/></svg>
        </span>
        <span class="exp-card-copy">
          <span class="exp-card-top">
            <span class="exp-card-number">${escapeHtml(st.st_number || `ST #${st.id}`)}</span>
            <span class="exp-badge ${finished ? 'is-done' : 'is-active'}">${finished ? 'Deklarasi' : 'Aktif'}</span>
          </span>
          ${st.title ? `<span class="exp-card-title">${escapeHtml(st.title)}</span>` : ''}
          <span class="exp-card-meta">
            <span>${escapeHtml(exportStPeriodShort(st))}</span>
            <span class="dot">·</span>
            <span>${escapeHtml(rows)}</span>
            <span class="dot">·</span>
            <span>${fmtRp(Number(st.total_expenses) || 0)}</span>
          </span>
        </span>
      </button>
    `;
  }).join('');

  list.querySelectorAll('[data-export-pick-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.exportPickId);
      if (exportStPickDraft.has(id)) exportStPickDraft.delete(id);
      else exportStPickDraft.add(id);
      const on = exportStPickDraft.has(id);
      btn.classList.toggle('is-selected', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      exportStPickCount(exportStPickDraft.size);
    });
  });
}

async function openExportStPicker() {
  exportStPickDraft = new Set(exportStSelectedIds);
  await loadExportStList();
  const search = document.getElementById('export-st-search');
  if (search) search.value = '';
  renderExportStPickerList();
  openModal('modal-export-st-picker');
}

async function loadExportStList(force = false) {
  if (!force && exportStCache.length > 0) return exportStCache;
  try {
    const res = await fetch('/api/st', { credentials: 'same-origin', headers: exportStHeaders() });
    if (!res.ok) throw new Error(`Daftar ST gagal (${res.status})`);
    const data = await res.json();
    if (Array.isArray(data)) exportStCache = data;
  } catch {
    // biarkan daftar lama; user tetap bisa memakai ST yang tersimpan
  }
  return exportStCache;
}

function applyExportStDefaultSelection() {
  // Bawaan hanya dipakai sebelum user menyentuh pilihan (hapus chip / terapkan
  // pilihan sendiri), supaya pilihan yang sengaja dikosongkan tidak kembali.
  if (exportStUserTouched) return;
  if (exportStSelectedIds.size > 0) return;
  const id = Number(currentSt?.id);
  if (Number.isInteger(id) && id > 0) exportStSelectedIds.add(id);
}

function bindExportStSection() {
  if (exportStBound) return;
  exportStBound = true;

  document.getElementById('btn-export-st-picker')?.addEventListener('click', () => { void openExportStPicker(); });
  document.getElementById('btn-close-export-st-picker')?.addEventListener('click', () => closeModal('modal-export-st-picker'));
  document.getElementById('export-st-search')?.addEventListener('input', renderExportStPickerList);
  document.getElementById('btn-export-st-clear')?.addEventListener('click', () => {
    exportStPickDraft = new Set();
    renderExportStPickerList();
  });
  document.getElementById('btn-export-st-apply')?.addEventListener('click', () => {
    exportStUserTouched = true;
    exportStSelectedIds = new Set(exportStPickDraft);
    closeModal('modal-export-st-picker');
    renderExportStSection();
    void refreshExportStSummary();
  });
  document.getElementById('btn-export-st-download')?.addEventListener('click', () => { void downloadExportZip(); });
}

async function downloadExportZip() {
  const ids = Array.from(exportStSelectedIds);
  if (ids.length === 0) return;
  const btn = document.getElementById('btn-export-st-download');
  const originalText = btn ? btn.textContent : '';
  if (btn) {
    btn.dataset.loading = '1';
    btn.disabled = true;
    btn.textContent = 'Menyiapkan ZIP…';
  }
  try {
    const res = await fetch(`/api/st/export-zip?ids=${ids.join(',')}`, {
      credentials: 'same-origin',
      headers: exportStHeaders(),
    });
    if (!res.ok) {
      let message = `Gagal menyiapkan ZIP (${res.status}).`;
      try {
        const data = await res.json();
        if (data && data.error) message = data.error;
      } catch {}
      throw new Error(message);
    }
    const disposition = res.headers.get('Content-Disposition') || '';
    const starMatch = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    const plainMatch = disposition.match(/filename="([^"]+)"/i);
    let fileName = 'Deklarasi.zip';
    if (starMatch) {
      try { fileName = decodeURIComponent(starMatch[1]); } catch {}
    } else if (plainMatch) {
      fileName = plainMatch[1];
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    void showAppNotice(`ZIP ${fileName} (${fmtExportBytes(blob.size)}) sedang diunduh.`, 'Ekspor Siap', 'info');
  } catch (err) {
    void showAppAlert({
      title: 'Ekspor gagal',
      message: err?.message || 'Gagal menyiapkan berkas ekspor.',
      tone: 'danger',
    });
  } finally {
    if (btn) {
      btn.dataset.loading = '0';
      btn.textContent = originalText || 'Unduh ZIP';
      btn.disabled = exportStSelectedIds.size === 0;
    }
  }
}

async function initExportStSection() {
  bindExportStSection();
  applyExportStDefaultSelection();
  await loadExportStList();
  // currentSt bisa baru terisi setelah data ST selesai dimuat; coba lagi sekali.
  applyExportStDefaultSelection();
  renderExportStSection();
  void refreshExportStSummary();
}
window.setPengajuanSubFilter = function(sub) {
  pengajuanSubFilter = sub || 'PENDING';
  document.querySelectorAll('.pengajuan-sub-chip').forEach((btn) => {
    const active = btn.dataset.sub === pengajuanSubFilter;
    btn.style.borderColor = active ? 'var(--bp-orange)' : '#e2e8f0';
    btn.style.background = active ? 'var(--bp-orange-light)' : '#ffffff';
    btn.style.color = active ? 'var(--bp-orange-dark)' : '#475569';
    btn.style.fontWeight = active ? '800' : '700';
  });
  renderStPickerList(cachedStPickerList);
};

window.filterStPicker = function(filter) {
  if (filter === 'pengajuan') {
    currentStMainTab = 'pengajuan';
    currentStFilter = 'pengajuan';
  } else {
    currentStMainTab = 'deklarasi';
    if (filter === 'declared') {
      deklarasiSubFilter = 'declared';
    } else if (filter === 'active') {
      deklarasiSubFilter = 'active';
    }
    currentStFilter = deklarasiSubFilter;
    document.querySelectorAll('.deklarasi-sub-chip').forEach((btn) => {
      const active = btn.dataset.sub === deklarasiSubFilter;
      btn.style.borderColor = active ? 'var(--bp-orange)' : '#e2e8f0';
      btn.style.background = active ? 'var(--bp-orange-light)' : '#ffffff';
      btn.style.color = active ? 'var(--bp-orange-dark)' : '#475569';
      btn.style.fontWeight = active ? '800' : '700';
    });
  }

  ['deklarasi', 'pengajuan'].forEach(tab => {
    const btn = document.getElementById(`tab-st-${tab}`);
    if (btn) {
      btn.classList.toggle('active', tab === currentStMainTab);
      if (tab === currentStMainTab) {
        btn.style.background = '#fff';
        btn.style.color = '#0f172a';
        btn.style.fontWeight = '800';
        btn.style.boxShadow = '0 1px 4px rgba(0,0,0,0.06)';
      } else {
        btn.style.background = 'transparent';
        btn.style.color = '#64748b';
        btn.style.fontWeight = '700';
        btn.style.boxShadow = 'none';
      }
    }
  });
  const dekBar = document.getElementById('deklarasi-subfilter-bar');
  if (dekBar) {
    dekBar.style.display = currentStMainTab === 'deklarasi' ? 'flex' : 'none';
  }
  const subBar = document.getElementById('pengajuan-subfilter-bar');
  if (subBar) {
    subBar.style.display = currentStMainTab === 'pengajuan' ? 'flex' : 'none';
  }
  const addPengBtn = document.getElementById('btn-open-pengajuan-form');
  if (addPengBtn) {
    addPengBtn.style.display = currentStMainTab === 'pengajuan' ? 'inline-flex' : 'none';
  }

  renderStPickerList(cachedStPickerList);
};

function isStDeclined(st) {
  if (!st) return false;
  const rawStatus = (st.status || '').toUpperCase();
  const steps = rawStatus.split(/\s*->\s*/).map(s => s.trim()).filter(Boolean);
  const lastStep = steps.length > 0 ? steps[steps.length - 1] : rawStatus;
  return /DECLINED?|REJECT|TOLAK|REVIS[IE]/.test(lastStep);
}

function isStFinished(st) {
  if (!st) return false;
  if (isStDeclined(st)) return false;
  const rawStatus = (st.status || '').toUpperCase();
  return rawStatus.includes('APPROVED') || rawStatus.includes('CONFIRMED') || rawStatus.includes('COMPLETED') || rawStatus === 'CLOSED' || rawStatus.includes('DECLARED') || rawStatus.includes('SELESAI') || rawStatus.includes('DONE') || rawStatus.includes('VERIFIED') || rawStatus.includes('FINISH');
}

let unlockedStIds = new Set();

function isStOnProgress(st) {
  return Boolean(st && (st.status || '').toUpperCase() === 'ON_PROGRESS');
}

function isStLocked(st) {
  return isStFinished(st) || (isStOnProgress(st) && !unlockedStIds.has(st.id));
}

function toggleUnlockSt(stId) {
  if (unlockedStIds.has(stId)) {
    unlockedStIds.delete(stId);
  } else {
    unlockedStIds.add(stId);
  }
  loadStDetail(stId);
}

function isValidIsoDate(d) {
  if (!d || typeof d !== 'string') return false;
  if (d.startsWith('-') || d.startsWith('0000')) return false;
  return !Number.isNaN(new Date(d + 'T00:00:00').getTime());
}

function renderStPickerList(sts) {
  cachedStPickerList = sts || [];
  const container = document.getElementById('st-picker-list');
  const countLabel = document.getElementById('st-picker-count');
  const searchInput = document.getElementById('st-picker-search');
  if (searchInput && !stPickerSearchBound) {
    stPickerSearchBound = true;
    searchInput.addEventListener('input', () => renderStPickerList(cachedStPickerList));
  }
  if (!container) return;

  const addPengBtn = document.getElementById('btn-open-pengajuan-form');
  if (addPengBtn) {
    addPengBtn.style.display = currentStFilter === 'pengajuan' ? 'inline-flex' : 'none';
  }

  const query = (searchInput?.value || '').trim().toLowerCase();

  if (currentStFilter === 'pengajuan') {
    renderPengajuanPickerList(container, countLabel, query);
    return;
  }

  // Filter ST berdasarkan status deklarasi, pencarian, & tanggal selesai, lalu urutkan aktif & terbaru
  const filteredSts = cachedStPickerList.filter(st => {
    const isDeclared = isStFinished(st);
    if (currentStFilter === 'active' && isDeclared) return false;
    if (currentStFilter === 'declared' && !isDeclared) return false;
    if (query) {
      const haystack = [
        st.st_number,
        st.destination,
        st.purpose,
        st.description,
        st.customer_name,
        st.status
      ].filter(Boolean).join(' ').toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  }).sort((a, b) => {
    const finDiff = (isStFinished(a) ? 1 : 0) - (isStFinished(b) ? 1 : 0);
    if (finDiff !== 0) return finDiff;
    const dateA = isValidIsoDate(a.end_date) ? new Date(a.end_date).getTime() : (isValidIsoDate(a.start_date) ? new Date(a.start_date).getTime() : 0);
    const dateB = isValidIsoDate(b.end_date) ? new Date(b.end_date).getTime() : (isValidIsoDate(b.start_date) ? new Date(b.start_date).getTime() : 0);
    if (dateB !== dateA) return dateB - dateA;
    return (b.id || 0) - (a.id || 0);
  });

  if (countLabel) countLabel.textContent = `${filteredSts.length} ST`;

  const hasNonStItems = Array.isArray(unassignedExpensesList) && unassignedExpensesList.length > 0;
  const nonStMatchesQuery = !query || 'non-st staging pengeluaran mandiri'.includes(query);
  const showNonStCard = (currentStFilter === 'active' || currentStFilter === 'all') && hasNonStItems && nonStMatchesQuery;

  let nonStCardHtml = '';
  if (showNonStCard) {
    const nonStTotal = unassignedExpensesList.reduce((sum, item) => sum + (item.amount || 0), 0);
    const isNonStActive = !!window.isViewingNonSt;
    const nonStBorder = isNonStActive ? '1.5px solid #ea580c' : '1px solid #fed7aa';
    const nonStBg = isNonStActive ? '#fff7ed' : '#fffaf5';
    nonStCardHtml = `
      <div data-action="select-non-st"
           style="position:relative; border:${nonStBorder};
                  background:${nonStBg};
                  border-radius:16px; padding:13px 14px; cursor:pointer; display:flex; flex-direction:column; gap:7px;
                  box-shadow:${isNonStActive ? '0 4px 12px rgba(234,88,12,0.16)' : '0 1px 3px rgba(15,23,42,0.03)'};
                  transition:all 0.15s ease;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap;">
            <span style="font-weight:800; font-size:13px; color:#9a3412; letter-spacing:-0.2px;">Pengeluaran Non-ST</span>
            <span style="font-size:10px; background:#ffedd5; color:#c2410c; border:1px solid #fed7aa; padding:2px 8px; border-radius:999px; font-weight:750;">Non-ST</span>
          </div>
          ${isNonStActive
            ? '<span style="font-size:10px; background:#ea580c; color:#ffffff; padding:2px 8px; border-radius:999px; font-weight:800; letter-spacing:0.3px;">AKTIF</span>'
            : '<span style="font-size:11.5px; color:#ea580c; font-weight:650;">Pilih &rsaquo;</span>'}
        </div>
        <div style="font-size:12.5px; font-weight:600; color:#475569; line-height:1.35;">
          Pengeluaran di luar periode ST (belum ditautkan)
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; margin-top:2px; padding-top:8px; border-top:1px solid #ffedd5; font-size:11.5px; color:#c2410c;">
          <span style="font-weight:700;">${unassignedExpensesList.length} Nota</span>
          <span style="font-weight:800; background:#ffedd5; color:#9a3412; padding:2px 8px; border-radius:999px;">
            ${fmtRp(nonStTotal)}
          </span>
        </div>
      </div>
    `;
  }

  if (filteredSts.length === 0 && !showNonStCard) {
    const declaredCount = cachedStPickerList.filter(st => isStFinished(st)).length;
    let emptyMsg = 'Belum ada Surat Tugas tersimpan.';
    if (currentStFilter === 'active') {
      emptyMsg = declaredCount > 0
        ? `Tidak ada ST Open (${declaredCount} ST sudah selesai di tab Close).`
        : 'Belum ada Surat Tugas Open.';
    }
    if (currentStFilter === 'declared') emptyMsg = 'Belum ada ST yang selesai deklarasi.';
    const switchCloseBtn = (currentStFilter === 'active' && declaredCount > 0)
      ? `<button type="button" data-action="deklarasi-subfilter" data-arg="declared" style="margin-top:10px; border:0; background:var(--bp-orange); color:#fff; font-size:12px; font-weight:800; padding:8px 14px; border-radius:10px; cursor:pointer;">Lihat ${declaredCount} ST di Close</button>`
      : '';
    container.innerHTML = `
      <div style="padding:24px 16px; text-align:center; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:14px; margin:8px 0;">
        <div style="font-size:28px; margin-bottom:8px;">📭</div>
        <div style="font-weight:750; font-size:13px; color:#334155; margin-bottom:4px;">${emptyMsg}</div>
        <div style="color:var(--muted); font-size:11.5px; line-height:1.4;">Gunakan tombol "🔄 Sync" untuk mengambil data terbaru dari portal BP.</div>
        ${switchCloseBtn}
      </div>
    `;
    return;
  }

  container.innerHTML = nonStCardHtml + filteredSts.map(st => {
    const isCurrent = !window.isViewingNonSt && currentSt && currentSt.id === st.id;
    const isDeclared = isStFinished(st);
    const hasStart = isValidIsoDate(st.start_date);
    const hasEnd = isValidIsoDate(st.end_date);
    const dateRangeText = hasStart && hasEnd
      ? `${formatDmy(st.start_date)} s/d ${formatDmy(st.end_date)}`
      : (hasEnd ? `s/d ${formatDmy(st.end_date)}` : (hasStart ? formatDmy(st.start_date) : '-'));
    const durationText = !isDeclared && hasStart
      ? `Aktif ${Math.max(1, Math.ceil((Date.now() - new Date(st.start_date + 'T00:00:00').getTime()) / 86400000))} Hari`
      : (st.total_days ? `${st.total_days} Hari` : (isDeclared ? 'Selesai' : 'Aktif'));

    const isOnProg = isStOnProgress(st);
    const isDeclined = isStDeclined(st);
    const statusBadge = isDeclared 
      ? '<span style="font-size:10px; background:#dcfce7; color:#15803d; border:1px solid #bbf7d0; padding:2px 8px; border-radius:999px; font-weight:750;">Sudah Deklarasi</span>'
      : (isDeclined
        ? '<span style="font-size:10px; background:#fee2e2; color:#b91c1c; border:1px solid #fecaca; padding:2px 8px; border-radius:999px; font-weight:750;">Perlu Revisi</span>'
        : (isOnProg
          ? '<span style="font-size:10px; background:#fef3c7; color:#b45309; border:1px solid #fde68a; padding:2px 8px; border-radius:999px; font-weight:750;">On Progress</span>'
          : '<span style="font-size:10px; background:#f1f5f9; color:#334155; border:1px solid #e2e8f0; padding:2px 8px; border-radius:999px; font-weight:750;">Belum Deklarasi</span>'));

    const cardBorder = isCurrent ? '1.5px solid var(--bp-orange)' : '1px solid var(--line)';
    const cardBg = isCurrent ? 'var(--bp-orange-light)' : '#ffffff';

    const progressRowHtml = (isOnProg || isDeclined)
      ? `<div style="margin-top:2px;">${renderApprovalProgressBar(st.raw_status, st.status, false)}</div>`
      : '';

    return `
      <div data-action="select-active-st" data-arg="${Number(st.id)}" 
           style="position:relative; border:${cardBorder}; 
                  background:${cardBg}; 
                  border-radius:16px; padding:13px 14px; cursor:pointer; display:flex; flex-direction:column; gap:7px; 
                  box-shadow:${isCurrent ? '0 4px 12px var(--accent-glow-sm)' : '0 1px 3px rgba(15,23,42,0.03)'};
                  transition:all 0.15s ease;">
        
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap;">
            <span style="font-weight:800; font-size:13px; color:${isCurrent ? 'var(--bp-orange-dark)' : '#0f172a'}; letter-spacing:-0.2px;">${escapeHtml(st.st_number)}</span>
            ${statusBadge}
          </div>
          ${isCurrent 
            ? '<span style="font-size:10px; background:var(--bp-orange); color:#ffffff; padding:2px 8px; border-radius:999px; font-weight:800; letter-spacing:0.3px;">AKTIF</span>' 
            : '<span style="font-size:11.5px; color:#64748b; font-weight:650;">Pilih &rsaquo;</span>'}
        </div>

        <div style="font-size:13px; font-weight:700; color:#1e293b; line-height:1.35;">
          ${escapeHtml(st.title || 'Dinas Lapangan')}${!isDeclared ? (st.wo_required !== 0 && st.wo_required !== false
            ? '<span style="display:inline-block; margin-left:6px; font-size:10px; font-weight:750; background:var(--bp-orange-light); color:var(--bp-orange-dark); border:1px solid var(--bp-orange-border); padding:1px 6px; border-radius:6px; vertical-align:middle;">NEED WO</span>'
            : '<span style="display:inline-block; margin-left:6px; font-size:10px; font-weight:750; background:#f1f5f9; color:#64748b; border:1px solid #cbd5e1; padding:1px 6px; border-radius:6px; vertical-align:middle;">NO WO</span>') : ''}
        </div>

        ${progressRowHtml}

        <div style="display:flex; justify-content:space-between; align-items:center; margin-top:2px; padding-top:8px; border-top:1px solid ${isCurrent ? 'var(--bp-orange-border)' : '#f1f5f9'}; font-size:11.5px; color:${isCurrent ? 'var(--bp-orange-dark)' : 'var(--muted)'};">
          <span style="display:inline-flex; align-items:center; gap:5px;">
            <span>📅</span>
            <span>${dateRangeText}</span>
          </span>
          <span style="font-weight:750; background:${isCurrent ? 'var(--bp-orange-soft)' : '#f1f5f9'}; color:${isCurrent ? 'var(--bp-orange-dark)' : '#475569'}; padding:2px 8px; border-radius:999px;">
            ${durationText}
          </span>
        </div>
      </div>
    `;
  }).join('');
}

window.selectActiveSt = async function(stId) {
  window.isViewingNonSt = false;
  window.setStSetting('st_selected_id', String(stId));
  showInlinePage('home');
  await loadStDetail(stId);
};

window.selectNonSt = async function() {
  window.isViewingNonSt = true;
  window.setStSetting('st_selected_id', 'non-st');
  showInlinePage('home');
  await loadNonStDetail();
};

function formatShortApprovalRole(rawRole) {
  const up = String(rawRole || '').replace(/\([^)]*\)/g, '').trim().toUpperCase();
  if (!up) return 'Approval';
  if (up.includes('SPV') || up.includes('SECT') || up.includes('ATASAN')) return 'SPV';
  if (up.includes('DEPT')) return 'Dept Head';
  if (up.includes('DIV')) return 'Div Head';
  if (up.includes('SERVICE')) return 'Service';
  if (up.includes('HR') || up.includes('HC')) return 'HC / HR';
  if (up.includes('AUTHOR')) return 'Author';
  return up.charAt(0) + up.slice(1).toLowerCase();
}

function renderApprovalProgressBar(rawStatus, fallbackStatus = '') {
  const raw = String(rawStatus || '').trim();
  const fb = String(fallbackStatus || '').toUpperCase();
  const minSteps = 3;

  if (!raw) {
    let segs = ['ok', 'wait', 'idle'];
    let tagClass = 'wait';
    let tagText = '⏳ Wait: Approval ESS';
    if (fb === 'DECLINED') {
      segs = ['ok', 'fail', 'idle'];
      tagClass = 'fail';
      tagText = '✕ Ditolak / Revisi';
    } else if (fb === 'APPROVED' || fb === 'DECLARED') {
      segs = ['ok', 'ok', 'ok'];
      tagClass = 'ok';
      tagText = '✓ OK: Disetujui';
    }
    return `
      <div class="approval-progress-row">
        <div class="approval-seg-track">${segs.map((s) => `<span class="approval-seg ${s}"></span>`).join('')}</div>
        <span class="approval-focus-tag ${tagClass}">${escapeHtml(tagText)}</span>
      </div>`;
  }

  const endsWithArrow = /->\s*$/.test(raw);
  const parts = raw.split(/\s*->\s*/).map((s) => s.trim()).filter(Boolean);
  const segs = [];
  let focusClass = 'wait';
  let focusText = '⏳ Wait: Approval';

  parts.forEach((part, idx) => {
    const role = formatShortApprovalRole(part);
    const isCancel = /cancel|batal/i.test(part);
    const isDecline = /declined?|reject|tolak|revis[ie]/i.test(part);
    const isWait = /need\s*approval|waiting|pending|proses/i.test(part);
    const isOk = /approved|confirmed|completed|selesai|closed/i.test(part) || (role === 'Author' && (parts.length > 1 || endsWithArrow));

    if (isCancel || isDecline) {
      segs.push('fail');
      focusClass = 'fail';
      focusText = `✕ ${isCancel ? 'Batal' : 'Tolak'}: ${role}`;
    } else if (isWait) {
      segs.push('wait');
      focusClass = 'wait';
      focusText = `⏳ Wait: ${role}`;
    } else if (isOk) {
      segs.push('ok');
      focusClass = 'ok';
      focusText = `✓ OK: ${role}`;
    } else {
      segs.push('wait');
      focusClass = 'wait';
      focusText = `⏳ Wait: ${role}`;
    }

    // Jika rantai berakhir dengan "->" (misal "AUTHOR ->"), tahap berikutnya sedang menunggu SPV
    if (idx === parts.length - 1 && endsWithArrow && !isCancel && !isDecline) {
      segs.push('wait');
      focusClass = 'wait';
      focusText = role === 'Author' ? '⏳ Wait: SPV' : '⏳ Wait: Tahap Berikut';
    }
  });

  while (segs.length < minSteps) {
    segs.push('idle');
  }

  return `
    <div class="approval-progress-row">
      <div class="approval-seg-track" title="${escapeHtml(raw)}">${segs.map((s) => `<span class="approval-seg ${s}"></span>`).join('')}</div>
      <span class="approval-focus-tag ${focusClass}">${escapeHtml(focusText)}</span>
    </div>`;
}

function formatIsoShortId(iso) {
  if (!isValidIsoDate(iso)) return '-';
  return formatDmy(iso);
}

function getPengajuanDayCount(startIso, endIso) {
  if (!isValidIsoDate(startIso) || !isValidIsoDate(endIso)) return 0;
  const s = new Date(`${startIso}T00:00:00`).getTime();
  const e = new Date(`${endIso}T00:00:00`).getTime();
  if (e < s) return 0;
  return Math.round((e - s) / 86400000) + 1;
}

function renderPengajuanPickerList(container, countLabel, query) {
  const items = Array.isArray(cachedPengajuanList) ? cachedPengajuanList : [];
  const filtered = items.filter((item) => {
    const stStatus = (item.status || 'PENDING').toUpperCase();
    // Baris DRAFT hanya wadah sementara proses submit ke Bitrix — tidak ditampilkan di daftar.
    if (stStatus === 'DRAFT') return false;
    if (pengajuanSubFilter !== 'all' && stStatus !== pengajuanSubFilter) return false;
    if (query) {
      const hay = [
        item.st_number,
        item.keperluan,
        item.customer,
        item.lokasi,
        item.raw_status,
        item.wo_number
      ].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  if (countLabel) countLabel.textContent = `${filtered.length} Ajuan`;

  const hasEssData = items.some((i) => i.source === 'BP_ESS');
  const syncHintHtml = !hasEssData
    ? `<div style="padding:10px 12px; border-radius:12px; background:#eff6ff; border:1px solid #bfdbfe; font-size:11.5px; color:#1e40af; display:flex; align-items:center; justify-content:space-between; gap:8px;">
         <span>Data pengajuan ESS belum ditarik. Tekan <strong>Sync</strong> untuk mengambil daftar dari <code>list_pengajuandinas.php</code>.</span>
         <button type="button" data-action="click-el" data-target="btn-sync-bp" style="border:0; background:#2563eb; color:#fff; font-size:11px; font-weight:800; padding:6px 10px; min-height:36px; border-radius:8px; cursor:pointer; flex-shrink:0;">🔄 Sync</button>
       </div>`
    : '';

  if (filtered.length === 0) {
    container.innerHTML = `
      ${syncHintHtml}
      <div style="padding:24px 16px; text-align:center; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:16px; margin:6px 0;">
        <div style="font-size:28px; margin-bottom:8px;">📝</div>
        <div style="font-weight:800; font-size:13.5px; color:#334155; margin-bottom:4px;">Belum ada pengajuan ST di filter ini</div>
        <div style="color:var(--muted); font-size:11.5px; line-height:1.45; margin-bottom:12px;">Buat pengajuan ST baru dengan kalender anti-bentrok atau jalankan Sync untuk menarik pengajuan dari ESS.</div>
        <button type="button" data-action="open-pengajuan-form" style="border:0; background:var(--bp-orange); color:#fff; font-size:12px; font-weight:800; padding:8px 14px; min-height:40px; border-radius:10px; cursor:pointer;">+ Buat Pengajuan ST</button>
      </div>
    `;
    return;
  }

  const cardsHtml = filtered.map((item) => {
    const meta = getPengajuanBadgeMeta(item);
    const days = getPengajuanDayCount(item.start_date, item.end_date);

    const essLink = item.detail_path
      ? (item.detail_path.startsWith('http') ? item.detail_path : `https://apps.binapertiwi.co.id${item.detail_path.startsWith('/') ? '' : '/ess/'}${item.detail_path}`)
      : 'https://apps.binapertiwi.co.id/ess/form_pengajuandinas.php?id=0';

    const locText = [item.customer, item.lokasi].filter(Boolean).join(' • ');
    const actionRow = meta.isDraft
      ? `<div style="display:flex; gap:6px; margin-top:4px;" data-stop-prop="1">
           <button type="button" data-action="edit-pengajuan-draft" data-arg="${Number(item.id)}" data-stop-prop="1" style="flex:1; min-height:40px; border:1px solid #cbd5e1; background:#f8fafc; color:#0f172a; font-size:11.5px; font-weight:750; padding:6px 8px; border-radius:10px; cursor:pointer;">✏️ Edit</button>
           <button type="button" data-action="submit-pengajuan-draft" data-arg="${Number(item.id)}" data-stop-prop="1" style="flex:1.4; min-height:40px; border:0; background:#1b2552; color:#fff; font-size:11.5px; font-weight:800; padding:6px 8px; border-radius:10px; cursor:pointer;">🚀 Submit Bitrix</button>
           <button type="button" data-action="delete-pengajuan-draft" data-arg="${Number(item.id)}" data-stop-prop="1" style="min-width:40px; min-height:40px; border:1px solid #fecaca; background:#fef2f2; color:#dc2626; font-size:11.5px; font-weight:800; padding:6px 10px; border-radius:10px; cursor:pointer;" aria-label="Hapus draft">🗑️</button>
         </div>`
      : `<div style="display:flex; align-items:center; justify-content:space-between; gap:10px; margin-top:2px;">
           <div style="flex:1; min-width:0;">${renderApprovalProgressBar(item.raw_status, item.status)}</div>
           <span class="pengajuan-card__chevron">Detail ›</span>
         </div>`;

    return `
      <div class="pengajuan-card ${meta.cardClass}" role="button" tabindex="0"
           data-action="open-pengajuan-detail" data-arg="${Number(item.id)}">
        <div class="pengajuan-card__top">
          <span class="pengajuan-card__number">${escapeHtml(item.st_number || 'Menunggu No. ST')}</span>
          <span class="pengajuan-badge ${meta.badgeClass}">${meta.label}</span>
        </div>
        <div class="pengajuan-card__title">${escapeHtml(item.keperluan || 'Dinas Lapangan')}</div>
        ${locText ? `<div class="pengajuan-card__meta"><span>📍</span><span>${escapeHtml(locText)}</span></div>` : ''}
        <div class="pengajuan-card__footer">
          <span class="pengajuan-card__date">📅 ${formatIsoShortId(item.start_date)} – ${formatIsoShortId(item.end_date)}</span>
          <span class="pengajuan-card__days">${days} Hari</span>
        </div>
        ${actionRow}
      </div>
    `;
  }).join('');

  container.innerHTML = syncHintHtml + cardsHtml;
}

function getPengajuanBadgeMeta(item) {
  const status = (item?.status || 'PENDING').toUpperCase();
  const isDraft = status === 'DRAFT';
  if (status === 'APPROVED') {
    return { status, isDraft: false, label: 'Disetujui', badgeClass: 'pengajuan-badge--approved', cardClass: 'pengajuan-card--approved' };
  }
  if (status === 'DECLINED' || status === 'CANCELED') {
    return {
      status,
      isDraft: false,
      label: status === 'CANCELED' ? 'Dibatalkan' : 'Ditolak',
      badgeClass: 'pengajuan-badge--declined',
      cardClass: 'pengajuan-card--declined',
    };
  }
  if (isDraft) {
    return { status, isDraft: true, label: 'Draft Lokal', badgeClass: 'pengajuan-badge--draft', cardClass: 'pengajuan-card--draft' };
  }
  return { status, isDraft: false, label: 'Menunggu', badgeClass: 'pengajuan-badge--pending', cardClass: 'pengajuan-card--pending' };
}

window.openDeclaredStFromPengajuan = function(stId) {
  closeModal('modal-pengajuan-detail');
  if (typeof loadStDetail === 'function') {
    loadStDetail(stId);
  }
};

window.openPengajuanDetailSheet = function(pengajuanId) {
  const item = (Array.isArray(cachedPengajuanList) ? cachedPengajuanList : []).find((p) => Number(p.id) === Number(pengajuanId));
  const bodyEl = document.getElementById('pengajuan-detail-body');
  if (!item || !bodyEl) return;

  const meta = getPengajuanBadgeMeta(item);
  const days = getPengajuanDayCount(item.start_date, item.end_date);
  const essLink = item.detail_path
    ? (item.detail_path.startsWith('http') ? item.detail_path : `https://apps.binapertiwi.co.id${item.detail_path.startsWith('/') ? '' : '/ess/'}${item.detail_path}`)
    : 'https://apps.binapertiwi.co.id/ess/list_pengajuandinas.php';

  const matchingDeclaredSt = item.st_number
    ? (Array.isArray(cachedStPickerList) ? cachedStPickerList : []).find((st) => st.st_number === item.st_number)
    : null;

  const rows = [
    { label: 'Keperluan', value: item.keperluan || 'Dinas Lapangan' },
    { label: 'Customer', value: item.customer || '-' },
    { label: 'Lokasi', value: item.lokasi || '-' },
    item.wo_number ? { label: 'Work Order', value: item.wo_number } : null,
    { label: 'Pemohon', value: [item.pemohon, item.nrp].filter(Boolean).join(' • ') || '-' },
    item.dept ? { label: 'Departemen', value: item.dept } : null,
    Number(item.upd_amount) > 0
      ? { label: 'Estimasi UPD', value: `Rp ${new Intl.NumberFormat('id-ID').format(Number(item.upd_amount))}` }
      : null,
    item.transport_type ? { label: 'Transportasi', value: item.transport_type } : null,
    item.trip_type ? { label: 'Jenis Dinas', value: item.trip_type } : null,
    (item.synced_at || item.updated_at)
      ? { label: 'Update Terakhir', value: formatWibTimestamp(item.synced_at || item.updated_at) }
      : null,
  ].filter(Boolean);

  const rowsHtml = rows.map((r) => `
    <div class="pengajuan-detail-row">
      <span class="pengajuan-detail-row__label">${escapeHtml(r.label)}</span>
      <span class="pengajuan-detail-row__value">${escapeHtml(r.value)}</span>
    </div>
  `).join('');

  const progressHtml = !meta.isDraft
    ? `<div class="pengajuan-detail-progress">
         ${renderApprovalProgressBar(item.raw_status, item.status)}
         ${item.raw_status ? `<div class="pengajuan-detail-progress__raw">${escapeHtml(item.raw_status)}</div>` : ''}
       </div>`
    : '';

  let actionsHtml = '';
  if (meta.isDraft) {
    actionsHtml = `
      <button type="button" class="pengajuan-detail-btn pengajuan-detail-btn--secondary" data-action="detail-edit-pengajuan" data-arg="${Number(item.id)}">✏️ Edit Draft</button>
      <button type="button" class="pengajuan-detail-btn pengajuan-detail-btn--primary" data-action="detail-submit-pengajuan" data-arg="${Number(item.id)}">🚀 Submit Bitrix</button>
    `;
  } else if (matchingDeclaredSt) {
    actionsHtml = `
      <a href="${escapeHtml(essLink)}" target="_blank" rel="noopener noreferrer" class="pengajuan-detail-btn pengajuan-detail-btn--secondary">ESS ↗</a>
      <button type="button" class="pengajuan-detail-btn pengajuan-detail-btn--primary" data-action="open-declared-st" data-arg="${Number(matchingDeclaredSt.id)}">Buka Deklarasi ST →</button>
    `;
  } else {
    actionsHtml = `
      <button type="button" class="pengajuan-detail-btn pengajuan-detail-btn--secondary" data-action="close-modal" data-arg="modal-pengajuan-detail">Tutup</button>
      <a href="${escapeHtml(essLink)}" target="_blank" rel="noopener noreferrer" class="pengajuan-detail-btn pengajuan-detail-btn--primary">Buka di ESS ↗</a>
    `;
  }

  bodyEl.innerHTML = `
    <div class="pengajuan-detail-header">
      <div style="min-width:0;">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <span class="pengajuan-badge ${meta.badgeClass}">${meta.label}</span>
          <span class="pengajuan-detail-sub">${escapeHtml(item.st_number || 'Menunggu No. ST')}</span>
        </div>
        <h3 id="pengajuan-detail-title" class="pengajuan-detail-title">${escapeHtml(item.keperluan || 'Detail Pengajuan ST')}</h3>
      </div>
      <button type="button" class="pengajuan-detail-close" data-action="close-modal" data-arg="modal-pengajuan-detail" aria-label="Tutup detail">✕</button>
    </div>

    <div class="pengajuan-detail-summary">
      <div>
        <div class="pengajuan-detail-summary__label">Periode Dinas</div>
        <div class="pengajuan-detail-summary__dates">${formatIsoShortId(item.start_date)} – ${formatIsoShortId(item.end_date)}</div>
      </div>
      <span class="pengajuan-detail-summary__pill">${days} Hari</span>
    </div>

    ${progressHtml}

    <div class="pengajuan-detail-list">
      ${rowsHtml}
    </div>

    <div id="pengajuan-extra-info-container"></div>
    ${!meta.isDraft && item.detail_path ? '<div id="pengajuan-rincian-container"></div>' : ''}

    <div class="pengajuan-detail-actions">
      ${actionsHtml}
    </div>
  `;

  openModal('modal-pengajuan-detail');
  if (!meta.isDraft && item.detail_path) {
    loadPengajuanEssDetail(item.id, false);
  }
};

function formatPengajuanRp(val) {
  return `Rp ${new Intl.NumberFormat('id-ID').format(Math.round(Number(val) || 0))}`;
}

window.togglePengajuanZeroItems = function(btn) {
  const wrap = document.getElementById('pengajuan-rincian-zero-wrap');
  if (!wrap) return;
  const hidden = wrap.style.display === 'none';
  wrap.style.display = hidden ? 'block' : 'none';
  btn.textContent = hidden ? 'Sembunyikan item Rp 0' : `Lihat ${wrap.dataset.count || ''} item Rp 0 lainnya`;
};

window.loadPengajuanEssDetail = async function(pengajuanId, forceRefresh = false) {
  const rincianEl = document.getElementById('pengajuan-rincian-container');
  const extraEl = document.getElementById('pengajuan-extra-info-container');
  if (!rincianEl) return;

  rincianEl.innerHTML = `
    <div class="pengajuan-rincian-card">
      <div class="pengajuan-rincian-header">
        <span class="pengajuan-rincian-title">Rincian Biaya Pengajuan</span>
        <span style="font-size:11px; color:#64748b; font-weight:600;">Memuat...</span>
      </div>
      <div class="pengajuan-rincian-skeleton">
        <div class="pengajuan-rincian-skeleton__bar" style="width:82%;"></div>
        <div class="pengajuan-rincian-skeleton__bar" style="width:65%;"></div>
        <div class="pengajuan-rincian-skeleton__bar" style="width:74%;"></div>
      </div>
    </div>
  `;

  try {
    const res = await fetch(`/api/pengajuan-st/${pengajuanId}/detail${forceRefresh ? '?refresh=1' : ''}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal memuat rincian');

    const detail = data.detail;
    if (!detail) {
      rincianEl.innerHTML = '';
      return;
    }

    if (extraEl && detail.info) {
      const extraRows = [
        detail.info.akomodasi ? { label: 'Akomodasi', value: detail.info.akomodasi } : null,
        detail.info.status_perjalanan ? { label: 'Status Perjalanan', value: detail.info.status_perjalanan } : null,
        detail.info.keterangan ? { label: 'Keterangan', value: detail.info.keterangan } : null,
        detail.info.tanggal_pengajuan ? { label: 'Tgl Pengajuan', value: detail.info.tanggal_pengajuan } : null,
        detail.comment ? { label: 'Catatan ESS', value: detail.comment } : null,
      ].filter(Boolean);

      extraEl.innerHTML = extraRows.length > 0
        ? `<div class="pengajuan-detail-list">
             ${extraRows.map((r) => `
               <div class="pengajuan-detail-row">
                 <span class="pengajuan-detail-row__label">${escapeHtml(r.label)}</span>
                 <span class="pengajuan-detail-row__value">${escapeHtml(r.value)}</span>
               </div>
             `).join('')}
           </div>`
        : '';
    }

    const items = Array.isArray(detail.rincian) ? detail.rincian : [];
    const nonZero = items.filter((it) => Number(it.total_biaya) > 0 || Number(it.biaya) > 0);
    const zeroOnly = items.filter((it) => Number(it.total_biaya) <= 0 && Number(it.biaya) <= 0);

    const renderRow = (it, muted = false) => {
      const subParts = [];
      if (it.hari) subParts.push(it.hari.replace(/@$/, '').trim());
      if (Number(it.biaya) > 0) subParts.push(`@ ${formatPengajuanRp(it.biaya)}`);
      const subHtml = subParts.length > 0
        ? `<div class="pengajuan-rincian-row__sub">${escapeHtml(subParts.join(' • '))}</div>`
        : '';
      return `
        <div class="pengajuan-rincian-row ${muted ? 'pengajuan-rincian-row--muted' : ''}">
          <div style="min-width:0;">
            <div class="pengajuan-rincian-row__name">${escapeHtml(it.nama)}</div>
            ${subHtml}
          </div>
          <div class="pengajuan-rincian-row__amount">${formatPengajuanRp(it.total_biaya)}</div>
        </div>
      `;
    };

    const activeHtml = nonZero.length > 0
      ? nonZero.map((it) => renderRow(it, false)).join('')
      : '<div style="padding:12px 14px; font-size:12px; color:#64748b;">Tidak ada komponen biaya bernilai &gt; Rp 0.</div>';

    const zeroHtml = zeroOnly.length > 0
      ? `<div id="pengajuan-rincian-zero-wrap" data-count="${zeroOnly.length}" style="display:none;">
           ${zeroOnly.map((it) => renderRow(it, true)).join('')}
         </div>
         <button type="button" class="pengajuan-rincian-toggle" data-action="toggle-pengajuan-zero">
           Lihat ${zeroOnly.length} item Rp 0 lainnya
         </button>`
      : '';

    rincianEl.innerHTML = `
      <div class="pengajuan-rincian-card">
        <div class="pengajuan-rincian-header">
          <span class="pengajuan-rincian-title">Rincian Biaya Pengajuan</span>
          <button type="button" class="pengajuan-rincian-refresh" data-action="refresh-pengajuan-detail" data-arg="${Number(pengajuanId)}">↻ Refresh</button>
        </div>
        ${activeHtml}
        ${zeroHtml}
        <div class="pengajuan-rincian-total">
          <span class="pengajuan-rincian-total__label">TOTAL PENGAJUAN</span>
          <span class="pengajuan-rincian-total__amount">${formatPengajuanRp(detail.total_biaya)}</span>
        </div>
      </div>
    `;
  } catch (err) {
    rincianEl.innerHTML = `
      <div class="pengajuan-rincian-card" style="padding:12px 14px; display:flex; align-items:center; justify-content:space-between; gap:8px;">
        <span style="font-size:12px; color:#bb3434; font-weight:600;">Gagal memuat rincian: ${escapeHtml(err.message)}</span>
        <button type="button" class="pengajuan-rincian-refresh" data-action="refresh-pengajuan-detail" data-arg="${Number(pengajuanId)}">Coba Lagi</button>
      </div>
    `;
  }
};

// ==================== MODULE: FORM PENGAJUAN ST ====================
let pengajuanCalMonth = getWibNow().getMonth();
let pengajuanCalYear = getWibNow().getFullYear();
let pengajuanOccupiedRanges = [];
let pengajuanDraftStorageKey = 'st_pengajuan_draft_v1';
let pengajuanUpdManualOverride = false;
let pengajuanLocationEntries = [];
let pengajuanCustomerEntries = [];

function isDateInPengajuanOccupied(iso) {
  return pengajuanOccupiedRanges.find((r) => iso >= r.start_date && iso <= r.end_date) || null;
}

function hasPengajuanRangeOverlap(startIso, endIso) {
  if (!startIso || !endIso) return null;
  return pengajuanOccupiedRanges.find((r) => r.start_date <= endIso && r.end_date >= startIso) || null;
}

function renderPengajuanProfileAndSchema() {
  const userObj = pengajuanProfileCache || window.getStUser?.() || {};
  const fullname = (userObj.fullname && userObj.fullname !== 'Mekanik Lapangan') ? userObj.fullname : (userObj.username || 'Mekanik BP');
  const nrp = userObj.nrp || userObj.bp_login || userObj.username || '-';
  const dept = userObj.dept || '';

  const avatarEl = document.getElementById('pengajuan-profile-avatar');
  const nameEl = document.getElementById('pengajuan-profile-name');
  const metaEl = document.getElementById('pengajuan-profile-meta');
  if (avatarEl) {
    const initials = fullname.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || 'BP';
    avatarEl.textContent = initials;
  }
  if (nameEl) nameEl.textContent = fullname;
  if (metaEl) metaEl.textContent = [nrp ? `NRP ${nrp}` : '', dept].filter(Boolean).join(' • ') || '-';

  const normalizeEntityLabel = (raw) => {
    const clean = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    if (clean === clean.toUpperCase() || clean === clean.toLowerCase()) {
      return clean.replace(/\b\w+/g, (w) => {
        if (/^(pt|cv|ud|fa|pd|tbk|ntb|ntt|dki|diy|pln|bca|bri|bni)$/i.test(w)) return w.toUpperCase();
        return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
      });
    }
    return clean;
  };

  // 1. Customer autocomplete (lengkap PT/CV + alias & inisial)
  const custMap = new Map();
  const registerCustomer = (rawCust, recencyIdx) => {
    const label = normalizeCustomerFullName(rawCust);
    if (!label || label.length < 2) return;
    const canon = stripCustomerEntityPrefix(label).toLowerCase();
    if (!canon) return;
    const hasEntity = /^(PT|CV|UD|FA|PD|KOPERASI|YAYASAN|PERUM)\b/i.test(label);
    const prev = custMap.get(canon);
    if (prev) {
      prev.count += 1;
      prev.bestOrder = Math.min(prev.bestOrder, recencyIdx);
      if (hasEntity && !/^(PT|CV|UD|FA|PD|KOPERASI|YAYASAN|PERUM)\b/i.test(prev.label)) {
        prev.label = label;
        prev.aliases = buildCustomerAliases(label);
      }
    } else {
      custMap.set(canon, {
        label,
        count: 1,
        bestOrder: recencyIdx,
        aliases: buildCustomerAliases(label),
      });
    }
  };
  (cachedPengajuanList || []).forEach((p, idx) => {
    splitCustomerList(p.customer).forEach((c) => registerCustomer(c, idx));
  });
  (allMasterWos || []).forEach((w, idx) => {
    splitCustomerList(w.customer).forEach((c) => registerCustomer(c, idx + 1000));
  });
  pengajuanCustomerEntries = Array.from(custMap.values())
    .sort((a, b) => (b.count - a.count) || (a.bestOrder - b.bestOrder) || a.label.localeCompare(b.label));

  // 2. Lokasi tujuan autocomplete (tanpa chip rekomendasi, dukungan multi-kota)
  const lokEntryMap = new Map();
  const registerLoc = (rawLoc, recencyIdx) => {
    const clean = String(rawLoc || '').replace(/\s+/g, ' ').trim();
    if (clean.length < 2) return;
    const key = clean.toLowerCase();
    const formatted = normalizeEntityLabel(clean);
    const prev = lokEntryMap.get(key);
    if (prev) {
      prev.count += 1;
      if (clean !== clean.toUpperCase() && clean !== clean.toLowerCase()) {
        prev.label = clean;
      }
      prev.bestOrder = Math.min(prev.bestOrder, recencyIdx);
    } else {
      lokEntryMap.set(key, {
        label: formatted,
        count: 1,
        bestOrder: recencyIdx,
        aliases: buildLocationAliases(formatted),
      });
    }
  };
  (cachedPengajuanList || []).forEach((p, idx) => {
    const raw = (p.lokasi || '').trim();
    if (!raw) return;
    const parts = raw.split(/[,;/]+/).map((s) => s.trim()).filter((s) => s.length >= 2);
    if (parts.length > 1) {
      parts.forEach((part) => registerLoc(part, idx));
    } else {
      registerLoc(raw, idx);
    }
  });
  pengajuanLocationEntries = Array.from(lokEntryMap.values())
    .sort((a, b) => (b.count - a.count) || (a.bestOrder - b.bestOrder) || a.label.localeCompare(b.label))
    .slice(0, 60);

  // Auto-fill No. HP tersimpan di localStorage
  const nohpInp = document.getElementById('pengajuan-nohp');
  if (nohpInp && !nohpInp.value.trim()) {
    try {
      const savedHp = window.getStSetting('st_user_nohp') || '';
      if (savedHp) nohpInp.value = savedHp;
    } catch {}
  }

  // Sinkronkan opsi dropdown dari ess_form_schemas bila ada
  const fields = Array.isArray(pengajuanFormSchemaCache?.fields) ? pengajuanFormSchemaCache.fields : [];
  const syncSelectOptions = (domId, schemaName) => {
    const sel = document.getElementById(domId);
    const schemaField = fields.find((f) => f.tag === 'select' && f.name === schemaName && Array.isArray(f.options) && f.options.length > 0);
    if (!sel || !schemaField) return;
    const prev = sel.value;
    sel.innerHTML = schemaField.options.map((opt) => {
      const isPlaceholder = /^--/.test(opt.label || '') || opt.value === 'judul';
      const val = isPlaceholder ? '' : opt.value;
      return `<option value="${escapeHtml(val)}">${escapeHtml(opt.label)}</option>`;
    }).join('');
    if (prev) sel.value = prev;
  };
  syncSelectOptions('pengajuan-wilayah', 'wilayah');
  syncSelectOptions('pengajuan-stay', 'stay');
  syncSelectOptions('pengajuan-activity', 'activity');
  syncSelectOptions('pengajuan-status-perjalanan', 'statusPerjalanan');
  syncSelectOptions('pengajuan-jenis-transport', 'jenistransportasi');
  syncLuxSelectTriggers();
  syncPengajuanBitrixFieldStates();
}

function syncPengajuanBitrixFieldStates() {
  const fields = Array.isArray(pengajuanFormSchemaCache?.fields) ? pengajuanFormSchemaCache.fields : [];
  const defaultLocked = new Set(['ataxharga', 'ticketharga', 'makanharga']);

  const applyLock = (wrapName, inputIds, locked) => {
    const wrap = document.querySelector(`[data-bitrix-field-wrap="${wrapName}"]`);
    if (wrap) {
      wrap.classList.toggle('pengajuan-field-locked', locked);
      const badge = wrap.querySelector('.pengajuan-bitrix-lock-badge');
      if (badge) badge.style.display = locked ? 'inline-flex' : 'none';
    }
    inputIds.forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.disabled = locked;
      if (locked) el.value = '';
    });
  };

  [
    { schemaName: 'ataxharga', inputId: 'pengajuan-biaya-atax' },
    { schemaName: 'ticketharga', inputId: 'pengajuan-biaya-tiket' },
    { schemaName: 'makanharga', inputId: 'pengajuan-biaya-makan' },
  ].forEach(({ schemaName, inputId }) => {
    const sf = fields.find((f) => f.name === schemaName);
    const isDisabled = sf && typeof sf.disabled === 'boolean'
      ? sf.disabled
      : defaultLocked.has(schemaName);
    applyLock(schemaName, [inputId], isDisabled);
  });

  const act = document.getElementById('pengajuan-activity')?.value || '';
  applyLock('hotel', ['pengajuan-biaya-hotel-hari', 'pengajuan-biaya-hotel'], act === 'D');
}

function syncLuxSelectTriggers() {
  document.querySelectorAll('.pengajuan-lux-trigger[data-lux-select]').forEach((btn) => {
    const sel = document.getElementById(btn.dataset.luxSelect);
    const valSpan = btn.querySelector('.pengajuan-lux-val');
    if (!sel || !valSpan) return;
    const selectedOpt = sel.options[sel.selectedIndex];
    const val = sel.value || '';
    if (val && selectedOpt) {
      valSpan.textContent = selectedOpt.textContent.trim();
      btn.classList.add('has-value');
    } else {
      valSpan.textContent = btn.dataset.luxPlaceholder || 'Pilih';
      btn.classList.remove('has-value');
    }
  });
}

function openLuxSelectSheet(selectId, title) {
  const sel = document.getElementById(selectId);
  if (!sel) return;
  const titleEl = document.getElementById('lux-select-title');
  const searchWrap = document.getElementById('lux-select-search-wrap');
  const searchInp = document.getElementById('lux-select-search');
  const optsWrap = document.getElementById('lux-select-options');
  if (!optsWrap) return;

  if (titleEl) titleEl.textContent = title || 'Pilih Opsi';
  let validOpts = Array.from(sel.options).filter((o) => Boolean(o.value));
  if (selectId === 'pengajuan-detail-transport') {
    const jenis = document.getElementById('pengajuan-jenis-transport')?.value || '';
    if (jenis === 'Pesawat') {
      validOpts = validOpts.filter((o) => o.dataset.jenis === 'Pesawat' || o.value === 'Pesawat');
    } else if (jenis === 'Non Pesawat') {
      validOpts = validOpts.filter((o) => o.dataset.jenis !== 'Pesawat' && o.value !== 'Pesawat');
    }
  }
  if (searchWrap && searchInp) {
    searchInp.value = '';
    searchWrap.style.display = validOpts.length > 6 ? 'block' : 'none';
  }

  const renderOpts = (q = '') => {
    const query = q.trim().toLowerCase();
    const list = query ? validOpts.filter((o) => o.textContent.toLowerCase().includes(query)) : validOpts;
    if (list.length === 0) {
      optsWrap.innerHTML = '<div style="padding:18px; text-align:center; font-size:12.5px; color:#64748b;">Tidak ada pilihan yang cocok.</div>';
      return;
    }
    optsWrap.innerHTML = '';
    list.forEach((opt) => {
      const isSelected = sel.value === opt.value;
      const itemBtn = document.createElement('button');
      itemBtn.type = 'button';
      itemBtn.className = `pengajuan-lux-option${isSelected ? ' selected' : ''}`;
      itemBtn.innerHTML = `
        <span style="min-width:0; flex:1;">${escapeHtml(opt.textContent.trim())}</span>
        <span class="pengajuan-lux-check">${isSelected ? '✓' : ''}</span>
      `;
      itemBtn.onclick = () => {
        sel.value = opt.value;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        syncLuxSelectTriggers();
        closeModal('modal-pengajuan-select-sheet');
      };
      optsWrap.appendChild(itemBtn);
    });
  };

  if (searchInp) {
    searchInp.oninput = () => renderOpts(searchInp.value);
  }
  renderOpts('');
  openModal('modal-pengajuan-select-sheet');
}

function updatePengajuanDateSummary() {
  const startIso = document.getElementById('pengajuan-start-date')?.value || '';
  const endIso = document.getElementById('pengajuan-end-date')?.value || '';
  const startDisp = document.getElementById('pengajuan-start-display');
  const endDisp = document.getElementById('pengajuan-end-display');
  const durPill = document.getElementById('pengajuan-duration-pill');
  const warnBox = document.getElementById('pengajuan-date-conflict-warn');

  if (startDisp) startDisp.textContent = startIso ? formatIsoShortId(startIso) : 'Belum dipilih';
  if (endDisp) endDisp.textContent = endIso ? formatIsoShortId(endIso) : (startIso ? formatIsoShortId(startIso) : 'Belum dipilih');

  const effEnd = endIso || startIso;
  const days = getPengajuanDayCount(startIso, effEnd);
  if (durPill) {
    if (days > 0) {
      const nights = Math.max(0, days - 1);
      durPill.textContent = `${days} Hari • ${nights} Malam`;
      durPill.style.background = 'var(--bp-orange-light)';
      durPill.style.color = 'var(--bp-orange-dark)';
    } else {
      durPill.textContent = 'Pilih tanggal';
      durPill.style.background = '#f1f5f9';
      durPill.style.color = '#475569';
    }
  }

  const conflict = hasPengajuanRangeOverlap(startIso, effEnd);
  if (warnBox) {
    if (conflict) {
      warnBox.style.display = 'block';
      warnBox.textContent = `⚠️ Bentrok dengan ST ${conflict.st_number} (${formatIsoShortId(conflict.start_date)} – ${formatIsoShortId(conflict.end_date)}).`;
    } else {
      warnBox.style.display = 'none';
      warnBox.textContent = '';
    }
  }
  recalculatePengajuanAutoUpd({ force: false });
}

function getPengajuanUpdRateByActivity(activityCode) {
  switch (String(activityCode || '').trim()) {
    case 'A': // Bermalam di Hotel → menginap, UPD full
      return getUpdOvernightRate(); // cadangan bila BP Net tak terjangkau
    case 'B': // Bermalam di Mess
      return getUpdDailyRate();
    case 'C': // Bermalam di Mess/Htl+Mkn.
      return getUpdDailyRate();
    case 'D': // Tidak Bermalam
      return getUpdDailyRate();
    default:
      return 0;
  }
}

// Tarif acuan pengajuan = portal BP Net (per wilayah). Diambil dari /api/bp-upd-rates
// yang memanggil ajax getUpd milik portal; menu Pengaturan hanya cadangan.
const bpUpdRatesCache = new Map(); // 'L2' -> {rates, source, fetchedAt, error}
let bpUpdRatesInflight = null;

function getBpUpdRatesMemo(wilayah) {
  const key = String(wilayah || '').trim().toUpperCase();
  return key ? bpUpdRatesCache.get(key) || null : null;
}

function loadBpUpdRates(wilayah, { force = false } = {}) {
  const key = String(wilayah || '').trim().toUpperCase();
  if (!key) return Promise.resolve(null);
  const hit = bpUpdRatesCache.get(key);
  if (hit && !force) return Promise.resolve(hit);
  if (bpUpdRatesInflight && bpUpdRatesInflight.key === key) return bpUpdRatesInflight.promise;
  const promise = fetch(`/api/bp-upd-rates?wilayah=${encodeURIComponent(key)}`, { headers: { accept: 'application/json' } })
    .then(async (res) => {
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.rates) throw new Error(body?.error || `HTTP ${res.status}`);
      const rec = { rates: body.rates, source: body.source || 'portal', fetchedAt: body.fetchedAt || Date.now() };
      bpUpdRatesCache.set(key, rec);
      return rec;
    })
    .catch((err) => {
      const rec = { rates: null, source: 'unavailable', error: err.message, fetchedAt: 0 };
      bpUpdRatesCache.set(key, rec);
      return rec;
    })
    .finally(() => { if (bpUpdRatesInflight?.promise === promise) bpUpdRatesInflight = null; });
  bpUpdRatesInflight = { key, promise };
  return promise;
}

function resolvePengajuanUpdRate(activityCode) {
  const act = String(activityCode || '').trim();
  const wilayah = document.getElementById('pengajuan-wilayah')?.value || '';
  const official = getBpUpdRatesMemo(wilayah)?.rates;
  if (official && Number(official[act]) > 0) return { rate: Number(official[act]), source: 'bp' };
  return { rate: getPengajuanUpdRateByActivity(act), source: 'local' };
}

function getPengajuanUpdActivityLabel(activityCode) {
  switch (String(activityCode || '').trim()) {
    case 'A': return 'Hotel';
    case 'B': return 'Mess';
    case 'C': return 'Mess/Htl+Mkn';
    case 'D': return 'Tidak Bermalam';
    default: return '';
  }
}

function recalculatePengajuanAutoUpd({ force = false } = {}) {
  const startIso = document.getElementById('pengajuan-start-date')?.value || '';
  const endIso = document.getElementById('pengajuan-end-date')?.value || startIso;
  const days = getPengajuanDayCount(startIso, endIso);
  const act = document.getElementById('pengajuan-activity')?.value || '';
  const wilayah = document.getElementById('pengajuan-wilayah')?.value || '';
  if (wilayah && act && !getBpUpdRatesMemo(wilayah)) {
    loadBpUpdRates(wilayah).then(() => recalculatePengajuanAutoUpd({ force }));
  }
  const { rate, source } = resolvePengajuanUpdRate(act);
  const sourceTag = source === 'bp' ? ' · BP Net' : ' · Pengaturan';
  const hintEl = document.getElementById('pengajuan-upd-hint');
  const updInp = document.getElementById('pengajuan-biaya-upd');

  if (hintEl) {
    if (days > 0 && rate > 0) {
      hintEl.textContent = `${days} hr × ${fmtRp(rate)} (${getPengajuanUpdActivityLabel(act)}${sourceTag})`;
      hintEl.style.color = 'var(--bp-orange-dark)';
    } else if (rate > 0) {
      hintEl.textContent = `${fmtRp(rate)}/hr (${getPengajuanUpdActivityLabel(act)}${sourceTag}) · pilih tanggal`;
      hintEl.style.color = '#64748b';
    } else if (days > 0) {
      hintEl.textContent = `${days} hari · pilih Akomodasi untuk hitung UPD`;
      hintEl.style.color = '#64748b';
    } else {
      hintEl.textContent = 'Pilih tanggal & akomodasi';
      hintEl.style.color = '#64748b';
    }
  }

  if (updInp && days > 0 && rate > 0 && (force || !pengajuanUpdManualOverride)) {
    updInp.value = (days * rate).toLocaleString('id-ID');
  }
  computePengajuanRincianTotal();
}

const CUSTOMER_ALIAS_RULES = [
  [/united\s+tractors?/i, ['UT', 'UNTR']],
  [/komatsu\s+marketing/i, ['KMSI', 'KMS']],
  [/putra\s+perkasa\s+abadi/i, ['PPA']],
  [/kalimantan\s+prima\s+persada/i, ['KPP']],
  [/saptaindra\s+sejati/i, ['SIS']],
  [/bukit\s+makmur/i, ['BUMA', 'BMMU']],
  [/pama\s*persada/i, ['PAMA', 'PPN']],
  [/triatra\s+sinergia/i, ['TSP']],
  [/petrosea/i, ['PTRO', 'PETRO']],
  [/kereta\s+api\s+logistik/i, ['KALOG', 'KAI', 'KAL']],
  [/perusahaan\s+listrik\s+negara/i, ['PLN']],
  [/bca\s+finance/i, ['BCAF']],
  [/indofood\s+cbp/i, ['ICBP', 'INDOFOOD']],
  [/bina\s+pertiwi/i, ['BP', 'BPLB']],
  [/sumber\s+indah\s+perkasa/i, ['SIP']],
  [/konverta\s+mitra/i, ['KMA']],
  [/steelindo\s+wahana/i, ['SWP']],
  [/astra\s+international/i, ['AI', 'ASTRA']],
  [/darma\s+henwa/i, ['DEWA', 'DH']],
  [/thiess/i, ['TCI']],
  [/sharp\s+electronics/i, ['SEI', 'SHARP']],
];

const LOCATION_ALIAS_RULES = [
  [/palembang/i, ['PLG']],
  [/jakarta/i, ['JKT']],
  [/banjarmasin/i, ['BJM']],
  [/lubuk\s*linggau/i, ['LLG']],
  [/bengkulu/i, ['BKL']],
  [/musi\s+banyu\s*asin/i, ['MUBA', 'MBA']],
  [/belitung/i, ['BLT']],
  [/bangka/i, ['BGK']],
  [/jambi/i, ['JMB']],
  [/bandung/i, ['BDG']],
  [/surabaya/i, ['SBY']],
  [/balikpapan/i, ['BPN']],
  [/samarinda/i, ['SMD']],
];

function buildCustomerAliases(label) {
  const aliases = new Set();
  CUSTOMER_ALIAS_RULES.forEach(([rx, list]) => {
    if (rx.test(label)) list.forEach((a) => aliases.add(a));
  });
  const core = stripCustomerEntityPrefix(label)
    .replace(/\b(TBK|PERSERO|CABANG|KANTOR|PUSAT)\b/gi, ' ')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim();
  const words = core.split(/\s+/).filter(Boolean);
  const meaningful = words.filter((w) => !/^(AND|DAN|OF|THE|DI|KE)$/i.test(w));
  if (meaningful.length >= 2) {
    aliases.add(meaningful.map((w) => w[0].toUpperCase()).join(''));
  }
  if (words.length >= 2 && words.length !== meaningful.length) {
    aliases.add(words.map((w) => w[0].toUpperCase()).join(''));
  }
  return Array.from(aliases);
}

function buildLocationAliases(label) {
  const aliases = new Set();
  LOCATION_ALIAS_RULES.forEach(([rx, list]) => {
    if (rx.test(label)) list.forEach((a) => aliases.add(a));
  });
  const words = String(label || '').replace(/[^a-zA-Z\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    aliases.add(words.map((w) => w[0].toUpperCase()).join(''));
  }
  return Array.from(aliases);
}

function stripCustomerEntityPrefix(name) {
  return String(name || '')
    .replace(/^(?:PT\.?|CV\.?|UD\.?|FA\.?|PD\.?)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCustomerFullName(raw) {
  let clean = String(raw || '')
    .replace(/^(?:\d+\s*[-–]\s*|[-–]\s*)+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  clean = clean.replace(/^(PT|CV|UD|FA|PD)\.?\s+/i, (_, ent) => `${ent.toUpperCase()} `);
  const hasKnownPrefix = /^(PT|CV|UD|FA|PD|KOPERASI|YAYASAN|PERUM|BUMDES|TN\.?|NY\.?|BPK\.?|IBU|HJ\.?|BANK|DESA|BALAI|BEND\.?|DINAS|PEMDA|ONE TIME)\b/i.test(clean);
  if (!hasKnownPrefix) {
    const looksLikeCompany = /\b(TBK|PERSERO|SUKSES|MAKMUR|JAYA|ABADI|MANDIRI|SENTOSA|PERKASA|PRATAMA|SEJAHTERA|NUSANTARA|UTAMA|GROUP|INDONESIA|ENERGY|MINING|PLANTATION|AGRO|SAWIT|TRANS|LOGISTIK|KARYA|TEKNIK|MITRA|SINERGIA?|PRIMA|PERDANA|LESTARI|GEMILANG|BARAMULTI|HINDOLI|PETROSEA|INDOFOOD|KONVERTA|BRAHMA|KALIMANTAN|SAPTAINDRA|TRACTORS|KOMATSU|ASTRA|TRIATRA|UNITED|PUTRA|DJUANDA|ARTHA|SAWINDO|KENCANA|TARA|BINTANG|PERMAI)\b/i.test(clean);
    if (looksLikeCompany) clean = `PT ${clean}`;
  }
  return clean;
}

function escapeRegExpStr(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceCoreCustomerWithFull(text, coreName, fullName) {
  const core = String(coreName || '').trim();
  const full = String(fullName || '').trim();
  if (!text || !core || !full || core.toLowerCase() === full.toLowerCase()) return text;
  const rx = new RegExp(`(^|[^a-zA-Z0-9])(${escapeRegExpStr(core)})(?=$|[^a-zA-Z0-9])`, 'gi');
  return text.replace(rx, (match, prefixSep, matchedCore, offset, src) => {
    const before = src.slice(0, offset + prefixSep.length);
    if (/(?:^|[\s,;(\-])(?:PT|CV|UD|FA|PD|KOPERASI|YAYASAN|PERUM|BUMDES|TN|NY|BPK|IBU|HJ)\.?\s*$/i.test(before)) {
      return match;
    }
    return `${prefixSep}${full}`;
  });
}

function ensureCustomerEntityInText(rawText, linkedWo = null) {
  let text = String(rawText || '').trim();
  if (!text) return '';

  if (linkedWo && linkedWo.customer) {
    const fullCust = normalizeCustomerFullName(linkedWo.customer);
    const core = stripCustomerEntityPrefix(fullCust);
    if (core.length >= 3 && /^(PT|CV|UD|FA|PD|KOPERASI|YAYASAN|PERUM)\b/i.test(fullCust)) {
      text = replaceCoreCustomerWithFull(text, core, fullCust);
    }
  }

  const lookupMap = new Map();
  (pengajuanCustomerEntries || []).forEach((e) => {
    const full = normalizeCustomerFullName(e.label);
    const core = stripCustomerEntityPrefix(full);
    if (core.length >= 4 && /^(PT|CV|UD|FA|PD|KOPERASI|YAYASAN|PERUM)\b/i.test(full)) {
      lookupMap.set(core.toLowerCase(), { core, full });
    }
  });
  (allMasterWos || []).forEach((w) => {
    splitCustomerList(w.customer).forEach((c) => {
      const full = normalizeCustomerFullName(c);
      const core = stripCustomerEntityPrefix(full);
      if (core.length >= 4 && /^(PT|CV|UD|FA|PD|KOPERASI|YAYASAN|PERUM)\b/i.test(full)) {
        const key = core.toLowerCase();
        if (!lookupMap.has(key)) lookupMap.set(key, { core, full });
      }
    });
  });

  const sortedEntries = Array.from(lookupMap.values()).sort((a, b) => b.core.length - a.core.length);
  for (const entry of sortedEntries) {
    text = replaceCoreCustomerWithFull(text, entry.core, entry.full);
  }

  if (text.includes(' - ')) {
    const parts = text.split(' - ');
    const head = parts[0].trim();
    const normHead = normalizeCustomerFullName(head);
    if (normHead && normHead !== head && /^(PT|CV|UD|FA|PD)\b/i.test(normHead)) {
      parts[0] = normHead;
      text = parts.join(' - ');
    }
  }
  return text;
}

function splitCustomerList(raw) {
  const s = String(raw || '').trim();
  if (!s) return [];
  return s
    .split(/\s*;\s*|,(?=\s*(?:PT\.?|CV\.?|UD\.?|FA\.?|PD\.?|KOPERASI|YAYASAN|PERUM|BUMDES|TN\.?|NY\.?|HJ\.?|BANK|DESA|BALAI)\b)/i)
    .map((p) => p.trim())
    .filter(Boolean);
}

function splitInputPrefixAndTerm(rawInput, isLokasi) {
  const val = String(rawInput || '');
  const lastCommaIdx = val.lastIndexOf(',');
  if (lastCommaIdx < 0) {
    return { prefixItems: [], prefixText: '', term: val.trim() };
  }
  const head = val.slice(0, lastCommaIdx);
  const prefixItems = isLokasi
    ? head.split(',').map((s) => s.trim()).filter(Boolean)
    : head.split(',').map((s) => s.trim()).filter(Boolean);
  return {
    prefixItems,
    prefixText: prefixItems.length > 0 ? `${prefixItems.join(', ')}, ` : '',
    term: val.slice(lastCommaIdx + 1).trim(),
  };
}

function cleanCommaJoinedInput(rawVal, normalizeItemFn) {
  const parts = String(rawVal || '')
    .replace(/\s*\/\s*/g, ', ')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const unique = [];
  parts.forEach((part) => {
    const val = normalizeItemFn ? normalizeItemFn(part) : part;
    if (val && !unique.some((u) => u.toLowerCase() === val.toLowerCase())) {
      unique.push(val);
    }
  });
  return unique.join(', ');
}

function hidePengajuanAutocomplete(menuId) {
  const menu = document.getElementById(menuId);
  if (menu) menu.style.display = 'none';
}

function renderPengajuanAutocomplete({ type, rawInput = '' }) {
  const isLokasi = type === 'lokasi';
  const menu = document.getElementById(isLokasi ? 'pengajuan-lokasi-autocomplete' : 'pengajuan-customer-autocomplete');
  const inp = document.getElementById(isLokasi ? 'pengajuan-lokasi' : 'pengajuan-customer');
  if (!menu || !inp) return;

  const { prefixItems, prefixText, term } = splitInputPrefixAndTerm(rawInput, isLokasi);
  const selectedLower = new Set(prefixItems.map((t) => t.toLowerCase()));
  const entries = (isLokasi ? pengajuanLocationEntries : pengajuanCustomerEntries)
    .filter((e) => !selectedLower.has(e.label.toLowerCase()));

  if (entries.length === 0) {
    menu.style.display = 'none';
    return;
  }

  const q = term.toLowerCase();
  let scored = [];
  if (!q) {
    scored = entries.slice(0, 10).map((e) => ({ entry: e, score: 1, matchedAlias: '' }));
  } else {
    entries.forEach((e) => {
      const labelLow = e.label.toLowerCase();
      const coreLow = isLokasi ? labelLow : stripCustomerEntityPrefix(e.label).toLowerCase();
      const aliases = e.aliases || [];
      const exactAlias = aliases.find((a) => a.toLowerCase() === q);
      const prefixAlias = !exactAlias ? aliases.find((a) => a.toLowerCase().startsWith(q)) : '';
      const subAlias = !exactAlias && !prefixAlias ? aliases.find((a) => a.toLowerCase().includes(q)) : '';

      let score = 0;
      let matchedAlias = '';
      if (exactAlias) {
        score = 100;
        matchedAlias = exactAlias;
      } else if (prefixAlias) {
        score = 80;
        matchedAlias = prefixAlias;
      } else if (labelLow.startsWith(q) || coreLow.startsWith(q)) {
        score = 65;
      } else if (coreLow.split(/\s+/).some((w) => w.startsWith(q))) {
        score = 45;
      } else if (labelLow.includes(q)) {
        score = 25;
      } else if (subAlias) {
        score = 20;
        matchedAlias = subAlias;
      }
      if (score > 0) scored.push({ entry: e, score, matchedAlias });
    });
    scored.sort((a, b) => (b.score - a.score) || (b.entry.count - a.entry.count) || (a.entry.bestOrder - b.entry.bestOrder));
    scored = scored.slice(0, 12);
  }

  if (scored.length === 0) {
    menu.style.display = 'none';
    return;
  }

  menu.innerHTML = '';
  scored.forEach(({ entry, matchedAlias }) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pengajuan-autocomplete-item';
    const defaultBadge = isLokasi ? `${entry.count}x` : ((entry.label.match(/^(PT|CV|UD|FA|PD)\b/i)?.[1] || 'CUST').toUpperCase());
    const badgeText = matchedAlias || (entry.aliases?.[0] && !isLokasi ? `${entry.aliases[0]}` : defaultBadge);
    btn.innerHTML = `
      <span style="min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(entry.label)}</span>
      <span class="pengajuan-autocomplete-count">${escapeHtml(badgeText)}</span>
    `;
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      inp.value = `${prefixText}${entry.label}`;
      hidePengajuanAutocomplete(menu.id);
      savePengajuanFormToLocalDraft();
    });
    menu.appendChild(btn);
  });
  menu.style.display = 'block';
}

function renderPengajuanCalendar() {
  const grid = document.getElementById('pengajuan-cal-grid');
  const monthLabel = document.getElementById('pengajuan-cal-month-label');
  if (!grid || !monthLabel) return;

  monthLabel.textContent = `${monthNames[pengajuanCalMonth]} ${pengajuanCalYear}`;
  grid.innerHTML = '';

  const firstDay = new Date(pengajuanCalYear, pengajuanCalMonth, 1).getDay();
  const daysInMonth = new Date(pengajuanCalYear, pengajuanCalMonth + 1, 0).getDate();
  const todayIso = getTodayDateStr();
  const startIso = document.getElementById('pengajuan-start-date')?.value || '';
  const endIso = document.getElementById('pengajuan-end-date')?.value || '';
  const effEnd = endIso || startIso;

  for (let i = 0; i < firstDay; i++) {
    const empty = document.createElement('div');
    grid.appendChild(empty);
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${pengajuanCalYear}-${String(pengajuanCalMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const occupied = isDateInPengajuanOccupied(iso);
    const isStart = startIso && iso === startIso;
    const isEnd = effEnd && iso === effEnd;
    const inRange = startIso && effEnd && iso >= startIso && iso <= effEnd;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = String(d);
    btn.className = 'pengajuan-cal-day';
    if (iso === todayIso) btn.classList.add('today-mark');
    if (occupied) {
      btn.classList.add('occupied');
      btn.title = `Terpakai ST ${occupied.st_number}`;
    } else if (isStart || isEnd) {
      btn.classList.add('range-edge');
    } else if (inRange) {
      btn.classList.add('in-range');
    }

    btn.onclick = () => {
      if (occupied) {
        showRealtimeToast(`Tanggal ${d} sudah terpakai ST ${occupied.st_number}`, 'warn');
        return;
      }
      const curStart = document.getElementById('pengajuan-start-date').value;
      const curEnd = document.getElementById('pengajuan-end-date').value;
      if (!curStart || (curStart && curEnd) || iso < curStart) {
        document.getElementById('pengajuan-start-date').value = iso;
        document.getElementById('pengajuan-end-date').value = '';
      } else {
        const conflict = hasPengajuanRangeOverlap(curStart, iso);
        if (conflict) {
          showRealtimeToast(`Rentang melewati ST ${conflict.st_number}`, 'warn');
          return;
        }
        document.getElementById('pengajuan-end-date').value = iso;
      }
      pengajuanUpdManualOverride = false;
      updatePengajuanDateSummary();
      renderPengajuanCalendar();
      savePengajuanFormToLocalDraft();
    };
    grid.appendChild(btn);
  }
}

function savePengajuanFormToLocalDraft() {
  try {
    if (document.getElementById('pengajuan-edit-id')?.value) return;
    const payload = collectPengajuanFormValues();
    window.setStSetting(pengajuanDraftStorageKey, JSON.stringify(payload));
  } catch {}
}

function computePengajuanRincianTotal() {
  const ketUm = document.getElementById('pengajuan-ket-uang-muka')?.value || 'Dengan Uang Muka';
  const pill = document.getElementById('pengajuan-rincian-total-pill');
  const totalAmtEl = document.getElementById('pengajuan-rincian-total-amount');
  const itemsListEl = document.getElementById('pengajuan-rincian-items-list');
  const hotelSubEl = document.getElementById('pengajuan-hotel-subtotal');

  if (ketUm !== 'Dengan Uang Muka') {
    if (pill) {
      pill.textContent = 'Tanpa Uang Muka';
      pill.style.background = '#f1f5f9';
      pill.style.color = '#475569';
      pill.style.border = '1px solid #e2e8f0';
    }
    if (totalAmtEl) totalAmtEl.textContent = 'Rp 0';
    if (hotelSubEl) hotelSubEl.textContent = '';
    if (itemsListEl) {
      itemsListEl.innerHTML = '<div class="pengajuan-rincian-empty">Isi rincian biaya di atas untuk melihat daftar pengeluaran.</div>';
    }
    return 0;
  }

  const num = (id) => {
    const el = document.getElementById(id);
    if (!el || el.disabled) return 0;
    return parseAmountShorthand(el.value || '0') || 0;
  };
  const upd = num('pengajuan-biaya-upd');
  const taxi = num('pengajuan-biaya-taxi');
  const atax = num('pengajuan-biaya-atax');
  const bbm = num('pengajuan-biaya-bbm');
  const tiket = num('pengajuan-biaya-tiket');
  const makan = num('pengajuan-biaya-makan');
  const hotelHariEl = document.getElementById('pengajuan-biaya-hotel-hari');
  const hotelHari = (!hotelHariEl || hotelHariEl.disabled) ? 0 : Math.max(0, parseInt(hotelHariEl.value || '0', 10) || 0);
  const hotelTarif = num('pengajuan-biaya-hotel');
  const hotelTotal = hotelHari > 0 ? hotelHari * hotelTarif : hotelTarif;

  if (hotelSubEl) {
    hotelSubEl.textContent = hotelTotal > 0
      ? (hotelHari > 0 && hotelTarif > 0 ? `${hotelHari} mlm × ${fmtRp(hotelTarif)} = ${fmtRp(hotelTotal)}` : `Subtotal: ${fmtRp(hotelTotal)}`)
      : '';
  }

  const total = upd + taxi + atax + bbm + tiket + makan + hotelTotal;
  if (pill) {
    pill.textContent = `Total: ${fmtRp(total)}`;
    pill.style.background = 'var(--bp-orange-light)';
    pill.style.color = 'var(--bp-orange-dark)';
    pill.style.border = '1px solid var(--bp-orange-border)';
  }
  if (totalAmtEl) totalAmtEl.textContent = fmtRp(total);

  if (itemsListEl) {
    const startIso = document.getElementById('pengajuan-start-date')?.value || '';
    const endIso = document.getElementById('pengajuan-end-date')?.value || startIso;
    const days = getPengajuanDayCount(startIso, endIso);
    const act = document.getElementById('pengajuan-activity')?.value || '';
    const updRate = getPengajuanUpdRateByActivity(act);
    const updDetail = (!pengajuanUpdManualOverride && days > 0 && updRate > 0)
      ? ` (${days} hr × ${fmtRp(updRate)})`
      : '';

    const rows = [
      { label: `UPD${updDetail}`, val: upd },
      { label: 'Taxi', val: taxi },
      { label: 'Airport Tax', val: atax },
      { label: 'Fuel (BBM)', val: bbm },
      { label: 'Tiket', val: tiket },
      { label: 'Makan', val: makan },
      { label: hotelHari > 0 && hotelTarif > 0 ? `Hotel (${hotelHari} mlm × ${fmtRp(hotelTarif)})` : 'Hotel', val: hotelTotal },
    ].filter((r) => r.val > 0);

    if (rows.length === 0) {
      itemsListEl.innerHTML = '<div class="pengajuan-rincian-empty">Isi rincian biaya di atas untuk melihat daftar pengeluaran.</div>';
    } else {
      itemsListEl.innerHTML = rows.map((r) => `
        <div class="pengajuan-rincian-item-row">
          <span class="pengajuan-rincian-item-label">${escapeHtml(r.label)}</span>
          <span class="pengajuan-rincian-item-val">${escapeHtml(fmtRp(r.val))}</span>
        </div>
      `).join('');
    }
  }
  return total;
}

function setPengajuanUangMukaMode(mode) {
  const isDengan = mode !== 'Tanpa Uang Muka';
  const hidden = document.getElementById('pengajuan-ket-uang-muka');
  if (hidden) hidden.value = isDengan ? 'Dengan Uang Muka' : 'Tanpa Uang Muka';
  const wrap = document.getElementById('pengajuan-rincian-wrap');
  if (wrap) wrap.style.display = isDengan ? 'block' : 'none';

  document.getElementById('btn-um-dengan')?.classList.toggle('active', isDengan);
  document.getElementById('btn-um-tanpa')?.classList.toggle('active', !isDengan);

  if (isDengan) {
    const curUpd = parseAmountShorthand(document.getElementById('pengajuan-biaya-upd')?.value || '0') || 0;
    if (!pengajuanUpdManualOverride || curUpd <= 0) {
      recalculatePengajuanAutoUpd({ force: true });
    }
  }
  computePengajuanRincianTotal();
}

function collectPengajuanFormValues() {
  const start = document.getElementById('pengajuan-start-date')?.value || '';
  const end = document.getElementById('pengajuan-end-date')?.value || start;
  const ketUm = document.getElementById('pengajuan-ket-uang-muka')?.value || 'Dengan Uang Muka';
  const num = (id) => {
    const el = document.getElementById(id);
    if (!el || el.disabled) return 0;
    return parseAmountShorthand(el.value || '0') || 0;
  };
  const hotelHariEl = document.getElementById('pengajuan-biaya-hotel-hari');
  const hotelHari = (!hotelHariEl || hotelHariEl.disabled) ? 0 : Math.max(0, parseInt(hotelHariEl.value || '0', 10) || 0);
  const rincian = {
    updharga: num('pengajuan-biaya-upd'),
    taxiharga: num('pengajuan-biaya-taxi'),
    ataxharga: num('pengajuan-biaya-atax'),
    bbmharga: num('pengajuan-biaya-bbm'),
    hotelhari: hotelHari,
    hotelharga: num('pengajuan-biaya-hotel'),
    ticketharga: num('pengajuan-biaya-tiket'),
    makanharga: num('pengajuan-biaya-makan'),
  };
  const advAmt = ketUm === 'Dengan Uang Muka' ? computePengajuanRincianTotal() : 0;
  const extra_fields = {
    nohp: (document.getElementById('pengajuan-nohp')?.value || '').trim(),
    wilayah: document.getElementById('pengajuan-wilayah')?.value || '',
    stay: document.getElementById('pengajuan-stay')?.value || '',
    activity: document.getElementById('pengajuan-activity')?.value || '',
    statusPerjalanan: document.getElementById('pengajuan-status-perjalanan')?.value || '',
    jenistransportasi: document.getElementById('pengajuan-jenis-transport')?.value || '',
    detailtransportasi: (document.getElementById('pengajuan-detail-transport')?.value || '').trim(),
    keteranganuangmuka: ketUm,
    rincian,
  };
  const rawKep = (document.getElementById('pengajuan-keperluan')?.value || '').trim();
  const linkedWoNum = (document.getElementById('pengajuan-wo-number')?.value || '').trim();
  const linkedWo = linkedWoNum ? (allMasterWos || []).find((w) => w.wo_number === linkedWoNum) || null : null;
  return {
    start_date: start,
    end_date: end,
    keperluan: ensureCustomerEntityInText(rawKep, linkedWo),
    customer: cleanCommaJoinedInput(document.getElementById('pengajuan-customer')?.value || '', normalizeCustomerFullName),
    lokasi: cleanCommaJoinedInput(document.getElementById('pengajuan-lokasi')?.value || ''),
    wo_number: linkedWoNum,
    advance_money: advAmt,
    notes: '',
    extra_fields,
  };
}

function applySelectedWoToPengajuan(wo) {
  const woInp = document.getElementById('pengajuan-wo-number');
  const pill = document.getElementById('pengajuan-linked-wo-pill');
  const titleEl = document.getElementById('pengajuan-linked-wo-title');
  const subEl = document.getElementById('pengajuan-linked-wo-sub');
  if (!wo) {
    if (woInp) woInp.value = '';
    if (pill) pill.style.display = 'none';
    savePengajuanFormToLocalDraft();
    return;
  }

  if (woInp) woInp.value = wo.wo_number || '';
  if (pill) pill.style.display = 'flex';
  if (titleEl) titleEl.textContent = `WO #${wo.wo_number} • ${wo.job_description || 'Servis Unit'}`;
  const unitInfo = [wo.unit_model, wo.serial_number].filter(Boolean).join(' - ');
  if (subEl) subEl.textContent = [wo.customer, unitInfo].filter(Boolean).join(' | ') || 'Work Order tertaut';

  const custInp = document.getElementById('pengajuan-customer');
  const kepInp = document.getElementById('pengajuan-keperluan');
  const staySel = document.getElementById('pengajuan-stay');
  const statusPerjSel = document.getElementById('pengajuan-status-perjalanan');
  if (custInp && wo.customer) {
    const woCust = normalizeCustomerFullName(wo.customer);
    const existing = cleanCommaJoinedInput(custInp.value, normalizeCustomerFullName);
    if (!existing) custInp.value = woCust;
    else if (!existing.toLowerCase().includes(woCust.toLowerCase())) custInp.value = `${existing}, ${woCust}`;
  }
  if (kepInp && !kepInp.value.trim()) {
    kepInp.value = [wo.job_description, unitInfo].filter(Boolean).join(' ');
  }
  if (staySel && !staySel.value) staySel.value = 'M';
  if (statusPerjSel && !statusPerjSel.value) statusPerjSel.value = 'C';
  syncLuxSelectTriggers();
  savePengajuanFormToLocalDraft();
}

function resetPengajuanFormFields(clearSavedDraft = true) {
  document.getElementById('pengajuan-edit-id').value = '';
  document.getElementById('pengajuan-start-date').value = '';
  document.getElementById('pengajuan-end-date').value = '';
  document.getElementById('pengajuan-keperluan').value = '';
  document.getElementById('pengajuan-customer').value = '';
  document.getElementById('pengajuan-lokasi').value = '';
  pengajuanUpdManualOverride = false;
  ['pengajuan-wilayah', 'pengajuan-stay', 'pengajuan-activity', 'pengajuan-status-perjalanan', 'pengajuan-jenis-transport', 'pengajuan-detail-transport'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  ['pengajuan-biaya-upd', 'pengajuan-biaya-taxi', 'pengajuan-biaya-atax', 'pengajuan-biaya-bbm', 'pengajuan-biaya-hotel-hari', 'pengajuan-biaya-hotel', 'pengajuan-biaya-tiket', 'pengajuan-biaya-makan'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  setPengajuanUangMukaMode('Dengan Uang Muka');
  hidePengajuanAutocomplete('pengajuan-lokasi-autocomplete');
  hidePengajuanAutocomplete('pengajuan-customer-autocomplete');
  applySelectedWoToPengajuan(null);
  const fb = document.getElementById('pengajuan-form-feedback');
  if (fb) fb.style.display = 'none';
  updatePengajuanDateSummary();
  renderPengajuanCalendar();
  syncLuxSelectTriggers();
  syncPengajuanBitrixFieldStates();
  if (clearSavedDraft) {
    try { window.removeStSetting(pengajuanDraftStorageKey); } catch {}
  }
}

let pengajuanEligibilityCheckSeq = 0;

function applyPengajuanEligibilityState(elig) {
  const banner = document.getElementById('pengajuan-eligibility-banner');
  const reasonEl = document.getElementById('pengajuan-eligibility-reason');
  const submitBtn = document.getElementById('btn-submit-pengajuan-bitrix');
  const blocked = !!(elig && elig.allowed === false);

  if (banner) banner.style.display = blocked ? 'block' : 'none';
  if (reasonEl && blocked) {
    reasonEl.textContent = elig.reason || 'Ada Deklarasi Surat Tugas yang belum Anda selesaikan / belum clear di SAP.';
  }
  if (submitBtn) {
    submitBtn.disabled = blocked;
    submitBtn.style.opacity = blocked ? '0.5' : '';
    submitBtn.style.cursor = blocked ? 'not-allowed' : '';
    submitBtn.textContent = blocked ? '🚫 Diblokir BP Net (ST Belum Clear)' : '🚀 SUBMIT PENGAJUAN';
  }
}

async function checkPengajuanEligibilityUI() {
  const seq = ++pengajuanEligibilityCheckSeq;
  applyPengajuanEligibilityState({ allowed: true });
  try {
    const res = await fetch('/api/pengajuan-st/check-eligibility');
    if (seq !== pengajuanEligibilityCheckSeq) return;
    const data = res.ok ? await res.json() : null;
    if (data && data.allowed === false) {
      applyPengajuanEligibilityState(data);
      void showAppAlert({
        title: 'Tidak Bisa Ajukan ST di BP Net',
        message: data.reason || 'Ada Deklarasi Surat Tugas yang belum Anda selesaikan / belum clear di SAP (>= 2 ST).',
        tone: 'warning'
      });
    }
  } catch {}
}

window.openPengajuanForm = async function(draftItem = null) {
  resetPengajuanFormFields(false);
  applyPengajuanEligibilityState({ allowed: true });
  const now = getWibNow();
  pengajuanCalMonth = now.getMonth();
  pengajuanCalYear = now.getFullYear();

  try {
    const reqs = [
      fetch('/api/st/occupied-dates'),
      fetch('/api/pengajuan-st')
    ];
    if (!Array.isArray(allMasterWos) || allMasterWos.length === 0) {
      reqs.push(fetch('/api/wo?include_closed=true'));
    }
    const [occRes, pengRes, woRes] = await Promise.all(reqs);
    if (occRes.ok) {
      const occData = await occRes.json();
      pengajuanOccupiedRanges = Array.isArray(occData.occupied) ? occData.occupied : [];
    }
    if (pengRes.ok) {
      const pengData = await pengRes.json();
      cachedPengajuanList = Array.isArray(pengData.items) ? pengData.items : cachedPengajuanList;
      pengajuanProfileCache = pengData.profile || pengajuanProfileCache;
      pengajuanFormSchemaCache = pengData.form_schema || pengajuanFormSchemaCache;
    }
    if (woRes && woRes.ok) {
      const woData = await woRes.json();
      if (Array.isArray(woData)) allMasterWos = woData;
    }
  } catch {}

  renderPengajuanProfileAndSchema();

  let sourceData = draftItem;
  if (!sourceData) {
    try {
      const savedRaw = window.getStSetting(pengajuanDraftStorageKey);
      if (savedRaw) sourceData = JSON.parse(savedRaw);
    } catch {}
  }

  if (sourceData) {
    if (sourceData.id) document.getElementById('pengajuan-edit-id').value = String(sourceData.id);
    if (sourceData.start_date) {
      document.getElementById('pengajuan-start-date').value = sourceData.start_date;
      const sd = new Date(`${sourceData.start_date}T00:00:00`);
      if (!Number.isNaN(sd.getTime())) {
        pengajuanCalMonth = sd.getMonth();
        pengajuanCalYear = sd.getFullYear();
      }
    }
    if (sourceData.end_date) document.getElementById('pengajuan-end-date').value = sourceData.end_date;
    if (sourceData.keperluan) document.getElementById('pengajuan-keperluan').value = sourceData.keperluan;
    if (sourceData.customer) document.getElementById('pengajuan-customer').value = sourceData.customer;
    if (sourceData.lokasi) document.getElementById('pengajuan-lokasi').value = sourceData.lokasi;
    if (sourceData.wo_number) {
      const matchedWo = (allMasterWos || []).find((w) => w.wo_number === sourceData.wo_number) || { wo_number: sourceData.wo_number };
      applySelectedWoToPengajuan(matchedWo);
    }
    let extraVals = sourceData.extra_fields || null;
    if (!extraVals && sourceData.extra_fields_json) {
      try { extraVals = JSON.parse(sourceData.extra_fields_json); } catch {}
    }
    if (extraVals && typeof extraVals === 'object') {
      if (extraVals.nohp) document.getElementById('pengajuan-nohp').value = extraVals.nohp;
      if (extraVals.wilayah) document.getElementById('pengajuan-wilayah').value = extraVals.wilayah;
      if (extraVals.stay) document.getElementById('pengajuan-stay').value = extraVals.stay;
      if (extraVals.activity) document.getElementById('pengajuan-activity').value = extraVals.activity;
      syncPengajuanBitrixFieldStates();
      if (extraVals.statusPerjalanan) document.getElementById('pengajuan-status-perjalanan').value = extraVals.statusPerjalanan;
      if (extraVals.jenistransportasi) document.getElementById('pengajuan-jenis-transport').value = extraVals.jenistransportasi;
      if (extraVals.detailtransportasi) {
        const detSel = document.getElementById('pengajuan-detail-transport');
        if (detSel) {
          const exists = Array.from(detSel.options).some((o) => o.value === extraVals.detailtransportasi);
          if (!exists) {
            const opt = document.createElement('option');
            opt.value = extraVals.detailtransportasi;
            opt.textContent = extraVals.detailtransportasi;
            detSel.appendChild(opt);
          }
          detSel.value = extraVals.detailtransportasi;
        }
      }
      const r = extraVals.rincian || {};
      const setRp = (id, v) => {
        const el = document.getElementById(id);
        if (el && !el.disabled && Number(v) > 0) el.value = Number(v).toLocaleString('id-ID');
      };
      if (Number(r.updharga) > 0) {
        pengajuanUpdManualOverride = true;
      }
      setRp('pengajuan-biaya-upd', r.updharga);
      setRp('pengajuan-biaya-taxi', r.taxiharga);
      setRp('pengajuan-biaya-atax', r.ataxharga);
      setRp('pengajuan-biaya-bbm', r.bbmharga);
      const hotelHariEl = document.getElementById('pengajuan-biaya-hotel-hari');
      if (hotelHariEl && !hotelHariEl.disabled && Number(r.hotelhari) > 0) hotelHariEl.value = String(r.hotelhari);
      setRp('pengajuan-biaya-hotel', r.hotelharga);
      setRp('pengajuan-biaya-tiket', r.ticketharga);
      setRp('pengajuan-biaya-makan', r.makanharga);
      if (extraVals.keteranganuangmuka) setPengajuanUangMukaMode(extraVals.keteranganuangmuka);
      computePengajuanRincianTotal();
    } else if (Number(sourceData.advance_money) > 0) {
      setPengajuanUangMukaMode('Dengan Uang Muka');
    }
  }

  const preWilayah = document.getElementById('pengajuan-wilayah')?.value || '';
  if (preWilayah && !getBpUpdRatesMemo(preWilayah)) {
    loadBpUpdRates(preWilayah).then(() => recalculatePengajuanAutoUpd({ force: false }));
  }

  updatePengajuanDateSummary();
  renderPengajuanCalendar();
  syncLuxSelectTriggers();
  showInlinePage('pengajuan');
  checkPengajuanEligibilityUI();
};

window.editPengajuanDraft = function(id) {
  const item = (cachedPengajuanList || []).find((i) => Number(i.id) === Number(id));
  if (item) openPengajuanForm(item);
};

window.deletePengajuanDraft = async function(id) {
  const confirmed = await showAppConfirm({
    title: 'Hapus Draft Pengajuan?',
    message: 'Draft pengajuan ST ini akan dihapus permanen.',
    tone: 'danger',
    confirmText: 'Hapus',
    cancelText: 'Batal',
    danger: true
  });
  if (!confirmed) return;
  try {
    const res = await fetch(`/api/pengajuan-st/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || 'Gagal menghapus draft');
    cachedPengajuanList = cachedPengajuanList.filter((i) => Number(i.id) !== Number(id));
    renderStPickerList(cachedStPickerList);
    showRealtimeToast('🗑️ Draft pengajuan dihapus', 'info');
  } catch (err) {
    void showAppNotice(err.message);
  }
};

function buildPengajuanSummaryText(item) {
  const days = getPengajuanDayCount(item.start_date, item.end_date);
  let extra = item.extra_fields || null;
  if (!extra && item.extra_fields_json) {
    try { extra = JSON.parse(item.extra_fields_json); } catch {}
  }
  const lines = [
    `Tanggal: ${formatIsoShortId(item.start_date)} s/d ${formatIsoShortId(item.end_date)} (${days} hari)`,
    `Keperluan: ${item.keperluan || '-'}`,
    item.lokasi ? `Lokasi Tujuan: ${item.lokasi}` : '',
    item.customer ? `Customer: ${item.customer}` : '',
    item.wo_number ? `No WO: ${item.wo_number}` : '',
    extra?.nohp ? `No. HP: ${extra.nohp}` : '',
    extra?.wilayah ? `Wilayah: ${extra.wilayah}` : '',
    extra?.jenistransportasi ? `Transportasi: ${extra.jenistransportasi}${extra.detailtransportasi ? ' (' + extra.detailtransportasi + ')' : ''}` : '',
    extra?.keteranganuangmuka ? `Uang Muka: ${extra.keteranganuangmuka}${Number(item.advance_money) > 0 ? ' - ' + fmtRp(Number(item.advance_money)) : ''}` : (Number(item.advance_money) > 0 ? `Uang Muka: ${fmtRp(Number(item.advance_money))}` : ''),
    item.notes ? `Catatan: ${item.notes}` : ''
  ].filter(Boolean);
  return lines.join('\n');
}

window.copyAndOpenPengajuanDraft = async function(id) {
  const item = (cachedPengajuanList || []).find((i) => Number(i.id) === Number(id));
  if (!item) return;
  const summary = buildPengajuanSummaryText(item);
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(summary);
    showRealtimeToast('📋 Ringkasan pengajuan disalin! Membuka Form ESS...', 'success');
  } catch {}
  window.open('https://apps.binapertiwi.co.id/ess/form_pengajuandinas.php?id=0', '_blank', 'noopener');
};

function initPengajuanModule() {
  document.getElementById('btn-back-pengajuan')?.addEventListener('click', () => {
    showInlinePage('st');
  });

  document.getElementById('btn-reset-pengajuan-form')?.addEventListener('click', () => {
    resetPengajuanFormFields(true);
  });

  document.getElementById('pengajuan-cal-prev')?.addEventListener('click', () => {
    pengajuanCalMonth--;
    if (pengajuanCalMonth < 0) { pengajuanCalMonth = 11; pengajuanCalYear--; }
    renderPengajuanCalendar();
  });

  document.getElementById('pengajuan-cal-next')?.addEventListener('click', () => {
    pengajuanCalMonth++;
    if (pengajuanCalMonth > 11) { pengajuanCalMonth = 0; pengajuanCalYear++; }
    renderPengajuanCalendar();
  });

  // Swipe horizontal di kalender pengajuan
  const calContainer = document.getElementById('pengajuan-calendar-container');
  if (calContainer && !calContainer.dataset.swipeBound) {
    calContainer.dataset.swipeBound = '1';
    let sx = 0;
    let sy = 0;
    calContainer.addEventListener('touchstart', (e) => {
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
    }, { passive: true });
    calContainer.addEventListener('touchend', (e) => {
      const dx = e.changedTouches[0].clientX - sx;
      const dy = e.changedTouches[0].clientY - sy;
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        if (dx < 0) document.getElementById('pengajuan-cal-next')?.click();
        else document.getElementById('pengajuan-cal-prev')?.click();
      }
    }, { passive: true });
  }

  document.getElementById('btn-pengajuan-pick-wo')?.addEventListener('click', () => {
    openWoPickerFor('pengajuan');
  });

  document.getElementById('btn-pengajuan-clear-wo')?.addEventListener('click', () => {
    applySelectedWoToPengajuan(null);
  });

  const bindSlashCommaAutocomplete = (type, inputId, menuId) => {
    const inp = document.getElementById(inputId);
    if (!inp) return;
    inp.addEventListener('focus', () => renderPengajuanAutocomplete({ type, rawInput: inp.value }));
    inp.addEventListener('input', () => {
      if (inp.value.includes('/')) {
        const converted = inp.value
          .replace(/\s*\/\s*/g, ', ')
          .replace(/(?:,\s*){2,}/g, ', ')
          .replace(/^\s*,\s*/, '');
        inp.value = converted;
      }
      renderPengajuanAutocomplete({ type, rawInput: inp.value });
      savePengajuanFormToLocalDraft();
    });
    inp.addEventListener('blur', () => {
      setTimeout(() => hidePengajuanAutocomplete(menuId), 120);
    });
  };
  bindSlashCommaAutocomplete('lokasi', 'pengajuan-lokasi', 'pengajuan-lokasi-autocomplete');
  bindSlashCommaAutocomplete('customer', 'pengajuan-customer', 'pengajuan-customer-autocomplete');

  document.getElementById('btn-um-tanpa')?.addEventListener('click', () => {
    setPengajuanUangMukaMode('Tanpa Uang Muka');
    savePengajuanFormToLocalDraft();
  });
  document.getElementById('btn-um-dengan')?.addEventListener('click', () => {
    setPengajuanUangMukaMode('Dengan Uang Muka');
    savePengajuanFormToLocalDraft();
  });

  document.getElementById('btn-pengajuan-auto-upd')?.addEventListener('click', () => {
    const startIso = document.getElementById('pengajuan-start-date')?.value || '';
    const endIso = document.getElementById('pengajuan-end-date')?.value || startIso;
    const days = getPengajuanDayCount(startIso, endIso);
    const act = document.getElementById('pengajuan-activity')?.value || '';
    const rate = getPengajuanUpdRateByActivity(act);
    if (!days) {
      showRealtimeToast('Pilih tanggal mulai & selesai ST terlebih dahulu.', 'warn');
      return;
    }
    if (!rate) {
      showRealtimeToast('Pilih Akomodasi terlebih dahulu untuk menghitung UPD.', 'warn');
      return;
    }
    pengajuanUpdManualOverride = false;
    recalculatePengajuanAutoUpd({ force: true });
    savePengajuanFormToLocalDraft();
  });

  document.getElementById('pengajuan-jenis-transport')?.addEventListener('change', (e) => {
    const det = document.getElementById('pengajuan-detail-transport');
    if (det) {
      if (e.target.value === 'Pesawat') det.value = 'Pesawat';
      else if (e.target.value === 'Non Pesawat' && det.value === 'Pesawat') det.value = '';
    }
    syncLuxSelectTriggers();
    savePengajuanFormToLocalDraft();
  });

  document.getElementById('pengajuan-detail-transport')?.addEventListener('change', (e) => {
    const jenisSel = document.getElementById('pengajuan-jenis-transport');
    if (jenisSel && e.target.value) {
      const targetJenis = e.target.value === 'Pesawat' ? 'Pesawat' : 'Non Pesawat';
      if (jenisSel.value !== targetJenis) {
        jenisSel.value = targetJenis;
      }
    }
    syncLuxSelectTriggers();
    savePengajuanFormToLocalDraft();
  });

  document.getElementById('pengajuan-nohp')?.addEventListener('input', (e) => {
    try { window.setStSetting('st_user_nohp', e.target.value.trim()); } catch {}
    savePengajuanFormToLocalDraft();
  });

  document.querySelectorAll('.pengajuan-biaya-inp').forEach((inp) => {
    if (inp.type !== 'number') attachSmartAmountInput(inp);
    inp.addEventListener('input', () => {
      if (inp.id === 'pengajuan-biaya-upd') {
        pengajuanUpdManualOverride = true;
      }
      computePengajuanRincianTotal();
      savePengajuanFormToLocalDraft();
    });
  });

  document.getElementById('pengajuan-keperluan')?.addEventListener('input', savePengajuanFormToLocalDraft);
  document.getElementById('pengajuan-keperluan')?.addEventListener('change', (e) => {
    const woNum = (document.getElementById('pengajuan-wo-number')?.value || '').trim();
    const linkedWo = woNum ? (allMasterWos || []).find((w) => w.wo_number === woNum) || null : null;
    const norm = ensureCustomerEntityInText(e.target.value, linkedWo);
    if (norm && norm !== e.target.value) e.target.value = norm;
    savePengajuanFormToLocalDraft();
  });
  ['camera-notes-input', 'manual-notes', 'edit-exp-notes', 'quick-input-text'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', (e) => {
      const norm = ensureCustomerEntityInText(e.target.value);
      if (norm && norm !== e.target.value) e.target.value = norm;
    });
  });
  document.getElementById('input-wo-customer')?.addEventListener('change', (e) => {
    const norm = normalizeCustomerFullName(e.target.value);
    if (norm && norm !== e.target.value) e.target.value = norm;
  });
  document.getElementById('pengajuan-activity')?.addEventListener('change', () => {
    pengajuanUpdManualOverride = false;
    syncPengajuanBitrixFieldStates();
    recalculatePengajuanAutoUpd({ force: true });
    computePengajuanRincianTotal();
    savePengajuanFormToLocalDraft();
  });
  ['pengajuan-wilayah', 'pengajuan-stay', 'pengajuan-status-perjalanan'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', savePengajuanFormToLocalDraft);
  });
  // Tarif UPD bergantung wilayah (BP Net), jadi pilih wilayah harus menghitung ulang.
  document.getElementById('pengajuan-wilayah')?.addEventListener('change', () => {
    pengajuanUpdManualOverride = false;
    recalculatePengajuanAutoUpd({ force: true });
  });

  document.querySelectorAll('.pengajuan-lux-trigger[data-lux-select]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openLuxSelectSheet(btn.dataset.luxSelect, btn.dataset.luxTitle || 'Pilih Opsi');
    });
  });

  const showFormFeedback = (msg, isError = false) => {
    const fb = document.getElementById('pengajuan-form-feedback');
    if (!fb) return;
    fb.style.display = 'block';
    fb.style.background = isError ? '#fef2f2' : '#dcfce7';
    fb.style.border = isError ? '1px solid #fecaca' : '1px solid #86efac';
    fb.style.color = isError ? '#dc2626' : '#15803d';
    fb.textContent = msg;
  };

  const saveDraftToServer = async () => {
    const payload = collectPengajuanFormValues();
    if (!payload.start_date) {
      showFormFeedback('Pilih tanggal mulai & selesai dinas terlebih dahulu.', true);
      return null;
    }
    if (!payload.keperluan) {
      showFormFeedback('Keperluan dinas wajib diisi.', true);
      document.getElementById('pengajuan-keperluan')?.focus();
      return null;
    }
    const editId = document.getElementById('pengajuan-edit-id')?.value;
    const url = editId ? `/api/pengajuan-st/${editId}` : '/api/pengajuan-st';
    const method = editId ? 'PUT' : 'POST';

    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      throw new Error(data.error || 'Gagal menyimpan draft pengajuan');
    }
    try { window.removeStSetting(pengajuanDraftStorageKey); } catch {}
    const pengRes = await fetch('/api/pengajuan-st');
    if (pengRes.ok) {
      const pengData = await pengRes.json();
      cachedPengajuanList = Array.isArray(pengData.items) ? pengData.items : cachedPengajuanList;
    }
    return data.item;
  };

  function showPengajuanConfirmModal(onConfirm) {
  const existing = document.getElementById('modal-pengajuan-confirm');
  if (existing) existing.remove();

  const modal = document.createElement('div');
  modal.id = 'modal-pengajuan-confirm';
  modal.className = 'modal-overlay active';
  modal.style.zIndex = '9999';
  modal.style.display = 'flex';
  modal.style.opacity = '1';
  modal.style.pointerEvents = 'auto';
  modal.style.alignItems = 'center';
  modal.style.justifyContent = 'center';
  modal.innerHTML = `
    <div class="modal-card" style="max-width:400px; width:92%; padding:20px; border-radius:16px; background:#fff; box-shadow:0 20px 50px rgba(0,0,0,0.2);">
      <h3 style="margin:0 0 8px 0; font-size:16px; font-weight:800; color:#0f172a;">Konfirmasi Pengajuan ST</h3>
      <p style="margin:0 0 12px 0; font-size:13px; color:#475569; line-height:1.5;">
        Ketik <strong>ya</strong> untuk mengisi form Bitrix24 &amp; melihat preview screenshot:
      </p>
      <input type="text" id="input-pengajuan-confirm" placeholder="Ketik ya..." autocomplete="off"
        style="width:100%; box-sizing:border-box; padding:10px 12px; border:1px solid #cbd5e1; border-radius:10px; font-size:14px; margin-bottom:14px; outline:none;" />
      <div style="display:flex; gap:8px; justify-content:flex-end;">
        <button type="button" id="btn-cancel-pengajuan-confirm" style="padding:9px 14px; border:1px solid #cbd5e1; border-radius:10px; background:#fff; color:#334155; font-weight:700; font-size:13px; cursor:pointer;">Batal</button>
        <button type="button" id="btn-proceed-pengajuan-confirm" disabled style="padding:9px 16px; border:none; border-radius:10px; background:#94a3b8; color:#fff; font-weight:700; font-size:13px; cursor:not-allowed;">Lanjutkan</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const inputEl = document.getElementById('input-pengajuan-confirm');
  const proceedBtn = document.getElementById('btn-proceed-pengajuan-confirm');
  const cancelBtn = document.getElementById('btn-cancel-pengajuan-confirm');

  const isConfirmed = () => ['yes', 'ya'].includes(inputEl.value.trim().toLowerCase());

  inputEl.addEventListener('input', () => {
    const valid = isConfirmed();
    proceedBtn.disabled = !valid;
    proceedBtn.style.background = valid ? 'var(--bp-orange)' : '#94a3b8';
    proceedBtn.style.cursor = valid ? 'pointer' : 'not-allowed';
  });

  cancelBtn.onclick = () => modal.remove();
  proceedBtn.onclick = () => {
    if (!isConfirmed()) return;
    modal.remove();
    onConfirm();
  };
  setTimeout(() => inputEl.focus(), 50);
}

async function startPengajuanAutofill(pengajuanId, autoSubmit = false) {
  if (!pengajuanId) return;

  const existing = document.getElementById('modal-pengajuan-progress');
  if (existing) {
    if (typeof existing._cleanup === 'function') existing._cleanup();
    else existing.remove();
  }

  const item = (cachedPengajuanList || []).find((i) => Number(i.id) === Number(pengajuanId));
  const titleLabel = item ? `${formatIsoShortId(item.start_date)} – ${formatIsoShortId(item.end_date)}` : `Pengajuan #${pengajuanId}`;

  const modal = document.createElement('div');
  modal.id = 'modal-pengajuan-progress';
  modal.className = 'modal-overlay active';
  modal.style.zIndex = '9999';
  modal.style.display = 'flex';
  modal.style.opacity = '1';
  modal.style.pointerEvents = 'auto';
  modal.style.alignItems = 'center';
  modal.style.justifyContent = 'center';
  modal.innerHTML = `
    <div class="modal-card" style="max-width:720px; width:94%; max-height:90vh; display:flex; flex-direction:column; padding:22px; border-radius:18px; background:#ffffff; box-shadow:0 24px 60px rgba(15,23,42,0.22); border:1px solid #e2e8f0;">
      <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
        <div style="display:flex; align-items:center; gap:10px;">
          <span style="display:inline-flex; align-items:center; justify-content:center; width:34px; height:34px; border-radius:10px; background:${autoSubmit ? '#ecfdf5' : '#eff6ff'}; font-size:17px;">${autoSubmit ? '✅' : '🚀'}</span>
          <div>
            <h3 style="margin:0; font-size:16px; font-weight:800; color:#0f172a;">${autoSubmit ? 'Submit Pengajuan ST Bitrix24' : 'Preview Autofill Pengajuan ST'}</h3>
            <div style="font-size:12px; color:#64748b;">${escapeHtml(titleLabel)} — ${autoSubmit ? 'Mengirim &amp; Submit final ke Bitrix24' : 'Periksa hasil isian sebelum Submit'}</div>
          </div>
        </div>
        <button type="button" id="btn-close-pengajuan-progress" style="border:none; background:#f1f5f9; color:#475569; width:30px; height:30px; border-radius:999px; cursor:pointer; font-weight:700;">✕</button>
      </div>
      <div id="pengajuan-progress-status" style="padding:11px 14px; border-radius:10px; background:#f8fafc; border:1px solid #e2e8f0; font-size:13px; font-weight:600; color:#1e293b; margin-bottom:12px;">
        Mengirim permintaan ke antrean...
      </div>
      <div id="pengajuan-progress-screenshot" style="display:none; margin-bottom:14px; overflow-y:auto; max-height:50vh; border:1px solid #e2e8f0; border-radius:12px; background:#f8fafc; padding:8px;"></div>
      <div style="display:flex; gap:10px; justify-content:flex-end; margin-top:auto;">
        <button type="button" id="btn-ok-pengajuan-progress" style="display:none; padding:10px 16px; border:1px solid #cbd5e1; border-radius:10px; background:#ffffff; color:#334155; font-weight:700; font-size:13px; cursor:pointer;">Tutup</button>
        <button type="button" id="btn-confirm-submit-pengajuan" style="display:none; padding:10px 18px; border:none; border-radius:10px; background:#059669; color:#ffffff; font-weight:700; font-size:13px; cursor:pointer; box-shadow:0 4px 12px rgba(5,150,105,0.25);">Konfirmasi &amp; Submit ke Bitrix</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  let pollTimer = null;
  const closeProgressModal = () => {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    modal.remove();
  };
  modal._cleanup = closeProgressModal;
  document.getElementById('btn-close-pengajuan-progress').onclick = closeProgressModal;
  document.getElementById('btn-ok-pengajuan-progress').onclick = closeProgressModal;

  const statusEl = document.getElementById('pengajuan-progress-status');
  const screenshotEl = document.getElementById('pengajuan-progress-screenshot');
  const okBtn = document.getElementById('btn-ok-pengajuan-progress');
  const submitConfirmBtn = document.getElementById('btn-confirm-submit-pengajuan');

  submitConfirmBtn.onclick = () => {
    closeProgressModal();
    startPengajuanAutofill(pengajuanId, true);
  };

  try {
    const { ok, data } = await startAutofillJobPost(`/api/pengajuan-st/${pengajuanId}/submit`, { autoSubmit });
    if (!ok) {
      statusEl.style.background = '#fef2f2';
      statusEl.style.borderColor = '#fecaca';
      statusEl.style.color = '#991b1b';
      statusEl.textContent = data.error || 'Gagal memulai pengajuan ST.';
      okBtn.style.display = 'inline-block';
      return;
    }

    const jobId = data.jobId;
    statusEl.textContent = 'Job masuk antrean. Mengisi form Pengajuan ST di Bitrix24...';

    pollTimer = setInterval(async () => {
      try {
        const jobRes = await fetch(`/api/pengajuan-jobs/${jobId}`);
        if (jobRes.status === 401 || jobRes.status === 404) {
          clearInterval(pollTimer);
          pollTimer = null;
          return;
        }
        if (!jobRes.ok) return;
        const job = await jobRes.json();

        statusEl.textContent = job.progress || `Status: ${job.status}`;

        if (job.status === 'completed') {
          clearInterval(pollTimer);
          statusEl.style.background = '#f0fdf4';
          statusEl.style.borderColor = '#bbf7d0';
          statusEl.style.color = '#166534';
          statusEl.textContent = autoSubmit
            ? 'Pengajuan ST berhasil dikirim ke Bitrix24!'
            : (job.progress || 'Preview form selesai (belum disubmit). Silakan periksa screenshot di bawah.');

          if (!autoSubmit) {
            submitConfirmBtn.style.display = 'inline-block';
          } else {
            try {
              const pengRes = await fetch('/api/pengajuan-st');
              if (pengRes.ok) {
                const pengData = await pengRes.json();
                cachedPengajuanList = Array.isArray(pengData.items) ? pengData.items : cachedPengajuanList;
              }
              filterStPicker('pengajuan');
              showInlinePage('st');
            } catch {}
          }

          if (job.screenshot_path) {
            const rawShotUrl = job.screenshot_path.startsWith('/') ? job.screenshot_path : `/uploads/screenshots/${job.screenshot_path.split('/').pop()}`;
            const shotUrl = authUploadUrl(rawShotUrl);
            screenshotEl.style.display = 'block';
            screenshotEl.innerHTML = `
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                <span style="font-size:12px; font-weight:700; color:#475569;">📸 Preview Form Pengajuan Bitrix24</span>
                <a href="${shotUrl}" data-buka-penuh="1" target="_blank" rel="noopener noreferrer" style="font-size:12px; font-weight:700; color:#2563eb; text-decoration:none;">Buka ukuran penuh ↗</a>
              </div>
              <a href="${shotUrl}" data-buka-penuh="1" target="_blank" rel="noopener noreferrer" style="display:block;">
                <img src="${shotUrl}" alt="Preview Pengajuan ST" style="width:100%; height:auto; border-radius:8px; border:1px solid #cbd5e1;" />
              </a>`;
          }
          okBtn.style.display = 'inline-block';
        } else if (job.status === 'failed' || job.status === 'needs_check') {
          clearInterval(pollTimer);
          statusEl.style.background = '#fef2f2';
          statusEl.style.borderColor = '#fecaca';
          statusEl.style.color = '#991b1b';
          statusEl.textContent = `❌ Gagal: ${job.error_message || job.progress || 'Terjadi kesalahan.'}`;
          okBtn.style.display = 'inline-block';
        }
      } catch {}
    }, 2000);
  } catch (err) {
    statusEl.style.background = '#fef2f2';
    statusEl.style.borderColor = '#fecaca';
    statusEl.style.color = '#991b1b';
    statusEl.textContent = `❌ Error: ${err.message}`;
    okBtn.style.display = 'inline-block';
  }
}

window.submitPengajuanDraft = function(id) {
  showPengajuanConfirmModal(() => startPengajuanAutofill(id, false));
};

  document.getElementById('btn-submit-pengajuan-bitrix')?.addEventListener('click', () => {
    const payload = collectPengajuanFormValues();
    const extra = payload.extra_fields || {};
    const missing = [];
    if (!payload.start_date) missing.push('Tanggal Keberangkatan & Kepulangan');
    if (!payload.keperluan) missing.push('Keperluan');
    if (!payload.lokasi && !payload.customer) missing.push('Lokasi Tujuan');
    if (!extra.nohp) missing.push('No. HP');
    if (!extra.wilayah) missing.push('Lokasi (Wilayah)');
    if (!extra.stay) missing.push('Keterangan');
    if (!extra.activity) missing.push('Akomodasi');
    if (!extra.statusPerjalanan) missing.push('Status Perjalanan');
    if (!extra.jenistransportasi) missing.push('Jenis Transportasi');

    if (missing.length > 0) {
      showFormFeedback(`Lengkapi field wajib Bitrix: ${missing.join(', ')}.`, true);
      return;
    }

    const submitPengBtn = document.getElementById('btn-submit-pengajuan-bitrix');
    if (submitPengBtn?.disabled) return;
    showPengajuanConfirmModal(async () => {
      if (submitPengBtn) submitPengBtn.disabled = true;
      try {
        const saved = await saveDraftToServer();
        if (!saved?.id) return;
        document.getElementById('pengajuan-edit-id').value = String(saved.id);
        await startPengajuanAutofill(saved.id, false);
      } catch (err) {
        showFormFeedback(`❌ ${err.message}`, true);
      } finally {
        if (submitPengBtn) submitPengBtn.disabled = false;
      }
    });
  });
}

function applySelectedWoToAllSplitDays(woNum) {
  document.querySelectorAll('#split-days-container input[data-split-wo-for]').forEach((inp) => {
    applySelectedWoToSplitDay(inp.dataset.splitWoFor, woNum);
  });
  const lbl = document.getElementById('split-all-wo-label');
  if (lbl) {
    lbl.textContent = woNum ? `${woNum} ▾` : 'Tanpa WO ▾';
  }
}

function applySelectedWoToSplitDay(dayId, woNum) {
  const inp = document.querySelector(`input[data-split-wo-for="${dayId}"]`);
  const label = document.querySelector(`span[data-split-wo-label-for="${dayId}"]`);
  if (inp) inp.value = woNum || '';
  if (label) {
    if (woNum) {
      label.innerHTML = `<span style="color:var(--bp-orange-dark); font-weight:850;">${escapeHtml(woNum)}</span>`;
    } else {
      label.innerHTML = `<span style="color:var(--muted); font-style:italic;">Tanpa WO</span>`;
    }
  }
}

// WO untuk mode banyak-nota. Target "multi-all" = semua nota siap simpan;
// "multi-<idx>" = satu nota. Nilai disimpan di item.woNumber (bukan input HTML).
function applySelectedWoToMultiItem(target, woNum) {
  if (target === 'multi-all') {
    if (typeof window.__multiApplyWoAll === 'function') window.__multiApplyWoAll(woNum);
    return;
  }
  const idx = Number(String(target).replace('multi-', ''));
  if (typeof window.__multiApplyWoOne === 'function') window.__multiApplyWoOne(idx, woNum);
}

function renderSplitDaysList() {
  const container = document.getElementById('split-days-container');
  const grid = document.getElementById('split-cal-grid');
  const monthLabel = document.getElementById('split-cal-month-label');
  if (!container || !grid || !monthLabel) return;

  const totalInput = document.getElementById('split-total');
  const updateSplitCalc = () => {
    const totalAmount = parseInt((totalInput?.value || '').replace(/\D/g, ''), 10) || 0;
    const checkedBoxes = document.querySelectorAll('.split-day-box:checked');
    const daysCountEl = document.getElementById('split-summary-days');
    const perDayEl = document.getElementById('split-summary-perday');

    if (daysCountEl) {
      let stCount = 0;
      let nonStCount = 0;
      checkedBoxes.forEach(cb => {
        if (cb.dataset.nonSt === '1') nonStCount++;
        else stCount++;
      });
      if (nonStCount > 0 && stCount > 0) {
        daysCountEl.textContent = `${stCount} ST • ${nonStCount} Non-ST`;
      } else if (nonStCount > 0) {
        daysCountEl.textContent = `${nonStCount} hari Non-ST`;
      } else {
        daysCountEl.textContent = `${stCount} hari dipilih`;
      }
    }
    if (perDayEl) {
      const mode = document.getElementById('split-mode')?.value || 'bulk';
      if (mode === 'bulk') {
        perDayEl.textContent = `Total: ${fmtRp(totalAmount * checkedBoxes.length)}`;
      } else {
        const count = checkedBoxes.length;
        const base = count > 0 ? Math.floor(totalAmount / count) : 0;
        const rest = count > 0 ? totalAmount - base * count : 0;
        // Sisa pembulatan dibebankan ke tanggal awal, jadi tampilkan rentang
        // nominal saat tidak habis dibagi (mis. 800.000 / 3).
        perDayEl.textContent = count === 0
          ? `${fmtRp(0)} / hari`
          : (rest > 0 ? `${fmtRp(base)}–${fmtRp(base + 1)} / hari` : `${fmtRp(base)} / hari`);
      }
    }
  };

  // Map tanggal ISO -> day object
  const dayByIso = new Map();
  currentDays.forEach(d => dayByIso.set(d.date, d));

  // Default: kosong, bisa pilih rentang (klik 1x awal -> klik 1x akhir) atau acak (klik 2x cepat)
  const selectedIsos = new Set();
  let rangeStart = null;
  let rangeEnd = null;
  let pendingRangeStartIso = null;
  let lastClickIso = null;
  let lastClickTime = 0;
  let singleClickTimer = null;

  // Bulan awal kalender mengikuti tanggal pertama ST
  const firstDate = currentDays.length > 0 ? new Date(currentDays[0].date) : new Date();
  let splitCalYear = firstDate.getFullYear();
  let splitCalMonth = firstDate.getMonth();

  const renderWoCards = () => {
    // Simpan WO yang sudah diubah user sebelum re-render
    const savedWo = new Map();
    container.querySelectorAll('input.split-day-wo-input').forEach(inp => {
      savedWo.set(String(inp.dataset.dayId), inp.value);
    });

    container.innerHTML = '';
    const sortedIsos = Array.from(selectedIsos).sort();
    const applyAllBar = document.getElementById('split-apply-all-wo-bar');
    if (applyAllBar) {
      applyAllBar.style.display = sortedIsos.length > 0 ? 'flex' : 'none';
    }
    sortedIsos.forEach(iso => {
      const day = dayByIso.get(iso);
      const declaredInfo = window.getDeclaredDateInfo?.(iso);
      const isNonSt = !day || Boolean(declaredInfo);
      const dayId = isNonSt ? `nonst-${iso}` : day.id;
      const d = new Date(iso);
      const dayName = dayNamesShort[d.getDay()];
      const dateNum = d.getDate();
      const monthName = monthNamesShort[d.getMonth()];
      const defaultWo = savedWo.has(String(dayId)) ? savedWo.get(String(dayId)) : (day ? (day.wo_number || '') : '');

      const card = document.createElement('div');
      card.className = 'split-day-card';
      card.style.cssText = `
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 10px;
        border-radius: 12px;
        border: 1px solid ${declaredInfo ? '#f5d08a' : (isNonSt ? '#e2e8f0' : 'var(--line)')};
        background: ${declaredInfo ? '#fcf0dc' : (isNonSt ? '#f8fafc' : '#ffffff')};
      `;

      const nonStChipHtml = declaredInfo
        ? `<span title="Sudah dideklarasikan (${escapeHtml(declaredInfo.st_number || '')})" style="font-size:10px; font-weight:800; background:#fde68a; color:#96580a; padding:1px 6px; border-radius:6px; flex-shrink:0;">🔒 Non-ST</span>`
        : (isNonSt ? '<span style="font-size:10px; font-weight:800; background:#e2e8f0; color:#475569; padding:1px 6px; border-radius:6px; flex-shrink:0;">Non-ST</span>' : '');

      card.innerHTML = `
        <input type="checkbox" class="split-day-box" data-day-id="${dayId}" data-date="${iso}" data-non-st="${isNonSt ? '1' : '0'}" checked style="display:none;" />
        <div style="display:flex; align-items:center; gap:6px; min-width:0; flex:1;">
          <span style="font-size:12px; font-weight:850; color:#1e293b; white-space:nowrap;">${dayName}, ${dateNum} ${monthName}</span>
          ${nonStChipHtml}
          <span style="color:var(--muted); font-size:11px;">•</span>
          <span data-split-wo-label-for="${dayId}" style="font-size:11.5px; font-weight:800; color:var(--ink); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
            ${defaultWo ? `<span style="color:var(--bp-orange-dark);">${escapeHtml(defaultWo)}</span>` : '<span style="color:var(--muted); font-style:italic;">Tanpa WO</span>'}
          </span>
        </div>
        <button type="button" class="btn-change-split-wo" data-day-id="${dayId}"
                style="border:0; background:#eff6ff; color:#2563eb; font-weight:800; font-size:11px; padding:4px 8px; border-radius:8px; cursor:pointer; flex-shrink:0;">
          Ganti WO ▾
        </button>
        <input type="hidden" class="split-day-wo-input" data-day-id="${dayId}" data-split-wo-for="${dayId}" value="${escapeHtml(defaultWo || '')}" />
      `;

      card.querySelector('.btn-change-split-wo').onclick = (e) => {
        e.stopPropagation();
        openWoPickerFor(`split-day-${dayId}`, 'modal-camera');
      };

      container.appendChild(card);
    });
    const declaredSelected = sortedIsos.map((iso) => window.getDeclaredDateInfo?.(iso)).filter(Boolean);
    const splitNoticeEl = document.getElementById('split-declared-notice');
    if (splitNoticeEl) {
      if (declaredSelected.length > 0) {
        const stNums = Array.from(new Set(declaredSelected.map((d) => d.st_number).filter(Boolean))).join(', ');
        splitNoticeEl.textContent = `🔒 ${declaredSelected.length} tanggal sudah pernah dideklarasikan (${stNums || 'ST lama'}) — otomatis dicatat sebagai Non-ST dan tidak bisa dideklarasikan.`;
        splitNoticeEl.style.display = 'block';
      } else {
        splitNoticeEl.style.display = 'none';
        splitNoticeEl.textContent = '';
      }
    }
    updateSplitCalc();
  };

  const updateSplitCalendarStyles = () => {
    grid.querySelectorAll('button[data-iso]').forEach(cell => {
      const iso = cell.dataset.iso;
      const d = cell.dataset.dayNum;
      const declaredInfo = window.getDeclaredDateInfo?.(iso);
      const isStDay = dayByIso.has(iso) && !declaredInfo;
      const isSelected = selectedIsos.has(iso);
      const isPendingStart = (iso === pendingRangeStartIso) || (iso === rangeStart && !rangeEnd);

      cell.className = 'bulk-cal-day'
        + (declaredInfo ? ' is-declared' : (isStDay ? ' is-st-day' : ''))
        + ((isSelected || isPendingStart) ? ' is-selected' : '');
      cell.style.cssText = '';
      if (declaredInfo) {
        cell.title = `Sudah dideklarasikan di ${declaredInfo.st_number} (hanya Non-ST)`;
        cell.innerHTML = `<span>${String(d)}</span><span class="bulk-cal-lock" aria-hidden="true">🔒</span>`;
      } else {
        cell.title = '';
        cell.textContent = String(d);
      }
    });
  };

  const renderSplitCalendar = () => {
    const monthNames = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    monthLabel.textContent = `${monthNames[splitCalMonth]} ${splitCalYear}`;

    const firstDay = new Date(splitCalYear, splitCalMonth, 1).getDay();
    const daysInMonth = new Date(splitCalYear, splitCalMonth + 1, 0).getDate();
    grid.innerHTML = '';

    for (let i = 0; i < firstDay; i++) {
      grid.appendChild(document.createElement('div'));
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const mm = String(splitCalMonth + 1).padStart(2, '0');
      const dd = String(d).padStart(2, '0');
      const iso = `${splitCalYear}-${mm}-${dd}`;

      const cell = document.createElement('button');
      cell.type = 'button';
      cell.dataset.iso = iso;
      cell.dataset.dayNum = String(d);

      cell.onclick = () => {
        const now = Date.now();
        if (lastClickIso === iso && (now - lastClickTime) < 300) {
          // Klik 2x cepat (< 300ms) pada tanggal yang sama: toggle tanggal acak
          clearTimeout(singleClickTimer);
          singleClickTimer = null;
          pendingRangeStartIso = null;
          lastClickIso = null;
          lastClickTime = 0;
          if (selectedIsos.has(iso)) {
            selectedIsos.delete(iso);
          } else {
            selectedIsos.add(iso);
          }
          updateSplitCalendarStyles();
          renderWoCards();
          return;
        }

        lastClickIso = iso;
        lastClickTime = now;
        clearTimeout(singleClickTimer);
        singleClickTimer = null;
        pendingRangeStartIso = null;

        if (rangeStart && rangeEnd) {
          selectedIsos.clear();
          rangeStart = iso;
          rangeEnd = null;
          selectedIsos.add(iso);
        } else if (!rangeStart) {
          selectedIsos.clear();
          rangeStart = iso;
          rangeEnd = null;
          selectedIsos.add(iso);
        } else {
          rangeEnd = iso;
          selectedIsos.clear();
          const minIso = rangeStart <= rangeEnd ? rangeStart : rangeEnd;
          const maxIso = rangeStart <= rangeEnd ? rangeEnd : rangeStart;
          const cur = new Date(minIso + 'T00:00:00');
          const end = new Date(maxIso + 'T00:00:00');
          while (cur <= end) {
            const y = cur.getFullYear();
            const m = String(cur.getMonth() + 1).padStart(2, '0');
            const dayNum = String(cur.getDate()).padStart(2, '0');
            selectedIsos.add(`${y}-${m}-${dayNum}`);
            cur.setDate(cur.getDate() + 1);
          }
        }
        updateSplitCalendarStyles();
        renderWoCards();
      };
      grid.appendChild(cell);
    }
    updateSplitCalendarStyles();
  };

  const prevBtn = document.getElementById('split-cal-prev');
  const nextBtn = document.getElementById('split-cal-next');
  if (prevBtn) {
    prevBtn.onclick = () => {
      splitCalMonth--;
      if (splitCalMonth < 0) { splitCalMonth = 11; splitCalYear--; }
      renderSplitCalendar();
    };
  }
  if (nextBtn) {
    nextBtn.onclick = () => {
      splitCalMonth++;
      if (splitCalMonth > 11) { splitCalMonth = 0; splitCalYear++; }
      renderSplitCalendar();
    };
  }

  const calContainer = document.getElementById('split-calendar-container');
  if (calContainer && !calContainer.dataset.swipeBound) {
    calContainer.dataset.swipeBound = '1';
    let touchStartX = 0;
    let touchStartY = 0;
    calContainer.addEventListener('touchstart', (e) => {
      touchStartX = e.changedTouches[0].clientX;
      touchStartY = e.changedTouches[0].clientY;
    }, { passive: true });
    calContainer.addEventListener('touchend', (e) => {
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      if (Math.abs(dx) < 40 || Math.abs(dx) <= Math.abs(dy)) return;
      e.stopPropagation();
      if (dx < 0) {
        document.getElementById('split-cal-next')?.click();
      } else {
        document.getElementById('split-cal-prev')?.click();
      }
    }, { passive: true });
  }

  if (totalInput) {
    totalInput.oninput = (e) => {
      e.target.value = formatNumberInputWithDots(e.target.value);
      splitAmountAiFilled = false;
      updateSplitCalc();
    };
  }

  document.getElementById('btn-split-select-all').onclick = () => {
    rangeStart = null;
    rangeEnd = null;
    selectedIsos.clear();
    currentDays.forEach(d => {
      if (!window.getDeclaredDateInfo?.(d.date)) selectedIsos.add(d.date);
    });
    renderSplitCalendar();
    renderWoCards();
  };

  document.getElementById('btn-split-unselect-all').onclick = () => {
    rangeStart = null;
    rangeEnd = null;
    selectedIsos.clear();
    renderSplitCalendar();
    renderWoCards();
  };

  // Dipakai jalur AI (Bulk Input): pilih tanggal & pindah bulan tanpa klik manual.
  window.__setSplitDates = (isos) => {
    const list = (isos || []).filter((iso) => /^\d{4}-\d{2}-\d{2}$/.test(String(iso)));
    if (!list.length) return;
    selectedIsos.clear();
    list.forEach((iso) => selectedIsos.add(iso));
    rangeStart = null;
    rangeEnd = null;
    pendingRangeStartIso = null;
    renderSplitCalendar();
    renderWoCards();
    updateSplitCalc();
  };
  window.__gotoSplitMonth = (iso) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return;
    const d = new Date(`${iso}T00:00:00`);
    if (Number.isNaN(d.getTime())) return;
    splitCalYear = d.getFullYear();
    splitCalMonth = d.getMonth();
    renderSplitCalendar();
  };

  renderSplitCalendar();
  renderWoCards();
}

// ==========================================
// MODAL & GESTURE MANAGEMENT SYSTEM (SPA BACK / SWIPE)
// ==========================================
let openModalStack = [];

function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  
  el.classList.add('open');
  if (!openModalStack.includes(id)) {
    openModalStack.push(id);
    window.history.pushState({ modalOpen: id }, '');
  }
}

function cleanupModalResources(id) {
  if (id === 'modal-nota-preview') {
    resetNotaPreviewModal();
  } else if (id === 'modal-edit-expense') {
    const notaImg = document.getElementById('edit-exp-img-preview');
    if (notaImg) {
      notaImg.dataset.protectedReqId = String((Number(notaImg.dataset.protectedReqId || 0) || 0) + 1);
      revokeProtectedBlobUrl(notaImg);
    }
  }
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (!el) return;

  el.classList.remove('open');
  if (el.style.display && el.style.display !== 'none') el.style.display = 'none';
  const idx = openModalStack.indexOf(id);
  if (idx !== -1) {
    openModalStack.splice(idx, 1);
  }
  cleanupModalResources(id);
}

function closeTopModal() {
  if (openModalStack.length > 0) {
    const topId = openModalStack.pop();
    const el = document.getElementById(topId);
    if (el) {
      el.classList.remove('open');
      if (el.style.display && el.style.display !== 'none') el.style.display = 'none';
    }
    cleanupModalResources(topId);
    return true;
  }
  return false;
}

// Toast singkat untuk pelindung 2x Back di halaman utama
let lastBackPressTime = 0;
function showBackExitToast() {
  let toast = document.getElementById('back-exit-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'back-exit-toast';
    toast.style.cssText = 'position:fixed; bottom:76px; left:50%; transform:translateX(-50%); background:rgba(15,23,42,0.9); color:#fff; padding:10px 18px; border-radius:999px; font-size:12.5px; font-weight:700; z-index:99999; pointer-events:none; box-shadow:0 4px 16px rgba(0,0,0,0.2); transition:opacity 0.2s;';
    toast.textContent = 'Geser/tekan sekali lagi untuk keluar';
    document.body.appendChild(toast);
  }
  toast.style.opacity = '1';
  clearTimeout(toast._hideTimer);
  toast._hideTimer = setTimeout(() => {
    toast.style.opacity = '0';
  }, 2000);
}

// Inisialisasi history guard agar edge-swipe pertama tidak langsung menutup aplikasi
if (!window.history.state || !window.history.state.rootGuard) {
  window.history.replaceState({ rootGuard: true }, '');
  window.history.pushState({ appReady: true }, '');
}

function cancelActiveBulkChoice() {
  if (openModalStack.length > 0) return false;
  const activePage = typeof window.getCurrentInlinePage === 'function' ? window.getCurrentInlinePage() : 'home';
  if (activePage === 'home' && isBulkSelectMode) {
    window.toggleBulkSelectMode(false);
    return true;
  }
  if (activePage === 'review' && typeof window.isReviewBulkModeActive === 'function' && window.isReviewBulkModeActive()) {
    return Boolean(window.cancelReviewBulkMode?.());
  }
  return false;
}

// Global Popstate Handler: Back button / Edge-swipe gesture di Android & iOS
window.addEventListener('popstate', () => {
  if (openModalStack.length > 0) {
    // Tutup modal paling atas yang sedang terbuka, tetap di halaman saat ini
    const topId = openModalStack.pop();
    const el = document.getElementById(topId);
    if (el) {
      el.classList.remove('open');
      if (el.style.display && el.style.display !== 'none') el.style.display = 'none';
    }
    cleanupModalResources(topId);
    window.history.pushState({ appReady: true }, '');
    return;
  }

  if (cancelActiveBulkChoice()) {
    window.history.pushState({ appReady: true }, '');
    return;
  }

  const woSec = document.getElementById('wo-inline-section');
  if (woSec && woSec.style.display !== 'none') {
    closeWoPickerAndReturn();
    window.history.pushState({ appReady: true }, '');
    return;
  }

  const pengajuanSec = document.getElementById('pengajuan-inline-section');
  if (pengajuanSec && pengajuanSec.style.display !== 'none') {
    showInlinePage('st');
    window.history.pushState({ appReady: true }, '');
    return;
  }

  const inlineSections = [
    'review-inline-section',
    'st-inline-section',
    'lembur-inline-section',
    'settings-inline-section'
  ];
  const hasOpenInline = inlineSections.some(id => {
    const sec = document.getElementById(id);
    return sec && sec.style.display !== 'none';
  });
  if (hasOpenInline) {
    showInlinePage('home');
    window.history.pushState({ appReady: true }, '');
    return;
  }

  const now = Date.now();
  if (now - lastBackPressTime < 2000) {
    // Biarkan keluar jika ditekan/digeser 2x dalam 2 detik
    return;
  }
  lastBackPressTime = now;
  window.history.pushState({ appReady: true }, '');
  showBackExitToast();
});

// Setup Touch Swipe Dismissal untuk SEMUA Modal Sheet (Swipe Horizontal Kiri/Kanan & Swipe Vertikal ke Bawah)
function initGlobalModalSwipeGestures() {
  document.querySelectorAll('.modal-sheet').forEach(sheet => {
    let touchStartX = 0;
    let touchStartY = 0;
    let touchDeltaX = 0;
    let touchDeltaY = 0;
    let startTime = 0;
    let isSwipeStartedOnDateGrid = false;
    let isSwipeBlockedOnInput = false;

    sheet.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) {
        isSwipeBlockedOnInput = true;
        return;
      }
      isSwipeBlockedOnInput = Boolean(e.target.closest('input, textarea, select'));
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      touchDeltaX = 0;
      touchDeltaY = 0;
      startTime = Date.now();
      // Deteksi jika gesture dimulai dari area grid kalender tanggal
      isSwipeStartedOnDateGrid = Boolean(
        e.target.closest('#interactive-date-grid') ||
        e.target.closest('#modal-date-picker .calendar-box') ||
        e.target.closest('#split-calendar-container') ||
        e.target.closest('#extend-calendar-container')
      );
    }, { passive: true });

    sheet.addEventListener('touchmove', (e) => {
      if (isSwipeBlockedOnInput || e.touches.length !== 1) return;
      touchDeltaX = e.touches[0].clientX - touchStartX;
      touchDeltaY = e.touches[0].clientY - touchStartY;
    }, { passive: true });

    sheet.addEventListener('touchend', (e) => {
      if (isSwipeBlockedOnInput) return;
      const elapsed = Date.now() - startTime;
      const absX = Math.abs(touchDeltaX);
      const absY = Math.abs(touchDeltaY);

      // Cari modal ID overlay-nya
      const overlay = sheet.closest('.modal-overlay');
      if (!overlay || !overlay.classList.contains('open')) return;

      const isHorizontalSwipe = absX > 50 && absX > absY * 1.2 && elapsed < 600;
      const isVerticalPullDown = touchDeltaY > 90 && touchStartY < (sheet.getBoundingClientRect().top + 80);

      // KASUS KHUSUS MODAL KALENDER:
      if (overlay.id === 'modal-date-picker') {
        const sheetRect = sheet.getBoundingClientRect();
        // Deteksi apakah swipe dimulai dari tepi layar (jarak < 45px dari sisi kiri/kanan sheet)
        const isEdgeSwipe = (touchStartX - sheetRect.left < 45) || (sheetRect.right - touchStartX < 45);

        // Jika swipe di area tanggal kalender (bukan tepi layar): GANTI BULAN
        if (isHorizontalSwipe && isSwipeStartedOnDateGrid && !isEdgeSwipe) {
          if (touchDeltaX < 0) {
            // Geser ke Kiri (Swipe Left) -> Bulan Berikutnya
            document.getElementById('btn-cal-next')?.click();
          } else {
            // Geser ke Kanan (Swipe Right) -> Bulan Sebelumnya
            document.getElementById('btn-cal-prev')?.click();
          }
          return;
        }

        // Jika swipe dari tepi layar atau pull down: KEMBALI / TUTUP MODAL
        if ((isHorizontalSwipe && isEdgeSwipe) || isVerticalPullDown) {
          closeModal(overlay.id);
        }
        return;
      }

      // KASUS KHUSUS MODAL KALENDER BULK & EXTEND ST: lindungi swipe ganti bulan agar tidak menutup modal
      if ((overlay.id === 'modal-camera' || overlay.id === 'modal-extend-st') && isSwipeStartedOnDateGrid) {
        if (isVerticalPullDown) {
          closeModal(overlay.id);
        }
        return;
      }

      // MODAL LAINNYA: Default Swipe Dismissal
      if (isHorizontalSwipe || isVerticalPullDown) {
        closeModal(overlay.id);
      }
    }, { passive: true });
  });

  // Tap di area gelap overlay (luar sheet) untuk menutup modal
  document.querySelectorAll('.modal-overlay').forEach(overlay => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        closeModal(overlay.id);
      }
    });
  });

  initBulkSwipeCancelGestures();
}

// Swipe ke kiri atau ke kanan saat mode bulk choice terbuka akan membatalkan (keluar mode bulk)
function bindHorizontalSwipeCancel(containerEl, isBulkOpen, onCancel) {
  if (!containerEl || containerEl.dataset.bulkSwipeBound === '1') return;
  containerEl.dataset.bulkSwipeBound = '1';

  let tracking = false;
  let startX = 0;
  let startY = 0;
  let deltaX = 0;
  let deltaY = 0;
  let startTime = 0;

  containerEl.addEventListener('touchstart', (e) => {
    tracking = false;
    if (openModalStack.length > 0) return;
    if (!isBulkOpen() || !e.touches || e.touches.length !== 1) return;
    if (e.target.closest('input:not([type="checkbox"]), textarea, select')) return;
    tracking = true;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    deltaX = 0;
    deltaY = 0;
    startTime = Date.now();
  }, { passive: true });

  containerEl.addEventListener('touchmove', (e) => {
    if (!tracking || !e.touches || e.touches.length !== 1) return;
    deltaX = e.touches[0].clientX - startX;
    deltaY = e.touches[0].clientY - startY;
  }, { passive: true });

  containerEl.addEventListener('touchcancel', () => {
    tracking = false;
  }, { passive: true });

  containerEl.addEventListener('touchend', () => {
    if (!tracking) return;
    tracking = false;
    if (!isBulkOpen()) return;
    const elapsed = Date.now() - startTime;
    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);
    if (absX > 60 && absX > absY * 1.3 && elapsed < 600) {
      onCancel();
    }
  }, { passive: true });
}

function initBulkSwipeCancelGestures() {
  const mainContent = document.querySelector('.main-content');
  bindHorizontalSwipeCancel(
    mainContent,
    () => {
      const activePage = typeof window.getCurrentInlinePage === 'function' ? window.getCurrentInlinePage() : 'home';
      return activePage === 'home' && isBulkSelectMode;
    },
    () => window.toggleBulkSelectMode(false)
  );

  const reviewSection = document.getElementById('review-inline-section');
  bindHorizontalSwipeCancel(
    reviewSection,
    () => {
      const activePage = typeof window.getCurrentInlinePage === 'function' ? window.getCurrentInlinePage() : 'home';
      return activePage === 'review' && Boolean(window.isReviewBulkModeActive?.());
    },
    () => window.cancelReviewBulkMode?.()
  );
}

// ==================== MODERN APP DIALOG (ALERT & CONFIRM) ====================
let activeAppDialogCleanup = null;

function getAppDialogToneIcon(tone) {
  switch (tone) {
    case 'success':
      return '<svg viewBox="0 0 24 24"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>';
    case 'warning':
      return '<svg viewBox="0 0 24 24"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
    case 'danger':
      return '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>';
    default:
      return '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>';
  }
}

function showAppDialog({
  title = 'Informasi',
  message = '',
  meta = '',
  tone = 'info',
  confirmText = 'Oke',
  cancelText = 'Batal',
  showCancel = false,
  danger = false
} = {}) {
  const backdrop = document.getElementById('modal-app-dialog');
  if (!backdrop) {
    if (showCancel) return Promise.resolve(window.confirm(message || title));
    window.alert(message || title);
    return Promise.resolve(true);
  }

  if (typeof activeAppDialogCleanup === 'function') {
    activeAppDialogCleanup(false);
  }

  const iconEl = document.getElementById('app-dialog-icon');
  const titleEl = document.getElementById('app-dialog-title');
  const msgEl = document.getElementById('app-dialog-message');
  const metaEl = document.getElementById('app-dialog-meta');
  const actionsEl = document.getElementById('app-dialog-actions');
  const cancelBtn = document.getElementById('app-dialog-cancel');
  const confirmBtn = document.getElementById('app-dialog-confirm');

  if (iconEl) {
    iconEl.dataset.tone = tone;
    iconEl.innerHTML = getAppDialogToneIcon(tone);
  }
  if (titleEl) titleEl.textContent = title;
  if (msgEl) msgEl.textContent = message;
  if (metaEl) {
    if (meta) {
      metaEl.textContent = meta;
      metaEl.style.display = 'block';
    } else {
      metaEl.textContent = '';
      metaEl.style.display = 'none';
    }
  }
  if (actionsEl) actionsEl.classList.toggle('is-single', !showCancel);
  if (cancelBtn) {
    cancelBtn.style.display = showCancel ? '' : 'none';
    cancelBtn.textContent = cancelText;
  }
  if (confirmBtn) {
    confirmBtn.textContent = confirmText;
    confirmBtn.className = `app-dialog-btn ${danger ? 'app-dialog-btn--danger' : 'app-dialog-btn--primary'}`;
  }

  backdrop.style.display = 'flex';
  setTimeout(() => confirmBtn?.focus(), 20);

  return new Promise((resolve) => {
    const finish = (result) => {
      backdrop.style.display = 'none';
      cancelBtn?.removeEventListener('click', onCancel);
      confirmBtn?.removeEventListener('click', onConfirm);
      backdrop.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKeydown);
      if (activeAppDialogCleanup === finish) activeAppDialogCleanup = null;
      resolve(result);
    };
    const onCancel = () => finish(false);
    const onConfirm = () => finish(true);
    const onBackdrop = (e) => {
      if (e.target === backdrop) finish(showCancel ? false : true);
    };
    const onKeydown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(showCancel ? false : true);
      }
    };

    activeAppDialogCleanup = finish;
    cancelBtn?.addEventListener('click', onCancel);
    confirmBtn?.addEventListener('click', onConfirm);
    backdrop.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKeydown);
  });
}

function showAppAlert(optionsOrMessage, title = 'Informasi', tone = 'info') {
  if (typeof optionsOrMessage === 'string') {
    return showAppDialog({ title, message: optionsOrMessage, tone, showCancel: false });
  }
  return showAppDialog({ ...(optionsOrMessage || {}), showCancel: false });
}

// Pintasan notifikasi modern untuk konteks sinkron (tanpa await).
function showAppNotice(message, title = 'Perhatian', tone = 'warning') {
  return showAppAlert({ title, message, tone });
}

function showAppConfirm(optionsOrMessage, title = 'Konfirmasi') {
  if (typeof optionsOrMessage === 'string') {
    return showAppDialog({ title, message: optionsOrMessage, tone: 'info', showCancel: true });
  }
  return showAppDialog({ ...(optionsOrMessage || {}), showCancel: true });
}

window.showAppAlert = showAppAlert;
window.showAppConfirm = showAppConfirm;
window.showAppNotice = showAppNotice;

// ==================== ANTI NOTA GANDA ====================
// Satu sheet dipakai dua jalur: peringatan awal setelah AI membaca nota, dan
// penolakan server (409 DUPLICATE_RECEIPT) saat menyimpan.
function showDuplicateReceiptSheet(detail) {
  const backdrop = document.getElementById('modal-dup-nota');
  const info = detail || {};
  const isFileMatch = info.match_type === 'file';
  const isOwn = info.is_own !== false;
  const ownerLabel = isOwn ? 'Akun kamu' : (info.owner_name || 'Akun lain');

  if (!backdrop) {
    // Fallback: tidak boleh memblokir penyimpanan hanya karena UI tidak ada.
    return Promise.resolve(window.confirm(
      `${isFileMatch ? 'Nota ini sudah pernah diinput' : 'Nota serupa sudah ada'} (${formatDmy(info.date)} · ${info.category || '-'} · ${fmtRp(info.amount || 0)}). Tetap simpan?`
    ));
  }

  const iconEl = document.getElementById('dup-nota-icon');
  const titleEl = document.getElementById('dup-nota-title');
  const msgEl = document.getElementById('dup-nota-message');
  const detailEl = document.getElementById('dup-nota-detail');
  const inputEl = document.getElementById('dup-nota-input');
  const cancelBtn = document.getElementById('dup-nota-cancel');
  const confirmBtn = document.getElementById('dup-nota-confirm');

  if (iconEl) {
    iconEl.dataset.tone = isFileMatch ? 'warning' : 'info';
    iconEl.innerHTML = getAppDialogToneIcon(isFileMatch ? 'warning' : 'info');
  }
  if (titleEl) {
    titleEl.textContent = isFileMatch
      ? (isOwn ? 'Nota ini sudah pernah diinput' : 'Nota ini sudah diinput akun lain')
      : 'Sudah ada nota yang mirip';
  }
  if (msgEl) {
    msgEl.textContent = isFileMatch
      ? 'File nota ini persis sama dengan nota yang sudah tersimpan. Simpan lagi hanya jika memang nota berbeda.'
      : 'Tanggal, kategori, dan nominalnya sama dengan nota yang sudah tersimpan. Periksa dulu sebelum menyimpan.';
  }
  if (detailEl) {
    const rows = [
      ['Tanggal', formatDmy(info.date)],
      ['Kategori', info.category || '-'],
      ['Nominal', fmtRp(info.amount || 0)],
    ];
    if (info.st_number) rows.push(['Surat Tugas', info.st_number]);
    if (info.created_at) rows.push(['Diinput', formatWibTimestamp(info.created_at)]);
    rows.push(['Oleh', ownerLabel]);
    detailEl.innerHTML = rows.map(([label, value]) => `
      <div class="dup-nota-row">
        <dt>${escapeHtml(label)}</dt>
        <dd${label === 'Nominal' ? ' class="dup-nota-amount"' : ''}>${escapeHtml(String(value))}</dd>
      </div>
    `).join('');
  }
  if (inputEl) {
    inputEl.value = '';
    inputEl.classList.remove('is-ready');
    inputEl.disabled = false;
  }
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Tetap Simpan';
  }

  backdrop.style.display = 'flex';
  setTimeout(() => inputEl?.focus(), 30);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      backdrop.style.display = 'none';
      inputEl?.removeEventListener('input', onInput);
      inputEl?.removeEventListener('keydown', onKey);
      cancelBtn?.removeEventListener('click', onCancel);
      confirmBtn?.removeEventListener('click', onConfirm);
      backdrop.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onEscape);
      resolve(result);
    };

    const syncState = () => {
      const ready = String(inputEl?.value || '').trim().toLowerCase() === 'lanjut';
      if (confirmBtn) confirmBtn.disabled = !ready;
      inputEl?.classList.toggle('is-ready', ready);
      return ready;
    };
    const onInput = () => syncState();
    const onKey = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (syncState()) finish(true);
      }
    };
    const onCancel = () => finish(false);
    const onConfirm = () => { if (syncState()) finish(true); };
    const onBackdrop = (e) => { if (e.target === backdrop) finish(false); };
    const onEscape = (e) => { if (e.key === 'Escape') finish(false); };

    inputEl?.addEventListener('input', onInput);
    inputEl?.addEventListener('keydown', onKey);
    cancelBtn?.addEventListener('click', onCancel);
    confirmBtn?.addEventListener('click', onConfirm);
    backdrop.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onEscape);
  });
}
window.showDuplicateReceiptSheet = showDuplicateReceiptSheet;

async function computeReceiptSha256(file) {
  try {
    if (!file || !window.crypto?.subtle) return '';
    const blob = typeof compressReceiptImage === 'function' ? await compressReceiptImage(file) : file;
    const buffer = await blob.arrayBuffer();
    const digest = await window.crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch (_) {
    return '';
  }
}

// ==================== UNASSIGNED STAGING LOGIC (KOTAK TAMPUNG & SMART SUGGESTION) ====================
let unassignedExpensesList = [];
let stagingSelectedIds = new Set();
let stagingTargetSt = null;
let stagingTargetDateSet = new Set();
let stagingOccupiedRanges = [];
let stagingLoadToken = 0;

function expandStagingDateRange(startIso, endIso) {
  const dates = new Set();
  if (!isValidIsoDate(startIso) || !isValidIsoDate(endIso) || startIso > endIso) return dates;
  const [sy, sm, sd] = startIso.split('-').map(Number);
  const [ey, em, ed] = endIso.split('-').map(Number);
  let curMs = Date.UTC(sy, sm - 1, sd);
  const endMs = Date.UTC(ey, em - 1, ed);
  for (let i = 0; i < 366 && curMs <= endMs; i++) {
    const dt = new Date(curMs);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    dates.add(`${y}-${m}-${d}`);
    curMs += 86400000;
  }
  return dates;
}

function getStagingOpenStList() {
  const raw = Array.isArray(cachedStPickerList) ? cachedStPickerList.slice() : [];
  if (currentSt && currentSt.id && !raw.some(s => Number(s.id) === Number(currentSt.id))) {
    raw.push(currentSt);
  }
  return raw
    .filter(st => st && st.id && !isStFinished(st))
    .sort((a, b) => {
      const endCmp = String(b.end_date || '').localeCompare(String(a.end_date || ''));
      if (endCmp !== 0) return endCmp;
      return Number(b.id || 0) - Number(a.id || 0);
    });
}

function formatStagingCompactDate(dStr) {
  const d = parseLocalIsoDate(dStr);
  if (!d) return formatDmy(dStr);
  return `${dayNamesShort[d.getDay()]}, ${formatDmy(dStr)}`;
}

function fmtStagingPeriod(st) {
  if (!st || (!st.start_date && !st.end_date)) return '-';
  if (st.start_date && st.end_date) {
    return `${formatShortDate(st.start_date)} – ${formatShortDate(st.end_date)}`;
  }
  return formatShortDate(st.start_date || st.end_date) || '-';
}

function countUnassignedMatchingSt(st) {
  if (!st || !st.start_date || !st.end_date) return 0;
  return unassignedExpensesList.filter(item => {
    const numericId = Number(item?.id);
    return Number.isInteger(numericId) && numericId > 0
      && item.date >= st.start_date && item.date <= st.end_date
      && !window.getDeclaredDateInfo?.(item.date);
  }).length;
}

function syncStagingPickerButton() {
  const btn = document.getElementById('staging-st-picker-btn');
  const numEl = document.getElementById('staging-st-picker-number');
  const metaEl = document.getElementById('staging-st-picker-meta');
  if (!btn) return;

  if (!stagingTargetSt) {
    btn.disabled = true;
    if (numEl) numEl.textContent = 'Tidak ada ST Open';
    if (metaEl) metaEl.textContent = 'Sinkronkan data ST dari portal BP';
    return;
  }

  btn.disabled = false;
  if (numEl) numEl.textContent = stagingTargetSt.st_number;
  if (metaEl) {
    const matches = countUnassignedMatchingSt(stagingTargetSt);
    metaEl.textContent = matches > 0
      ? `${fmtStagingPeriod(stagingTargetSt)} · ${matches} nota cocok`
      : `${fmtStagingPeriod(stagingTargetSt)} · ketuk untuk ganti ST`;
  }
}

function buildStagingAutoPlan() {
  const openSts = getStagingOpenStList();
  const groups = new Map();
  let afterEnd = 0;
  let beforeStart = 0;
  let locked = 0;
  const earliestStart = openSts.reduce((min, s) => (s.start_date && (!min || s.start_date < min) ? s.start_date : min), null);
  const latestEnd = openSts.reduce((max, s) => (s.end_date && (!max || s.end_date > max) ? s.end_date : max), null);

  unassignedExpensesList.forEach(item => {
    const numericId = Number(item?.id);
    if (item?._offlineQueueId || !Number.isInteger(numericId) || numericId <= 0) return;
    if (window.getDeclaredDateInfo?.(item.date)) { locked++; return; }

    const matched = openSts.find(s =>
      s.start_date && s.end_date && item.date >= s.start_date && item.date <= s.end_date
    );
    if (matched) {
      if (!groups.has(matched.id)) groups.set(matched.id, { st: matched, items: [] });
      groups.get(matched.id).items.push(item);
    } else if (latestEnd && item.date > latestEnd) {
      afterEnd++;
    } else if (earliestStart && item.date < earliestStart) {
      beforeStart++;
    }
  });

  return { groups, afterEnd, beforeStart, locked };
}

function syncAutoLinkButton() {
  const btn = document.getElementById('btn-staging-auto-link');
  if (!btn || btn.dataset.loading === '1') return;
  const plan = buildStagingAutoPlan();
  const total = Array.from(plan.groups.values()).reduce((sum, g) => sum + g.items.length, 0);
  btn.disabled = total === 0;
  btn.innerHTML = `<span aria-hidden="true">⚡</span> Otomatis${total > 0 ? ` (${total})` : ''}`;
}

function renderStagingPickerList() {
  const list = document.getElementById('staging-picker-list');
  const sub = document.getElementById('staging-picker-sub');
  if (!list) return;
  const openSts = getStagingOpenStList();

  if (sub) sub.textContent = openSts.length > 0
    ? `${openSts.length} ST Open tersedia`
    : 'Tidak ada ST Open';

  if (openSts.length === 0) {
    list.innerHTML = '<div class="staging-empty-sub">Belum ada Surat Tugas Open. Sinkronkan data ST dari portal BP terlebih dahulu.</div>';
    return;
  }

  list.innerHTML = openSts.map(st => {
    const matches = countUnassignedMatchingSt(st);
    const selected = stagingTargetSt && Number(stagingTargetSt.id) === Number(st.id);
    return `
      <button type="button" class="st-picker-item ${selected ? 'is-selected' : ''}" data-st-picker-id="${Number(st.id)}">
        <span class="st-picker-item-copy">
          <span class="st-picker-item-top">
            <span class="st-picker-item-number">${escapeHtml(st.st_number)}</span>
            <span class="st-picker-match ${matches === 0 ? 'is-zero' : ''}">${matches} nota cocok</span>
          </span>
          ${st.title ? `<span class="st-picker-item-title">${escapeHtml(st.title)}</span>` : ''}
          <span class="st-picker-item-period">${escapeHtml(fmtStagingPeriod(st))}</span>
        </span>
        <span class="st-picker-check" aria-hidden="true">${selected ? '✓' : ''}</span>
      </button>
    `;
  }).join('');

  list.querySelectorAll('[data-st-picker-id]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const stId = Number(btn.dataset.stPickerId);
      const stSelect = document.getElementById('staging-st-select');
      if (stSelect) stSelect.value = String(stId);
      closeModal('modal-staging-st-picker');
      await loadStagingTargetSt(stId);
    });
  });
}

function openStagingStPicker() {
  renderStagingPickerList();
  openModal('modal-staging-st-picker');
}

async function autoLinkStagingExpenses() {
  if (navigator.onLine === false) {
    await showAppAlert({
      title: 'Butuh Koneksi Internet',
      message: 'Penautan otomatis membutuhkan koneksi internet.',
      tone: 'warning'
    });
    return;
  }

  const plan = buildStagingAutoPlan();
  const groupList = Array.from(plan.groups.values());
  const total = groupList.reduce((sum, g) => sum + g.items.length, 0);
  const unmatched = plan.afterEnd + plan.beforeStart + plan.locked;

  if (total === 0) {
    let message = 'Tidak ada nota yang tanggalnya cocok dengan periode ST Open, jadi tidak ada yang ditautkan.';
    if (plan.afterEnd > 0) {
      message = `Semua nota bertanggal setelah periode ST Open (${plan.afterEnd} nota). Gunakan tombol Extend & Tautkan pada ST tujuan lebih dulu.`;
    } else if (plan.beforeStart > 0) {
      message = `Semua nota bertanggal sebelum periode ST Open (${plan.beforeStart} nota). Periksa tanggal nota — biasanya tahun pada tanggal salah.`;
    }
    await showAppAlert({
      title: 'Tidak Ada Nota yang Cocok',
      message,
      tone: 'info'
    });
    return;
  }

  const groupSummary = groupList
    .slice(0, 4)
    .map(g => `${g.st.st_number} · ${g.items.length} nota`)
    .join('  |  ');

  const confirmed = await showAppConfirm({
    title: 'Tautkan Otomatis?',
    message: `${total} nota akan ditautkan otomatis ke ST yang periodenya cocok (${groupList.length} ST).${unmatched > 0 ? ` ${unmatched} nota tanpa ST cocok tetap di Non-ST.` : ''}`,
    meta: groupSummary + (groupList.length > 4 ? `  |  +${groupList.length - 4} ST lain` : ''),
    tone: 'info',
    confirmText: 'Tautkan Otomatis',
    cancelText: 'Batal'
  });
  if (!confirmed) return;

  const autoBtn = document.getElementById('btn-staging-auto-link');
  if (autoBtn) {
    autoBtn.dataset.loading = '1';
    autoBtn.disabled = true;
    autoBtn.innerHTML = '<span aria-hidden="true">⚡</span> Menautkan...';
  }

  let linkedCount = 0;
  const failures = [];

  try {
    for (const group of groupList) {
      const res = await fetch('/api/expenses/assign-to-st', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          st_id: group.st.id,
          expense_ids: group.items.map(item => Number(item.id))
        })
      });
      const result = await res.json().catch(() => ({}));
      if (res.ok && result.success) {
        linkedCount += Number(result.count) || group.items.length;
      } else {
        failures.push(`${group.st.st_number}: ${result.error || 'gagal'}`);
      }
    }

    await checkUnassignedExpenses();
    if (stagingTargetSt) await loadStagingTargetSt(stagingTargetSt.id);
    if (window.isViewingNonSt) {
      await loadNonStDetail();
    } else if (currentSt) {
      await loadStDetail(currentSt.id);
    }

    if (linkedCount > 0) {
      showRealtimeToast(`${linkedCount} nota ditautkan otomatis`, 'success');
    }

    if (failures.length > 0 || unmatched > 0) {
      const notes = [];
      if (plan.afterEnd > 0) notes.push(`${plan.afterEnd} nota melewati akhir periode ST (pakai Extend & Tautkan).`);
      if (plan.beforeStart > 0) notes.push(`${plan.beforeStart} nota sebelum periode ST (cek tanggal/tahun nota).`);
      if (plan.locked > 0) notes.push(`${plan.locked} nota terkunci karena sudah dideklarasikan.`);
      if (failures.length > 0) notes.push(...failures);
      await showAppAlert({
        title: linkedCount > 0 ? 'Sebagian Nota Ditautkan' : 'Gagal Menautkan',
        message: `${linkedCount > 0 ? `${linkedCount} nota berhasil ditautkan. ` : ''}${notes.join(' ')}`,
        tone: linkedCount > 0 ? 'warning' : 'danger'
      });
    }
  } catch (err) {
    console.error('Error auto link staging:', err);
    await showAppAlert({
      title: 'Koneksi Bermasalah',
      message: 'Terjadi kesalahan koneksi saat menautkan otomatis.',
      tone: 'danger'
    });
  } finally {
    if (autoBtn) {
      delete autoBtn.dataset.loading;
      syncAutoLinkButton();
    }
  }
}

let dateFixItem = null;

function getOpenStsForDate(dateStr) {
  if (!dateStr) return [];
  return getStagingOpenStList().filter(s =>
    s.start_date && s.end_date && dateStr >= s.start_date && dateStr <= s.end_date
  );
}

function buildDateFixSuggestions(item) {
  if (!item?.date) return [];
  const [year, month, day] = String(item.date).split('-');
  if (!year || !month || !day) return [];
  const years = new Set();
  getStagingOpenStList().forEach(st => {
    if (st.start_date) years.add(st.start_date.slice(0, 4));
    if (st.end_date) years.add(st.end_date.slice(0, 4));
  });
  const suggestions = [];
  years.forEach(yy => {
    if (yy === year) return;
    const candidate = `${yy}-${month}-${day}`;
    const parsed = new Date(`${candidate}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== candidate) return;
    const st = getOpenStsForDate(candidate)[0];
    if (st) suggestions.push({ date: candidate, st });
  });
  return suggestions;
}

function renderDateFixBody(item) {
  const body = document.getElementById('date-fix-body');
  const sub = document.getElementById('date-fix-sub');
  if (!body) return;

  const suggestions = buildDateFixSuggestions(item);
  const initial = suggestions[0]?.date || item.date;
  const titleText = item.keterangan || displayCategory(item.category) || item.category || 'Pengeluaran';
  if (sub) sub.textContent = 'Nota Non-ST · tanggal sering salah terbaca dari foto';

  body.innerHTML = `
    <div class="date-fix-summary">
      <div class="date-fix-summary-main">
        <span class="date-fix-cat">${escapeHtml(titleText)}</span>
        <span class="date-fix-current">Tercatat: ${escapeHtml(formatFullDate(item.date))}</span>
      </div>
      <span class="date-fix-amount">${fmtRp(item.amount)}</span>
    </div>
    ${suggestions.map(s => `
      <button type="button" class="date-fix-suggest ${s.date === initial ? 'is-active' : ''}" data-suggest-date="${s.date}">
        <span>Sepertinya tahunnya salah — maksudnya <strong>${escapeHtml(formatFullDate(s.date))}</strong></span>
        <span class="date-fix-suggest-meta">Cocok dengan ${escapeHtml(s.st.st_number)} · ${escapeHtml(fmtStagingPeriod(s.st))}</span>
      </button>
    `).join('')}
    <label class="date-fix-label" for="date-fix-input">Tanggal yang benar</label>
    <input type="date" id="date-fix-input" class="date-fix-input" value="${escapeHtml(initial)}">
  `;

  const actions = document.getElementById('date-fix-actions');
  if (actions) {
    actions.innerHTML = `
      <button type="button" class="date-fix-btn date-fix-btn--ghost" id="date-fix-edit-full">Edit Lengkap</button>
      <button type="button" class="date-fix-btn date-fix-btn--primary" id="date-fix-save">Simpan Tanggal</button>
    `;
  }

  const input = body.querySelector('#date-fix-input');
  const hint = document.getElementById('date-fix-hint');

  const updateHint = () => {
    const value = input?.value;
    if (!hint) return;
    if (!value) {
      hint.className = 'date-fix-hint is-out';
      hint.textContent = 'Pilih tanggal yang benar.';
      return;
    }
    const st = getOpenStsForDate(value)[0];
    if (st) {
      hint.className = 'date-fix-hint is-ok';
      hint.textContent = `Cocok dengan ${st.st_number} (${fmtStagingPeriod(st)}) — nota bisa langsung ditautkan.`;
    } else {
      hint.className = 'date-fix-hint is-out';
      hint.textContent = 'Tanggal ini di luar periode ST Open — nota tetap tersimpan sebagai Non-ST.';
    }
  };

  input?.addEventListener('input', () => {
    body.querySelectorAll('.date-fix-suggest').forEach(el => {
      el.classList.toggle('is-active', el.dataset.suggestDate === input.value);
    });
    updateHint();
  });

  body.querySelectorAll('[data-suggest-date]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!input) return;
      input.value = btn.dataset.suggestDate;
      input.dispatchEvent(new Event('input'));
    });
  });

  actions?.querySelector('#date-fix-edit-full')?.addEventListener('click', () => {
    closeModal('modal-date-fix');
    openEditExpenseModal(item.id);
  });

  actions?.querySelector('#date-fix-save')?.addEventListener('click', () => {
    saveExpenseDateFix(item, input?.value);
  });

  updateHint();
}

// Sheet perbaiki tanggal nota. Sejak Des 2026 tidak dipakai lagi dari staging:
// tanggal diperbaiki lewat Edit di daftar Pengeluaran. Dibiarkan untuk rujukan.
function openDateFixSheet(item) {
  if (!item) return;
  if (!item.id || item._offlineQueueId) {
    void showAppAlert({
      title: 'Belum Bisa Diubah',
      message: 'Nota ini masih di antrean offline. Tunggu unggahan selesai lalu coba lagi.',
      tone: 'warning'
    });
    return;
  }
  dateFixItem = item;
  renderDateFixBody(item);
  openModal('modal-date-fix');
}

async function saveExpenseDateFix(item, newDate) {
  if (!item?.id) return;
  if (!newDate) {
    await showAppAlert({
      title: 'Tanggal Belum Dipilih',
      message: 'Pilih tanggal yang benar terlebih dahulu.',
      tone: 'warning'
    });
    return;
  }

  const saveBtn = document.getElementById('date-fix-save');
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = 'Menyimpan...';
  }

  try {
    const res = await fetch(`/api/expenses/${item.id}/date`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: newDate })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      await showAppAlert({
        title: 'Gagal Menyimpan',
        message: data.error || 'Tanggal nota tidak dapat diperbarui.',
        tone: 'danger'
      });
      return;
    }

    closeModal('modal-date-fix');
    await checkUnassignedExpenses();
    if (stagingTargetSt) await loadStagingTargetSt(stagingTargetSt.id);
    if (window.isViewingNonSt) {
      await loadNonStDetail();
    } else if (currentSt) {
      await loadStDetail(currentSt.id);
    }
    showRealtimeToast(`Tanggal nota diubah ke ${formatShortDate(newDate)}`, 'success');
  } catch (err) {
    console.error('Error saving expense date fix:', err);
    await showAppAlert({
      title: 'Koneksi Bermasalah',
      message: 'Terjadi kesalahan koneksi saat menyimpan tanggal.',
      tone: 'danger'
    });
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Simpan Tanggal';
    }
  }
}

function getStagingItemState(item) {
  const numericId = Number(item?.id);
  if (item?._offlineQueueId || !Number.isInteger(numericId) || numericId <= 0) {
    return {
      eligible: false,
      reason: 'offline',
      label: 'Belum Terunggah',
      tone: 'muted'
    };
  }

  const declaredInfo = window.getDeclaredDateInfo?.(item.date);
  if (declaredInfo) {
    return {
      eligible: false,
      reason: 'declared',
      label: `Terkunci · ${declaredInfo.st_number || 'Deklarasi'}`,
      tone: 'locked',
      declaredInfo
    };
  }

  if (!stagingTargetSt) {
    return {
      eligible: false,
      reason: 'no-st',
      label: 'Pilih ST Tujuan',
      tone: 'muted'
    };
  }

  if (stagingTargetDateSet.has(item.date)) {
    return {
      eligible: true,
      reason: 'ready',
      label: 'Siap Ditautkan',
      tone: 'ready'
    };
  }

  const openSts = getStagingOpenStList();
  const matchedOtherSt = openSts.find(st =>
    Number(st.id) !== Number(stagingTargetSt.id) &&
    st.start_date && st.end_date &&
    item.date >= st.start_date && item.date <= st.end_date
  );
  if (matchedOtherSt) {
    return {
      eligible: false,
      reason: 'other-st',
      label: `Cocok di ${matchedOtherSt.st_number}`,
      tone: 'other',
      matchedOtherSt
    };
  }

  if (stagingTargetSt.end_date && item.date > stagingTargetSt.end_date) {
    return {
      eligible: false,
      reason: 'after-end',
      label: 'Perlu Extend ST',
      tone: 'warn'
    };
  }

  if (stagingTargetSt.start_date && item.date < stagingTargetSt.start_date) {
    return {
      eligible: false,
      reason: 'before-start',
      label: `Sebelum ${formatShortDate(stagingTargetSt.start_date)}`,
      tone: 'muted'
    };
  }

  return {
    eligible: false,
    reason: 'out-of-period',
    label: 'Di Luar Periode',
    tone: 'muted'
  };
}

function findStagingExtendConflict(st, targetEndDate) {
  if (!st || !st.start_date || !targetEndDate) return null;
  for (const r of stagingOccupiedRanges) {
    if (r.start_date <= targetEndDate && r.end_date >= st.start_date) {
      return { type: 'overlap', conflict: r };
    }
  }
  const extraDates = expandStagingDateRange(st.end_date || st.start_date, targetEndDate);
  for (const iso of extraDates) {
    if (st.end_date && iso <= st.end_date) continue;
    const declared = window.getDeclaredDateInfo?.(iso);
    if (declared) {
      return { type: 'declared', declared, date: iso };
    }
  }
  return null;
}

function selectEligibleStagingItems() {
  stagingSelectedIds.clear();
  unassignedExpensesList.forEach(item => {
    if (getStagingItemState(item).eligible) {
      stagingSelectedIds.add(item.id);
    }
  });
}

function syncStagingSelectAllState() {
  const selectAllCb = document.getElementById('staging-select-all');
  const selectAllLabel = document.getElementById('staging-select-all-label');
  const eligibleItems = unassignedExpensesList.filter(item => getStagingItemState(item).eligible);
  if (selectAllLabel) {
    selectAllLabel.textContent = eligibleItems.length > 0
      ? `Pilih semua yang cocok (${eligibleItems.length})`
      : 'Belum ada nota di dalam periode ST';
  }
  if (!selectAllCb) return;
  selectAllCb.disabled = eligibleItems.length === 0;
  selectAllCb.checked = eligibleItems.length > 0 && eligibleItems.every(i => stagingSelectedIds.has(i.id));
}

// ===== Audit read-only: nota di luar periode ST (umumnya hasil import portal BP) =====
let periodAuditData = null;

// Formatter lokal: formatDateDmy() di file ini berada di dalam scope fungsi lain.
const periodAuditDate = (iso) => formatDmy(iso);

function hidePeriodAuditBanner() {
  const banner = document.getElementById('period-audit-banner');
  if (banner) banner.style.display = 'none';
  periodAuditData = null;
}

async function loadPeriodAudit(stId) {
  const banner = document.getElementById('period-audit-banner');
  const textEl = document.getElementById('period-audit-text');
  if (!banner || !stId || window.isViewingNonSt) {
    hidePeriodAuditBanner();
    return;
  }
  try {
    const res = await fetch(`/api/st/${stId}/period-audit`);
    if (!res.ok) {
      hidePeriodAuditBanner();
      return;
    }
    const data = await res.json();
    // Abaikan hasil yang sudah basi (user pindah ST saat request berjalan)
    if (!currentSt || Number(currentSt.id) !== Number(stId)) return;
    if (!data.count) {
      hidePeriodAuditBanner();
      return;
    }
    periodAuditData = data;
    if (textEl) {
      textEl.textContent = `${data.count} nota (${fmtRp(data.total_amount)}) di luar periode ST`;
    }
    banner.style.display = 'block';
  } catch {
    hidePeriodAuditBanner();
  }
}

function renderPeriodAuditSheet() {
  const data = periodAuditData;
  if (!data) return;
  const subtitle = document.getElementById('period-audit-subtitle');
  const summary = document.getElementById('period-audit-summary');
  const list = document.getElementById('period-audit-list');
  const csvLink = document.getElementById('period-audit-csv');

  if (subtitle) {
    subtitle.textContent = `${data.st.st_number} · ${periodAuditDate(data.st.start_date)} – ${periodAuditDate(data.st.end_date)}`;
  }
  if (summary) {
    summary.innerHTML = `
      <div class="period-audit-stat"><div class="lbl">Sebelum mulai</div><div class="val">${data.before_start.count} nota · ${fmtRp(data.before_start.total_amount)}</div></div>
      <div class="period-audit-stat"><div class="lbl">Setelah akhir</div><div class="val">${data.after_end.count} nota · ${fmtRp(data.after_end.total_amount)}</div></div>`;
  }
  if (list) {
    list.innerHTML = data.items.map((item) => {
      const isBefore = item.date < data.st.start_date;
      return `<div class="period-audit-row">
        <span class="date">${periodAuditDate(item.date)}</span>
        <span class="cat">${escapeHtml(item.category || '-')}${item.keterangan ? ` · ${escapeHtml(String(item.keterangan).slice(0, 40))}` : ''}</span>
        <span class="amt">${fmtRp(item.amount)}</span>
        <span class="pos">${isBefore ? 'sebelum' : 'sesudah'}</span>
      </div>`;
    }).join('');
  }
  if (csvLink) {
    // <a href> biasa tidak bisa mengirim header X-ST-Session (wajib untuk /api),
    // jadi unduh lewat fetch + blob.
    const csvName = `Audit_Periode_${String(data.st.st_number || 'ST').replace(/[^a-zA-Z0-9._-]+/g, '_')}.csv`;
    csvLink.setAttribute('href', '#');
    csvLink.onclick = async (event) => {
      event.preventDefault();
      const session = window.getStSession?.();
      try {
        const res = await fetch(`/api/st/${data.st.id}/period-audit?format=csv`, {
          credentials: 'same-origin',
          headers: session?.id ? { 'X-ST-Session': session.id } : {},
        });
        if (!res.ok) throw new Error(`Gagal mengunduh CSV (${res.status}).`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = csvName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      } catch (err) {
        void showAppDialog({ title: 'Unduh gagal', message: err.message || 'Gagal mengunduh CSV.', tone: 'danger' });
      }
    };
  }
}

function openPeriodAuditSheet() {
  if (!periodAuditData) return;
  renderPeriodAuditSheet();
  openModal('modal-period-audit');
}

async function checkUnassignedExpenses() {
  const banner = document.getElementById('unassigned-staging-banner');
  const countBadge = document.getElementById('unassigned-badge-count');
  const bannerText = document.getElementById('unassigned-banner-text');
  if (!banner) return;

  try {
    const serverUnassigned = window.stOffline
      ? (await window.stOffline.fetchJsonWithCache('/api/expenses?unassigned=true', 'unassigned_expenses')).data
      : await (await fetch('/api/expenses?unassigned=true')).json();
    const pendingNonSt = await getPendingVirtualExpensesForNonSt();
    unassignedExpensesList = [...pendingNonSt, ...(Array.isArray(serverUnassigned) ? serverUnassigned : [])];

    if (!unassignedExpensesList || unassignedExpensesList.length === 0) {
      banner.style.display = 'none';
      renderStHierarchy();
      return;
    }

    banner.style.display = 'block';
    if (countBadge) countBadge.textContent = `${unassignedExpensesList.length} pengeluaran belum ditautkan`;

    // Pastikan seksi staging di hierarki bawah juga direfresh
    renderStHierarchy();

    // Smart Suggestion: cek berapa nota yang pas dengan tanggal ST aktif
    if (currentSt && currentDays.length > 0) {
      const stDates = new Set(currentDays.map(d => d.date));
      const matchedCount = unassignedExpensesList.filter(e => stDates.has(e.date)).length;
      if (bannerText) {
        if (matchedCount > 0) {
          bannerText.innerHTML = `Ditemukan <strong>${matchedCount} nota</strong> yang tanggalnya cocok dengan periode ST aktif (${escapeHtml(currentSt.st_number)}).`;
        } else {
          bannerText.textContent = `Ada ${unassignedExpensesList.length} nota mandiri dicatat sebelum ST. Buka untuk menautkan.`;
        }
      }
    }
  } catch (err) {
    console.error('Error check unassigned expenses:', err);
  }
}

async function loadStagingTargetSt(stId) {
  const token = ++stagingLoadToken;
  const openSts = getStagingOpenStList();
  const target = openSts.find(s => Number(s.id) === Number(stId)) || null;
  stagingTargetSt = target;
  stagingOccupiedRanges = [];

  const targetLabel = document.getElementById('staging-target-st-name');
  const periodChip = document.getElementById('staging-st-period-chip');

  if (!target) {
    stagingTargetDateSet = new Set();
    if (targetLabel) targetLabel.textContent = 'Tidak ada ST Open';
    if (periodChip) periodChip.textContent = 'Tidak ada ST Open';
    syncStagingPickerButton();
    selectEligibleStagingItems();
    renderStagingExtendCallout();
    renderStagingItems();
    updateStagingSum();
    return;
  }

  if (targetLabel) targetLabel.textContent = `${target.st_number} - ${target.title || ''}`;
  if (periodChip) periodChip.textContent = fmtStagingPeriod(target);
  syncStagingPickerButton();

  // Baseline langsung dari start_date..end_date agar UI responsif seketika
  stagingTargetDateSet = expandStagingDateRange(target.start_date, target.end_date);
  if (currentSt && Number(currentSt.id) === Number(target.id) && Array.isArray(currentDays) && currentDays.length > 0) {
    currentDays.forEach(d => { if (d?.date) stagingTargetDateSet.add(d.date); });
  }

  selectEligibleStagingItems();
  renderStagingExtendCallout();
  renderStagingItems();
  updateStagingSum();

  try {
    const [detailData, occRes] = await Promise.all([
      (currentSt && Number(currentSt.id) === Number(target.id) && Array.isArray(currentDays) && currentDays.length > 0)
        ? Promise.resolve({ st: currentSt, days: currentDays })
        : (window.stOffline
            ? window.stOffline.fetchJsonWithCache(`/api/st/${target.id}`, `st_detail_${target.id}`).then(r => r.data).catch(() => null)
            : fetch(`/api/st/${target.id}`).then(r => r.ok ? r.json() : null).catch(() => null)),
      navigator.onLine !== false
        ? fetch(`/api/st/occupied-dates?exclude_st_id=${target.id}`).then(r => r.ok ? r.json() : null).catch(() => null)
        : Promise.resolve(null)
    ]);

    if (token !== stagingLoadToken) return;

    if (detailData?.st) {
      stagingTargetSt = detailData.st;
      if (periodChip) periodChip.textContent = fmtStagingPeriod(stagingTargetSt);
      const nextSet = expandStagingDateRange(stagingTargetSt.start_date, stagingTargetSt.end_date);
      if (Array.isArray(detailData.days)) {
        detailData.days.forEach(d => { if (d?.date) nextSet.add(d.date); });
      }
      stagingTargetDateSet = nextSet;
    }

    if (Array.isArray(occRes?.occupied)) {
      stagingOccupiedRanges = occRes.occupied;
    }

    syncStagingPickerButton();
    selectEligibleStagingItems();
    renderStagingExtendCallout();
    renderStagingItems();
    updateStagingSum();
  } catch (err) {
    console.warn('Error loading staging target ST details:', err);
  }
}

function getStagingInPeriodItems() {
  const st = stagingTargetSt;
  if (!st || !st.start_date || !st.end_date) return [];
  const openSts = getStagingOpenStList();
  return unassignedExpensesList.filter(item => {
    const numericId = Number(item?.id);
    if (item?._offlineQueueId || !Number.isInteger(numericId) || numericId <= 0) return false;
    if (!item.date || item.date < st.start_date || item.date > st.end_date) return false;
    if (window.getDeclaredDateInfo?.(item.date)) return false;
    const matchedOther = openSts.find(s =>
      Number(s.id) !== Number(st.id) && s.start_date && s.end_date &&
      item.date >= s.start_date && item.date <= s.end_date
    );
    return !matchedOther;
  });
}

function formatStagingDateSpan(items) {
  const dates = Array.from(new Set((items || []).map(i => i.date).filter(Boolean))).sort();
  if (dates.length === 0) return '-';
  if (dates.length === 1) return formatShortDate(dates[0]);
  return `${formatShortDate(dates[0])} – ${formatShortDate(dates[dates.length - 1])}`;
}

function renderStagingExtendCallout() {
  const callout = document.getElementById('staging-extend-callout');
  if (!callout) return;

  if (!stagingTargetSt) {
    callout.style.display = 'flex';
    callout.className = 'staging-extend-callout is-conflict';
    callout.innerHTML = `
      <div class="staging-extend-copy">Belum ada Surat Tugas Open yang aktif. Sinkronkan data ST dari portal BP terlebih dahulu.</div>
    `;
    return;
  }

  const afterEndItems = unassignedExpensesList.filter(item => getStagingItemState(item).reason === 'after-end');
  if (afterEndItems.length === 0) {
    callout.style.display = 'none';
    callout.innerHTML = '';
    return;
  }

  const uniqueDates = Array.from(new Set(afterEndItems.map(i => i.date).filter(Boolean))).sort();
  const maxOutDate = uniqueDates[uniqueDates.length - 1];
  let bestExtendDate = null;
  for (let i = uniqueDates.length - 1; i >= 0; i--) {
    if (!findStagingExtendConflict(stagingTargetSt, uniqueDates[i])) {
      bestExtendDate = uniqueDates[i];
      break;
    }
  }

  const inPeriodItems = getStagingInPeriodItems();
  const inPeriodCount = inPeriodItems.length;
  const outCount = afterEndItems.length;
  const outRange = formatStagingDateSpan(afterEndItems);
  const periodLabel = `${formatShortDate(stagingTargetSt.start_date)} – ${formatShortDate(stagingTargetSt.end_date)}`;

  const bindActions = () => {
    callout.querySelector('[data-staging-extend-date]')?.addEventListener('click', () => {
      extendStFromStaging(bestExtendDate);
    });
    callout.querySelector('[data-staging-link-in-period]')?.addEventListener('click', async () => {
      selectEligibleStagingItems();
      renderStagingItems();
      updateStagingSum();
      await submitStagingAssign();
    });
  };

  const extendBtnHtml = bestExtendDate
    ? `<button type="button" class="staging-extend-btn" data-staging-extend-date="${escapeHtml(bestExtendDate)}">Extend &amp; Tautkan s/d ${escapeHtml(formatShortDate(bestExtendDate))}</button>`
    : '';

  callout.style.display = 'flex';

  // Konflik: periode tidak bisa diperpanjang — jangan tawarkan extend.
  if (!bestExtendDate) {
    const conflictInfo = findStagingExtendConflict(stagingTargetSt, maxOutDate);
    let conflictMsg = `Pengeluaran s/d ${formatShortDate(maxOutDate)} melewati akhir periode ST (${formatShortDate(stagingTargetSt.end_date)}).`;
    if (conflictInfo?.type === 'overlap') {
      conflictMsg = `Tidak dapat extend ke ${formatShortDate(maxOutDate)} karena bertabrakan dengan ST ${conflictInfo.conflict.st_number} (${formatShortDate(conflictInfo.conflict.start_date)}–${formatShortDate(conflictInfo.conflict.end_date)}).`;
    } else if (conflictInfo?.type === 'declared') {
      conflictMsg = `Tidak dapat extend ke ${formatShortDate(maxOutDate)} karena tanggal ${formatShortDate(conflictInfo.date)} sudah dideklarasikan di ${conflictInfo.declared.st_number}.`;
    }
    callout.className = 'staging-extend-callout is-conflict';
    callout.innerHTML = `
      <div class="staging-extend-copy">${escapeHtml(conflictMsg)} Ubah tanggal nota di daftar Pengeluaran, atau ubah periode ST di halaman Surat Tugas.</div>
    `;
    return;
  }

  callout.className = 'staging-extend-callout';

  // Tidak ada nota di dalam periode: satu jalan keluar saja — extend & tautkan sekaligus.
  if (inPeriodCount === 0) {
    callout.innerHTML = `
      <div class="staging-extend-copy">
        <strong>Tidak ada nota di dalam periode ST</strong> (${escapeHtml(periodLabel)}). ${outCount} nota (${escapeHtml(outRange)}) di luar periode dan tetap Non-ST bila tidak diperpanjang.
      </div>
      <div class="staging-extend-actions">
        ${extendBtnHtml}
      </div>
    `;
    bindActions();
    return;
  }

  // Ada nota di dalam periode + sebagian di luar: tautkan tanpa extend juga sah.
  callout.innerHTML = `
    <div class="staging-extend-copy">
      <strong>${outCount} pengeluaran</strong> (${escapeHtml(outRange)}) melewati akhir periode ST (${escapeHtml(periodLabel)}). ${inPeriodCount} nota di dalam periode siap ditautkan.
    </div>
    <div class="staging-extend-actions">
      ${extendBtnHtml}
      <button type="button" class="staging-extend-btn staging-extend-btn--ghost" data-staging-link-in-period="1">Tautkan yang masuk periode (${inPeriodCount})</button>
    </div>
  `;
  bindActions();
}

function getLinkableIdsAfterExtend(targetEndDate) {
  const st = stagingTargetSt;
  if (!st || !targetEndDate) return [];
  const openSts = getStagingOpenStList();
  const ids = [];
  unassignedExpensesList.forEach(item => {
    const numericId = Number(item?.id);
    if (item?._offlineQueueId || !Number.isInteger(numericId) || numericId <= 0) return;
    if (!item.date || (st.start_date && item.date < st.start_date) || item.date > targetEndDate) return;
    if (window.getDeclaredDateInfo?.(item.date)) return;
    const matchedOther = openSts.find(s =>
      Number(s.id) !== Number(st.id) && s.start_date && s.end_date &&
      item.date >= s.start_date && item.date <= s.end_date
    );
    if (matchedOther) return;
    ids.push(numericId);
  });
  return ids;
}

async function extendStFromStaging(targetEndDate) {
  if (!stagingTargetSt || !targetEndDate) return;
  if (navigator.onLine === false) {
    await showAppAlert({
      title: 'Butuh Koneksi Internet',
      message: 'Extend Tanggal ST membutuhkan koneksi internet agar jadwal tersinkron dengan aman.',
      tone: 'warning'
    });
    return;
  }

  const targetSt = stagingTargetSt;
  const linkableIds = getLinkableIdsAfterExtend(targetEndDate);
  const linkableTotal = unassignedExpensesList
    .filter(item => linkableIds.includes(Number(item.id)))
    .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);

  const confirmed = await showAppConfirm({
    title: linkableIds.length > 0 ? 'Extend & Tautkan?' : 'Extend Tanggal ST?',
    message: linkableIds.length > 0
      ? `${linkableIds.length} pengeluaran Non-ST akan ditautkan ke ${targetSt.st_number} sekaligus periode ST diperpanjang.`
      : `Perpanjang periode ${targetSt.st_number} tanpa menautkan pengeluaran.`,
    meta: `Akhir ST: ${formatFullDate(targetSt.end_date)} → ${formatFullDate(targetEndDate)}${linkableIds.length > 0 ? ` · Total ${fmtRp(linkableTotal)}` : ''}`,
    tone: 'info',
    confirmText: linkableIds.length > 0 ? 'Extend & Tautkan' : 'Extend Sekarang',
    cancelText: 'Batal'
  });
  if (!confirmed) return;

  const extendBtn = document.querySelector('#staging-extend-callout [data-staging-extend-date]');
  if (extendBtn) {
    extendBtn.disabled = true;
    extendBtn.textContent = linkableIds.length > 0 ? 'Menautkan...' : 'Memperpanjang...';
  }

  try {
    let data = null;
    let ok = false;

    if (linkableIds.length > 0) {
      // Satu permintaan atomik: extend periode + tautkan pengeluaran.
      const res = await fetch('/api/expenses/assign-to-st', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ st_id: targetSt.id, expense_ids: linkableIds, extend_to: targetEndDate })
      });
      data = await res.json().catch(() => ({}));
      ok = res.ok && data.success;
      if (!ok) {
        await showAppAlert({
          title: data.code === 'EXTEND_OVERLAP' ? 'Periode Bertabrakan' : 'Gagal Extend ST',
          message: data.error || 'Tidak dapat memperpanjang tanggal ST.',
          tone: 'danger'
        });
        return;
      }
    } else {
      // Tidak ada nota yang bisa ditautkan — cukup extend periode saja.
      const res = await fetch(`/api/st/${targetSt.id}/extend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ new_end_date: targetEndDate })
      });
      data = await res.json().catch(() => ({}));
      ok = res.ok;
      if (!ok) {
        await showAppAlert({
          title: 'Gagal Extend ST',
          message: data.error || 'Tidak dapat memperpanjang tanggal ST.',
          tone: 'danger'
        });
        return;
      }
      if (data.st) stagingTargetSt = data.st;
    }

    const linkedCount = Number(data?.count) || 0;
    await checkUnassignedExpenses();
    if (linkedCount > 0) {
      // Semua yang bisa ditautkan sudah masuk ST — tutup sheet, tidak ada sisa pekerjaan.
      closeModal('modal-staging');
    } else {
      await loadStagingTargetSt(targetSt.id);
    }
    if (currentSt && Number(currentSt.id) === Number(targetSt.id)) {
      await loadStDetail(currentSt.id);
    }
    if (window.isViewingNonSt) {
      await loadNonStDetail();
    }
    showRealtimeToast(
      linkedCount > 0
        ? `ST diperpanjang s/d ${formatShortDate(targetEndDate)} · ${linkedCount} nota ditautkan`
        : `Periode ${targetSt.st_number} diperpanjang s/d ${formatShortDate(targetEndDate)}`,
      'success'
    );
  } catch (err) {
    console.error('Error extend ST from staging:', err);
    await showAppAlert({
      title: 'Koneksi Bermasalah',
      message: 'Terjadi kesalahan koneksi saat memperpanjang tanggal ST.',
      tone: 'danger'
    });
  } finally {
    if (extendBtn) {
      extendBtn.disabled = false;
      extendBtn.textContent = `Extend ST s/d ${formatShortDate(targetEndDate)}`;
    }
  }
}

async function openStagingModal() {
  const modal = document.getElementById('modal-staging');
  const modalCount = document.getElementById('staging-modal-count');
  const container = document.getElementById('staging-item-list');
  const selectAllCb = document.getElementById('staging-select-all');
  const stSelect = document.getElementById('staging-st-select');

  if (!modal || !container) return;

  if (!Array.isArray(cachedStPickerList) || cachedStPickerList.length === 0) {
    try {
      const list = window.stOffline
        ? (await window.stOffline.fetchJsonWithCache('/api/st', 'st_list')).data
        : await (await fetch('/api/st')).json();
      if (Array.isArray(list)) cachedStPickerList = list;
    } catch {}
  }

  if (modalCount) modalCount.textContent = `${unassignedExpensesList.length} Nota`;

  const openSts = getStagingOpenStList();
  let initialSt = null;
  if (!window.isViewingNonSt && currentSt && !isStFinished(currentSt)) {
    initialSt = openSts.find(s => Number(s.id) === Number(currentSt.id)) || currentSt;
  } else if (openSts.length > 0) {
    // Jika dibuka dari mode Non-ST atau ST selesai, pilih Open ST yang paling banyak cocok tanggalnya
    let bestScore = -1;
    for (const st of openSts) {
      const score = unassignedExpensesList.filter(e =>
        st.start_date && st.end_date && e.date >= st.start_date && e.date <= st.end_date && !window.getDeclaredDateInfo?.(e.date)
      ).length;
      if (score > bestScore) {
        bestScore = score;
        initialSt = st;
      }
    }
    if (!initialSt) initialSt = openSts[0];
  }

  if (stSelect) {
    if (openSts.length === 0) {
      stSelect.innerHTML = '<option value="">Tidak ada Surat Tugas Open</option>';
      stSelect.disabled = true;
    } else {
      stSelect.disabled = false;
      stSelect.innerHTML = openSts.map(st => {
        const titlePart = st.title ? ` · ${st.title}` : '';
        return `<option value="${Number(st.id)}">${escapeHtml(st.st_number)}${escapeHtml(titlePart)}</option>`;
      }).join('');
      if (initialSt) stSelect.value = String(initialSt.id);
      stSelect.onchange = () => {
        loadStagingTargetSt(Number(stSelect.value));
      };
    }
  }

  if (selectAllCb) {
    selectAllCb.onchange = (e) => {
      if (e.target.checked) {
        unassignedExpensesList.forEach(item => {
          if (getStagingItemState(item).eligible) stagingSelectedIds.add(item.id);
        });
      } else {
        stagingSelectedIds.clear();
      }
      renderStagingItems();
      updateStagingSum();
    };
  }

  openModal('modal-staging');
  await loadStagingTargetSt(initialSt ? initialSt.id : null);
}

function renderStagingItems() {
  const container = document.getElementById('staging-item-list');
  if (!container) return;
  container.innerHTML = '';

  const modalCount = document.getElementById('staging-modal-count');
  if (modalCount) modalCount.textContent = `${unassignedExpensesList.length} Nota`;

  if (unassignedExpensesList.length === 0) {
    container.innerHTML = `
      <div class="staging-empty">
        <div class="staging-empty-title">Semua pengeluaran sudah tertaut</div>
        <div class="staging-empty-sub">Tidak ada pengeluaran mandiri yang menunggu ditautkan ke Surat Tugas.</div>
      </div>
    `;
    syncStagingSelectAllState();
    return;
  }

  const priorityOrder = { ready: 0, 'after-end': 1, 'other-st': 2, 'before-start': 3, 'out-of-period': 3, declared: 4, offline: 5, 'no-st': 6 };
  const sortedItems = unassignedExpensesList
    .map(item => ({ item, state: getStagingItemState(item) }))
    .sort((a, b) => {
      const pa = priorityOrder[a.state.reason] ?? 9;
      const pb = priorityOrder[b.state.reason] ?? 9;
      if (pa !== pb) return pa - pb;
      return String(b.item.date || '').localeCompare(String(a.item.date || ''));
    });

  sortedItems.forEach(({ item, state }) => {
    const isChecked = state.eligible && stagingSelectedIds.has(item.id);
    if (!state.eligible && stagingSelectedIds.has(item.id)) {
      stagingSelectedIds.delete(item.id);
    }

    const row = document.createElement('div');
    row.className = `staging-item${isChecked ? ' is-selected' : ''}${!state.eligible ? ' is-disabled' : ''}`;

    row.onclick = async (e) => {
      if (e.target.closest('input[type="checkbox"]')) return;
      if (state.eligible) {
        if (stagingSelectedIds.has(item.id)) stagingSelectedIds.delete(item.id);
        else stagingSelectedIds.add(item.id);
        renderStagingItems();
        updateStagingSum();
        return;
      }

      if (state.reason === 'other-st' && state.matchedOtherSt) {
        const switchOk = await showAppConfirm({
          title: 'Cocok dengan ST Lain',
          message: `Tanggal ${formatFullDate(item.date)} masuk periode ${state.matchedOtherSt.st_number}. Pindahkan target ST ke ST tersebut?`,
          tone: 'info',
          confirmText: 'Pilih ST Ini',
          cancelText: 'Batal'
        });
        if (switchOk) {
          const stSelect = document.getElementById('staging-st-select');
          if (stSelect) stSelect.value = String(state.matchedOtherSt.id);
          await loadStagingTargetSt(state.matchedOtherSt.id);
        }
        return;
      }

      if (state.reason === 'declared') {
        await showAppAlert({
          title: 'Tanggal Terkunci',
          message: `Pengeluaran tanggal ${formatFullDate(item.date)} sudah dideklarasikan di ${state.declaredInfo.st_number} sehingga tidak dapat ditautkan ke ST lain.`,
          tone: 'warning'
        });
      } else if (state.reason === 'after-end') {
        const conflict = findStagingExtendConflict(stagingTargetSt, item.date);
        if (!conflict) {
          await extendStFromStaging(item.date);
        } else {
          await showAppAlert({
            title: 'Tidak Dapat Auto-Extend',
            message: conflict.type === 'overlap'
              ? `Tanggal ${formatFullDate(item.date)} bertabrakan dengan ST ${conflict.conflict.st_number} (${formatShortDate(conflict.conflict.start_date)} – ${formatShortDate(conflict.conflict.end_date)}).`
              : `Tanggal ${formatFullDate(conflict.date)} sudah dideklarasikan di ${conflict.declared.st_number}.`,
            tone: 'warning'
          });
        }
      } else if (state.reason === 'before-start') {
        await showAppAlert({
          title: 'Sebelum Tanggal Mulai ST',
          message: `Tanggal nota ${formatFullDate(item.date)} lebih awal dari mulai ST ${stagingTargetSt.st_number} (${formatFullDate(stagingTargetSt.start_date)}). Perbaiki tanggalnya lewat Edit di daftar Pengeluaran bila tahunnya salah, atau pilih ST lain yang periodenya cocok.`,
          tone: 'warning'
        });
      } else if (state.reason === 'offline') {
        await showAppAlert({
          title: 'Menunggu Sinkronisasi',
          message: 'Pengeluaran ini masih tersimpan di antrean offline HP dan perlu diunggah ke server terlebih dahulu.',
          tone: 'info'
        });
      } else {
        await showAppAlert({
          title: 'Belum Ada ST Tujuan',
          message: 'Pilih Surat Tugas Open di bagian atas terlebih dahulu.',
          tone: 'info'
        });
      }
    };

    const titleText = item.keterangan || displayCategory(item.category) || item.category || 'Pengeluaran';
    row.innerHTML = `
      <input type="checkbox" class="staging-checkbox" ${isChecked ? 'checked' : ''} ${!state.eligible ? 'disabled' : ''} aria-label="Pilih ${escapeHtml(titleText)}" />
      <div class="staging-item-icon" aria-hidden="true">
        ${stExpenseIcon(item.category)}
      </div>
      <div class="staging-item-body">
        <div class="staging-item-top">
          <span class="staging-item-title">${escapeHtml(titleText)}</span>
          <span class="staging-item-amount">${fmtRp(item.amount)}</span>
        </div>
        <div class="staging-item-bottom">
          <span class="staging-item-date">${escapeHtml(formatStagingCompactDate(item.date))}</span>
          <span class="staging-status-chip staging-status-chip--${state.tone}" title="${escapeHtml(state.label)}">${escapeHtml(state.label)}</span>
        </div>
      </div>
    `;

    const cb = row.querySelector('input[type="checkbox"]');
    cb.onchange = () => {
      if (!state.eligible) {
        cb.checked = false;
        return;
      }
      if (cb.checked) stagingSelectedIds.add(item.id);
      else stagingSelectedIds.delete(item.id);
      renderStagingItems();
      updateStagingSum();
    };

    container.appendChild(row);
  });

  syncStagingSelectAllState();
  syncStagingPickerButton();
}

function updateStagingSum() {
  const sumEl = document.getElementById('staging-selected-sum');
  const submitBtn = document.getElementById('btn-submit-staging-assign');
  let total = 0;
  let count = 0;
  unassignedExpensesList.forEach(item => {
    if (stagingSelectedIds.has(item.id) && getStagingItemState(item).eligible) {
      total += (item.amount || 0);
      count++;
    }
  });
  if (sumEl) sumEl.textContent = `${count} dipilih · ${fmtRp(total)}`;
  if (submitBtn && submitBtn.dataset.loading !== '1') {
    submitBtn.disabled = !stagingTargetSt || count === 0;
    submitBtn.textContent = count > 0 ? `Tautkan (${count})` : 'Tautkan ke ST';
  }
  syncAutoLinkButton();
}

async function submitStagingAssign() {
  if (!stagingTargetSt) {
    await showAppAlert({
      title: 'Pilih ST Tujuan',
      message: 'Pilih Surat Tugas tujuan terlebih dahulu sebelum menautkan pengeluaran.',
      tone: 'warning'
    });
    return;
  }

  const eligibleIds = [];
  let selectedTotal = 0;
  unassignedExpensesList.forEach(item => {
    if (stagingSelectedIds.has(item.id) && getStagingItemState(item).eligible) {
      eligibleIds.push(Number(item.id));
      selectedTotal += (item.amount || 0);
    }
  });

  let leftOutCount = unassignedExpensesList.filter(item => getStagingItemState(item).reason === 'after-end').length;

  if (eligibleIds.length === 0) {
    await showAppAlert({
      title: 'Belum Ada Nota Terpilih',
      message: 'Pilih minimal 1 pengeluaran yang tanggalnya di dalam periode ST tujuan. Nota di luar periode akan tetap di Non-ST, atau gunakan Extend & Tautkan untuk ikut menautkannya.',
      tone: 'warning'
    });
    return;
  }

  const confirmed = await showAppConfirm({
    title: 'Tautkan ke Surat Tugas?',
    message: `${eligibleIds.length} pengeluaran mandiri akan dipindahkan ke ${stagingTargetSt.st_number}.`,
    meta: `Total: ${fmtRp(selectedTotal)} · Periode ST ${fmtStagingPeriod(stagingTargetSt)}`,
    tone: 'info',
    confirmText: 'Ya, Tautkan',
    cancelText: 'Batal'
  });
  if (!confirmed) return;

  const submitBtn = document.getElementById('btn-submit-staging-assign');
  if (submitBtn?.dataset.loading === '1') return;
  if (submitBtn) {
    submitBtn.dataset.loading = '1';
    submitBtn.disabled = true;
    submitBtn.textContent = 'Menautkan...';
  }
  try {
    const doAssign = async (ids, extendTo) => {
      const res = await fetch('/api/expenses/assign-to-st', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          st_id: stagingTargetSt.id,
          expense_ids: ids,
          ...(extendTo ? { extend_to: extendTo } : {})
        })
      });
      const result = await res.json().catch(() => ({}));
      return { ok: res.ok, result };
    };

    let assign = await doAssign(eligibleIds);

    // Nota di luar periode: tawarkan extend + tautkan sekali jalan (tanpa dead-end error).
    if (!assign.ok && assign.result?.code === 'OUT_OF_PERIOD' && assign.result.max_out_date) {
      const linkableIds = getLinkableIdsAfterExtend(assign.result.max_out_date);
      if (linkableIds.length > eligibleIds.length) {
        const confirmedExtend = await showAppConfirm({
          title: 'Extend & Tautkan?',
          message: `${linkableIds.length} nota dapat ditautkan jika periode ${stagingTargetSt.st_number} diperpanjang s/d ${formatFullDate(assign.result.max_out_date)}.`,
          meta: `Akhir ST saat ini: ${formatFullDate(assign.result.st?.end_date || stagingTargetSt.end_date)}`,
          tone: 'warning',
          confirmText: 'Extend & Tautkan',
          cancelText: 'Batal'
        });
        if (confirmedExtend) {
          assign = await doAssign(linkableIds, assign.result.max_out_date);
          if (assign.ok) leftOutCount = 0;
        }
      }
    }

    if (assign.ok && assign.result.success) {
      const linkedCount = assign.result.count || eligibleIds.length;
      const targetStNumber = stagingTargetSt.st_number;
      closeModal('modal-staging');
      await checkUnassignedExpenses();
      if (window.isViewingNonSt) {
        await loadNonStDetail();
      } else if (currentSt) {
        await loadStDetail(currentSt.id);
      }
      showRealtimeToast(`Berhasil menautkan ${linkedCount} pengeluaran ke ${targetStNumber}${leftOutCount > 0 ? ` · ${leftOutCount} nota tetap Non-ST` : ''}`, 'success');
    } else {
      await showAppAlert({
        title: 'Gagal Menautkan',
        message: assign.result?.error || 'Terjadi kesalahan saat menautkan pengeluaran ke ST.',
        tone: 'danger'
      });
    }
  } catch (err) {
    console.error('Error submit staging assign:', err);
    await showAppAlert({
      title: 'Koneksi Bermasalah',
      message: 'Terjadi kesalahan koneksi server. Periksa jaringan lalu coba lagi.',
      tone: 'danger'
    });
  } finally {
    if (submitBtn) {
      delete submitBtn.dataset.loading;
      updateStagingSum();
    }
  }
}

// Inisialisasi gesture swipe & restore menu terakhir saat DOM siap
// Halaman terakhir hanya dipulihkan bila aplikasi ditutup < 1 menit; setelah itu
// aplikasi kembali ke beranda (Rincian ST) sebagai default.
const PAGE_RESTORE_WINDOW_MS = 60 * 1000;

const stampPageLeftAt = () => {
  try {
    if (!window.getStUser?.()?.id) return;
    window.setStSetting('st_page_ts', String(Date.now()));
  } catch {}
};
window.addEventListener('pagehide', stampPageLeftAt);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') stampPageLeftAt();
});

const restoreLastActivePage = () => {
  try {
    const u = window.getStUser?.();
    if (!u?.id) return;
    const lastPage = window.getStSetting('st_active_page');
    const leftAt = Number(window.getStSetting('st_page_ts') || 0);
    const fresh = leftAt > 0 && (Date.now() - leftAt) <= PAGE_RESTORE_WINDOW_MS;
    if (!lastPage || !fresh) return;
    if (lastPage === 'review') {
      setTimeout(() => document.getElementById('nav-tab-review')?.click(), 350);
    } else if (lastPage === 'st') {
      setTimeout(() => document.getElementById('btn-st-list')?.click(), 350);
    } else if (lastPage === 'pengajuan') {
      setTimeout(() => openPengajuanForm(null), 350);
    } else if (lastPage === 'lembur') {
      setTimeout(() => openLemburPage(), 350);
    }
  } catch {}
};

// ==================== MENU LEMBUR & ABSEN BP NET (MONTH-FIRST & INLINE UX) ====================
const LEMBUR_MONTH_NAMES_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
let lemburMonth = (() => {
  const now = getWibNow();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
})();
let lemburSubTab = 'ready'; // 'ready' | 'all' | 'history'
let lemburCandidates = [];
let lemburRequests = [];
let lemburHolidays = [];
let lemburEditorRows = [];
let lemburLastSelectedWo = null;

function getLemburMonthBounds(ym) {
  const m = String(ym || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return { from: '', to: '', label: '-' };
  const year = Number(m[1]);
  const month = Number(m[2]);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    from: `${m[1]}-${m[2]}-01`,
    to: `${m[1]}-${m[2]}-${String(lastDay).padStart(2, '0')}`,
    label: `${LEMBUR_MONTH_NAMES_ID[month - 1] || ''} ${year}`,
  };
}

function shiftLemburMonth(delta) {
  const m = String(lemburMonth || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + delta, 1));
  lemburMonth = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  document.getElementById('lembur-edit-id').value = '';
  lemburEditorRows = [];
  loadLemburPageData();
}

function formatWoToLemburKeperluan(wo) {
  if (!wo) return '';
  const fullCustomer = normalizeCustomerFullName(wo.customer || '');
  const parts = [
    fullCustomer,
    String(wo.job_description || '').trim(),
    String(wo.unit_model || '').trim(),
  ].filter(Boolean);
  let text = parts.join(' - ');
  if (text.split(/\s+/).filter(Boolean).length < 2) {
    text = text ? `Pekerjaan ${text}` : `Pekerjaan WO ${wo.wo_number || ''}`.trim();
  }
  return ensureCustomerEntityInText(text, wo);
}

function getLemburRowWoNumber(rowIdx) {
  return lemburEditorRows[rowIdx]?.wo_number || '';
}

function applySelectedWoToLemburRow(rowIdx, wo) {
  if (!lemburEditorRows[rowIdx]) return;
  if (!wo) {
    lemburEditorRows[rowIdx].wo_number = '';
  } else {
    lemburLastSelectedWo = wo;
    lemburEditorRows[rowIdx].wo_number = wo.wo_number || '';
    lemburEditorRows[rowIdx].keperluan = formatWoToLemburKeperluan(wo);
  }
  renderLemburReadyCards();
}

function showLemburFormFeedback(msg, isError = false) {
  const el = document.getElementById('lembur-form-feedback');
  if (!el) return;
  if (!msg) {
    el.style.display = 'none';
    return;
  }
  el.style.display = 'block';
  el.style.background = isError ? '#fef2f2' : '#ecfdf5';
  el.style.border = `1px solid ${isError ? '#fecaca' : '#a7f3d0'}`;
  el.style.color = isError ? '#b91c1c' : '#047857';
  el.textContent = msg;
}

function showLemburAbsenStatus(msg, isError = false) {
  const el = document.getElementById('lembur-absen-status');
  if (!el) return;
  if (!msg) {
    el.style.display = 'none';
    return;
  }
  el.style.display = 'block';
  el.style.background = isError ? 'rgba(239, 68, 68, 0.18)' : 'rgba(255, 255, 255, 0.10)';
  el.style.border = `1px solid ${isError ? 'rgba(252, 165, 165, 0.45)' : 'rgba(255, 255, 255, 0.16)'}`;
  el.style.color = isError ? '#fecaca' : '#f1f5f9';
  el.textContent = msg;
}

function normalizeLemburTime24(raw) {
  const s = String(raw || '').trim();
  const colonMatch = s.match(/^(\d{1,2})\s*[:.]\s*(\d{1,2})$/);
  let h = null;
  let min = null;
  if (colonMatch) {
    h = Number(colonMatch[1]);
    min = Number(colonMatch[2]);
  } else {
    const digits = s.replace(/\D/g, '');
    if (digits.length === 4) {
      h = Number(digits.slice(0, 2));
      min = Number(digits.slice(2, 4));
    } else if (digits.length === 3) {
      h = Number(digits.slice(0, 1));
      min = Number(digits.slice(1, 3));
    } else if (digits.length === 1 || digits.length === 2) {
      h = Number(digits);
      min = 0;
    }
  }
  if (h === null || min === null || Number.isNaN(h) || Number.isNaN(min)) return '';
  if (h < 0 || h > 23 || min < 0 || min > 59) return '';
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function lemburTimeToMinutes(hhmm) {
  const m = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function computeLemburRowMinutes(startTime, endTime) {
  const s = lemburTimeToMinutes(startTime);
  const e = lemburTimeToMinutes(endTime);
  if (s === null || e === null) return 0;
  return e - s;
}

function validateLemburRowAttendance(row) {
  const mins = computeLemburRowMinutes(row.start_time, row.end_time);
  const startMin = lemburTimeToMinutes(row.start_time);
  const endMin = lemburTimeToMinutes(row.end_time);
  const minStartMin = row.min_start_time ? lemburTimeToMinutes(row.min_start_time) : null;
  const maxEndMin = row.max_end_time ? lemburTimeToMinutes(row.max_end_time) : null;
  // Jendela yang boleh dipakai: jam mulai paling awal s/d jam selesai paling akhir.
  const windowMin = (minStartMin !== null && maxEndMin !== null) ? (maxEndMin - minStartMin) : 0;

  if (startMin === null || endMin === null || mins < 60) {
    // Masuk pagi / pulang tidak tercatat: durasi belum cukup, tapi jendelanya masih memenuhi 1 jam.
    if (mins >= 0 && windowMin >= 60 && minStartMin !== null && startMin !== null && startMin > minStartMin) {
      return { valid: false, label: 'Atur jam mulai', reason: '' };
    }
    return { valid: false, label: mins > 0 ? `${Math.floor(mins / 60)}j ${mins % 60}m (< 1j)` : 'Jam tdk valid', reason: 'Durasi lembur minimal 1 jam.' };
  }
  if ((minStartMin !== null && startMin < minStartMin) || (maxEndMin !== null && endMin > maxEndMin)) {
    return {
      valid: false,
      label: 'Absen tdk sesuai',
      reason: `Jam lembur harus dalam rentang absen (${row.min_start_time || '-'}–${row.max_end_time || '-'}).`,
    };
  }
  return { valid: true, label: `${Math.floor(mins / 60)}j ${mins % 60}m`, reason: '' };
}

function isLemburDateHoliday(workDate) {
  const m = String(workDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const dow = d.getUTCDay();
  if (dow === 0 || dow === 6) return true;
  return lemburHolidays.some((h) => h.holiday_date === workDate);
}

// ==================== TITIK ABSEN & MODE ABSEN ====================
// Salinan logika backend/location-parse.js. Satu parser untuk semua bentuk
// tempelan: link Google Maps, plus code, DMS, desimal ber-koma Indonesia.
// Regresi: test/location-parse.test.js (menjalankan fungsi ini langsung dari app.js).
const ABSEN_POINT_KEY = 'st_absen_point';
let absenOfficePoint = null;
let absenOfficeRadius = { min: 5, max: 20 };
// Radius area kantor (meter) dari server; > radius = Outside (wajib keterangan).
let absenSiteRadiusM = 100;
// Titik HP terakhir (geolocation / tempelan manual) — dipakai untuk menentukan mode.
let absenCurrentPoint = null;

function locationToNumber(value) {
  if (value === null || value === undefined) return NaN;
  if (typeof value === 'number') return value;
  const text = String(value).trim().replace(/\u2212/g, '-').replace(/\u00a0/g, ' ');
  if (!text) return NaN;
  return Number(text.replace(',', '.'));
}

function makeLocationPoint(lat, lon) {
  let a = locationToNumber(lat);
  let b = locationToNumber(lon);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (Math.abs(a) > 90 && Math.abs(b) <= 90) {
    const swap = a;
    a = b;
    b = swap;
  }
  if (Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  return { lat: Math.round(a * 1e7) / 1e7, lon: Math.round(b * 1e7) / 1e7 };
}

function looksLikeMapsLink(text) {
  return /^geo:/i.test(text)
    || /maps\.app\.goo\.gl/i.test(text)
    || /goo\.gl\/maps/i.test(text)
    || (/google\./i.test(text) && /\/maps/i.test(text));
}

// Plus Code (Open Location Code) — diurai di server (butuh pustaka OLC dan,
// untuk kode pendek, titik acuan alamat). Klien cukup mengenali supaya angka
// di dalam kode tidak terbaca sebagai lat/lon oleh parser desimal.
function looksLikePlusCode(text) {
  const value = String(text === null || text === undefined ? '' : text);
  return /(^|[^A-Za-z0-9])([23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3})(?![A-Za-z0-9])/i.test(value);
}

function parseMapsLink(text) {
  if (!looksLikeMapsLink(text)) return null;
  const patterns = [
    /!3d(-?\d{1,3}(?:[.,]\d+)?)!4d(-?\d{1,3}(?:[.,]\d+)?)/i,
    /@(-?\d{1,3}(?:[.,]\d+)?),(-?\d{1,3}(?:[.,]\d+)?)/,
    /[?&](?:q|ll|query|sll|daddr|destination|center)=(-?\d{1,3}(?:[.,]\d+)?)(?:,|%2C|\s)(-?\d{1,3}(?:[.,]\d+)?)/i,
    /geo:(-?\d{1,3}(?:[.,]\d+)?)[,;](-?\d{1,3}(?:[.,]\d+)?)/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match) continue;
    const point = makeLocationPoint(match[1], match[2]);
    if (point) return point;
  }
  return null;
}

function pickLatLonEntries(entries) {
  const latEntry = entries.find((entry) => entry.hemi === 'N' || entry.hemi === 'S');
  const lonEntry = entries.find((entry) => entry.hemi === 'E' || entry.hemi === 'W');
  const lat = latEntry ? latEntry.value : entries[0].value;
  const lon = lonEntry ? lonEntry.value : entries[1].value;
  return makeLocationPoint(lat, lon);
}

function parseDmsPair(text) {
  if (!/[°º]/.test(text)) return null;
  const re = /(\d{1,3}(?:[.,]\d+)?)\s*[°º]\s*(?:(\d{1,2}(?:[.,]\d+)?)\s*(?:'|′|’)\s*)?(?:(\d{1,2}(?:[.,]\d+)?)\s*(?:"|″|”|''|′′)\s*)?([NSEW])?/gi;
  const entries = [];
  let match;
  while (entries.length < 2 && (match = re.exec(text)) !== null) {
    const deg = locationToNumber(match[1]);
    const min = locationToNumber(match[2] || 0);
    const sec = locationToNumber(match[3] || 0);
    if (!Number.isFinite(deg)) continue;
    let value = deg + (Number.isFinite(min) ? min : 0) / 60 + (Number.isFinite(sec) ? sec : 0) / 3600;
    const hemi = String(match[4] || '').toUpperCase();
    if (hemi === 'S' || hemi === 'W') value = -value;
    entries.push({ value, hemi });
  }
  if (entries.length < 2) return null;
  return pickLatLonEntries(entries);
}

function parseHemisphereDecimals(text) {
  const re = /(\d{1,3}(?:[.,]\d+)?)\s*([NSEW])(?![A-Za-z])/gi;
  const entries = [];
  let match;
  while (entries.length < 2 && (match = re.exec(text)) !== null) {
    const value = locationToNumber(match[1]);
    if (!Number.isFinite(value)) continue;
    const hemi = match[2].toUpperCase();
    entries.push({ value: hemi === 'S' || hemi === 'W' ? -value : value, hemi });
  }
  if (entries.length < 2) return null;
  return pickLatLonEntries(entries);
}

function parseDecimalPair(text) {
  const cleaned = String(text || '').replace(
    /(?:lat(?:itude)?|lon(?:gitude)?|lng|long|koordinat|coordinate|coordinates|location|loc|titik|point)\s*[:=]?/gi,
    ' ',
  );
  const tokenRe = /[-+]?\d{1,3}(?:[.,]\d+)?/g;
  const tokens = [];
  let match;
  while ((match = tokenRe.exec(cleaned)) !== null) tokens.push(match[0]);
  let best = null;
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    const point = makeLocationPoint(tokens[i], tokens[i + 1]);
    if (!point) continue;
    const score = (/[.,]/.test(tokens[i]) ? 1 : 0)
      + (/[.,]/.test(tokens[i + 1]) ? 1 : 0)
      + (Math.abs(point.lon) > 90 ? 1 : 0);
    if (!best || score > best.score) best = { point, score };
  }
  return best ? best.point : null;
}

function parseLocationInput(raw) {
  let text = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!text) return null;
  if (/%[0-9a-f]{2}/i.test(text)) {
    try {
      text = decodeURIComponent(text.replace(/\+/g, ' ')).trim();
    } catch {
      /* biarkan teks asli */
    }
  }
  // Tautan Maps tanpa koordinat (mis. maps.app.goo.gl/AbCd12) dibuka lewat server;
  // angka pada kode tautan tidak boleh terbaca sebagai koordinat.
  if (looksLikeMapsLink(text)) return parseMapsLink(text);
  if (looksLikePlusCode(text)) return null; // plus code: diurai server
  return parseDmsPair(text)
    || parseHemisphereDecimals(text)
    || parseDecimalPair(text);
}

function distanceMetersBetween(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function formatLocationPoint(point) {
  if (!point) return '';
  return `${point.lat}, ${point.lon}`;
}

function formatLocationDistance(meters) {
  if (!Number.isFinite(meters)) return '';
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(2)} km`;
}

function getAbsenCustomPoint() {
  try {
    const raw = localStorage.getItem(ABSEN_POINT_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    const userId = window.getStSession?.()?.userId;
    if (saved && saved.userId != null && userId != null && String(saved.userId) !== String(userId)) return null;
    return makeLocationPoint(saved?.lat, saved?.lon);
  } catch {
    return null;
  }
}

function saveAbsenCustomPoint(point) {
  try {
    const userId = window.getStSession?.()?.userId ?? null;
    localStorage.setItem(ABSEN_POINT_KEY, JSON.stringify({
      userId, lat: point.lat, lon: point.lon, savedAt: Date.now(),
    }));
  } catch {
    /* penyimpanan penuh: titik tetap dipakai pada sesi ini */
  }
}

function clearAbsenCustomPoint() {
  try { localStorage.removeItem(ABSEN_POINT_KEY); } catch { /* abaikan */ }
}

// ---------- Akses & status absen (tekan lama 1 detik) ----------
// Tidak ada blok absen permanen di layar: tekan lama tab "Semua Absen" 1 detik
// membuka modal absen, dan modal menutup sendiri setelah absen terkirim.
const ABSEN_POINT_HOLD_MS = 1000;
const ABSEN_MIN_REPORT = 5;

async function ensureAbsenSession() {
  let session = window.getStSession?.();
  if (session && typeof session.absenDev !== 'boolean') {
    // Sesi lama (belum pernah menyimpan flag) — ambil ulang dari server sekali.
    await window.refreshStSessionMeta?.();
    session = window.getStSession?.();
  }
  return session;
}

function setAbsenStatusLine(text) {
  const el = document.getElementById('absen-punch-status-line');
  if (el) el.textContent = text;
}

function setAbsenAction(action) {
  absenPunchState.action = action === 'close' ? 'close' : 'open';
  const title = document.getElementById('absen-punch-title');
  if (title) {
    title.textContent = absenPunchState.waiting
      ? 'Menunggu Persetujuan'
      : (absenPunchState.action === 'open' ? 'Absen Clock In' : 'Absen Clock Out');
  }
  syncAbsenSubmitLabel();
}

function syncAbsenSubmitLabel() {
  const submit = document.getElementById('absen-punch-submit');
  if (!submit) return;
  if (absenPunchState.waiting) {
    // Sama seperti aplikasi BPEasy: tombol jadi "Waiting Approval" dan tidak bisa ditekan.
    submit.textContent = 'Waiting Approval';
    submit.classList.remove('is-out', 'is-waiting');
    submit.classList.add('is-waiting');
    submit.disabled = true;
    return;
  }
  submit.classList.remove('is-waiting');
  const label = absenPunchState.action === 'open' ? 'Clock In' : 'Clock Out';
  submit.textContent = absenPunchState.mode === 'jobsite' ? `Kirim ${label} · Outside` : label;
  submit.classList.toggle('is-out', absenPunchState.action === 'close');
}

async function loadAbsenStatus() {
  setAbsenStatusLine('Memuat status absen…');
  try {
    const res = await fetch('/api/bp/absen/status');
    const data = await res.json();
    if (!res.ok) {
      setAbsenStatusLine(data.error || 'Gagal memuat status absen.');
      setAbsenAction('open');
      return;
    }
    const officeLat = Number(data.office_lat);
    const officeLon = Number(data.office_lon);
    if (Number.isFinite(officeLat) && Number.isFinite(officeLon)) {
      absenOfficePoint = { lat: officeLat, lon: officeLon };
    }
    const radiusMin = Number(data.radius_min);
    const radiusMax = Number(data.radius_max);
    if (Number.isFinite(radiusMin) && Number.isFinite(radiusMax) && radiusMax >= radiusMin) {
      absenOfficeRadius = { min: radiusMin, max: radiusMax };
    }
    const siteRadius = Number(data.site_radius_m);
    if (Number.isFinite(siteRadius) && siteRadius > 0) {
      absenSiteRadiusM = siteRadius;
    }
    const waiting = data.in_progress === true;
    absenPunchState.waiting = waiting;
    const open = data.status === 'OPENED' || data.status === 'PAUSED';
    const since = formatClockTime(data.time_start);
    setAbsenStatusLine(waiting
      ? `Absen outsite menunggu persetujuan atasan${since ? ` (Clock In ${since})` : ''}. Tunggu disetujui sebelum absen lagi.`
      : (open
        ? `Sedang Clock In${since ? ` sejak ${since}` : ''} — absen berikutnya Clock Out.`
        : `Belum Clock In hari ini${since ? ` · terakhir ${since}` : ''} — absen berikutnya Clock In.`));
    setAbsenAction(open ? 'close' : 'open');
    updateAbsenPunchSubmitState();
  } catch {
    setAbsenStatusLine('Gagal memuat status absen (jaringan).');
    absenPunchState.waiting = false;
    setAbsenAction('open');
  }
}

async function openAbsenModal() {
  const sheet = document.getElementById('modal-absen-punch');
  if (!sheet) return;
  const session = await ensureAbsenSession();
  if (!session?.absenDev) return; // fitur hanya untuk akun ber-hak (lihat ABSEN_ALLOWED_LOGINS di server)
  absenPunchState = { action: 'open', mode: 'office', busy: false, waiting: false };
  const saved = getAbsenCustomPoint();
  const pointInput = document.getElementById('absen-punch-point');
  if (pointInput) pointInput.value = saved ? formatLocationPoint(saved) : '';
  const reportInput = document.getElementById('absen-punch-report');
  if (reportInput) reportInput.value = '';
  setAbsenPunchStatus('');
  updateAbsenPunchPointStatus();
  // Mode awal = Outside (aman); refreshAbsenLocation() segera menurunkannya ke
  // On Site bila titik HP terbaca di dalam radius kantor.
  absenCurrentPoint = null;
  absenPunchState.mode = 'jobsite';
  applyAbsenPunchModeUi();
  setAbsenLocationBadge('reading', 'Membaca lokasi…', 'Izinkan akses lokasi bila diminta browser.');
  // Selalu mulai dari formulir, bukan dari kartu hasil absen sebelumnya.
  if (absenResultTimer) { clearTimeout(absenResultTimer); absenResultTimer = null; }
  const formEl = document.getElementById('absen-punch-form');
  const resultEl = document.getElementById('absen-punch-result');
  if (formEl) formEl.style.display = '';
  if (resultEl) { resultEl.style.display = 'none'; resultEl.classList.remove('is-timing'); }
  sheet.style.display = 'flex';
  void loadAbsenStatus().then(() => refreshAbsenLocation());
}

function bindAbsenPointLongPress() {
  const tab = document.querySelector('.lembur-subtab[data-lembur-tab="all"]');
  if (!tab || tab.dataset.absenHoldBound === '1') return;
  tab.dataset.absenHoldBound = '1';
  let timer = null;
  const clear = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    tab.classList.remove('is-holding');
  };
  const start = () => {
    clear();
    // Buang seleksi teks supaya tidak muncul menu copy saat jari menahan tab.
    try { window.getSelection?.()?.removeAllRanges(); } catch { /* abaikan */ }
    tab.classList.add('is-holding');
    timer = setTimeout(() => {
      timer = null;
      tab.classList.remove('is-holding');
      try { navigator.vibrate?.(35); } catch { /* abaikan */ }
      void openAbsenModal();
    }, ABSEN_POINT_HOLD_MS);
  };
  tab.addEventListener('pointerdown', start);
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((evt) => tab.addEventListener(evt, clear));
  // Tekan lama di Android memunculkan menu copy/paste teks tab — matikan di sini.
  tab.addEventListener('contextmenu', (event) => event.preventDefault());
  tab.addEventListener('selectstart', (event) => event.preventDefault());
}

// ---------- Sheet absen: Area Kantor / Jobsite ----------
let absenPunchState = { action: 'open', mode: 'office', busy: false, waiting: false };
let absenResultTimer = null;

function setAbsenPunchStatus(text, tone = 'neutral') {
  const el = document.getElementById('absen-punch-status');
  if (!el) return;
  el.textContent = text;
  el.dataset.tone = tone;
}

function applyAbsenPunchModeUi() {
  const jobsite = absenPunchState.mode === 'jobsite';
  const jobsiteBox = document.getElementById('absen-punch-jobsite');
  if (jobsiteBox) jobsiteBox.style.display = jobsite ? 'block' : 'none';
  // On Site = absen di area kantor, tidak perlu keterangan: sembunyikan kolomnya.
  const reportBox = document.getElementById('absen-punch-report-box');
  if (reportBox) reportBox.style.display = jobsite ? 'block' : 'none';
  syncAbsenSubmitLabel();
  updateAbsenPunchSubmitState();
}

function setAbsenLocationBadge(tone, label, meta) {
  const badge = document.getElementById('absen-loc-badge');
  const metaEl = document.getElementById('absen-loc-meta');
  if (badge) {
    badge.textContent = label;
    badge.dataset.tone = tone;
  }
  if (metaEl) metaEl.textContent = meta || '';
}

/**
 * Tentukan mode dari jarak titik ke kantor (bukan pilihan user):
 * <= absenSiteRadiusM -> On Site; lebih jauh -> Outside + wajib keterangan.
 */
function syncAbsenModeFromPoint(point) {
  if (!point || !absenOfficePoint) {
    absenPunchState.mode = 'jobsite';
    applyAbsenPunchModeUi();
    return null;
  }
  const dist = distanceMetersBetween(point.lat, point.lon, absenOfficePoint.lat, absenOfficePoint.lon);
  absenPunchState.mode = dist <= absenSiteRadiusM ? 'office' : 'jobsite';
  applyAbsenPunchModeUi();
  if (absenPunchState.mode === 'office') {
    setAbsenLocationBadge('success', 'On Site', `Dalam area kantor · ${formatLocationDistance(dist)} dari titik kantor.`);
  } else {
    setAbsenLocationBadge('warning', 'Outside', `${formatLocationDistance(dist)} dari kantor (batas ${Math.round(absenSiteRadiusM)} m) · keterangan wajib diisi.`);
  }
  return dist;
}

/** Baca lokasi HP saat ini; hasilnya menentukan mode absen otomatis. */
function refreshAbsenLocation() {
  const pointInput = document.getElementById('absen-punch-point');
  if (!navigator.geolocation || typeof navigator.geolocation.getCurrentPosition !== 'function') {
    absenCurrentPoint = null;
    absenPunchState.mode = 'jobsite';
    applyAbsenPunchModeUi();
    setAbsenLocationBadge('error', 'Lokasi tidak terbaca', 'Browser ini tidak mendukung lokasi. Tempel titik manual di kolom bawah.');
    return Promise.resolve(null);
  }
  setAbsenLocationBadge('reading', 'Membaca lokasi…', 'Menunggu izin/pembacaan GPS HP.');
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const point = makeLocationPoint(pos?.coords?.latitude, pos?.coords?.longitude);
        if (!point) {
          absenCurrentPoint = null;
          absenPunchState.mode = 'jobsite';
          applyAbsenPunchModeUi();
          setAbsenLocationBadge('error', 'Lokasi tidak terbaca', 'Tempel titik manual dari Google Maps di kolom bawah.');
          resolve(null);
          return;
        }
        absenCurrentPoint = point;
        if (pointInput) pointInput.value = formatLocationPoint(point);
        syncAbsenModeFromPoint(point);
        updateAbsenPunchPointStatus();
        resolve(point);
      },
      () => {
        absenCurrentPoint = null;
        absenPunchState.mode = 'jobsite';
        applyAbsenPunchModeUi();
        setAbsenLocationBadge('error', 'Lokasi tidak terbaca', 'Izinkan lokasi di browser, atau tempel titik manual dari Google Maps di kolom bawah.');
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 },
    );
  });
}

function readAbsenReportInput() {
  return String(document.getElementById('absen-punch-report')?.value || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function readAbsenPointInput() {
  return String(document.getElementById('absen-punch-point')?.value || '').trim();
}

function updateAbsenPunchPointStatus() {
  const el = document.getElementById('absen-punch-point-status');
  if (!el) return;
  const raw = readAbsenPointInput();
  if (!raw) {
    el.textContent = 'Tempel titik dari Google Maps, plus code, atau tulis manual.';
    el.dataset.tone = 'neutral';
    updateAbsenPunchSubmitState();
    return;
  }
  const point = parseLocationInput(raw);
  if (!point) {
    const isLink = /^https?:\/\//i.test(raw);
    const isPlus = looksLikePlusCode(raw);
    el.textContent = isLink ? 'Link akan dibuka saat dikirim.' : (isPlus ? 'Plus code akan dibaca saat dikirim.' : 'Belum terbaca. Contoh: -2.9410296, 104.7142101');
    el.dataset.tone = (isLink || isPlus) ? 'neutral' : 'error';
    updateAbsenPunchSubmitState();
    return;
  }
  const dist = absenOfficePoint
    ? distanceMetersBetween(point.lat, point.lon, absenOfficePoint.lat, absenOfficePoint.lon)
    : null;
  el.textContent = `Terbaca: ${formatLocationPoint(point)}${dist == null ? '' : ` · ${formatLocationDistance(dist)} dari kantor`}`;
  el.dataset.tone = 'success';
  absenCurrentPoint = point;
  // Titik berubah (tempel manual / GPS) -> mode ikut menyesuaikan otomatis.
  syncAbsenModeFromPoint(point);
  updateAbsenPunchSubmitState();
}

function updateAbsenPunchSubmitState() {
  const submit = document.getElementById('absen-punch-submit');
  if (!submit) return;
  if (absenPunchState.busy || absenPunchState.waiting) { submit.disabled = true; return; }
  if (absenPunchState.mode !== 'jobsite') { submit.disabled = false; return; }
  const reportOk = readAbsenReportInput().length >= ABSEN_MIN_REPORT;
  const raw = readAbsenPointInput();
  const pointOk = Boolean(raw) && (Boolean(parseLocationInput(raw)) || looksLikePlusCode(raw) || /^https?:\/\//i.test(raw));
  submit.disabled = !(pointOk && reportOk);
}

function closeAbsenPunchSheet() {
  const sheet = document.getElementById('modal-absen-punch');
  if (sheet) sheet.style.display = 'none';
  if (absenResultTimer) { clearTimeout(absenResultTimer); absenResultTimer = null; }
  absenPunchState.busy = false;
}

// Kartu hasil absen: tampil 3 detik, lalu halaman kembali sendiri.
function showAbsenResult({ label, time, modeLabel, lat, lon }) {
  const formEl = document.getElementById('absen-punch-form');
  const resultEl = document.getElementById('absen-punch-result');
  const titleEl = document.getElementById('absen-result-title');
  const timeEl = document.getElementById('absen-result-time');
  const metaEl = document.getElementById('absen-result-meta');
  const coordEl = document.getElementById('absen-result-coord');
  if (!resultEl) return;
  if (titleEl) titleEl.textContent = `${label} berhasil`;
  if (timeEl) timeEl.textContent = time || '--:--';
  if (metaEl) metaEl.textContent = modeLabel || '';
  if (coordEl) {
    coordEl.textContent = Number.isFinite(lat) && Number.isFinite(lon)
      ? `${lat.toFixed(5)}, ${lon.toFixed(5)}`
      : '';
  }
  if (formEl) formEl.style.display = 'none';
  resultEl.style.display = 'flex';
  // Ulangi animasi bilah waktu walau kartu hasil dibuka berkali-kali.
  resultEl.classList.remove('is-timing');
  void resultEl.offsetWidth;
  resultEl.classList.add('is-timing');
  if (absenResultTimer) clearTimeout(absenResultTimer);
  absenResultTimer = setTimeout(() => {
    absenResultTimer = null;
    closeAbsenPunchSheet();
    void loadLemburPageData();
  }, 3000);
}

async function pasteAbsenPunchPoint() {
  const input = document.getElementById('absen-punch-point');
  try {
    const text = await navigator.clipboard.readText();
    if (!text || !text.trim()) {
      setAbsenPunchStatus('Clipboard kosong. Tekan lama kolom titik lalu pilih Tempel.', 'error');
      return;
    }
    if (input) input.value = text.trim();
    updateAbsenPunchPointStatus();
  } catch {
    setAbsenPunchStatus('Clipboard tidak bisa dibaca. Tekan lama kolom titik lalu pilih Tempel.', 'error');
    if (input) input.focus();
  }
}

/** Titik jobsite dari teks: parser lokal dulu, lalu server untuk link/plus code. */
async function resolveAbsenPunchPoint(raw) {
  const local = parseLocationInput(raw);
  if (local) return local;
  const isLink = /^https?:\/\//i.test(raw);
  const isPlus = looksLikePlusCode(raw);
  if (!isLink && !isPlus) return null;
  setAbsenPunchStatus(isLink ? 'Membuka link Google Maps…' : 'Membaca plus code…');
  try {
    const res = await fetch('/api/bp/absen/resolve-location', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(isLink ? { url: raw } : { text: raw }),
    });
    const data = await res.json();
    if (!res.ok) {
      setAbsenPunchStatus(data.error || 'Titik tidak ditemukan.', 'error');
      return null;
    }
    return makeLocationPoint(data.lat, data.lon);
  } catch {
    setAbsenPunchStatus('Koneksi gagal saat membaca titik.', 'error');
    return null;
  }
}

async function submitAbsenPunch() {
  if (absenPunchState.busy || absenPunchState.waiting) return;
  const action = absenPunchState.action;
  const label = action === 'open' ? 'Clock In' : 'Clock Out';
  const payload = { action, position: absenPunchState.mode === 'jobsite' ? 'Out Site' : 'On Site' };

  if (absenPunchState.mode === 'jobsite') {
    const raw = readAbsenPointInput();
    const report = readAbsenReportInput();
    if (!raw) {
      setAbsenPunchStatus('Isi titik lokasi jobsite dulu.', 'error');
      return;
    }
    if (report.length < ABSEN_MIN_REPORT) {
      setAbsenPunchStatus(`Keterangan wajib diisi minimal ${ABSEN_MIN_REPORT} karakter.`, 'error');
      return;
    }
    const point = await resolveAbsenPunchPoint(raw);
    if (!point) {
      setAbsenPunchStatus('Titik lokasi jobsite belum valid.', 'error');
      return;
    }
    payload.lat = point.lat;
    payload.lon = point.lon;
    payload.report = report;
    saveAbsenCustomPoint(point);
    const dist = absenOfficePoint
      ? distanceMetersBetween(point.lat, point.lon, absenOfficePoint.lat, absenOfficePoint.lon)
      : null;
    setAbsenPunchStatus(`Mengirim ${label} di luar area kantor${dist == null ? '' : ` (${formatLocationDistance(dist)} dari kantor)`}…`);
  } else {
    // On Site = area kantor: keterangan tidak wajib (kolomnya pun disembunyikan).
    const report = readAbsenReportInput();
    if (report) payload.report = report;
    // Titik tetap dikirim walau On Site: server yang memutuskan jarak (jangan percaya label klien).
    if (absenCurrentPoint) {
      payload.lat = absenCurrentPoint.lat;
      payload.lon = absenCurrentPoint.lon;
    }
    setAbsenPunchStatus(`Mengirim ${label} (area kantor)…`);
  }

  absenPunchState.busy = true;
  updateAbsenPunchSubmitState();
  try {
    const res = await fetch('/api/bp/absen/punch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      absenPunchState.busy = false;
      if (data.code === 'OUTSITE_WAITING_APPROVAL' || data.in_progress === true) {
        absenPunchState.waiting = true;
        applyAbsenPunchModeUi();
      }
      // Server menghitung ulang jarak: kalau ternyata di luar radius, minta keterangan.
      if (data.code === 'JOB_SITE_REASON_REQUIRED' || data.code === 'JOB_SITE_POINT_REQUIRED') {
        absenPunchState.mode = 'jobsite';
        applyAbsenPunchModeUi();
        setAbsenLocationBadge('warning', 'Outside', 'Titik Anda di luar area kantor · keterangan wajib diisi.');
      }
      setAbsenPunchStatus(data.error || `${label} ditolak server.`, 'error');
      updateAbsenPunchSubmitState();
      return;
    }
    absenPunchState.busy = false;
    // Hasil tampil 3 detik di halaman, lalu halaman kembali sendiri.
    showAbsenResult({
      label,
      time: formatClockTime(data.time_start || data.time_finish),
      modeLabel: data.jobsite ? 'Outside · di luar area kantor' : 'On Site · area kantor',
      lat: Number(data.lat),
      lon: Number(data.lon),
    });
  } catch {
    absenPunchState.busy = false;
    setAbsenPunchStatus(`${label} gagal (jaringan).`, 'error');
    updateAbsenPunchSubmitState();
  }
}

function formatClockTime(iso) {
  const m = String(iso || '').match(/T(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : '';
}

window.setLemburSubTab = (tabName) => {
  lemburSubTab = ['ready', 'all', 'history'].includes(tabName) ? tabName : 'ready';
  document.querySelectorAll('.lembur-subtab').forEach((btn) => {
    const isActive = btn.dataset.lemburTab === lemburSubTab;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
  document.getElementById('lembur-pane-ready').style.display = lemburSubTab === 'ready' ? 'block' : 'none';
  document.getElementById('lembur-pane-all').style.display = lemburSubTab === 'all' ? 'block' : 'none';
  document.getElementById('lembur-pane-history').style.display = lemburSubTab === 'history' ? 'block' : 'none';
};

function getLemburBpFactorSummary(requests, month) {
  let total = 0;
  let count = 0;
  const seen = new Set();
  for (const request of requests) {
    if (request.source !== 'BP_ESS' || !['PENDING', 'APPROVED'].includes(request.status)) continue;
    const items = Array.isArray(request.items) ? request.items : [];
    // A request-wide total cannot be safely split across two months.
    if (!items.length || !items.every(item => String(item.work_date || '').startsWith(month + '-'))) continue;
    if (request.total_faktor == null || String(request.total_faktor).trim() === '') continue;
    const value = Number(request.total_faktor);
    if (!Number.isFinite(value) || value < 0) continue;
    const key = request.ess_lembur_id || request.no_registrasi || request.id;
    if (key != null && seen.has(String(key))) continue;
    if (key != null) seen.add(String(key));
    total += value;
    count++;
  }
  return { total: count ? Math.round(total * 100) / 100 : null, count };
}

function getLemburFactorLabel(request) {
  if (request.source === 'BP_ESS') return 'Faktor BP NET';
  return request.status === 'DRAFT' ? 'Estimasi faktor' : 'Faktor tersimpan';
}

function formatLemburFactor(value) {
  if (value == null || String(value).trim() === '' || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function updateLemburTabCounters() {
  const readyRows = lemburEditorRows.filter((r) => !r.already_requested);
  const doneRows = lemburEditorRows.filter((r) => r.already_requested);
  const readyToSubmitCount = readyRows.length;
  const totalInMonthCount = lemburEditorRows.length;
  const allCount = lemburCandidates.length;
  const histCount = getLemburRequestsForMonth(lemburRequests, lemburMonth).length;

  let totalMonthMins = 0;
  for (const r of lemburEditorRows) {
    const m = computeLemburRowMinutes(r.start_time, r.end_time);
    if (m > 0) totalMonthMins += m;
  }

  const kpiReady = document.getElementById('lembur-kpi-ready');
  const kpiDone = document.getElementById('lembur-kpi-done');
  const kpiHours = document.getElementById('lembur-kpi-hours');
  if (kpiReady) kpiReady.textContent = `${readyToSubmitCount} hari`;
  if (kpiDone) kpiDone.textContent = `${doneRows.length} hari`;
  if (kpiHours) kpiHours.textContent = `${(totalMonthMins / 60).toFixed(1)} jam`;
  const factors = getLemburBpFactorSummary(lemburRequests, lemburMonth);
  const factorEl = document.getElementById('lembur-kpi-factor');
  const factorNote = document.getElementById('lembur-factor-note');
  if (factorEl) factorEl.textContent = formatLemburFactor(factors.total);
  if (factorNote) factorNote.textContent = factors.count
    ? `${factors.count} SPL aktif tersinkron bulan ini`
    : 'Belum tersedia · tekan Tarik Absen';

  const bReady = document.querySelector('[data-lembur-tab="ready"]');
  const bAll = document.querySelector('[data-lembur-tab="all"]');
  const bHist = document.querySelector('[data-lembur-tab="history"]');
  if (bReady) bReady.textContent = `Lembur (${totalInMonthCount})`;
  if (bAll) bAll.textContent = `Semua Absen (${allCount})`;
  if (bHist) bHist.textContent = `Riwayat (${histCount})`;
}

function syncEditorRowsFromMonthCandidates(options = {}) {
  const editId = document.getElementById('lembur-edit-id')?.value || '';
  const resetDates = new Set(options.resetDates || []);
  const existingMap = new Map(lemburEditorRows.map((r) => [r.work_date, r]));
  const nextRows = [];
  const seenDates = new Set();

  const buildEditableRow = ({ workDate, dayName, startTime, endTime, minStart, maxEnd, clockIn, clockOut, existingReq, isEditSelected }) => {
    const prev = resetDates.has(workDate) ? null : existingMap.get(workDate);
    const isDraft = existingReq?.status === 'DRAFT';
    const isLocked = Boolean(existingReq) && !isDraft;

    if (isLocked) {
      return {
        work_date: workDate,
        day_name: dayName,
        start_time: existingReq?.start_time || startTime,
        end_time: existingReq?.end_time || endTime,
        wo_number: existingReq?.wo_number || '',
        keperluan: existingReq?.keperluan || '',
        source_clock_in: clockIn || '',
        source_clock_out: clockOut || '',
        already_requested: true,
        existing_request: existingReq,
        is_draft: false,
        draft_id: null,
        selected: false,
        is_manual: false,
      };
    }

    if (prev && !prev.already_requested) {
      return {
        ...prev,
        selected: options.selectAll ? true : prev.selected,
        min_start_time: minStart,
        max_end_time: maxEnd,
        source_clock_in: clockIn || prev.source_clock_in || '',
        source_clock_out: clockOut || prev.source_clock_out || '',
        is_draft: isDraft,
        draft_id: isDraft ? existingReq.lembur_id : null,
        existing_request: isDraft ? existingReq : null,
      };
    }

    const defaultSelected = options.selectAll || !editId || Boolean(isEditSelected);
    return {
      work_date: workDate,
      day_name: dayName,
      start_time: isDraft ? (existingReq.start_time || startTime) : startTime,
      end_time: isDraft ? (existingReq.end_time || endTime) : endTime,
      min_start_time: minStart,
      max_end_time: maxEnd,
      wo_number: isDraft ? (existingReq.wo_number || '') : '',
      keperluan: isDraft ? (existingReq.keperluan || '') : '',
      source_clock_in: clockIn || '',
      source_clock_out: clockOut || '',
      already_requested: false,
      existing_request: isDraft ? existingReq : null,
      is_draft: isDraft,
      draft_id: isDraft ? existingReq.lembur_id : null,
      selected: defaultSelected,
      is_manual: false,
    };
  };

  for (const c of lemburCandidates) {
    if (!c.eligible && !c.already_requested) continue;
    seenDates.add(c.work_date);
    const isEditSelected = editId && Number(c.existing_request?.lembur_id) === Number(editId);
    nextRows.push(buildEditableRow({
      workDate: c.work_date,
      dayName: c.day_name,
      startTime: c.start_time,
      endTime: c.end_time,
      minStart: c.min_start_time || c.start_time,
      maxEnd: c.end_time,
      clockIn: c.clock_in || '',
      clockOut: c.clock_out || '',
      existingReq: c.existing_request || null,
      isEditSelected,
    }));
  }

  // Sertakan juga tanggal dari Draft atau pengajuan lain pada bulan terpilih (atau Draft yang sedang diedit)
  const candByDate = new Map(lemburCandidates.map((c) => [c.work_date, c]));
  for (const reqRow of lemburRequests) {
    if (reqRow.status === 'DECLINED') continue;
    const isCurrentEditedReq = editId && Number(reqRow.id) === Number(editId);
    for (const it of reqRow.items || []) {
      const inSelectedMonth = String(it.work_date || '').startsWith(`${lemburMonth}-`);
      if (!inSelectedMonth && !isCurrentEditedReq) continue;
      if (seenDates.has(it.work_date)) continue;
      seenDates.add(it.work_date);
      const cand = candByDate.get(it.work_date);
      nextRows.push(buildEditableRow({
        workDate: it.work_date,
        dayName: it.day_name || cand?.day_name || '',
        startTime: cand?.start_time || it.start_time,
        endTime: cand?.end_time || it.end_time,
        minStart: cand?.min_start_time || cand?.start_time || '',
        maxEnd: cand?.end_time || '',
        clockIn: it.source_clock_in || cand?.clock_in || '',
        clockOut: it.source_clock_out || cand?.clock_out || '',
        existingReq: {
          lembur_id: reqRow.id,
          status: reqRow.status,
          raw_status: reqRow.raw_status,
          no_registrasi: reqRow.no_registrasi,
          start_time: it.start_time,
          end_time: it.end_time,
          wo_number: it.wo_number || '',
          keperluan: it.keperluan || '',
        },
        isEditSelected: isCurrentEditedReq,
      }));
    }
  }

  nextRows.sort((a, b) => a.work_date.localeCompare(b.work_date));
  lemburEditorRows = nextRows;
}

function renderLemburHolidays() {
  const el = document.getElementById('lembur-holidays-list');
  if (!el) return;
  if (lemburHolidays.length === 0) {
    el.innerHTML = '<div style="font-size:12px; color:#64748b; padding:4px 0;">Belum ada tanggal merah terdaftar.</div>';
    return;
  }
  el.innerHTML = lemburHolidays.map((h) => `
    <div class="lembur-holiday-row">
      <div><strong>${escapeHtml(formatIsoShortId(h.holiday_date))}</strong> &mdash; ${escapeHtml(h.name)}</div>
      <button type="button" class="lembur-holiday-del btn-del-lembur-holiday" data-date="${escapeHtml(h.holiday_date)}" aria-label="Hapus tanggal merah">&times;</button>
    </div>
  `).join('');
  el.querySelectorAll('.btn-del-lembur-holiday').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await fetch(`/api/lembur/holidays/${encodeURIComponent(btn.dataset.date)}`, { method: 'DELETE' });
      await loadLemburPageData();
    });
  });
}

function updateLemburSelectionSummary() {
  const selected = lemburEditorRows.filter(row => row.selected && !row.already_requested);
  const ready = selected.filter(row => String(row.keperluan || '').trim());
  const skipped = selected.length - ready.length;
  const totalMins = ready.reduce((sum, row) => sum + Math.max(0, computeLemburRowMinutes(row.start_time, row.end_time)), 0);
  const summary = document.getElementById('lembur-editor-summary');
  if (summary) summary.textContent = `${ready.length} hari siap • ${Math.floor(totalMins / 60)}j ${totalMins % 60}m${skipped ? ` • ${skipped} tanpa uraian dilewati` : ''}`;
  const button = document.getElementById('btn-lembur-submit-bitrix');
  if (button) button.textContent = `Ajukan (${ready.length})`;
}

function lemburStatusMeta(status) {
  const st = String(status || 'PENDING').toUpperCase();
  if (st === 'APPROVED') return { label: '✓ Disetujui', cls: 'lembur-status-badge--approved' };
  if (st === 'DRAFT') return { label: 'Draft', cls: 'lembur-status-badge--draft' };
  if (st === 'DECLINED' || st === 'REJECTED' || st === 'CANCELLED') return { label: 'Ditolak', cls: 'lembur-status-badge--declined' };
  return { label: 'Sudah Diajukan', cls: 'lembur-status-badge--submitted' };
}

function titleCaseLemburRole(role) {
  return String(role || '').trim().split(/\s+/).map((word) => word.split('/').map((part) => (
    part.length <= 3 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()
  )).join('/')).join(' ');
}

// "AUTHOR -> SPV/SECT HEAD (NEED CONFIRMATION)" -> [Diajukan(done), SPV/Sect Head(current), Disetujui(pending)]
function parseLemburApprovalSteps(rawStatus, status) {
  const st = String(status || 'PENDING').toUpperCase();
  if (st === 'DRAFT') return [];
  const raw = String(rawStatus || '').trim();
  if (st === 'DECLINED' || st === 'REJECTED' || st === 'CANCELLED' || /\(DECLIN/i.test(raw)) {
    return [{ label: 'Diajukan', state: 'done' }, { label: 'Ditolak', state: 'danger' }];
  }
  const approved = st === 'APPROVED' || /\(APPROVED\)/i.test(raw);
  const roles = raw.split(/\s*->\s*/)
    .map((part) => part.replace(/\(.*?\)/g, '').trim())
    .filter((part) => part && !/^AUTHOR$/i.test(part))
    .map(titleCaseLemburRole);
  const steps = [{ label: 'Diajukan', state: 'done' }];
  roles.forEach((label, i) => {
    const isLast = i === roles.length - 1;
    steps.push({ label, state: approved || !isLast ? 'done' : 'current' });
  });
  steps.push({ label: 'Disetujui', state: approved ? 'done' : (roles.length ? 'pending' : 'current') });
  return steps;
}

// Baris yang sudah diajukan dikelompokkan per pengajuan (no_registrasi / lembur_id)
// supaya ref, uraian, status, dan total tidak diulang di setiap tanggal.
function buildLemburLockedGroups(rows) {
  const order = [];
  const byKey = new Map();
  for (const row of rows) {
    const req = row.existing_request || {};
    const key = req.no_registrasi
      ? `ref:${req.no_registrasi}`
      : (req.lembur_id != null ? `id:${req.lembur_id}` : `row:${row.work_date}`);
    let group = byKey.get(key);
    if (!group) {
      group = {
        key,
        ref: req.no_registrasi || (req.lembur_id != null ? `Draft #${req.lembur_id}` : ''),
        rows: [],
      };
      byKey.set(key, group);
      order.push(group);
    }
    group.rows.push(row);
  }
  for (const g of order) {
    g.rows.sort((a, b) => String(a.work_date || '').localeCompare(String(b.work_date || '')));
  }
  order.sort((a, b) => String(a.rows[0]?.work_date || '').localeCompare(String(b.rows[0]?.work_date || '')));
  return order;
}

function getLemburWaitingText(rows) {
  const ids = [...new Set(rows.map((r) => r.existing_request?.lembur_id).filter((v) => v != null))];
  const reqs = (lemburRequests || []).filter((r) => ids.some((id) => Number(id) === Number(r.id)));
  if (!reqs.length) return '';
  if (reqs.every((r) => r.status === 'APPROVED')) return 'semua sudah disetujui';
  const roles = new Set();
  for (const r of reqs) {
    if (r.status === 'APPROVED') continue;
    const current = parseLemburApprovalSteps(r.raw_status, r.status).find((s) => s.state === 'current');
    if (current) roles.add(current.label);
  }
  if (roles.size === 1) return `menunggu ${[...roles][0]}`;
  return 'menunggu persetujuan';
}

const LEMBUR_CAL_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="3"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>';
const LEMBUR_CHECK_ICON = '<svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';
const LEMBUR_ARROW_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';

const LEMBUR_DOC_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/></svg>';
const LEMBUR_LOCK_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';

function lemburCardToneClass(status) {
  const st = String(status || '').toUpperCase();
  if (st === 'APPROVED') return ' lembur-group-card--approved';
  if (st === 'DECLINED' || st === 'REJECTED' || st === 'CANCELLED') return ' lembur-group-card--declined';
  if (st === 'DRAFT') return ' lembur-group-card--draft';
  return '';
}

function renderLemburDayList(items, statusLabels = null) {
  const rows = Array.isArray(items) ? items : [];
  const durMinsOf = (row) => {
    const dm = Number(row?.duration_minutes);
    if (Number.isFinite(dm) && dm > 0) return Math.round(dm);
    return Math.max(0, computeLemburRowMinutes(row?.start_time, row?.end_time));
  };
  const dayMins = rows.map(durMinsOf);
  const totalMins = dayMins.reduce((sum, m) => sum + m, 0);
  const maxMins = Math.max(1, ...dayMins);
  const durText = (mins) => `${Math.floor(mins / 60)}j ${mins % 60}m`;
  const descs = rows.map((r) => String(r.keperluan || '').trim()).filter(Boolean);
  const uniqueDescs = [...new Set(descs)];
  const groupDesc = uniqueDescs.length === 1 ? uniqueDescs[0] : '';
  const wos = [...new Set(rows.map((r) => r.wo_number).filter(Boolean))];
  const groupWo = wos.length === 1 ? wos[0] : '';
  const labels = Array.isArray(statusLabels) ? statusLabels : null;
  const sameStatus = !labels || labels.every((s) => s && s.label === labels[0]?.label);
  const rowsHtml = rows.map((row, i) => {
    const mins = dayMins[i];
    const isHol = isLemburDateHoliday(row.work_date);
    const shortDay = String(row.day_name || formatFullDate(row.work_date) || '').slice(0, 3);
    const m = String(row.work_date || '').match(/^\d{4}-(\d{2})-(\d{2})/);
    const dateShort = m ? `${m[2]}/${m[1]}` : '-';
    const barPct = mins > 0 ? Math.max(6, Math.round((mins / maxMins) * 100)) : 0;
    const rowDesc = groupDesc ? '' : String(row.keperluan || '').trim();
    const rowWo = !groupWo && row.wo_number ? `WO ${row.wo_number}` : '';
    const showStatus = !sameStatus && labels && labels[i];
    const extra = rowDesc || rowWo || showStatus;
    return `
        <li class="lembur-day-row">
          <span class="lembur-day-tile" aria-hidden="true">
            <span class="lembur-day-tile-dow">${escapeHtml(shortDay.toUpperCase())}</span>
            <span class="lembur-day-tile-date">${escapeHtml(dateShort)}</span>
          </span>
          <span class="lembur-day-main">
            <span class="lembur-day-time">${escapeHtml(row.start_time)}&ndash;${escapeHtml(row.end_time)}${isHol ? '<span class="lembur-day-chip lembur-day-chip--holiday">Libur</span>' : ''}</span>
            <span class="lembur-day-bar" aria-hidden="true"><span class="lembur-day-bar-fill" style="width:${barPct}%"></span></span>
          </span>
          <span class="lembur-day-dur">${durText(mins)}</span>
          ${extra ? `<span class="lembur-day-extra">
            ${rowDesc ? `<span class="lembur-day-extra-desc">${escapeHtml(rowDesc)}</span>` : ''}
            ${rowWo ? `<span class="lembur-day-extra-wo">${escapeHtml(rowWo)}</span>` : ''}
            ${showStatus ? `<span class="lembur-status-badge ${labels[i].cls}">${escapeHtml(labels[i].label)}</span>` : ''}
          </span>` : ''}
        </li>`;
  }).join('');
  return {
    html: `<ul class="lembur-day-list">${rowsHtml}</ul>`,
    totalMins,
    groupDesc,
    groupWo,
    count: rows.length,
  };
}

function renderLemburStatsBlock({ totalMins, factorText, factorLabel = 'Faktor BP NET', totalLabel = 'Total jam' }) {
  return `
    <div class="lembur-group-stats">
      <div class="lembur-stat">
        <span class="lembur-stat-label">${escapeHtml(totalLabel)}</span>
        <span class="lembur-stat-value">${Math.floor(totalMins / 60)}j ${totalMins % 60}m</span>
      </div>
      <div class="lembur-stat">
        <span class="lembur-stat-label">${escapeHtml(factorLabel)}</span>
        <span class="lembur-stat-value">${escapeHtml(String(factorText == null ? '—' : factorText))}</span>
      </div>
    </div>`;
}

function renderLemburApprovalBlock({ rawStatus, status, createdRaw, createdLabel = 'Diajukan' }) {
  const st = String(status || 'PENDING').toUpperCase();
  const steps = parseLemburApprovalSteps(rawStatus, st);
  const createdText = createdRaw ? `${createdLabel} ${formatWibTimestamp(createdRaw, { withZone: false })}` : '';
  const stepsHtml = steps.map((s) => `
      <span class="lembur-step lembur-step--${s.state}">
        <span class="lembur-step-dot">${s.state === 'done' ? LEMBUR_CHECK_ICON : ''}</span>
        <span class="lembur-step-label">${escapeHtml(s.label)}</span>
      </span>`).join('');
  return `
    <div class="lembur-approval">
      <div class="lembur-approval-head">
        <span class="lembur-approval-title">Status persetujuan</span>
        ${createdText ? `<span class="lembur-approval-date">${escapeHtml(createdText)}</span>` : ''}
      </div>
      ${steps.length
        ? `<div class="lembur-steps">${stepsHtml}</div>`
        : `<div class="lembur-approval-note">${escapeHtml(st === 'DRAFT' ? 'Draft — belum diajukan ke BP NET' : 'Status persetujuan belum tersedia')}</div>`}
    </div>`;
}

function renderLemburDescBlock(groupDesc, groupWo) {
  if (!groupDesc && !groupWo) return '';
  return `
    <div class="lembur-group-desc">
      <span class="lembur-group-desc-label">Uraian pekerjaan</span>
      <span class="lembur-group-desc-text">${escapeHtml(groupDesc)}${groupDesc && groupWo ? ' · ' : ''}${groupWo ? `WO ${escapeHtml(groupWo)}` : ''}</span>
    </div>`;
}

function renderLemburLockedGroups(rows) {
  const groups = buildLemburLockedGroups(rows);
  const monthLabel = getLemburMonthBounds(lemburMonth).label;
  return groups.map((group) => {
    const firstReq = group.rows[0]?.existing_request || {};
    const request = (lemburRequests || []).find((r) => Number(r.id) === Number(firstReq.lembur_id)) || null;
    const status = String(firstReq.status || 'PENDING').toUpperCase();
    const rawStatus = firstReq.raw_status || request?.raw_status || '';
    const metas = group.rows.map((r) => lemburStatusMeta(r.existing_request?.status));
    const sameStatus = metas.every((m) => m.label === metas[0].label);
    const list = renderLemburDayList(group.rows, metas);
    return `
      <article class="lembur-group-card${lemburCardToneClass(status)}">
        <header class="lembur-group-head">
          <span class="lembur-group-icon">${LEMBUR_CAL_ICON}</span>
          <span class="lembur-group-title">
            <span class="lembur-group-ref">${escapeHtml(group.ref || 'Pengajuan lembur')}</span>
            <span class="lembur-group-sub">${escapeHtml(`${list.count} hari · ${monthLabel}`)}</span>
          </span>
          ${sameStatus ? `<span class="lembur-status-badge ${metas[0].cls}">${escapeHtml(metas[0].label)}</span>` : ''}
        </header>
        ${renderLemburStatsBlock({ totalMins: list.totalMins, factorText: request ? formatLemburFactor(request.total_faktor) : '—' })}
        ${renderLemburApprovalBlock({ rawStatus, status, createdRaw: request?.created_at || firstReq.created_at || '' })}
        ${renderLemburDescBlock(list.groupDesc, list.groupWo)}
        ${list.html}
        <footer class="lembur-group-foot">
          <button type="button" class="lembur-group-link" data-action="lembur-tab" data-arg="history">Lihat di Riwayat ${LEMBUR_ARROW_ICON}</button>
        </footer>
      </article>`;
  }).join('');
}

function updateLemburActionBarState(rows) {
  const bar = document.getElementById('lembur-action-bar');
  const meta = document.getElementById('lembur-action-meta');
  const btns = document.getElementById('lembur-action-btns');
  const done = document.getElementById('lembur-action-done');
  const doneText = document.getElementById('lembur-action-done-text');
  if (!bar) return;
  if (rows.length === 0) {
    bar.style.display = 'none';
    return;
  }
  bar.style.display = '';
  const lockedRows = rows.filter((r) => r.already_requested);
  const showDone = lockedRows.length > 0 && !rows.some((r) => !r.already_requested);
  bar.classList.toggle('is-sticky', !showDone);
  if (meta) meta.style.display = showDone ? 'none' : '';
  if (btns) btns.style.display = showDone ? 'none' : '';
  if (done) done.style.display = showDone ? 'flex' : 'none';
  if (showDone && doneText) {
    let mins = 0;
    for (const r of lockedRows) mins += Math.max(0, computeLemburRowMinutes(r.start_time, r.end_time));
    const waiting = getLemburWaitingText(lockedRows);
    let text = `${lockedRows.length} hari · ${Math.floor(mins / 60)}j ${mins % 60}m`;
    if (waiting === 'semua sudah disetujui') text += ' sudah disetujui';
    else text += ' sudah diajukan' + (waiting ? ` · ${waiting}` : '');
    doneText.textContent = text;
  }
}

function renderLemburReadyCards() {
  const container = document.getElementById('lembur-ready-cards');
  const summaryEl = document.getElementById('lembur-editor-summary');
  const submitBtn = document.getElementById('btn-lembur-submit-bitrix');
  const bulkTools = document.getElementById('lembur-bulk-tools');
  const editBanner = document.getElementById('lembur-edit-banner');
  const editBannerLabel = document.getElementById('lembur-edit-banner-label');
  const editId = document.getElementById('lembur-edit-id')?.value;
  if (!container) return;

  if (editBanner) {
    editBanner.style.display = editId ? 'flex' : 'none';
    if (editId && editBannerLabel) {
      editBannerLabel.textContent = `Sedang mengedit Draft #${editId}`;
    }
  }

  updateLemburTabCounters();

  if (lemburEditorRows.length === 0) {
    const { label } = getLemburMonthBounds(lemburMonth);
    container.innerHTML = `<div class="lembur-empty-state">
      ${lemburCandidates.length === 0
        ? `Belum ada data absensi untuk <strong>${escapeHtml(label)}</strong>.<br>Tekan tombol <strong>Tarik Absen</strong> di atas untuk menyinkronkan data dari BP NET.`
        : `Tidak ada absensi yang memenuhi syarat lembur (&ge; 1 jam) pada <strong>${escapeHtml(label)}</strong>.`}
    </div>`;
    if (summaryEl) summaryEl.textContent = '0 hari dipilih • 0j 0m';
    if (submitBtn) submitBtn.textContent = 'Ajukan (0)';
    if (bulkTools) bulkTools.style.display = 'none';
    updateLemburActionBarState([]);
    return;
  }

  let selectedCount = 0;
  for (const r of lemburEditorRows) {
    if (r.selected && !r.already_requested) {
      selectedCount++;
    }
  }
  if (bulkTools) bulkTools.style.display = selectedCount >= 2 ? 'flex' : 'none';

  const lastWoShort = lemburLastSelectedWo
    ? `${lemburLastSelectedWo.wo_number}${lemburLastSelectedWo.unit_model ? ' (' + lemburLastSelectedWo.unit_model + ')' : ''}`
    : '';

  const woIconSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>';

  container.innerHTML = lemburEditorRows.map((row, idx) => {
    const isLocked = Boolean(row.already_requested);
    const isSelected = Boolean(row.selected) && !isLocked;
    const mins = computeLemburRowMinutes(row.start_time, row.end_time);
    const isHol = isLemburDateHoliday(row.work_date);
    const durText = mins > 0 ? `${Math.floor(mins / 60)}j ${mins % 60}m` : '0m';
    const dayLabel = row.day_name || '';

    if (isLocked) return '';

    const rowCheck = validateLemburRowAttendance(row);
    const validDur = rowCheck.valid;
    const isDraftRow = Boolean(row.is_draft && row.draft_id);
    const cardCls = `lembur-card-active${isSelected ? (validDur ? ' selected' : ' invalid') : ' unselected'}${isDraftRow ? ' is-draft' : ''}`;
    const workDow = row.work_date ? new Date(`${row.work_date}T00:00:00Z`).getUTCDay() : -1;
    const defaultWorkStart = workDow === 5 ? '17:30' : '17:00';
    const earlyMinStart = (!isHol && row.min_start_time && lemburTimeToMinutes(row.min_start_time) < lemburTimeToMinutes(defaultWorkStart))
      ? row.min_start_time
      : '';
    // Jam mulai paling awal yang diizinkan (hasil kompensasi absen): tampil sebagai
    // tombol; sekali diklik, Jam Mulai langsung terisi jam tersebut.
    const showEarlyMinBtn = Boolean(earlyMinStart) && row.start_time !== earlyMinStart;
    return `
      <div class="${cardCls}">
        <div class="lembur-card-head">
          <label class="lembur-check-wrap">
            <input type="checkbox" class="lembur-ready-check" data-idx="${idx}" ${isSelected ? 'checked' : ''} />
            <span class="lembur-date-title">${escapeHtml(dayLabel ? dayLabel + ', ' : '')}${escapeHtml(formatIsoShortId(row.work_date))}</span>
            <span class="lembur-day-chip ${isHol ? 'lembur-day-chip--holiday' : 'lembur-day-chip--work'}">${isHol ? 'Libur' : 'Kerja'}</span>
          </label>
          <span class="lembur-status-badge ${validDur ? 'lembur-status-badge--valid' : 'lembur-status-badge--invalid'}">${escapeHtml(rowCheck.label)}</span>
        </div>

        ${isDraftRow ? `
          <div class="lembur-card-draft-bar">
            <span>Tersimpan di Draft #${escapeHtml(String(row.draft_id))} &mdash; bisa diedit &amp; diajukan</span>
            <button type="button" class="lembur-draft-cancel-btn btn-lembur-cancel-draft-item" data-draft-id="${row.draft_id}" data-date="${escapeHtml(row.work_date)}">Batalkan Draft</button>
          </div>` : ''}

        ${!validDur && rowCheck.reason ? `<div class="lembur-inline-hint">${escapeHtml(rowCheck.reason)}</div>` : ''}

        <div class="lembur-time-grid${row.is_manual ? ' has-date' : ''}">
          ${row.is_manual ? `
            <div class="lembur-time-box">
              <label>Tanggal</label>
              <input type="date" class="lembur-row-date" data-idx="${idx}" value="${escapeHtml(row.work_date || '')}" />
            </div>` : ''}
          <div class="lembur-time-box">
            <label>Jam Mulai${row.source_clock_in ? ` (${escapeHtml(row.source_clock_in)})` : ''}${showEarlyMinBtn ? ` <button type="button" class="lembur-early-min-hint btn-lembur-early-min" data-idx="${idx}" data-time="${escapeHtml(earlyMinStart)}" title="Pakai jam mulai ${escapeHtml(earlyMinStart)}">${escapeHtml(earlyMinStart)}</button>` : ''}</label>
            <input type="text" inputmode="numeric" maxlength="5" placeholder="17:00" pattern="([01][0-9]|2[0-3]):[0-5][0-9]" class="lembur-row-start" data-idx="${idx}" value="${escapeHtml(row.start_time || '')}" />
          </div>
          <div class="lembur-time-box">
            <label>Jam Selesai${row.source_clock_out ? ` (${escapeHtml(row.source_clock_out)})` : ''}</label>
            <input type="text" inputmode="numeric" maxlength="5" placeholder="21:00" pattern="([01][0-9]|2[0-3]):[0-5][0-9]" class="lembur-row-end" data-idx="${idx}" value="${escapeHtml(row.end_time || '')}" />
          </div>
        </div>

        <div class="lembur-wo-row">
          <button type="button" class="lembur-wo-btn btn-lembur-pick-wo${row.wo_number ? ' has-wo' : ''}" data-idx="${idx}">
            ${woIconSvg}
            <span>${row.wo_number ? `WO ${escapeHtml(row.wo_number)}` : 'Pilih Work Order'}</span>
          </button>
          ${(!row.wo_number && lemburLastSelectedWo) ? `
            <button type="button" class="lembur-quick-wo-btn btn-lembur-quick-wo" data-idx="${idx}">
              Pakai ${escapeHtml(lastWoShort)}
            </button>` : ''}
        </div>

        <div class="lembur-keperluan-wrap">
          <label for="lembur-keperluan-${idx}">Uraian Pekerjaan</label>
          <input type="text" id="lembur-keperluan-${idx}" class="form-control lembur-row-keperluan" data-idx="${idx}" value="${escapeHtml(row.keperluan || '')}"
                 placeholder="PT/CV Nama Customer - Pekerjaan - Model Unit..." />
        </div>
      </div>
    `;
  }).join('') + renderLemburLockedGroups(lemburEditorRows.filter((r) => r.already_requested));

  updateLemburActionBarState(lemburEditorRows);
  updateLemburSelectionSummary();

  container.querySelectorAll('.lembur-ready-check').forEach((chk) => {
    chk.addEventListener('change', () => {
      lemburEditorRows[Number(chk.dataset.idx)].selected = chk.checked;
      renderLemburReadyCards();
    });
  });
  container.querySelectorAll('.lembur-row-date').forEach((inp) => {
    inp.addEventListener('change', () => {
      const idx = Number(inp.dataset.idx);
      const dt = inp.value;
      lemburEditorRows[idx].work_date = dt;
      const m = dt.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (m && !lemburEditorRows[idx].source_clock_out) {
        const dow = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
        lemburEditorRows[idx].day_name = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'][dow] || '';
        if (!isLemburDateHoliday(dt)) {
          lemburEditorRows[idx].start_time = dow === 5 ? '17:30' : '17:00';
        }
      }
      renderLemburReadyCards();
    });
  });
  const bindLemburTimeInput = (selector, field) => {
    container.querySelectorAll(selector).forEach((inp) => {
      inp.addEventListener('input', () => {
        let v = inp.value.replace(/[^\d:]/g, '');
        if (/^\d{4}$/.test(v)) {
          v = `${v.slice(0, 2)}:${v.slice(2, 4)}`;
          inp.value = v;
        }
        const normalized = normalizeLemburTime24(v);
        if (normalized && /^\d{1,2}:\d{2}$/.test(v)) {
          lemburEditorRows[Number(inp.dataset.idx)][field] = normalized;
        }
      });
      inp.addEventListener('change', () => {
        const idx = Number(inp.dataset.idx);
        const normalized = normalizeLemburTime24(inp.value);
        if (normalized) {
          inp.value = normalized;
          lemburEditorRows[idx][field] = normalized;
        }
        renderLemburReadyCards();
      });
    });
  };
  bindLemburTimeInput('.lembur-row-start', 'start_time');
  bindLemburTimeInput('.lembur-row-end', 'end_time');
  container.querySelectorAll('.lembur-row-keperluan').forEach((inp) => {
    inp.addEventListener('input', () => {
      lemburEditorRows[Number(inp.dataset.idx)].keperluan = inp.value;
      updateLemburSelectionSummary();
    });
    inp.addEventListener('change', () => {
      const idx = Number(inp.dataset.idx);
      const row = lemburEditorRows[idx];
      if (!row) return;
      const linkedWo = row.wo_number ? (allMasterWos || []).find((w) => w.wo_number === row.wo_number) || null : null;
      const normalized = ensureCustomerEntityInText(inp.value, linkedWo);
      if (normalized && normalized !== inp.value) {
        inp.value = normalized;
      }
      row.keperluan = inp.value;
      updateLemburSelectionSummary();
    });
  });
  container.querySelectorAll('.btn-lembur-pick-wo').forEach((btn) => {
    btn.addEventListener('click', () => {
      openWoPickerFor(`lembur-row-${Number(btn.dataset.idx)}`);
    });
  });
  container.querySelectorAll('.btn-lembur-early-min').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.idx);
      const row = lemburEditorRows[idx];
      const time = btn.dataset.time || '';
      if (!row || !normalizeLemburTime24(time)) return;
      row.start_time = normalizeLemburTime24(time);
      renderLemburReadyCards();
    });
  });
  container.querySelectorAll('.btn-lembur-quick-wo').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (lemburLastSelectedWo) {
        applySelectedWoToLemburRow(Number(btn.dataset.idx), lemburLastSelectedWo);
      }
    });
  });
  container.querySelectorAll('.btn-lembur-del-row').forEach((btn) => {
    btn.addEventListener('click', () => {
      lemburEditorRows.splice(Number(btn.dataset.idx), 1);
      renderLemburReadyCards();
    });
  });
  container.querySelectorAll('.btn-lembur-cancel-draft-item').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const draftId = Number(btn.dataset.draftId);
      const workDate = btn.dataset.date;
      if (!draftId || !workDate) return;
      const cancelDraft = await showAppConfirm({
        title: 'Batalkan Draft?',
        message: `Draft lembur untuk tanggal ${formatIsoShortId(workDate)} akan dibatalkan.`,
        tone: 'danger',
        confirmText: 'Batalkan Draft',
        cancelText: 'Kembali',
        danger: true
      });
      if (!cancelDraft) return;
      try {
        const res = await fetch(`/api/lembur/${draftId}/items/${encodeURIComponent(workDate)}`, { method: 'DELETE' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showLemburFormFeedback(`❌ ${data.error || 'Gagal membatalkan draft.'}`, true);
          return;
        }
        if (document.getElementById('lembur-edit-id').value === String(draftId) && data.deletedRequest) {
          document.getElementById('lembur-edit-id').value = '';
        }
        showLemburFormFeedback(`Draft tanggal ${formatIsoShortId(workDate)} dibatalkan.`);
        await loadLemburPageData({ resetDates: [workDate] });
      } catch {
        showLemburFormFeedback('❌ Gagal membatalkan draft (gangguan jaringan).', true);
      }
    });
  });
}

function renderLemburAllAbsenList() {
  const el = document.getElementById('lembur-all-list');
  if (!el) return;
  const { label } = getLemburMonthBounds(lemburMonth);
  if (lemburCandidates.length === 0) {
    el.innerHTML = `<div class="lembur-empty-state">Belum ada data absensi untuk <strong>${escapeHtml(label)}</strong>.<br>Tekan <strong>Tarik Absen</strong> di atas untuk mengambil data terbaru.</div>`;
    return;
  }

  // Terbaru di atas: tanggal paling akhir dulu.
  const orderedCandidates = [...lemburCandidates].sort((a, b) => String(b.work_date || '').localeCompare(String(a.work_date || '')));

  el.innerHTML = orderedCandidates.map((c) => {
    const reqStatus = c.existing_request?.status || '';
    const isHol = isLemburDateHoliday(c.work_date);
    const statusBadge = c.already_requested
      ? (reqStatus === 'APPROVED'
          ? '<span class="lembur-status-badge lembur-status-badge--approved">✓ Disetujui</span>'
          : (reqStatus === 'DRAFT'
              ? '<span class="lembur-status-badge lembur-status-badge--draft">Draft</span>'
              : '<span class="lembur-status-badge lembur-status-badge--submitted">Sudah Diajukan</span>'))
      : (c.eligible
          ? '<span class="lembur-status-badge lembur-status-badge--valid">Bisa diajukan</span>'
          : '<span class="lembur-status-badge lembur-status-badge--muted">Tidak Memenuhi</span>');

    return `
      <div class="lembur-att-row${c.eligible && !c.already_requested ? ' lembur-att-row--eligible' : ''}">
        <div class="lembur-att-main">
          <div class="lembur-att-date">
            <span>${escapeHtml(c.day_name)}, ${escapeHtml(formatIsoShortId(c.work_date))}</span>
            <span class="lembur-day-chip ${isHol ? 'lembur-day-chip--holiday' : 'lembur-day-chip--work'}">${isHol ? 'Libur' : 'Kerja'}</span>
          </div>
          <div class="lembur-att-times">
            Masuk <strong>${escapeHtml(c.clock_in || '-')}</strong> &middot; Pulang <strong>${escapeHtml(c.clock_out || '-')}</strong>
          </div>
        </div>
        ${statusBadge}
      </div>
    `;
  }).join('');
}

// Riwayat mengikuti bulan yang sedang dipilih: pengajuan dianggap milik bulan itu
// bila minimal satu tanggal lembur di dalamnya jatuh pada bulan tersebut.
function getLemburRequestsForMonth(requests, month) {
  const prefix = `${month}-`;
  return (Array.isArray(requests) ? requests : []).filter((req) => {
    const items = Array.isArray(req.items) ? req.items : [];
    return items.some((it) => String(it.work_date || '').startsWith(prefix));
  });
}

function renderLemburHistoryCard(reqRow, item, index, totalItems) {
  const monthLabel = getLemburMonthBounds(lemburMonth).label;
  const status = String(reqRow.status || 'PENDING').toUpperCase();
  const meta = lemburStatusMeta(status);
  const isDraft = status === 'DRAFT';
  const isApproved = status === 'APPROVED';
  const isDeclined = status === 'DECLINED' || status === 'REJECTED' || status === 'CANCELLED';
  const durText = (mins) => `${Math.floor(mins / 60)}j ${mins % 60}m`;
  const minsOf = (row) => {
    const dm = Number(row?.duration_minutes);
    if (Number.isFinite(dm) && dm > 0) return Math.round(dm);
    return Math.max(0, computeLemburRowMinutes(row?.start_time, row?.end_time));
  };
  const allItems = Array.isArray(reqRow.items) ? reqRow.items : [];
  let totalMins = allItems.reduce((sum, it) => sum + minsOf(it), 0);
  if (!totalMins && Number(reqRow.total_jam) > 0) totalMins = Math.round(Number(reqRow.total_jam) * 60);
  const itemMins = item ? minsOf(item) : 0;
  const lockedLabel = isApproved
    ? '✓ Sudah disetujui (tidak dapat diajukan ulang)'
    : (isDeclined ? 'Ditolak' : 'Sudah disubmit (tidak dapat diajukan ulang)');
  const ref = reqRow.no_registrasi || reqRow.title || 'Pengajuan Lembur';

  const fullDate = item
    ? `${item.day_name ? item.day_name + ', ' : ''}${formatIsoShortId(item.work_date)}`
    : ref;
  const subLine = item ? ref : `${totalItems || 0} hari · ${monthLabel}`;
  const isHol = item ? isLemburDateHoliday(item.work_date) : false;
  const factorLabel = getLemburFactorLabel(reqRow);
  const factorText = formatLemburFactor(reqRow.total_faktor);

  const steps = parseLemburApprovalSteps(reqRow.raw_status || '', status);
  const createdRaw = reqRow.created_at || '';
  const createdText = createdRaw ? `${isDraft ? 'Dibuat' : 'Diajukan'} ${formatWibTimestamp(createdRaw, { withZone: false })}` : '';
  const stepsHtml = steps.map((s) => `
      <span class="lembur-step lembur-step--${s.state}">
        <span class="lembur-step-dot">${s.state === 'done' ? LEMBUR_CHECK_ICON : ''}</span>
        <span class="lembur-step-label">${escapeHtml(s.label)}</span>
      </span>`).join('');

  const itemTimeHtml = item ? `
      <div class="lembur-history-time">
        <span class="lembur-history-time-range">${escapeHtml(item.start_time)}&ndash;${escapeHtml(item.end_time)}</span>
        <span class="lembur-history-time-dur">${durText(itemMins)}</span>
      </div>
      <div class="lembur-history-facts">
        <span>Total pengajuan <strong>${durText(totalMins)}</strong> (${totalItems || 0} hari)</span>
        <span class="lembur-history-fact-sep">&middot;</span>
        <span>${escapeHtml(factorLabel)} <strong>${escapeHtml(factorText)}</strong></span>
      </div>` : `
      <div class="lembur-history-facts" style="margin-top:10px;">
        <span>Total pengajuan <strong>${durText(totalMins)}</strong> (${totalItems || 0} hari)</span>
        <span class="lembur-history-fact-sep">&middot;</span>
        <span>${escapeHtml(factorLabel)} <strong>${escapeHtml(factorText)}</strong></span>
      </div>`;

  const itemDesc = item ? String(item.keperluan || '').trim() : '';
  const itemWo = item && item.wo_number ? item.wo_number : '';
  const descHtml = (itemDesc || itemWo) ? `
      <div class="lembur-history-desc">
        <span class="lembur-history-desc-label">Uraian</span>
        <span class="lembur-history-desc-text">${escapeHtml(itemDesc)}${itemDesc && itemWo ? ' · ' : ''}${itemWo ? `WO ${escapeHtml(itemWo)}` : ''}</span>
      </div>` : '';

  const footerHtml = isDraft
    ? `<footer class="lembur-history-actions">
        <button type="button" class="lembur-hist-btn lembur-hist-btn--submit btn-lembur-preview-req" data-id="${reqRow.id}">Preview &amp; Submit</button>
        <button type="button" class="lembur-hist-btn lembur-hist-btn--edit btn-lembur-edit-req" data-id="${reqRow.id}">Edit</button>
        <button type="button" class="lembur-hist-btn lembur-hist-btn--del btn-lembur-del-req" data-id="${reqRow.id}">Batalkan Draft</button>
      </footer>`
    : `<footer class="lembur-group-foot lembur-history-foot">
        <span class="lembur-history-lock">${LEMBUR_LOCK_ICON}<span>${escapeHtml(lockedLabel)}</span></span>
      </footer>`;

  return `
    <article class="lembur-group-card lembur-history-card${lemburCardToneClass(status)}">
      <header class="lembur-group-head">
        <span class="lembur-group-icon">${LEMBUR_DOC_ICON}</span>
        <span class="lembur-group-title">
          <span class="lembur-history-date-title">${escapeHtml(fullDate)}${isHol ? '<span class="lembur-day-chip lembur-day-chip--holiday">Libur</span>' : ''}</span>
          <span class="lembur-group-sub">${escapeHtml(subLine)}</span>
        </span>
        <span class="lembur-status-badge ${meta.cls}">${escapeHtml(meta.label)}</span>
      </header>
      ${itemTimeHtml}
      <div class="lembur-history-approval">
        <div class="lembur-history-approval-cap"><strong>Status persetujuan</strong>${createdText ? ` &middot; ${escapeHtml(createdText)}` : ''}</div>
        ${steps.length
          ? `<div class="lembur-steps">${stepsHtml}</div>`
          : `<div class="lembur-approval-note">Draft — belum diajukan ke BP NET</div>`}
      </div>
      ${descHtml}
      ${item ? '' : '<div class="lembur-approval-note" style="margin-top:8px;">Belum ada item tanggal pada pengajuan ini.</div>'}
      ${footerHtml}
    </article>`;
}

function renderLemburRequestsList() {
  const el = document.getElementById('lembur-requests-list');
  if (!el) return;
  updateLemburTabCounters();

  const monthRequests = getLemburRequestsForMonth(lemburRequests, lemburMonth);
  if (monthRequests.length === 0) {
    el.innerHTML = '<div class="lembur-empty-state">Belum ada riwayat pengajuan lembur pada bulan atau akun ini.</div>';
    return;
  }

  el.innerHTML = monthRequests.flatMap((reqRow) => {
    const items = Array.isArray(reqRow.items)
      ? [...reqRow.items].sort((a, b) => String(a.work_date || '').localeCompare(String(b.work_date || '')))
      : [];
    if (!items.length) return [renderLemburHistoryCard(reqRow, null, 0, 0)];
    return items.map((item, i) => renderLemburHistoryCard(reqRow, item, i, items.length));
  }).join('');

  el.querySelectorAll('.btn-lembur-edit-req').forEach((btn) => {
    btn.addEventListener('click', () => {
      const reqRow = lemburRequests.find((r) => Number(r.id) === Number(btn.dataset.id));
      if (!reqRow || reqRow.status !== 'DRAFT') return;
      document.getElementById('lembur-edit-id').value = String(reqRow.id);
      lemburEditorRows = [];
      syncEditorRowsFromMonthCandidates();
      setLemburSubTab('ready');
      renderLemburReadyCards();
    });
  });

  el.querySelectorAll('.btn-lembur-preview-req').forEach((btn) => {
    btn.addEventListener('click', () => {
      showLemburConfirmModal(() => startLemburAutofill(Number(btn.dataset.id), false));
    });
  });

  el.querySelectorAll('.btn-lembur-del-req').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const deleteLemburDraft = await showAppConfirm({
        title: 'Hapus Draft Lembur?',
        message: 'Draft pengajuan lembur ini akan dibatalkan dan dihapus.',
        tone: 'danger',
        confirmText: 'Hapus',
        cancelText: 'Batal',
        danger: true
      });
      if (!deleteLemburDraft) return;
      await fetch(`/api/lembur/${btn.dataset.id}`, { method: 'DELETE' });
      if (document.getElementById('lembur-edit-id').value === String(btn.dataset.id)) {
        document.getElementById('lembur-edit-id').value = '';
      }
      lemburEditorRows = [];
      await loadLemburPageData();
    });
  });
}

async function loadLemburPageData(syncOptions = {}) {
  const { label } = getLemburMonthBounds(lemburMonth);
  const monthEl = document.getElementById('lembur-month-label');
  if (monthEl) monthEl.textContent = label;

  try {
    const res = await fetch(`/api/lembur?month=${encodeURIComponent(lemburMonth)}`);
    if (!res.ok) return;
    const data = await res.json();
    lemburCandidates = Array.isArray(data.candidates) ? data.candidates : [];
    lemburRequests = Array.isArray(data.items) ? data.items : [];
    lemburHolidays = Array.isArray(data.holidays) ? data.holidays : [];
    syncEditorRowsFromMonthCandidates(syncOptions);
    renderLemburHolidays();
    renderLemburReadyCards();
    renderLemburAllAbsenList();
    renderLemburRequestsList();
  } catch (err) {
    console.warn('Gagal memuat data lembur:', err);
  }
}

async function openLemburPage() {
  showInlinePage('lembur');
  setLemburSubTab('ready');
  // Sinkronkan flag absenDev untuk gerbang tekan lama (tanpa menampilkan apa pun).
  await ensureAbsenSession();
  await loadLemburPageData({ selectAll: true });
}

async function saveLemburEditorToServer() {
  showLemburFormFeedback('');
  const selectedRows = lemburEditorRows.filter((r) => r.selected && !r.already_requested);
  if (selectedRows.length === 0) {
    throw new Error('Centang minimal 1 tanggal lembur yang belum pernah diajukan.');
  }
  const readyRows = selectedRows.filter(row => String(row.keperluan || '').trim());
  if (readyRows.length === 0) {
    throw new Error('Isi uraian pekerjaan minimal 1 tanggal. Tanggal tanpa uraian dilewati dan dapat diajukan nanti.');
  }
  for (const row of readyRows) {
    const linkedWo = row.wo_number ? (allMasterWos || []).find((w) => w.wo_number === row.wo_number) || null : null;
    row.keperluan = ensureCustomerEntityInText(row.keperluan, linkedWo);
    const check = validateLemburRowAttendance(row);
    if (!check.valid) {
      const hint = check.reason || `lengkapi jam lembur (${row.min_start_time || '-'}–${row.max_end_time || '-'})`;
      throw new Error(`Tanggal ${formatIsoShortId(row.work_date)}: ${hint}`);
    }
    if (String(row.keperluan || '').trim().split(/\s+/).filter(Boolean).length < 2) {
      throw new Error(`Tanggal ${formatIsoShortId(row.work_date)}: Keperluan lembur minimal 2 kata.`);
    }
  }
  const editId = document.getElementById('lembur-edit-id')?.value;
  const targetDraftId = editId || (readyRows.find((r) => r.is_draft && r.draft_id)?.draft_id || '');
  const endpoint = targetDraftId ? `/api/lembur/${targetDraftId}` : '/api/lembur';
  const method = targetDraftId ? 'PUT' : 'POST';

  const res = await fetch(endpoint, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: readyRows }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gagal menyimpan pengajuan lembur.');
  }
  return data.item;
}

function showLemburConfirmModal(onConfirm) {
  const existing = document.getElementById('modal-lembur-confirm');
  if (existing) existing.remove();

  const modal = document.createElement('div');
  modal.id = 'modal-lembur-confirm';
  modal.className = 'modal-overlay active';
  modal.style.zIndex = '9999';
  modal.style.display = 'flex';
  modal.style.opacity = '1';
  modal.style.pointerEvents = 'auto';
  modal.style.alignItems = 'center';
  modal.style.justifyContent = 'center';
  modal.innerHTML = `
    <div class="modal-card" style="max-width:400px; width:92%; padding:20px; border-radius:16px; background:#fff; box-shadow:0 20px 50px rgba(0,0,0,0.2);">
      <h3 style="margin:0 0 8px 0; font-size:16px; font-weight:800; color:#0f172a;">Konfirmasi Pengisian Lembur</h3>
      <p style="margin:0 0 12px 0; font-size:13px; color:#475569; line-height:1.5;">
        Ketik <strong>iya</strong> untuk mengisi form Lembur BP NET &amp; melihat preview screenshot sebelum upload:
      </p>
      <input type="text" id="input-lembur-confirm" placeholder="Ketik iya..." autocomplete="off"
        style="width:100%; box-sizing:border-box; padding:10px 12px; border:1px solid #cbd5e1; border-radius:10px; font-size:14px; margin-bottom:14px; outline:none;" />
      <div style="display:flex; gap:8px; justify-content:flex-end;">
        <button type="button" id="btn-cancel-lembur-confirm" style="padding:9px 14px; border:1px solid #cbd5e1; border-radius:10px; background:#fff; color:#334155; font-weight:700; font-size:13px; cursor:pointer;">Batal</button>
        <button type="button" id="btn-proceed-lembur-confirm" disabled style="padding:9px 16px; border:none; border-radius:10px; background:#94a3b8; color:#fff; font-weight:700; font-size:13px; cursor:not-allowed;">Lanjutkan</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const inputEl = document.getElementById('input-lembur-confirm');
  const proceedBtn = document.getElementById('btn-proceed-lembur-confirm');
  const cancelBtn = document.getElementById('btn-cancel-lembur-confirm');
  const isConfirmed = () => ['iya', 'ya', 'yes'].includes(inputEl.value.trim().toLowerCase());

  inputEl.addEventListener('input', () => {
    const valid = isConfirmed();
    proceedBtn.disabled = !valid;
    proceedBtn.style.background = valid ? 'var(--bp-orange)' : '#94a3b8';
    proceedBtn.style.cursor = valid ? 'pointer' : 'not-allowed';
  });
  cancelBtn.onclick = () => modal.remove();
  proceedBtn.onclick = () => {
    if (!isConfirmed()) return;
    modal.remove();
    onConfirm();
  };
  setTimeout(() => inputEl.focus(), 50);
}

async function startLemburAutofill(lemburId, autoSubmit = false) {
  if (!lemburId) return;
  const existing = document.getElementById('modal-lembur-progress');
  if (existing) {
    if (typeof existing._cleanup === 'function') existing._cleanup();
    else existing.remove();
  }

  const modal = document.createElement('div');
  modal.id = 'modal-lembur-progress';
  modal.className = 'modal-overlay active';
  modal.style.zIndex = '9999';
  modal.style.display = 'flex';
  modal.style.opacity = '1';
  modal.style.pointerEvents = 'auto';
  modal.style.alignItems = 'center';
  modal.style.justifyContent = 'center';
  modal.innerHTML = `
    <div class="modal-card" style="max-width:720px; width:94%; max-height:90vh; display:flex; flex-direction:column; padding:22px; border-radius:18px; background:#ffffff; box-shadow:0 24px 60px rgba(15,23,42,0.22); border:1px solid #e2e8f0;">
      <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
        <div style="display:flex; align-items:center; gap:10px;">
          <span style="display:inline-flex; align-items:center; justify-content:center; width:34px; height:34px; border-radius:10px; background:${autoSubmit ? '#ecfdf5' : '#eff6ff'}; font-size:17px;">${autoSubmit ? '✅' : '🚀'}</span>
          <div>
            <h3 style="margin:0; font-size:16px; font-weight:800; color:#0f172a;">${autoSubmit ? 'Submit Form Lembur BP NET' : 'Preview Autofill Form Lembur'}</h3>
            <div style="font-size:12px; color:#64748b;">${autoSubmit ? 'Mengirim &amp; Submit final ke BP NET' : 'Periksa hasil pengisian screenshot sebelum upload'}</div>
          </div>
        </div>
        <button type="button" id="btn-close-lembur-progress" style="border:none; background:#f1f5f9; color:#475569; width:30px; height:30px; border-radius:999px; cursor:pointer; font-weight:700;">✕</button>
      </div>
      <div id="lembur-progress-status" style="padding:11px 14px; border-radius:10px; background:#f8fafc; border:1px solid #e2e8f0; font-size:13px; font-weight:600; color:#1e293b; margin-bottom:12px;">
        Mengirim permintaan ke antrean...
      </div>
      <div id="lembur-progress-screenshot" style="display:none; margin-bottom:14px; overflow-y:auto; max-height:50vh; border:1px solid #e2e8f0; border-radius:12px; background:#f8fafc; padding:8px;"></div>
      <div style="display:flex; gap:10px; justify-content:flex-end; margin-top:auto;">
        <button type="button" id="btn-ok-lembur-progress" style="display:none; padding:10px 16px; border:1px solid #cbd5e1; border-radius:10px; background:#ffffff; color:#334155; font-weight:700; font-size:13px; cursor:pointer;">Tutup</button>
        <button type="button" id="btn-confirm-submit-lembur" style="display:none; padding:10px 18px; border:none; border-radius:10px; background:#059669; color:#ffffff; font-weight:700; font-size:13px; cursor:pointer; box-shadow:0 4px 12px rgba(5,150,105,0.25);">Konfirmasi &amp; Submit ke BP NET</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  let pollTimer = null;
  const closeModal = () => {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    modal.remove();
  };
  modal._cleanup = closeModal;
  document.getElementById('btn-close-lembur-progress').onclick = closeModal;
  document.getElementById('btn-ok-lembur-progress').onclick = closeModal;

  const statusEl = document.getElementById('lembur-progress-status');
  const screenshotEl = document.getElementById('lembur-progress-screenshot');
  const okBtn = document.getElementById('btn-ok-lembur-progress');
  const submitConfirmBtn = document.getElementById('btn-confirm-submit-lembur');

  submitConfirmBtn.onclick = () => {
    closeModal();
    startLemburAutofill(lemburId, true);
  };

  try {
    const { ok, data } = await startAutofillJobPost(`/api/lembur/${lemburId}/submit-bitrix`, { autoSubmit });
    if (!ok) {
      statusEl.style.background = '#fef2f2';
      statusEl.style.borderColor = '#fecaca';
      statusEl.style.color = '#991b1b';
      statusEl.textContent = data.error || 'Gagal memulai proses lembur.';
      okBtn.style.display = 'inline-block';
      return;
    }

    const jobId = data.jobId;
    statusEl.textContent = 'Job masuk antrean. Mengisi form Lembur di BP NET...';

    pollTimer = setInterval(async () => {
      try {
        const jobRes = await fetch(`/api/lembur-jobs/${jobId}`);
        if (jobRes.status === 401 || jobRes.status === 404) {
          clearInterval(pollTimer);
          pollTimer = null;
          return;
        }
        if (!jobRes.ok) return;
        const job = await jobRes.json();
        statusEl.textContent = job.progress || `Status: ${job.status}`;

        if (job.status === 'completed') {
          clearInterval(pollTimer);
          statusEl.style.background = '#f0fdf4';
          statusEl.style.borderColor = '#bbf7d0';
          statusEl.style.color = '#166534';
          statusEl.textContent = autoSubmit
            ? 'Form Lembur berhasil disubmit ke BP NET!'
            : (job.progress || 'Preview form lembur selesai. Silakan periksa screenshot di bawah.');

          if (!autoSubmit) {
            submitConfirmBtn.style.display = 'inline-block';
          } else {
            document.getElementById('lembur-edit-id').value = '';
            lemburEditorRows = [];
            await loadLemburPageData();
          }

          if (job.screenshot_path) {
            const rawShotUrl = job.screenshot_path.startsWith('/') ? job.screenshot_path : `/uploads/screenshots/${job.screenshot_path.split('/').pop()}`;
            const shotUrl = authUploadUrl(rawShotUrl);
            screenshotEl.style.display = 'block';
            screenshotEl.innerHTML = `
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                <span style="font-size:12px; font-weight:700; color:#475569;">📸 Preview Form Lembur BP NET</span>
                <a href="${shotUrl}" data-buka-penuh="1" target="_blank" rel="noopener noreferrer" style="font-size:12px; font-weight:700; color:#2563eb; text-decoration:none;">Buka ukuran penuh ↗</a>
              </div>
              <a href="${shotUrl}" data-buka-penuh="1" target="_blank" rel="noopener noreferrer" style="display:block;">
                <img src="${shotUrl}" alt="Preview Form Lembur" style="width:100%; height:auto; border-radius:8px; border:1px solid #cbd5e1;" />
              </a>`;
          }
          okBtn.style.display = 'inline-block';
        } else if (job.status === 'failed' || job.status === 'needs_check') {
          clearInterval(pollTimer);
          statusEl.style.background = '#fef2f2';
          statusEl.style.borderColor = '#fecaca';
          statusEl.style.color = '#991b1b';
          statusEl.textContent = `❌ Gagal: ${job.error_message || job.progress || 'Terjadi kesalahan.'}`;
          okBtn.style.display = 'inline-block';
        }
      } catch {}
    }, 2000);
  } catch {
    statusEl.style.background = '#fef2f2';
    statusEl.style.borderColor = '#fecaca';
    statusEl.style.color = '#991b1b';
    statusEl.textContent = 'Terjadi kesalahan jaringan saat menghubungi server.';
    okBtn.style.display = 'inline-block';
  }
}

document.getElementById('btn-lembur-page')?.addEventListener('click', () => openLemburPage());
bindAbsenPointLongPress();
document.getElementById('absen-loc-refresh')?.addEventListener('click', () => { void refreshAbsenLocation(); });
document.getElementById('absen-punch-point')?.addEventListener('input', () => updateAbsenPunchPointStatus());
document.getElementById('absen-punch-report')?.addEventListener('input', () => updateAbsenPunchSubmitState());
document.getElementById('absen-punch-paste')?.addEventListener('click', () => { void pasteAbsenPunchPoint(); });
document.getElementById('absen-punch-submit')?.addEventListener('click', () => { void submitAbsenPunch(); });
document.getElementById('absen-punch-cancel')?.addEventListener('click', () => closeAbsenPunchSheet());
document.getElementById('btn-back-lembur')?.addEventListener('click', () => showInlinePage('home'));
document.getElementById('btn-lembur-prev-month')?.addEventListener('click', () => shiftLemburMonth(-1));
document.getElementById('btn-lembur-next-month')?.addEventListener('click', () => shiftLemburMonth(1));

document.getElementById('btn-lembur-toggle-holidays')?.addEventListener('click', () => {
  const panel = document.getElementById('lembur-holidays-panel');
  const toggleBtn = document.getElementById('btn-lembur-toggle-holidays');
  if (panel) {
    const nextOpen = panel.style.display === 'none';
    panel.style.display = nextOpen ? 'block' : 'none';
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
  }
});

document.getElementById('btn-lembur-add-holiday')?.addEventListener('click', async () => {
  const dt = document.getElementById('lembur-holiday-date')?.value;
  const name = document.getElementById('lembur-holiday-name')?.value?.trim();
  if (!dt || !name) return;
  const res = await fetch('/api/lembur/holidays', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ holiday_date: dt, name }),
  });
  if (res.ok) {
    document.getElementById('lembur-holiday-date').value = '';
    document.getElementById('lembur-holiday-name').value = '';
    await loadLemburPageData();
  }
});

document.getElementById('btn-lembur-sync-absen')?.addEventListener('click', async () => {
  const btn = document.getElementById('btn-lembur-sync-absen');
  const { from, to, label } = getLemburMonthBounds(lemburMonth);
  const defaultHtml = '<svg class="lembur-sync-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg><span>Tarik Absen</span>';
  if (btn) {
    btn.disabled = true;
    btn.classList.add('is-syncing');
    btn.innerHTML = '<svg class="lembur-sync-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg><span>Menarik...</span>';
  }
  showLemburAbsenStatus(`Menarik absen & riwayat SPL ${label} dari BP NET...`);
  try {
    const [absenOutcome, histOutcome] = await Promise.allSettled([
      fetch('/api/bp/absen/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to, include_details: false }),
      }),
      fetch('/api/bp/lembur-history/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month: lemburMonth }),
      }),
    ]);
    if (absenOutcome.status !== 'fulfilled') {
      throw absenOutcome.reason || new Error('Network error');
    }
    const res = absenOutcome.value;
    const data = await res.json();
    if (!res.ok) {
      showLemburAbsenStatus(`Gagal: ${data.error || 'Gagal menarik absen.'}`, true);
    } else {
      let splMsg = '';
      if (histOutcome.status === 'fulfilled' && histOutcome.value.ok) {
        try {
          const histData = await histOutcome.value.json();
          splMsg = ` & ${histData.synced_count || 0} SPL`;
        } catch {}
      }
      showLemburAbsenStatus(`${data.synced_count || 0} hari absen${splMsg} (${label}) berhasil disinkronkan.`);
      await loadLemburPageData();
    }
  } catch {
    showLemburAbsenStatus('Terjadi kesalahan jaringan saat menarik absen.', true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove('is-syncing');
      btn.innerHTML = defaultHtml;
    }
  }
});

document.getElementById('btn-lembur-copy-wo-all')?.addEventListener('click', () => {
  const selected = lemburEditorRows.filter((r) => r.selected && !r.already_requested);
  const source = selected.find((r) => String(r.keperluan || '').trim());
  if (!source) {
    showLemburFormFeedback('Isi minimal 1 WO atau Keperluan pada baris terpilih terlebih dahulu.', true);
    return;
  }
  for (const r of selected) {
    r.wo_number = source.wo_number || '';
    r.keperluan = source.keperluan;
  }
  showLemburFormFeedback(`✅ WO & keperluan disalin ke ${selected.length} hari terpilih.`);
  renderLemburReadyCards();
});

document.getElementById('btn-lembur-cancel-active-draft')?.addEventListener('click', async () => {
  const editId = document.getElementById('lembur-edit-id')?.value;
  if (!editId) return;
  const cancelActiveDraft = await showAppConfirm({
    title: 'Hapus Draft?',
    message: `Draft #${editId} akan dibatalkan dan dihapus.`,
    tone: 'danger',
    confirmText: 'Hapus',
    cancelText: 'Batal',
    danger: true
  });
  if (!cancelActiveDraft) return;
  try {
    const res = await fetch(`/api/lembur/${editId}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showLemburFormFeedback(`❌ ${data.error || 'Gagal membatalkan draft.'}`, true);
      return;
    }
    document.getElementById('lembur-edit-id').value = '';
    lemburEditorRows = [];
    showLemburFormFeedback(`Draft #${editId} dibatalkan.`);
    await loadLemburPageData();
  } catch {
    showLemburFormFeedback('❌ Gagal membatalkan draft (gangguan jaringan).', true);
  }
});

document.getElementById('btn-lembur-reset-form')?.addEventListener('click', () => {
  document.getElementById('lembur-edit-id').value = '';
  lemburEditorRows = [];
  showLemburFormFeedback('');
  loadLemburPageData();
});

document.getElementById('btn-lembur-submit-bitrix')?.addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    const saved = await saveLemburEditorToServer();
    document.getElementById('lembur-edit-id').value = '';
    await loadLemburPageData();
    showLemburConfirmModal(() => startLemburAutofill(saved.id, false));
  } catch (err) {
    showLemburFormFeedback(`❌ ${err.message}`, true);
  } finally {
    btn.disabled = false;
  }
});

function initGlobalEventDelegation() {
  document.addEventListener('click', (event) => {
    const uploadLink = event.target.closest('a[href]');
    if (!uploadLink) return;
    // Tautan "Buka ukuran penuh" (screenshot deklarasi/lembur/pengajuan) harus
    // tetap membuka tab baru ukuran asli, bukan Preview Nota.
    if (uploadLink.hasAttribute('data-buka-penuh')) return;
    const localUploadPath = getLocalUploadPath(uploadLink.getAttribute('href') || '');
    if (!localUploadPath) return;
    event.preventDefault();
    event.stopPropagation();
    void openProtectedUploadPreview(localUploadPath);
  }, true);

  document.addEventListener('click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    const stopEl = event.target.closest('[data-stop-prop="1"]');
    if (stopEl && (!actionEl || (actionEl !== stopEl && !stopEl.contains(actionEl)))) {
      return;
    }
    if (!actionEl) return;

    const action = actionEl.dataset.action;
    const arg = actionEl.dataset.arg;
    switch (action) {
      case 'click-el':
        if (actionEl.dataset.target) document.getElementById(actionEl.dataset.target)?.click();
        break;
      case 'trigger-date-badge':
        if (event.target.id !== 'st-date-badge') document.getElementById('st-date-badge')?.click();
        break;
      case 'close-modal':
        if (arg) window.closeModal?.(arg);
        break;
      case 'bulk-select-all':
        window.toggleSelectAllVisibleExpenses?.();
        break;
      case 'bulk-delete':
        window.executeBulkDelete?.();
        break;
      case 'bulk-cancel':
        window.toggleBulkSelectMode?.(false);
        break;
      case 'filter-st-picker':
        if (arg) window.filterStPicker?.(arg);
        break;
      case 'deklarasi-subfilter':
        if (arg) window.setDeklarasiSubFilter?.(arg);
        break;
      case 'pengajuan-subfilter':
        if (arg) window.setPengajuanSubFilter?.(arg);
        break;
      case 'lembur-tab':
        if (arg) window.setLemburSubTab?.(arg);
        break;
      case 'open-outbox':
        window.openOfflineOutboxModal?.(arg || undefined);
        break;
      case 'flush-outbox':
        window.stOffline?.flushOutbox({ manual: true });
        break;
      case 'open-edit-exp':
        if (arg) window.openEditExpenseModal?.(Number(arg));
        break;
      case 'toggle-unlock-st':
        if (arg) window.toggleUnlockSt?.(Number(arg));
        break;
      case 'toggle-all-accordions':
        window.toggleAllDayAccordions?.(arg === 'true');
        break;
      case 'quick-add-exp':
        window.openQuickAddExpense?.(
          actionEl.dataset.date || '',
          actionEl.dataset.planId ? Number(actionEl.dataset.planId) : null
        );
        break;
      case 'select-non-st':
        window.selectNonSt?.();
        break;
      case 'select-active-st':
        if (arg) window.selectActiveSt?.(Number(arg));
        break;
      case 'open-pengajuan-form':
        window.openPengajuanForm?.(null);
        break;
      case 'edit-pengajuan-draft':
        if (arg) window.editPengajuanDraft?.(Number(arg));
        break;
      case 'submit-pengajuan-draft':
        if (arg) window.submitPengajuanDraft?.(Number(arg));
        break;
      case 'delete-pengajuan-draft':
        if (arg) window.deletePengajuanDraft?.(Number(arg));
        break;
      case 'open-pengajuan-detail':
        if (arg) window.openPengajuanDetailSheet?.(Number(arg));
        break;
      case 'detail-edit-pengajuan':
        window.closeModal?.('modal-pengajuan-detail');
        if (arg) window.editPengajuanDraft?.(Number(arg));
        break;
      case 'detail-submit-pengajuan':
        window.closeModal?.('modal-pengajuan-detail');
        if (arg) window.submitPengajuanDraft?.(Number(arg));
        break;
      case 'open-declared-st':
        if (arg) window.openDeclaredStFromPengajuan?.(Number(arg));
        break;
      case 'toggle-pengajuan-zero':
        window.togglePengajuanZeroItems?.(actionEl);
        break;
      case 'refresh-pengajuan-detail':
        if (arg) window.loadPengajuanEssDetail?.(Number(arg), true);
        break;
      case 'nota-preview-relogin':
        window.logoutStUser?.();
        break;
    }
  });

  document.addEventListener('change', (event) => {
    const actionEl = event.target.closest('[data-action="bulk-toggle-exp"]');
    if (!actionEl) return;
    const expId = Number(actionEl.dataset.arg);
    if (!Number.isFinite(expId)) return;
    if (actionEl.checked) selectedExpenseIds.add(expId);
    else selectedExpenseIds.delete(expId);
    updateBulkActionBar();
    renderStHierarchy();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest('[data-action="open-pengajuan-detail"]');
    if (!card) return;
    event.preventDefault();
    const id = Number(card.dataset.arg);
    if (Number.isFinite(id)) window.openPengajuanDetailSheet?.(id);
  });
}

function initClientErrorTelemetry() {
  const sent = new Set();
  const report = (kind, message, source = '', line = 0, col = 0) => {
    if (!window.getStSession?.() || navigator.onLine === false) return;
    const msg = String(message || '').slice(0, 300);
    if (!msg) return;
    const sig = `${kind}:${msg}:${line}`;
    if (sent.has(sig) || sent.size >= 10) return;
    sent.add(sig);
    fetch('/api/client-errors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, message: msg, source: String(source || '').slice(0, 200), line, col }),
    }).catch(() => {});
  };
  window.addEventListener('error', (event) => {
    report('error', event.message || 'Script error', event.filename, event.lineno, event.colno);
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    if (reason?.name === 'AbortError') return;
    report('unhandledrejection', reason?.message || String(reason || 'Unhandled rejection'));
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    initGlobalEventDelegation();
    initClientErrorTelemetry();
    initGlobalModalSwipeGestures();
    restoreLastActivePage();
  });
} else {
  initGlobalEventDelegation();
  initClientErrorTelemetry();
  initGlobalModalSwipeGestures();
  restoreLastActivePage();
}
