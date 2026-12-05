import { chromium } from 'playwright';
import path from 'path';
import fs from 'fs';

const BASE_URL = 'https://apps.binapertiwi.co.id';

const CATEGORY_MAP = {
  UPD: { cat: 'Upah Perjalanan Dinas', prefix: 'upd', addFn: 'addUpd' },
  'Upah Perjalanan Dinas': { cat: 'Upah Perjalanan Dinas', prefix: 'upd', addFn: 'addUpd' },
  Hotel: { cat: 'Hotel', prefix: 'hotel', addFn: 'addHotel' },
  Laundry: { cat: 'Hotel', prefix: 'hotel', addFn: 'addHotel' },
  Tiket: { cat: 'Ticket', prefix: 'ticket', addFn: 'addTicket' },
  Wrapping: { cat: 'Ticket', prefix: 'ticket', addFn: 'addTicket' },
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
    if (!dateStr) continue;
    const d = new Date(`${dateStr}T00:00:00`);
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
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function formatIsoToDmy(iso) {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function parseCookieHeader(cookieHeader) {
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
function formatDeklarasiKeterangan(rawKet, woContext) {
  let ket = (rawKet || '').trim();
  if (/^bulk\s+upah\s+perjalanan\s+dinas(\s*\(\d+\s*hari\))?$/i.test(ket)) {
    ket = 'Perjalanan Dinas';
  } else if (/^split\s+hotel(\s*\(\d+\s*hari\))?$/i.test(ket)) {
    ket = 'Penginapan Hotel';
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

function clearIdleBrowserTimer() {
  if (idleCloseTimer) {
    clearTimeout(idleCloseTimer);
    idleCloseTimer = null;
  }
}

function scheduleIdleBrowserClose() {
  clearIdleBrowserTimer();
  idleCloseTimer = setTimeout(() => {
    closeSharedBrowser().catch((err) => {
      console.warn('[Playwright] Gagal menutup idle browser:', err.message);
    });
  }, IDLE_BROWSER_TIMEOUT_MS);
  if (typeof idleCloseTimer.unref === 'function') idleCloseTimer.unref();
}

async function getSharedBrowser() {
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

export async function runBitrixAutofill({ st, dailyPlans, expenses, cookies, userDept = '', uploadsDir, onProgress, steppedScreenshots = false, autoSubmit = false }) {
  const log = (msg) => {
    if (onProgress) onProgress(msg);
  };

  if (!cookies) {
    throw new Error('AUTH_EXPIRED: Cookie sesi Bitrix24 belum tersedia. Silakan sinkronisasi/login terlebih dahulu.');
  }

  const mergedTrips = buildMergedTrips(expenses);
  const screenshotDir = path.join(uploadsDir, 'screenshots');
  if (!fs.existsSync(screenshotDir)) fs.mkdirSync(screenshotDir, { recursive: true });

  log('Menyiapkan browser headless...');
  const browser = await getSharedBrowser();
  let context = null;

  try {
    context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const cookieList = parseCookieHeader(cookies);
    if (cookieList.length > 0) {
      await context.addCookies(cookieList);
    }

    const page = await context.newPage();
    page.on('dialog', (dialog) => dialog.accept().catch(() => {}));

    const targetUrl = st.ess_form_id
      ? `${BASE_URL}/ess/form_deklarasidinas.php?id=${st.ess_form_id}`
      : `${BASE_URL}/ess/list_deklarasidinas.php`;

    log(`Membuka halaman deklarasi Bitrix24...`);
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

    const html = await page.content();
    if (html.includes('USER_LOGIN') && html.includes('USER_PASSWORD')) {
      throw new Error('AUTH_EXPIRED: Sesi Bitrix24 sudah kedaluwarsa. Silakan Sync ulang terlebih dahulu.');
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
          if (typeof window[removeFn] === 'function') {
            window[removeFn]();
          } else {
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
        if (ketEl) ketEl.value = '';
        const tglEl = document.getElementById(`${p}Tanggal_0`);
        if (tglEl) {
          if (tglEl._flatpickr && typeof tglEl._flatpickr.clear === 'function') {
            tglEl._flatpickr.clear();
          }
          tglEl.value = '';
        }
        const nomEl = document.getElementById(`${p}Nomor_0`);
        if (nomEl) nomEl.value = '';
      }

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
      const finalKeterangan = formatDeklarasiKeterangan(exp.keterangan, woContext);
      if (finalKeterangan) {
        await page.locator(`#${mapping.prefix}Keterangan_${idx}`).fill(finalKeterangan).catch(() => {});
      }
      const woValue = (exp.wo_number && String(exp.wo_number).trim()) ? String(exp.wo_number).trim() : '0';
      await page.locator(`#${mapping.prefix}Nomor_${idx}`).fill(woValue).catch(() => {});
      if (mapping.prefix !== 'upd' && exp.receipt_path) {
        const absReceipt = path.join(uploadsDir, path.basename(exp.receipt_path));
        if (fs.existsSync(absReceipt)) {
          await page.locator(`#${mapping.prefix}File_${idx}`).setInputFiles(absReceipt).catch(() => {});
        }
      }
    }

    // Pastikan semua kolom Nomor WO (termasuk baris default seperti Airport Tax, Makan, Tiket) yang kosong terisi '0'
    await page.evaluate(() => {
      document.querySelectorAll('input[id*="Nomor_"]').forEach((el) => {
        if (!el.value || !el.value.trim()) {
          el.value = '0';
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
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
      log('Mengirim (Submit) deklarasi ke Bitrix24...');
      const submitBtn = page.locator('button[type="submit"], input[type="submit"], #btnSubmit, .btn-submit').first();
      await submitBtn.click({ timeout: 10000 });
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(1500);
      await page.screenshot({ path: shotPath, type: 'jpeg', quality: 82, fullPage: true });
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
    };
  } finally {
    if (context) {
      await context.close().catch(() => {});
    }
    scheduleIdleBrowserClose();
  }
}
