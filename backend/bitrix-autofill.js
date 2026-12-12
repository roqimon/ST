import { chromium } from 'playwright';
import path from 'path';
import fs from 'fs';
import { authenticateBP, extractAuthenticatedBitrixUserId } from './bp-sync.js';
import { ensureReceiptUpright } from './receipt-orientation.js';

const BASE_URL = 'https://apps.binapertiwi.co.id';

const CATEGORY_MAP = {
  UPD: { cat: 'Upah Perjalanan Dinas', prefix: 'upd', addFn: 'addUpd' },
  'Upah Perjalanan Dinas': { cat: 'Upah Perjalanan Dinas', prefix: 'upd', addFn: 'addUpd' },
  Hotel: { cat: 'Hotel', prefix: 'hotel', addFn: 'addHotel' },
  Laundry: { cat: 'Hotel', prefix: 'hotel', addFn: 'addHotel' },
  Ticket: { cat: 'Ticket', prefix: 'ticket', addFn: 'addTicket' },
  Tiket: { cat: 'Ticket', prefix: 'ticket', addFn: 'addTicket' },
  Wrapping: { cat: 'Ticket', prefix: 'ticket', addFn: 'addTicket' },
  'Airport Tax': { cat: 'Airport Tax', prefix: 'atax', addFn: 'addTax' },
  Makan: { cat: 'Makan', prefix: 'makan', addFn: 'addMakan' },
  'Cuci Mobil': { cat: 'Taxi', prefix: 'taxi', addFn: 'addTaxi' },
  Taxi: { cat: 'Taxi', prefix: 'taxi', addFn: 'addTaxi' },
  Tol: { cat: 'Taxi', prefix: 'taxi', addFn: 'addTaxi' },
  Parkir: { cat: 'Taxi', prefix: 'taxi', addFn: 'addTaxi' },
  Fuel: { cat: 'Fuel', prefix: 'bbm', addFn: 'addBbm' },
};

/**
 * Mengelompokkan tanggal unik dari pengeluaran (maksimal 1 WO per tanggal, tanpa tanggal dobel),
 * lalu menggabungkan hari berurutan dengan WO yang sama.
 */
