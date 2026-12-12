(function (root) {
  'use strict';

  const LIB_URL = './vendor/pdf.min.js?v=20261212.2';
  const WORKER_URL = './vendor/pdf.worker.min.js?v=20261212.2';
  let libPromise = null;

  function injectScript(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[data-pdfjs="1"]`);
      if (existing && existing.dataset.loaded === '1') return resolve();
      const script = existing || document.createElement('script');
      script.src = src;
      script.async = true;
      script.dataset.pdfjs = '1';
      script.onload = () => { script.dataset.loaded = '1'; resolve(); };
      script.onerror = () => reject(new Error('Pustaka pembaca PDF gagal dimuat.'));
      if (!existing) document.head.appendChild(script);
    });
  }

  async function loadPdfJs() {
    if (root.pdfjsLib) return root.pdfjsLib;
    if (libPromise) return libPromise;
    libPromise = (async () => {
      await injectScript(LIB_URL);
      const lib = root.pdfjsLib;
      if (!lib) throw new Error('Pustaka pembaca PDF tidak tersedia.');
      // URL same-origin: CSP `script-src 'self'` (ST app) memblokir worker blob:,
      // jadi jangan memakai createObjectURL untuk workerSrc.
      lib.GlobalWorkerOptions.workerSrc = WORKER_URL;
      return lib;
    })().catch(error => { libPromise = null; throw error; });
    return libPromise;
  }

  async function readBytes(file) {
    // pdf.js "men-transfer" ArrayBuffer ke worker, jadi buffer bisa jadi kosong
    // setelah dipakai. Selalu kirim salinan baru agar render ulang tetap aman.
    if (file && typeof file.arrayBuffer === 'function') return new Uint8Array(await file.arrayBuffer());
    if (file instanceof Uint8Array) return file.slice();
    if (file instanceof ArrayBuffer) return new Uint8Array(file.slice(0));
    throw new Error('Berkas PDF tidak bisa dibaca.');
  }

  function withTimeout(promise, ms, message) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(message)), ms);
      promise.then(
        value => { clearTimeout(timer); resolve(value); },
        error => { clearTimeout(timer); reject(error); }
      );
    });
  }

  async function openDoc(file) {
    const lib = await loadPdfJs();
    const bytes = await readBytes(file);
    return lib.getDocument({
      data: bytes,
      isEvalSupported: false,
      disableAutoFetch: true,
      disableStream: true,
      useSystemFonts: true
    }).promise;
  }

  // Render daftar halaman tertentu dari dokumen yang sudah terbuka.
  async function renderDocPages(doc, numbers, settings) {
    const maxWidth = Number(settings.maxWidth) || 1500;
    const quality = Number(settings.quality) || 0.85;
    const pages = [];
    for (const number of numbers) {
      const page = await doc.getPage(number);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(3, Math.max(1, maxWidth / (base.width || maxWidth)));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const context = canvas.getContext('2d', { alpha: false });
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, viewport, background: '#ffffff' }).promise;
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob(result => result ? resolve(result) : reject(new Error('Halaman PDF gagal diproses.')), 'image/jpeg', quality);
      });
      pages.push({ page: number, blob, width: canvas.width, height: canvas.height });
      canvas.width = 0;
      canvas.height = 0;
      page.cleanup();
    }
    return pages;
  }

  async function renderPagesInner(file, settings) {
    const maxPages = Math.max(1, Math.min(5, Number(settings.maxPages) || 2));
    const doc = await openDoc(file);
    try {
      const numPages = Math.max(1, doc.numPages || 1);
      const requested = Array.isArray(settings.pageNumbers)
        ? [...new Set(settings.pageNumbers.map(Number).filter(n => Number.isInteger(n) && n > 0 && n <= numPages))]
        : null;
      const numbers = (requested && requested.length ? requested : Array.from({ length: Math.min(maxPages, numPages) }, (_, i) => i + 1))
        .sort((a, b) => a - b);
      return await renderDocPages(doc, numbers, settings);
    } finally {
      try { doc.destroy(); } catch (error) { /* ignore */ }
    }
  }

  async function renderPages(file, options) {
    const settings = options || {};
    const timeoutMs = Number(settings.timeoutMs) || 20000;
    return withTimeout(renderPagesInner(file, settings), timeoutMs, 'Halaman PDF terlalu lama diproses.');
  }

  function toFile(blob, baseName, pageNumber) {
    return new File([blob], `${baseName}-hal${pageNumber}.jpg`, { type: 'image/jpeg' });
  }

  async function firstPageFile(file, options) {
    const pages = await renderPages(file, { ...(options || {}), pageNumbers: [1] });
    if (!pages.length) throw new Error('Halaman PDF tidak bisa dirender.');
    const name = String((file && file.name) || 'nota.pdf').replace(/\.pdf$/i, '');
    return toFile(pages[0].blob, name, pages[0].page);
  }

  // Halaman 1 + halaman terakhir: total invoice sering ada di halaman akhir,
  // sedangkan tanggal/merchant di halaman pertama. PDF 1 halaman tetap 1 berkas.
  async function receiptPageFiles(file, options) {
    const settings = options || {};
    const maxPages = Math.max(1, Math.min(3, Number(settings.maxPages) || 2));
    const timeoutMs = Number(settings.timeoutMs) || 25000;
    return withTimeout((async () => {
      const doc = await openDoc(file);
      try {
        const numPages = Math.max(1, doc.numPages || 1);
        const numbers = numPages > 1 && maxPages > 1 ? [1, numPages] : [1];
        const pages = await renderDocPages(doc, numbers, settings);
        const name = String((file && file.name) || 'nota.pdf').replace(/\.pdf$/i, '');
        return pages.map(page => toFile(page.blob, name, page.page));
      } finally {
        try { doc.destroy(); } catch (error) { /* ignore */ }
      }
    })(), timeoutMs, 'Halaman PDF terlalu lama diproses.');
  }

  const api = { loadPdfJs, renderPages, firstPageFile, receiptPageFiles };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.ReceiptPdfRender = api;
})(typeof window !== 'undefined' ? window : null);