export function buildMergedTrips(rows) {
  const byDate = new Map();

  for (const r of rows) {
    const dateStr = (r.date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
    const d = new Date(`${dateStr}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) continue;

    const wo = (r.wo_number && String(r.wo_number).trim()) ? String(r.wo_number).trim() : '0';
    if (!byDate.has(dateStr)) {
      byDate.set(dateStr, { date: d, wo });
    } else if (byDate.get(dateStr).wo === '0' && wo !== '0') {
      byDate.get(dateStr).wo = wo;
    }
  }

  if (byDate.size === 0) return [];

  const sortedDays = Array.from(byDate.values()).sort((a, b) => a.date - b.date);
  const merged = [];
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;

  for (const item of sortedDays) {
    const last = merged[merged.length - 1];
    if (last && last.wo === item.wo && (item.date - last.end) <= ONE_DAY_MS) {
      last.end = item.date;
    } else {
      merged.push({ start: item.date, end: item.date, wo: item.wo });
    }
  }

  return merged.map((m) => ({
    startIso: m.start.toISOString().split('T')[0],
    endIso: m.end.toISOString().split('T')[0],
    startDmy: formatDmy(m.start),
    endDmy: formatDmy(m.end),
    woNumbers: m.wo,
  }));
}

function formatDmy(d) {
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function formatIsoToDmy(iso) {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

export function parseCookieHeader(cookieHeader) {
  if (!cookieHeader) return [];
  return cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const idx = part.indexOf('=');
      if (idx === -1) return null;
      return {
        name: part.slice(0, idx).trim(),
        value: part.slice(idx + 1).trim(),
        domain: 'apps.binapertiwi.co.id',
        path: '/',
      };
    })
    .filter(Boolean);
}

/**
 * Menjalankan headless Playwright untuk mengisi form deklarasi Bitrix24.
 */
const FALLBACK_SUBCATEGORIES = new Set(['fuel', 'cuci mobil', 'tol', 'parkir']);

function formatDeklarasiKeterangan(rawKet, woContext, category = '') {
  let ket = (rawKet || '').trim();
  if (/^bulk\s+upah\s+perjalanan\s+dinas(\s*\(\d+\s*hari\))?$/i.test(ket)) {
    ket = 'Perjalanan Dinas';
  } else if (/^split\s+hotel(\s*\(\d+\s*hari\))?$/i.test(ket)) {
    ket = 'Penginapan Hotel';
  }
  if (!ket && category && FALLBACK_SUBCATEGORIES.has(category.trim().toLowerCase())) {
    ket = category.trim();
  }
  if (ket && woContext) return `${ket} - ${woContext}`;
  return ket || woContext;
}

/**
 * Memilih Lokasi dan menunggu opsi Detail Lokasi & Work Schedule termuat via AJAX Bitrix24.
 */
async function selectTripLokasiAndDetail(page, idx, lokasi) {
  if (!lokasi) return;

  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      await page.locator(`#tripLokasi_${idx}`).selectOption('').catch(() => {});
      await page.waitForTimeout(150);
    }

    await page.locator(`#tripLokasi_${idx}`).selectOption(lokasi).catch(() => {});

    // Tunggu sampai AJAX getWSDetail selesai mengisi opsi #tripDetail_{idx}
    await page.waitForFunction(
      (rowIdx) => {
        const el = document.querySelector(`#tripDetail_${rowIdx}`);
        if (!el || el.options.length === 0) return false;
        const overlay = document.querySelector('.bx-viewer-overlay');
        return !overlay || window.getComputedStyle(overlay).display === 'none';
      },
      idx,
      { timeout: 10000 }
    ).catch(() => {});

    const detailVal = await page.evaluate((rowIdx) => {
      const el = document.querySelector(`#tripDetail_${rowIdx}`);
      if (!el) return '';
      const valid = Array.from(el.options).find((o) => o.value && o.value.trim() !== '');
      return valid ? valid.value : '';
    }, idx).catch(() => '');

    if (!detailVal) continue;

    await page.locator(`#tripDetail_${idx}`).selectOption(detailVal).catch(() => {});

    // Tunggu sampai AJAX getWSSchedule selesai agar tidak bertabrakan dengan baris berikutnya
    await page.waitForFunction(
      (rowIdx) => {
        const overlay = document.querySelector('.bx-viewer-overlay');
        const overlayHidden = !overlay || window.getComputedStyle(overlay).display === 'none';
        const label = document.querySelector(`#tripScheduleLabel_${rowIdx}`);
        const hidden = document.querySelector(`#tripSchedule_${rowIdx}`);
        const hasSchedule = (label && label.textContent.trim() !== '') || (hidden && hidden.value.trim() !== '');
        return overlayHidden && hasSchedule;
      },
      idx,
      { timeout: 10000 }
    ).catch(() => {});

    const isFilled = await page.evaluate((rowIdx) => {
      const detailEl = document.querySelector(`#tripDetail_${rowIdx}`);
      return Boolean(detailEl && detailEl.value && detailEl.value.trim() !== '');
    }, idx).catch(() => false);

    if (isFilled) return;
  }
}

const IDLE_BROWSER_TIMEOUT_MS = 3 * 60 * 1000;
let sharedBrowser = null;
let browserLaunchPromise = null;
let idleCloseTimer = null;
let activeBrowserContexts = 0;

function clearIdleBrowserTimer() {
  if (idleCloseTimer) {
    clearTimeout(idleCloseTimer);
    idleCloseTimer = null;
  }
}

export function scheduleIdleBrowserClose() {
  clearIdleBrowserTimer();
  if (activeBrowserContexts > 0) return;
  idleCloseTimer = setTimeout(() => {
    if (activeBrowserContexts > 0) return;
    closeSharedBrowser().catch((err) => {
      console.warn('[Playwright] Gagal menutup idle browser:', err.message);
    });
  }, IDLE_BROWSER_TIMEOUT_MS);
  if (typeof idleCloseTimer.unref === 'function') idleCloseTimer.unref();
}

async function openTrackedContext(browser, cookieStr = '') {
  clearIdleBrowserTimer();
  activeBrowserContexts++;
  try {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const cookieList = parseCookieHeader(cookieStr);
    if (cookieList.length > 0) {
      await ctx.addCookies(cookieList);
    }
    return ctx;
  } catch (err) {
    activeBrowserContexts = Math.max(0, activeBrowserContexts - 1);
    scheduleIdleBrowserClose();
    throw err;
  }
}

async function closeTrackedContext(ctx) {
  if (!ctx) return;
  try {
    await ctx.close().catch(() => {});
  } finally {
    activeBrowserContexts = Math.max(0, activeBrowserContexts - 1);
    scheduleIdleBrowserClose();
  }
}

export async function getSharedBrowser() {
  clearIdleBrowserTimer();
  if (sharedBrowser && sharedBrowser.isConnected()) {
    return sharedBrowser;
  }
  if (!browserLaunchPromise) {
    browserLaunchPromise = chromium
      .launch({ headless: true, args: ['--disable-dev-shm-usage'] })
      .then((browser) => {
        sharedBrowser = browser;
        browser.on('disconnected', () => {
          if (sharedBrowser === browser) sharedBrowser = null;
          clearIdleBrowserTimer();
        });
        return browser;
      })
      .finally(() => {
        browserLaunchPromise = null;
      });
  }
  return browserLaunchPromise;
}

export async function closeSharedBrowser() {
  clearIdleBrowserTimer();
  if (browserLaunchPromise) {
    try {
      await browserLaunchPromise;
    } catch {
      // Abaikan error saat launch yang gagal
    }
  }
  if (sharedBrowser) {
    const browser = sharedBrowser;
    sharedBrowser = null;
    try {
      await browser.close();
    } catch {
      // Browser mungkin sudah tertutup
    }
  }
}

export async function runBitrixAutofill({ st, dailyPlans, expenses, cookies, username = '', password = '', accountId, userDept = '', uploadsDir, onProgress, steppedScreenshots = false, autoSubmit = false }) {
  const log = (msg) => {
    if (onProgress) onProgress(msg);
  };

  if (!cookies && (!username || !password)) {
    throw new Error('AUTH_EXPIRED: Cookie sesi Bitrix24 belum tersedia. Silakan sinkronisasi/login terlebih dahulu.');
  }

  const mergedTrips = buildMergedTrips(expenses);
  const screenshotDir = path.join(uploadsDir, 'screenshots');
  if (!fs.existsSync(screenshotDir)) fs.mkdirSync(screenshotDir, { recursive: true });

  log('Menyiapkan browser headless...');
  const browser = await getSharedBrowser();
  let context = null;
  let activeCookies = cookies || '';
  let refreshedCookies = null;

  try {
    if (!activeCookies && username && password) {
      log('Login ke Bitrix24...');
      activeCookies = await authenticateBP(username, password, accountId);
      refreshedCookies = activeCookies;
    }
    context = await openTrackedContext(browser, activeCookies);

    let page = await context.newPage();
    page.on('dialog', (dialog) => dialog.accept().catch(() => {}));

    const targetUrl = st.ess_form_id
      ? `${BASE_URL}/ess/form_deklarasidinas.php?id=${st.ess_form_id}`
      : `${BASE_URL}/ess/list_deklarasidinas.php`;

    log(`Membuka halaman deklarasi Bitrix24...`);
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

    let html = await page.content();
    if (!accountId || extractAuthenticatedBitrixUserId(html) !== accountId) {
      if (!username || !password) {
        throw new Error('AUTH_EXPIRED: Sesi Bitrix24 sudah kedaluwarsa. Silakan Sync ulang terlebih dahulu.');
      }
      log('Sesi Bitrix24 kedaluwarsa, melakukan re-login otomatis...');
      activeCookies = await authenticateBP(username, password, accountId);
      refreshedCookies = activeCookies;
      await closeTrackedContext(context);
      context = await openTrackedContext(browser, activeCookies);
      page = await context.newPage();
      page.on('dialog', (dialog) => dialog.accept().catch(() => {}));
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      html = await page.content();
      if (!accountId || extractAuthenticatedBitrixUserId(html) !== accountId) {
        throw new Error('AUTH_EXPIRED: Sesi Bitrix24 sudah kedaluwarsa. Silakan Sync ulang terlebih dahulu.');
      }
    }

    // 0. Bersihkan baris lama jika form pernah disubmit sebelumnya (mis. status DECLINED)
    log('Membersihkan isian form sebelumnya (jika ada)...');
    await page.evaluate(() => {
      const sections = [
        { trPrefix: 'trTrip_id', removeFn: 'removeTrip' },
        { trPrefix: 'trTax_id', removeFn: 'removeTax' },
        { trPrefix: 'trBbm_id', removeFn: 'removeBbm' },
        { trPrefix: 'trHotel_id', removeFn: 'removeHotel' },
        { trPrefix: 'trMakan_id', removeFn: 'removeMakan' },
        { trPrefix: 'trTaxi_id', removeFn: 'removeTaxi' },
        { trPrefix: 'trTicket_id', removeFn: 'removeTicket' },
        { trPrefix: 'trUpd_id', removeFn: 'removeUpd' },
      ];
      for (const { trPrefix, removeFn } of sections) {
        for (let guard = 0; guard < 100; guard++) {
          const rows = document.querySelectorAll(`tr[id^="${trPrefix}"]`);
          if (rows.length <= 1) break;
          const beforeCount = rows.length;
          if (typeof window[removeFn] === 'function') {
            window[removeFn]();
          }
          if (document.querySelectorAll(`tr[id^="${trPrefix}"]`).length >= beforeCount) {
            rows[rows.length - 1].remove();
          }
        }
      }

      // Reset Trip baris 0
      ['tripStart_0', 'tripEnd_0'].forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        if (el._flatpickr && typeof el._flatpickr.clear === 'function') {
          el._flatpickr.clear();
        }
        el.value = '';
      });
      const lok0 = document.getElementById('tripLokasi_0');
      if (lok0) lok0.value = '';
      const det0 = document.getElementById('tripDetail_0');
      if (det0) det0.innerHTML = '';
      const sch0 = document.getElementById('tripSchedule_0');
      if (sch0) sch0.value = '';
      const schLbl0 = document.getElementById('tripScheduleLabel_0');
      if (schLbl0) schLbl0.textContent = '';

      // Reset semua kategori pengeluaran baris 0
      const prefixes = ['atax', 'bbm', 'hotel', 'makan', 'taxi', 'ticket', 'upd'];
      for (const p of prefixes) {
        const nilaiEl = document.getElementById(`${p}Nilai_0`);
        if (nilaiEl) {
          if (window.AutoNumeric && typeof window.AutoNumeric.getAutoNumericElement === 'function') {
            const an = window.AutoNumeric.getAutoNumericElement(nilaiEl);
            if (an) an.set(0);
          }
          nilaiEl.value = '0';
          nilaiEl.dispatchEvent(new Event('input', { bubbles: true }));
          nilaiEl.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const ketEl = document.getElementById(`${p}Keterangan_0`);
        if (ketEl) {
          ketEl.value = '';
          ketEl.removeAttribute('required');
        }
        const tglEl = document.getElementById(`${p}Tanggal_0`);
        if (tglEl) {
          if (tglEl._flatpickr && typeof tglEl._flatpickr.clear === 'function') {
            tglEl._flatpickr.clear();
          }
          tglEl.value = '';
          tglEl.removeAttribute('required');
        }
        const fileEl = document.getElementById(`${p}File_0`);
        if (fileEl) {
          fileEl.value = '';
          fileEl.removeAttribute('required');
        }
        const nomEl = document.getElementById(`${p}Nomor_0`);
        if (nomEl) {
          nomEl.value = '';
          nomEl.removeAttribute('required');
        }
      }

      // Bersihkan required pada input tersembunyi/legacy (mis. tol, kendaraan, kompensasi, fiskal, FILE_*)
      ['tolTanggal', 'kendaraanTanggal', 'kompensasiTanggal', 'fiskalTanggal'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.removeAttribute('required');
      });
      document.querySelectorAll('input[id^="FILE_"]').forEach((el) => el.removeAttribute('required'));

      if (typeof window.updateTotalNilaiNew === 'function') {
        window.updateTotalNilaiNew();
      }
    });

    // 1. Isi Detail Perjalanan (deduplikasi tanggal)
    log(`Mengisi ${mergedTrips.length} baris Detail Perjalanan...`);
    const resolvedLokasi = await page.evaluate((dept) => {
      const el = document.querySelector('#tripLokasi_0');
      if (!el) return '';
      const opts = Array.from(el.options).map(o => o.value).filter(Boolean);
      const upperDept = (dept || '').toUpperCase();
      return opts.find(v => upperDept.includes(v.toUpperCase())) || opts[0] || '';
    }, userDept).catch(() => '');

    for (let i = 0; i < mergedTrips.length; i++) {
      const trip = mergedTrips[i];
      if (i > 0) {
        await page.evaluate(() => typeof addTrip === 'function' && addTrip());
        await page.locator(`#tripLokasi_${i}`).waitFor({ state: 'attached', timeout: 5000 }).catch(() => {});
      }
      await page.locator(`#tripStart_${i}`).fill(trip.startDmy).catch(() => {});
      await page.locator(`#tripEnd_${i}`).fill(trip.endDmy).catch(() => {});
      await selectTripLokasiAndDetail(page, i, resolvedLokasi);
    }

    // 2. Isi Rincian Pengeluaran
    log(`Mengisi ${expenses.length} baris pengeluaran...`);
    const prefixCounts = {};
    for (const exp of expenses) {
      const mapping = CATEGORY_MAP[exp.category] || CATEGORY_MAP.Taxi;
      const idx = prefixCounts[mapping.prefix] || 0;
      prefixCounts[mapping.prefix] = idx + 1;

      if (idx > 0) {
        await page.evaluate((fnName) => {
          if (typeof window[fnName] === 'function') window[fnName]();
        }, mapping.addFn);
      }

      const dmy = formatIsoToDmy(exp.date);
      await page.locator(`#${mapping.prefix}Tanggal_${idx}`).fill(dmy).catch(() => {});
      const nilaiLocator = page.locator(`#${mapping.prefix}Nilai_${idx}`);
      await nilaiLocator.fill(String(exp.amount || 0)).catch(() => {});
      await nilaiLocator.dispatchEvent('change').catch(() => {});
      await nilaiLocator.dispatchEvent('blur').catch(() => {});

      const woDetail = [exp.wo_job_description, exp.wo_unit_model, exp.wo_serial_number].filter(Boolean).join(' ');
      const woContext = [woDetail, exp.wo_customer].filter(Boolean).join(' - ');
      const finalKeterangan = formatDeklarasiKeterangan(exp.keterangan, woContext, exp.category);
      if (finalKeterangan) {
        await page.locator(`#${mapping.prefix}Keterangan_${idx}`).fill(finalKeterangan).catch(() => {});
      }
      const woValue = (exp.wo_number && String(exp.wo_number).trim()) ? String(exp.wo_number).trim() : '0';
      await page.locator(`#${mapping.prefix}Nomor_${idx}`).fill(woValue).catch(() => {});
      if (mapping.prefix !== 'upd' && exp.receipt_path) {
        const absReceipt = path.join(uploadsDir, path.basename(exp.receipt_path));
        if (fs.existsSync(absReceipt)) {
          // Deklarasi = titik unggah ke BP NET: di sini posisi nota dipastikan
          // tegak dan EXIF-nya dibakar, karena viewer BP belum tentu menghormati
          // EXIF. Tidak realtime — job ini memang berjalan di latar belakang.
          await ensureReceiptUpright(absReceipt).catch(() => {});
          await page.locator(`#${mapping.prefix}File_${idx}`).setInputFiles(absReceipt).catch(() => {});
        }
      }
    }

    // Pastikan semua kolom Nomor WO (termasuk baris default seperti Airport Tax, Makan, Tiket) yang kosong terisi '0'
    // serta pastikan baris kategori dengan Nilai 0/kosong tidak menyimpan atribut required (mis. ataxTanggal_0)
    await page.evaluate(() => {
      document.querySelectorAll('input[id*="Nomor_"]').forEach((el) => {
        if (!el.value || !el.value.trim()) {
          el.value = '0';
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });

      const prefixes = ['atax', 'bbm', 'hotel', 'makan', 'taxi', 'ticket', 'upd'];
      for (const p of prefixes) {
        document.querySelectorAll(`input[id^="${p}Nilai_"]`).forEach((nilaiEl) => {
          const idx = nilaiEl.id.slice(`${p}Nilai_`.length);
          const numericVal = Number(String(nilaiEl.value || '').replace(/,/g, '').trim() || '0');
          if (!numericVal) {
            [`${p}Tanggal_${idx}`, `${p}File_${idx}`, `${p}Keterangan_${idx}`].forEach((fieldId) => {
              const target = document.getElementById(fieldId);
              if (target) target.removeAttribute('required');
            });
          }
        });
      }
      document.querySelectorAll('input[id^="FILE_"]').forEach((el) => el.removeAttribute('required'));
      if (typeof window.updateTotalNilaiNew === 'function') {
        window.updateTotalNilaiNew();
      }
    });

    // 3. Simpan screenshot bukti sebelum/sesudah submit (full dari atas sampai bawah)
    await page.setViewportSize({ width: 1600, height: 900 });
    const contentWidth = await page.evaluate(() => {
      const sidebarSelectors = [
        '#left-panel',
        '.bx-layout-inner-left',
        '.menu-items-block',
        '#menu-items-block',
        '.b24-app-menu',
      ];
      sidebarSelectors.forEach((sel) => {
        document.querySelectorAll(sel).forEach((el) => {
          el.style.display = 'none';
        });
      });
      document.querySelectorAll('td').forEach((td) => {
        if (td.style.whiteSpace === 'nowrap') td.style.whiteSpace = 'normal';
      });
      document.querySelectorAll('div, main, form, section').forEach((el) => {
        const style = window.getComputedStyle(el);
        if (style.overflowY === 'auto' || style.overflowY === 'scroll' || el.scrollHeight > el.clientHeight + 20) {
          el.style.overflow = 'visible';
          el.style.overflowY = 'visible';
          el.style.height = 'auto';
          el.style.maxHeight = 'none';
        }
        if (el.scrollLeft) el.scrollLeft = 0;
      });
      window.scrollTo(0, 0);
      return Math.max(1600, document.documentElement.scrollWidth + 40);
    });
    if (contentWidth > 1600) {
      await page.setViewportSize({ width: Math.min(contentWidth, 2400), height: 900 });
    }
    await page.waitForTimeout(300);

    const shotName = `deklarasi_st_${st.id}_${Date.now()}.jpg`;
    const shotPath = path.join(screenshotDir, shotName);
    await page.screenshot({ path: shotPath, type: 'jpeg', quality: 82, fullPage: true });

    if (autoSubmit) {
      const preSubmitInvalid = await page.evaluate(() => {
        const form = document.getElementById('newDinas') || document.querySelector('form');
        if (!form || form.checkValidity()) return [];
        form.reportValidity();
        return Array.from(form.querySelectorAll(':invalid')).map((el) => ({
          id: el.id || el.name || 'unknown',
          message: el.validationMessage || 'Field wajib diisi',
        }));
      });

      if (preSubmitInvalid.length > 0) {
        await page.waitForTimeout(300);
        await page.screenshot({ path: shotPath, type: 'jpeg', quality: 82, fullPage: true });
        const detail = preSubmitInvalid.slice(0, 3).map((f) => `${f.id} (${f.message})`).join(', ');
        const err = new Error(`Validasi form Bitrix24 gagal sebelum submit: ${detail}`);
        err.screenshotUrl = `/uploads/screenshots/${shotName}`;
        throw err;
      }

      log('Mengirim (Submit) deklarasi ke Bitrix24...');
      const submitBtn = page.locator('button[type="submit"], input[type="submit"], #btnSubmit, .btn-submit').first();
      const navPromise = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => null);
      await submitBtn.click({ timeout: 10000 });
      await navPromise;
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(1500);
      await page.screenshot({ path: shotPath, type: 'jpeg', quality: 82, fullPage: true });

      const postHtml = await page.content();
      if (postHtml.includes('USER_LOGIN') && postHtml.includes('USER_PASSWORD')) {
        const err = new Error('AUTH_EXPIRED: Sesi Bitrix24 kedaluwarsa saat submit. Silakan Sync ulang terlebih dahulu.');
        err.screenshotUrl = `/uploads/screenshots/${shotName}`;
        throw err;
      }

      const postState = await page.evaluate(() => {
        const form = document.getElementById('newDinas');
        const submitEl = document.querySelector('input[type="submit"][name="save"], button[type="submit"], input[type="submit"]');
        const invalidFields = form
          ? Array.from(form.querySelectorAll(':invalid')).map((el) => ({
              id: el.id || el.name || 'unknown',
              message: el.validationMessage || 'Invalid',
            }))
          : [];
        const errTexts = Array.from(document.querySelectorAll('.errortext, .bx-error, .alert-danger'))
          .map((el) => (el.textContent || '').trim())
          .filter(Boolean);
        return {
          stillOnDeklarasiForm: window.location.pathname.includes('form_deklarasidinas.php'),
          hasSubmitButton: Boolean(submitEl && form && form.contains(submitEl)),
          invalidFields,
          errTexts,
        };
      });

      if (postState.stillOnDeklarasiForm && postState.hasSubmitButton) {
        const reasons = [];
        if (postState.invalidFields.length > 0) {
          reasons.push(postState.invalidFields.slice(0, 3).map((f) => `${f.id}: ${f.message}`).join(', '));
        }
        if (postState.errTexts.length > 0) {
          reasons.push(postState.errTexts.slice(0, 2).join('; '));
        }
        const suffix = reasons.length > 0 ? ` (${reasons.join(' | ')})` : ' (form masih menampilkan tombol Submit).';
        const err = new Error(`Gagal submit deklarasi ke Bitrix24${suffix}`);
        err.screenshotUrl = `/uploads/screenshots/${shotName}`;
        throw err;
      }
    }

    const steppedUrls = [];
    if (steppedScreenshots) {
      await page.setViewportSize({ width: 1600, height: 900 });
      await page.evaluate(() => {
        const selectors = [
          '#left-panel',
          '.bx-layout-inner-left',
          '.menu-items-block',
          '#menu-items-block',
          '.b24-app-menu',
        ];
        selectors.forEach((sel) => {
          document.querySelectorAll(sel).forEach((el) => {
            el.style.display = 'none';
          });
        });
      });
      const ts = Date.now();
      const scrollInfo = await page.evaluate(() => {
        const candidates = [document.scrollingElement || document.documentElement, ...document.querySelectorAll('div, main, form')];
        let maxScroll = (document.scrollingElement || document.documentElement).scrollHeight - (document.scrollingElement || document.documentElement).clientHeight;
        for (const el of candidates) {
          const diff = el.scrollHeight - el.clientHeight;
          if (diff > maxScroll) maxScroll = diff;
        }
        return { maxScroll: Math.max(0, maxScroll) };
      });
      const steps = [0, 0.33, 0.66, 1];
      for (let i = 0; i < steps.length; i++) {
        const targetY = Math.round(scrollInfo.maxScroll * steps[i]);
        await page.evaluate((y) => {
          const candidates = [document.scrollingElement || document.documentElement, ...document.querySelectorAll('div, main, form')];
          let best = document.scrollingElement || document.documentElement;
          let maxScroll = best.scrollHeight - best.clientHeight;
          for (const el of candidates) {
            const diff = el.scrollHeight - el.clientHeight;
            if (diff > maxScroll) {
              maxScroll = diff;
              best = el;
            }
          }
          best.scrollTop = y;
          best.scrollLeft = 0;
          document.querySelectorAll('div, main, form, table').forEach((el) => {
            if (el.scrollLeft) el.scrollLeft = 0;
          });
          window.scrollTo(0, y);
        }, targetY);
        await page.waitForTimeout(300);
        const stepName = `deklarasi_st_${st.id}_${ts}_step${i + 1}.jpg`;
        await page.screenshot({ path: path.join(screenshotDir, stepName), type: 'jpeg', quality: 82, fullPage: false });
        steppedUrls.push(`/uploads/screenshots/${stepName}`);
      }
    }

    log('Pengisian form selesai. Screenshot bukti tersimpan.');

    return {
      mergedTripsCount: mergedTrips.length,
      expensesCount: expenses.length,
      screenshotUrl: `/uploads/screenshots/${shotName}`,
      steppedScreenshots: steppedUrls,
      refreshedCookies,
    };
  } finally {
    await closeTrackedContext(context);
  }
}

async function prepareFullPageScreenshotLayout(page) {
  const contentWidth = await page.evaluate(() => {
    const sidebarSelectors = [
      '#left-panel',
      '.bx-layout-inner-left',
      '.menu-items-block',
      '#menu-items-block',
      '.b24-app-menu',
    ];
    sidebarSelectors.forEach((sel) => {
      document.querySelectorAll(sel).forEach((el) => {
        el.style.display = 'none';
      });
    });
    document.querySelectorAll('td').forEach((td) => {
      if (td.style.whiteSpace === 'nowrap') td.style.whiteSpace = 'normal';
    });
    document.querySelectorAll('div, main, form, section').forEach((el) => {
      const style = window.getComputedStyle(el);
      if (style.overflowY === 'auto' || style.overflowY === 'scroll' || el.scrollHeight > el.clientHeight + 20) {
        el.style.overflow = 'visible';
        el.style.overflowY = 'visible';
        el.style.height = 'auto';
        el.style.maxHeight = 'none';
      }
      if (el.scrollLeft) el.scrollLeft = 0;
    });
    window.scrollTo(0, 0);
    return Math.max(1600, document.documentElement.scrollWidth + 40);
  });
  if (contentWidth > 1600) {
    await page.setViewportSize({ width: Math.min(contentWidth, 2400), height: 900 });
  }
  await page.waitForTimeout(300);
}

/**
 * Menjalankan headless Playwright untuk mengisi form Pengajuan ST (/ess/form_pengajuandinas.php?id=0).
 */
export async function runBitrixPengajuanAutofill({ pengajuan, cookies, username = '', password = '', accountId, uploadsDir, onProgress, autoSubmit = false }) {
  const log = (msg) => {
    if (onProgress) onProgress(msg);
  };

  if (!cookies && (!username || !password)) {
    throw new Error('AUTH_EXPIRED: Cookie sesi Bitrix24 belum tersedia. Silakan sinkronisasi/login terlebih dahulu.');
  }

  let extra = {};
  if (pengajuan.extra_fields_json) {
    try { extra = JSON.parse(pengajuan.extra_fields_json) || {}; } catch {}
  }

  const screenshotDir = path.join(uploadsDir, 'screenshots');
  if (!fs.existsSync(screenshotDir)) fs.mkdirSync(screenshotDir, { recursive: true });

  log('Menyiapkan browser headless...');
  const browser = await getSharedBrowser();
  let context = null;
  let activeCookies = cookies || '';
  let refreshedCookies = null;

  try {
    if (!activeCookies && username && password) {
      log('Login ke Bitrix24...');
      activeCookies = await authenticateBP(username, password, accountId);
      refreshedCookies = activeCookies;
    }
    context = await openTrackedContext(browser, activeCookies);

    let page = await context.newPage();
    page.on('dialog', async (dialog) => {
      try { await dialog.accept(); } catch {}
    });

    const targetUrl = `${BASE_URL}/ess/form_pengajuandinas.php?id=0`;
    log('Membuka form Pengajuan ST Bitrix24...');
    await page.goto(targetUrl, { waitUntil: 'networkidle', timeout: 45000 }).catch(async () => {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    });

    if (!accountId || extractAuthenticatedBitrixUserId(await page.content()) !== accountId) {
      if (!username || !password) {
        throw new Error('AUTH_EXPIRED: Sesi login Bitrix24 kedaluwarsa. Silakan Sync ulang akun BP Anda.');
      }
      log('Sesi Bitrix24 kedaluwarsa, melakukan re-login otomatis...');
      activeCookies = await authenticateBP(username, password, accountId);
      refreshedCookies = activeCookies;
      await closeTrackedContext(context);
      context = await openTrackedContext(browser, activeCookies);
      page = await context.newPage();
      page.on('dialog', async (dialog) => {
        try { await dialog.accept(); } catch {}
      });
      await page.goto(targetUrl, { waitUntil: 'networkidle', timeout: 45000 }).catch(async () => {
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
      });
      if (!accountId || extractAuthenticatedBitrixUserId(await page.content()) !== accountId) {
        throw new Error('AUTH_EXPIRED: Sesi login Bitrix24 kedaluwarsa. Silakan Sync ulang akun BP Anda.');
      }
    }

    const pageBodyText = await page.locator('body').innerText().catch(() => '');
    if (/Akses Ditolak/i.test(pageBodyText) || /Ada Deklarasi Surat Tugas yang belum anda selesaikan/i.test(pageBodyText)) {
      throw new Error('BLOCKED_BY_BPNET: Akses Ditolak! Ada Deklarasi Surat Tugas yang belum Anda selesaikan / belum clear di SAP.');
    }

    const fillField = async (selector, val) => {
      const strVal = val === undefined || val === null ? '' : String(val);
      const loc = page.locator(selector).first();
      if ((await loc.count()) === 0) return { filled: false, reason: 'missing' };
      const state = await loc.evaluate((el) => ({
        disabled: Boolean(el.disabled),
        readOnly: Boolean(el.readOnly),
        value: el.value ?? '',
      })).catch(() => null);
      if (!state) return { filled: false, reason: 'missing' };
      if (state.disabled) return { filled: false, reason: 'disabled', currentValue: state.value };
      if (state.readOnly) return { filled: false, reason: 'readonly', currentValue: state.value };

      await loc.fill(strVal);
      await loc.evaluate((el) => {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
      }).catch(() => {});
      return { filled: true };
    };

    const selectField = async (selector, val) => {
      if (!val) return;
      const loc = page.locator(selector).first();
      if ((await loc.count()) === 0) return;
      await loc.selectOption(String(val)).catch(async () => {
        await loc.selectOption({ label: String(val) }).catch(() => {});
      });
      await loc.evaluate((el) => {
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }).catch(() => {});
    };

    log('Mengisi data identitas, tanggal & tujuan dinas...');
    if (extra.nohp) await fillField('#nohp, input[name="nohp"]', extra.nohp);
    await fillField('#tanggalMulai, input[name="tanggalMulai"]', formatIsoToDmy(pengajuan.start_date));
    await fillField('#tanggalSelesai, input[name="tanggalSelesai"]', formatIsoToDmy(pengajuan.end_date));
    await fillField('#keperluan, input[name="keperluan"], textarea[name="keperluan"]', pengajuan.keperluan || '');
    await fillField('#location, input[name="location"]', pengajuan.lokasi || pengajuan.customer || '');

    log('Mengisi klasifikasi lokasi, akomodasi & transportasi...');
    await selectField('#wilayah, select[name="wilayah"]', extra.wilayah);
    await selectField('#stay, select[name="stay"]', extra.stay);
    await selectField('#activity, select[name="activity"]', extra.activity);
    if (extra.wilayah && extra.activity) {
      // Bitrix calcUpd() memanggil AJAX getUpd secara asinkron saat wilayah & activity dipilih
      await page.waitForFunction(() => {
        const el = document.querySelector('#updharga');
        if (!el) return true;
        const clean = String(el.value || '').replace(/[^0-9]/g, '');
        return Number(clean) > 0;
      }, { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(250);
    }
    await selectField('#statusPerjalanan, select[name="statusPerjalanan"]', extra.statusPerjalanan);
    await selectField('#jenistransportasi, select[name="jenistransportasi"]', extra.jenistransportasi);
    await page.waitForTimeout(300);

    // Detail transportasi di-populate oleh JS Bitrix (selectDetail) setelah jenistransportasi dipilih
    const detLoc = page.locator('#detailtransportasi, select[name="detailtransportasi"]').first();
    if ((await detLoc.count()) > 0 && extra.detailtransportasi) {
      const targetDet = String(extra.detailtransportasi).trim().toLowerCase();
      await detLoc.evaluate((sel, target) => {
        const opts = Array.from(sel.options || []).filter((o) => o.value && !o.disabled && !/^--/.test(o.textContent.trim()));
        const aliasMap = {
          'mobil dinas': 'mobil',
          'kendaraan pribadi': 'mobil',
          'bus': 'mobil',
          'travel': 'van',
          'kereta api': 'kereta',
          'kapal laut': 'kapal',
        };
        const mapped = aliasMap[target] || target;
        let match = opts.find((o) => o.value.toLowerCase() === mapped || o.textContent.trim().toLowerCase() === mapped);
        if (!match) {
          match = opts.find((o) => o.textContent.trim().toLowerCase().includes(mapped));
        }
        if (!match && mapped === 'pesawat') {
          match = opts.find((o) => /lion|citilink|lain/i.test(o.textContent)) || opts[0];
        }
        if (!match) {
          match = opts[0];
        }
        if (match) {
          sel.value = match.value;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }, targetDet).catch(() => {});
    }

    const ketUm = extra.keteranganuangmuka || (Number(pengajuan.advance_money) > 0 ? 'Dengan Uang Muka' : 'Tanpa Uang Muka');
    await selectField('#keteranganuangmuka, select[name="keteranganuangmuka"]', ketUm);
    await page.waitForTimeout(250);

    const skippedFields = [];
    if (ketUm === 'Dengan Uang Muka') {
      log('Mengisi rincian estimasi uang muka...');
      const r = extra.rincian || {};
      const fillCost = async (sel, amt, label) => {
        const v = Math.max(0, parseInt(amt, 10) || 0);
        if (v <= 0) return;
        const res = await fillField(sel, String(v));
        if (!res.filled && res.reason === 'disabled' && label) {
          skippedFields.push(label);
        }
      };

      // Bitrix #updharga diisi otomatis per-hari oleh calcUpd() dan berstatus readonly jika wilayah dipilih.
      // Jangan timpa dengan total UPD lokal; isi tarif harian hanya jika editable & masih 0.
      const updState = await page.locator('#updharga, input[name="updharga"]').first().evaluate((el) => ({
        disabled: Boolean(el.disabled),
        readOnly: Boolean(el.readOnly),
        numValue: Number(String(el.value || '').replace(/[^0-9]/g, '')) || 0,
      })).catch(() => null);
      if (updState && !updState.disabled && !updState.readOnly && updState.numValue === 0 && Number(r.updharga) > 0) {
        const sMs = Date.parse(`${pengajuan.start_date}T00:00:00Z`);
        const eMs = Date.parse(`${pengajuan.end_date || pengajuan.start_date}T00:00:00Z`);
        const days = (!Number.isNaN(sMs) && !Number.isNaN(eMs) && eMs >= sMs)
          ? Math.round((eMs - sMs) / 86400000) + 1
          : 1;
        const dailyRate = Math.round(Number(r.updharga) / Math.max(1, days));
        await fillCost('#updharga, input[name="updharga"]', dailyRate, 'UPD');
      }

      await fillCost('#taxiharga, input[name="taxiharga"]', r.taxiharga, 'Taxi');
      await fillCost('#ataxharga, input[name="ataxharga"]', r.ataxharga, 'Airport Tax');
      await fillCost('#bbmharga, input[name="bbmharga"]', r.bbmharga, 'Fuel');
      if (Number(r.hotelhari) > 0) await fillField('#hotelhari, input[name="hotelhari"]', String(r.hotelhari));
      await fillCost('#hotelharga, input[name="hotelharga"]', r.hotelharga, 'Hotel');
      await fillCost('#ticketharga, input[name="ticketharga"]', r.ticketharga, 'Tiket');
      await fillCost('#makanharga, input[name="makanharga"]', r.makanharga, 'Makan');

      await page.evaluate(() => {
        if (typeof updateTotalUPD === 'function') updateTotalUPD();
        if (typeof updateTotalHotel === 'function') updateTotalHotel();
        if (typeof updateTotalBBM === 'function') updateTotalBBM();
        if (typeof updateTotalTaxi === 'function') updateTotalTaxi();
      }).catch(() => {});
    }

    log('Mengambil screenshot full-page form Bitrix24...');
    await prepareFullPageScreenshotLayout(page);

    const shotName = `pengajuan_st_${pengajuan.id}_${Date.now()}.jpg`;
    const shotPath = path.join(screenshotDir, shotName);
    await page.screenshot({ path: shotPath, type: 'jpeg', quality: 82, fullPage: true });

    if (autoSubmit) {
      log('Mengirim (Submit) Pengajuan ST ke Bitrix24...');
      const submitBtn = page.locator('button[type="submit"], input[type="submit"], #btnSubmit, .btn-submit').first();
      await submitBtn.click({ timeout: 10000 });
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(1500);
      await page.screenshot({ path: shotPath, type: 'jpeg', quality: 82, fullPage: true });

      const postHtml = await page.content();
      if (postHtml.includes('USER_LOGIN') && postHtml.includes('USER_PASSWORD')) {
        const err = new Error('AUTH_EXPIRED: Sesi Bitrix24 kedaluwarsa saat submit pengajuan.');
        err.screenshotUrl = `/uploads/screenshots/${shotName}`;
        throw err;
      }
      const postState = await page.evaluate(() => {
        const errTexts = Array.from(document.querySelectorAll('.errortext, .bx-error, .alert-danger'))
          .map((el) => (el.textContent || '').trim())
          .filter(Boolean);
        const bodyText = document.body?.innerText || '';
        const blocked = /Akses Ditolak/i.test(bodyText) || /Ada Deklarasi Surat Tugas yang belum anda selesaikan/i.test(bodyText);
        return {
          blocked,
          errTexts,
          stillOnNewForm: window.location.pathname.includes('form_pengajuandinas.php') && window.location.search.includes('id=0')
            && Boolean(document.querySelector('button[type="submit"], input[type="submit"], #btnSubmit, .btn-submit')),
        };
      }).catch(() => ({ blocked: false, errTexts: [], stillOnNewForm: false }));

      if (postState.blocked || postState.errTexts.length > 0 || postState.stillOnNewForm) {
        const reason = postState.blocked
          ? 'Akses Ditolak oleh BP NET.'
          : (postState.errTexts.slice(0, 2).join('; ') || 'Form pengajuan masih tertahan di halaman input.');
        const err = new Error(`Gagal submit pengajuan ST ke Bitrix24: ${reason}`);
        err.screenshotUrl = `/uploads/screenshots/${shotName}`;
        throw err;
      }
    }

    const skipNote = skippedFields.length > 0
      ? ` Catatan: kolom ${skippedFields.join(', ')} dikunci (disabled) di form Bitrix sehingga tidak diisi.`
      : '';
    const finalMessage = (autoSubmit
      ? 'Pengajuan ST berhasil dikirim ke Bitrix24.'
      : 'Preview pengajuan selesai. Periksa screenshot di bawah.') + skipNote;
    log(finalMessage);
    return {
      screenshotUrl: `/uploads/screenshots/${shotName}`,
      message: finalMessage,
      skippedFields,
      refreshedCookies,
    };
  } finally {
    await closeTrackedContext(context);
  }
}

/**
 * Menjalankan headless Playwright untuk mengisi form Surat Persetujuan Lembur (/ess/form_lembur.php?id=0).
 * Mendukung pengisian 1 hari maupun multi-hari dalam satu SPL.
 */
export async function runBitrixLemburAutofill({
  lembur,
  items = [],
  cookies,
  username,
  password,
  accountId,
  uploadsDir,
  onProgress,
  autoSubmit = false,
}) {
  const log = (msg) => {
    if (onProgress) onProgress(msg);
  };

  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Tidak ada baris tanggal lembur yang dipilih.');
  }
  if (!cookies && (!username || !password)) {
    throw new Error('AUTH_EXPIRED: Sesi login Bitrix24 belum tersedia. Silakan Sync akun BP terlebih dahulu.');
  }

  const screenshotDir = path.join(uploadsDir, 'screenshots');
  if (!fs.existsSync(screenshotDir)) fs.mkdirSync(screenshotDir, { recursive: true });

  log('Menyiapkan browser headless...');
  const browser = await getSharedBrowser();
  let context = null;
  let activeCookies = cookies || '';
  let refreshedCookies = null;

  const openSession = async (cookieStr) => {
    const ctx = await openTrackedContext(browser, cookieStr);
    const page = await ctx.newPage();
    page.on('dialog', async (dialog) => {
      try { await dialog.accept(); } catch {}
    });
    return { ctx, page };
  };

  try {
    let session = await openSession(activeCookies);
    context = session.ctx;
    let page = session.page;

    const targetUrl = `${BASE_URL}/ess/form_lembur.php?id=0`;
    log('Membuka form Surat Persetujuan Lembur BP NET...');
    await page.goto(targetUrl, { waitUntil: 'networkidle', timeout: 45000 }).catch(async () => {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    });

    if (!accountId || extractAuthenticatedBitrixUserId(await page.content()) !== accountId) {
      if (!username || !password) {
        throw new Error('AUTH_EXPIRED: Sesi login Bitrix24 kedaluwarsa. Silakan Sync ulang akun BP Anda.');
      }
      log('Sesi kedaluwarsa, login ulang ke BP NET...');
      activeCookies = await authenticateBP(username, password, accountId);
      refreshedCookies = activeCookies;
      await closeTrackedContext(context);
      session = await openSession(activeCookies);
      context = session.ctx;
      page = session.page;
      await page.goto(targetUrl, { waitUntil: 'networkidle', timeout: 45000 }).catch(async () => {
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
      });

      if (!accountId || extractAuthenticatedBitrixUserId(await page.content()) !== accountId) {
        throw new Error('AUTH_EXPIRED: Sesi login Bitrix24 kedaluwarsa. Silakan periksa akun BP Anda.');
      }
    }

    const noRegistrasi = await page.evaluate(() => document.getElementById('noreg')?.value || '').catch(() => '');

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (i > 0) {
        log(`Menambahkan baris lembur ke-${i + 1}...`);
        await page.evaluate(() => {
          const btn = document.querySelector('button[onclick*="addFieldKategori"]');
          if (btn) btn.click();
          else if (typeof window.addFieldKategori === 'function') window.addFieldKategori('onNew');
        });
        await page.waitForSelector(`#tanggal_${i}`, { timeout: 10000 });
      }

      const dmyDate = formatIsoToDmy(item.work_date);
      const [sh = '00', sm = '00'] = String(item.start_time || '00:00').split(':');
      const [eh = '00', em = '00'] = String(item.end_time || '00:00').split(':');
      let keperluanText = String(item.keperluan || '').trim();
      if (keperluanText.split(/\s+/).filter(Boolean).length < 2) {
        keperluanText = keperluanText ? `Lembur ${keperluanText}` : 'Pekerjaan Lembur Lapangan';
      }

      log(`Mengisi baris ${i + 1}: ${dmyDate} (${sh}:${sm} - ${eh}:${em})...`);
      await page.evaluate(
        ({ idx, dmy, shVal, smVal, ehVal, emVal, keperluan }) => {
          const tglEl = document.getElementById(`tanggal_${idx}`);
          if (tglEl) {
            tglEl.value = dmy;
            if (typeof window.getNamaHari === 'function') {
              window.getNamaHari(`tanggal_${idx}`);
            } else {
              tglEl.dispatchEvent(new Event('change', { bubbles: true }));
            }
          }

          const kepEl = document.getElementById(`keperluan_${idx}`);
          if (kepEl) {
            kepEl.value = keperluan;
            kepEl.dispatchEvent(new Event('input', { bubbles: true }));
            kepEl.dispatchEvent(new Event('change', { bubbles: true }));
          }

          const setTimeInput = (id, val, fnName) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.value = String(val).padStart(2, '0');
            if (typeof window[fnName] === 'function') {
              window[fnName](el.id, el.name);
            }
            el.dispatchEvent(new Event('change', { bubbles: true }));
          };

          setTimeInput(`starthour_${idx}`, shVal, 'checkHour');
          setTimeInput(`startminute_${idx}`, smVal, 'checkMinute');
          setTimeInput(`endhour_${idx}`, ehVal, 'checkHour');
          setTimeInput(`endminute_${idx}`, emVal, 'checkMinute');

          if (typeof window.updateTotalJam1 === 'function') {
            window.updateTotalJam1(`endminute_${idx}`, emVal);
          }
          if (typeof window.checkAllRow === 'function') {
            window.checkAllRow();
          }
        },
        {
          idx: i,
          dmy: dmyDate,
          shVal: sh,
          smVal: sm,
          ehVal: eh,
          emVal: em,
          keperluan: keperluanText,
        }
      );

      await page.waitForTimeout(200);
    }

    const validationState = await page.evaluate(() => {
      const btn = document.getElementById('btn_submit');
      const msg = document.getElementById('msg_submit')?.textContent?.trim() || '';
      const totalLembur = document.getElementById('totaltotallembur')?.textContent?.trim() || '0.00';
      const totalFaktor = document.getElementById('totaltotalfaktor')?.textContent?.trim() || '0.00';
      return {
        disabled: Boolean(btn?.disabled),
        msg,
        totalLembur,
        totalFaktor,
      };
    });

    if (validationState.disabled) {
      throw new Error(
        validationState.msg || 'Form lembur tidak valid di BP NET (pastikan setiap baris minimal 1 jam).'
      );
    }

    log('Mengambil screenshot full-page form Lembur BP NET...');
    await prepareFullPageScreenshotLayout(page);

    const shotName = `lembur_${lembur.id}_${Date.now()}.jpg`;
    const shotPath = path.join(screenshotDir, shotName);
    await page.screenshot({ path: shotPath, type: 'jpeg', quality: 82, fullPage: true });

    if (autoSubmit) {
      log('Mengirim (Submit) Form Lembur ke BP NET...');
      await page.locator('#btn_submit').click({ timeout: 10000 });
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(1500);
      await page.screenshot({ path: shotPath, type: 'jpeg', quality: 82, fullPage: true });

      const postHtml = await page.content();
      if (postHtml.includes('USER_LOGIN') && postHtml.includes('USER_PASSWORD')) {
        const err = new Error('AUTH_EXPIRED: Sesi BP NET kedaluwarsa saat submit lembur.');
        err.screenshotUrl = `/uploads/screenshots/${shotName}`;
        throw err;
      }
      const postState = await page.evaluate(() => {
        const errTexts = Array.from(document.querySelectorAll('.errortext, .bx-error, .alert-danger'))
          .map((el) => (el.textContent || '').trim())
          .filter(Boolean);
        return {
          errTexts,
          stillOnNewForm: window.location.pathname.includes('form_lembur.php') && window.location.search.includes('id=0')
            && Boolean(document.querySelector('#btn_submit')),
        };
      }).catch(() => ({ errTexts: [], stillOnNewForm: false }));

      if (postState.errTexts.length > 0 || postState.stillOnNewForm) {
        const reason = postState.errTexts.slice(0, 2).join('; ') || 'Form lembur masih tertahan di halaman input.';
        const err = new Error(`Gagal submit lembur ke BP NET: ${reason}`);
        err.screenshotUrl = `/uploads/screenshots/${shotName}`;
        throw err;
      }
    }

    log(
      autoSubmit
        ? 'Pengajuan Lembur berhasil dikirim ke BP NET.'
        : 'Preview form lembur selesai. Silakan periksa screenshot.'
    );
    return {
      screenshotUrl: `/uploads/screenshots/${shotName}`,
      noRegistrasi,
      totalLembur: validationState.totalLembur,
      totalFaktor: validationState.totalFaktor,
      refreshedCookies,
    };
  } finally {
    await closeTrackedContext(context);
  }
}
