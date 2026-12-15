import { authenticateBP, extractAuthenticatedBitrixUserId, isBpOwner, resolveSafeBpUrl } from './bp-sync.js';
import {
  getSharedBrowser,
  parseCookieHeader,
  scheduleIdleBrowserClose,
} from './bitrix-autofill.js';

const BASE_URL = 'https://apps.binapertiwi.co.id';
const FORM_LEMBUR_URL = `${BASE_URL}/ess/form_lembur.php`;
const LIST_LEMBUR_URL = `${BASE_URL}/ess/list_lembur.php`;
const TIMEMAN_URL = `${BASE_URL}/timeman/timeman.php`;

function toBitrixDmy(dateStr) {
  if (!dateStr) return '';
  const trimmed = String(dateStr).trim();
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
  }
  const dmyMatch = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (dmyMatch) {
    return trimmed;
  }
  return '';
}

async function isLoginRequired(page) {
  const count = await page
    .locator('input[name="USER_LOGIN"], input[name="USER_PASSWORD"], form[name="form_auth"]')
    .count();
  return count > 0;
}

async function gotoWithFallback(page, url, timeout = 35000) {
  await page.goto(url, { waitUntil: 'networkidle', timeout }).catch(async () => {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
  });
}

/**
 * Membuka halaman BP NET terautentikasi menggunakan browser Playwright bersama.
 * Jika cookie sesi kedaluwarsa/kosong, otomatis login ulang via authenticateBP.
 */
async function withAuthenticatedPage({ cookies, username, password, accountId }, targetUrl, handler) {
  const browser = await getSharedBrowser();
  let context = null;
  let activeCookies = cookies || '';
  let refreshedCookies = null;

  const openContext = async (cookieHeader) => {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const parsed = parseCookieHeader(cookieHeader);
    if (parsed.length > 0) {
      await ctx.addCookies(parsed);
    }
    const page = await ctx.newPage();
    page.on('dialog', async (dialog) => {
      try { await dialog.accept(); } catch {}
    });
    return { ctx, page };
  };

  try {
    let session = await openContext(activeCookies);
    context = session.ctx;
    let page = session.page;

    await gotoWithFallback(page, targetUrl);

    const identityMatches = async () => !accountId || extractAuthenticatedBitrixUserId(await page.content()) === accountId;
    if (await isLoginRequired(page) || !(await identityMatches())) {
      if (!username || !password) {
        throw new Error('AUTH_EXPIRED: Sesi BP NET berakhir dan kredensial login BP belum diatur.');
      }
      activeCookies = await authenticateBP(username, password, accountId);
      refreshedCookies = activeCookies;
      await context.close().catch(() => {});
      session = await openContext(activeCookies);
      context = session.ctx;
      page = session.page;
      await gotoWithFallback(page, targetUrl);

      if (await isLoginRequired(page) || !(await identityMatches())) {
        throw new Error('AUTH_FAILED: Gagal login ke portal BP NET dengan kredensial tersimpan.');
      }
    }

    const data = await handler(page);
    return { ...data, refreshedCookies };
  } finally {
    if (context) {
      await context.close().catch(() => {});
    }
    scheduleIdleBrowserClose();
  }
}

/**
 * Mengambil struktur & data form Surat Persetujuan Lembur (/ess/form_lembur.php?id=...)
 * serta opsional daftar riwayat SPL (/ess/list_lembur.php) menggunakan Playwright.
 */
export async function fetchLemburFormWithPlaywright({
  cookies,
  username,
  password,
  formId = 0,
  includeList = true,
  accountId = '',
} = {}) {
  const safeId = Number.isFinite(Number(formId)) ? Number(formId) : 0;
  const targetUrl = `${FORM_LEMBUR_URL}?id=${safeId}`;

  return withAuthenticatedPage({ cookies, username, password, accountId }, targetUrl, async (page) => {
    const formData = await page.evaluate(() => {
      const form = document.querySelector('#newLembur');
      const normalize = (s) => String(s || '').replace(/\s+/g, ' ').trim();

      const headerTable = form?.querySelector('table table');
      const headerPairs = {};
      if (headerTable) {
        for (const tr of headerTable.querySelectorAll('tr')) {
          const cells = Array.from(tr.querySelectorAll('td,th'));
          for (let i = 0; i + 1 < cells.length; i += 2) {
            const key = normalize(cells[i].innerText);
            const val = normalize(cells[i + 1].innerText);
            if (key) headerPairs[key] = val;
          }
        }
      }

      const valOf = (id) => {
        const el = document.getElementById(id);
        return el ? String(el.value ?? el.textContent ?? '').trim() : '';
      };

      const fields = form
        ? Array.from(form.querySelectorAll('input, select, textarea')).map((el) => {
            const tag = el.tagName.toLowerCase();
            const type = tag === 'textarea' ? 'textarea' : (el.getAttribute('type') || 'text').toLowerCase();
            const tr = el.closest('tr');
            const rowText = tr
              ? Array.from(tr.querySelectorAll('td,th')).map((c) => normalize(c.innerText)).filter(Boolean).slice(0, 4)
              : [];
            return {
              tag,
              type,
              name: el.getAttribute('name') || '',
              id: el.getAttribute('id') || '',
              value: type === 'password' ? '' : String(el.value || ''),
              required: el.hasAttribute('required'),
              disabled: Boolean(el.disabled),
              rowText,
              options: tag === 'select'
                ? Array.from(el.options).map((o) => ({ value: o.value, label: normalize(o.textContent) }))
                : undefined,
            };
          })
        : [];

      const detailRows = Array.from(document.querySelectorAll('#bodyLembur tr[id^="tr_id"]')).map((tr) => {
        const suffixMatch = tr.id.match(/tr_id(\d+)/);
        const idx = suffixMatch ? Number(suffixMatch[1]) : 0;
        const readInputOrLabel = (inputId, labelId) => {
          const inp = document.getElementById(`${inputId}_${idx}`);
          if (inp && String(inp.value || '').trim()) return String(inp.value).trim();
          const lbl = document.getElementById(`${labelId}_${idx}`);
          return lbl ? normalize(lbl.textContent) : '';
        };
        const pad2 = (v) => String(v || '00').padStart(2, '0');
        const sh = document.getElementById(`starthour_${idx}`)?.value;
        const sm = document.getElementById(`startminute_${idx}`)?.value;
        const eh = document.getElementById(`endhour_${idx}`)?.value;
        const em = document.getElementById(`endminute_${idx}`)?.value;
        return {
          row_index: idx,
          tanggal: document.getElementById(`tanggal_${idx}`)?.value || '',
          hari: readInputOrLabel('valhari', 'hari'),
          keterangan: readInputOrLabel('keterangan', 'labelketerangan'),
          keperluan: document.getElementById(`keperluan_${idx}`)?.value || '',
          start_time: (sh !== undefined && sm !== undefined) ? `${pad2(sh)}:${pad2(sm)}` : '',
          end_time: (eh !== undefined && em !== undefined) ? `${pad2(eh)}:${pad2(em)}` : '',
          total_jam: readInputOrLabel('valtotal', 'total'),
          istirahat: readInputOrLabel('valistirahat', 'istirahat'),
          total_lembur: readInputOrLabel('valtotallembur', 'totallembur'),
          total_faktor: readInputOrLabel('valtotalfaktor', 'totalfaktor'),
        };
      });

      const ajaxScript = Array.from(document.querySelectorAll('script'))
        .map((s) => s.textContent || '')
        .find((t) => t.includes('ess.form_lembur')) || '';
      const ajaxMatch = ajaxScript.match(/url\s*:\s*['"]([^'"]*ess\.form_lembur[^'"]*)['"]/);

      const submitBtn = document.getElementById('btn_submit');
      const noteEl = Array.from(document.querySelectorAll('#newLembur td'))
        .find((td) => /validasi secara sistem SAP/i.test(td.innerText || ''));

      return {
        url: location.href,
        title: document.title,
        form: {
          id: form?.id || 'newLembur',
          action: form?.getAttribute('action') || location.pathname + location.search,
          method: form?.getAttribute('method') || 'POST',
          ajaxEndpoint: ajaxMatch ? ajaxMatch[1] : '/bitrix/components/askarasoft/ess.form_lembur/ajax.php',
          submitDisabled: Boolean(submitBtn?.disabled),
          note: noteEl ? normalize(noteEl.innerText) : '',
        },
        header: {
          noreg: valOf('noreg') || headerPairs['No. Register'] || '',
          nrp: valOf('nrp') || headerPairs['NRP'] || '',
          divisi: headerPairs['Divisi'] || '',
          nama: valOf('authorName') || headerPairs['Nama'] || '',
          idUser: valOf('idUser'),
          department: headerPairs['Department'] || '',
          deptUser: valOf('deptUser'),
          ho_cabang: headerPairs['HO/Cabang'] || '',
          periode: valOf('periode') || headerPairs['Periode'] || '',
        },
        totals: {
          total_jam: valOf('totaltotalvalue') || '0',
          total_lembur: valOf('totaltotallemburvalue') || '0',
          total_lembur_libur: valOf('totallemburlibur') || '0',
          total_faktor: valOf('totaltotalfaktorvalue') || '0',
        },
        detailRows,
        fields,
      };
    });

    if (!isBpOwner(formData.header?.nrp, username)) {
      const err = new Error('Formulir lembur tidak ditemukan untuk akun aktif.');
      err.statusCode = 404;
      throw err;
    }
    let recentList = [];
    if (includeList) {
      await gotoWithFallback(page, LIST_LEMBUR_URL);
      const listResult = await page.evaluate(() => {
        const normalize = (s) => String(s || '').replace(/\s+/g, ' ').trim();
        const rows = [];
        for (const tr of document.querySelectorAll('tr.main-grid-row')) {
          if (tr.getAttribute('hidden') === 'true' || tr.classList.contains('main-grid-row-empty')) continue;
          const cells = Array.from(tr.querySelectorAll('td'));
          if (cells.length < 7) continue;
          const linkEl = tr.querySelector('a[href*="form_lembur.php"]');
          const detailPath = linkEl ? (linkEl.getAttribute('href') || '').trim() : '';
          const idMatch = detailPath.match(/id=(\d+)/i);
          const texts = cells.map((c) => normalize(c.innerText));
          const noRegistrasi = texts[1] || '';
          if (!noRegistrasi) continue;
          rows.push({
            ess_lembur_id: idMatch ? Number(idMatch[1]) : null,
            detail_path: detailPath,
            no_registrasi: noRegistrasi,
            pemohon: texts[2] || '',
            nrp: texts[3] || '',
            dept: texts[4] || '',
            periode: texts[5] || '',
            tgl_created: texts[6] || '',
            status: texts[7] || '',
          });
        }
        return rows;
      });
      recentList = listResult.filter(row => isBpOwner(row.nrp, username));
    }

    return {
      ...formData,
      recentList,
      totalListRecords: recentList.length,
    };
  });
}

/**
 * Menarik data absen / Worktime karyawan dari BP NET (/timeman/timeman.php)
 * menggunakan Playwright, termasuk jam Clock In, Clock Out, durasi, status lokasi,
 * dan opsional detail koordinat GPS & atasan dari halaman report harian.
 */
export async function fetchAttendanceWithPlaywright({
  cookies,
  username,
  password,
  from,
  to,
  includeDetails = false,
  maxDetails = 31,
  selfOnly = false,
  accountId = '',
} = {}) {
  const fromDmy = toBitrixDmy(from);
  const toDmy = toBitrixDmy(to);
  let targetUrl = TIMEMAN_URL;
  if (fromDmy && toDmy) {
    const params = new URLSearchParams({
      apply_filter: 'Y',
      REPORT_PERIOD_datesel: 'RANGE',
      REPORT_PERIOD_from: fromDmy,
      REPORT_PERIOD_to: toDmy,
    });
    targetUrl = `${TIMEMAN_URL}?${params.toString()}`;
  }

  return withAuthenticatedPage({ cookies, username, password, accountId }, targetUrl, async (page) => {
    const parsed = await page.evaluate(() => {
      const normalize = (s) => String(s || '').replace(/\s+/g, ' ').trim();
      const periodTitle = normalize(document.querySelector('.timeman-top-title')?.innerText || '');
      let selfBpEmployeeId = '';
      if (window.BX && typeof window.BX.message === 'function' && window.BX.message('USER_ID')) {
        selfBpEmployeeId = String(window.BX.message('USER_ID'));
      }
      if (!selfBpEmployeeId) {
        const userHref = document.querySelector('#user-block a[href*="/company/personal/user/"], .user-block a[href*="/company/personal/user/"]')?.getAttribute('href') || '';
        const um = userHref.match(/\/user\/(\d+)\//i);
        if (um) selfBpEmployeeId = um[1];
      }
      if (!selfBpEmployeeId) {
        const htmlMatch = document.documentElement.innerHTML.match(/['"]USER_ID['"]\s*:\s*['"]?(\d+)['"]?/i);
        if (htmlMatch) selfBpEmployeeId = htmlMatch[1];
      }
      const selfName = normalize(document.querySelector('#user-name, .user-name')?.innerText || '');
      const table = document.querySelector('#TM_WORKTIME_STATS_GRID_table');
      if (!table) {
        return { periodTitle, selfBpEmployeeId, selfName, dateColumns: [], records: [], employees: [] };
      }

      const headerRow = table.querySelector('thead tr, tr');
      const headerCells = headerRow ? Array.from(headerRow.querySelectorAll('th, td')) : [];
      const dateColumns = [];
      headerCells.forEach((cell, colIdx) => {
        const dataName = (cell.getAttribute('data-name') || '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(dataName)) {
          dateColumns.push({
            colIdx,
            workDate: dataName,
            dayLabel: normalize(cell.innerText),
          });
        }
      });

      let currentDepartment = '';
      const employees = [];
      const records = [];

      const bodyRows = Array.from(table.querySelectorAll('tbody tr'));
      for (const tr of bodyRows) {
        const deptEl = tr.querySelector('.tm-department-name');
        if (deptEl && !tr.querySelector('.timeman-grid-user')) {
          const deptText = normalize(deptEl.innerText);
          if (deptText) currentDepartment = deptText;
          continue;
        }

        const userLink = tr.querySelector('.timeman-grid-user-name');
        if (!userLink) continue;

        const employeeName = normalize(userLink.innerText);
        const profileHref = userLink.getAttribute('href') || '';
        const empIdMatch = profileHref.match(/\/user\/(\d+)\//i);
        const bpEmployeeId = empIdMatch ? empIdMatch[1] : '';
        const positionEl = tr.querySelector('.timeman-grid-user-position, .timeman-grid-user-info span, .timeman-grid-user-info div');
        let employeePosition = normalize(positionEl?.innerText || '');
        if (employeePosition === employeeName) employeePosition = '';
        if (!employeePosition) {
          const fullUserText = normalize(tr.querySelector('.timeman-grid-user-info')?.innerText || '');
          if (fullUserText.startsWith(employeeName)) {
            employeePosition = normalize(fullUserText.slice(employeeName.length));
          }
        }

        employees.push({
          bp_employee_id: bpEmployeeId,
          employee_name: employeeName,
          employee_position: employeePosition,
          department: currentDepartment,
        });

        const cells = Array.from(tr.querySelectorAll('td'));
        for (const col of dateColumns) {
          const td = cells[col.colIdx];
          if (!td) continue;
          const recordCell = td.querySelector('[data-role="worktime-record-cell"]');
          if (!recordCell) continue;

          const recordId = (recordCell.getAttribute('data-id') || '').trim();
          const reportPath = (recordCell.getAttribute('data-href') || '').trim();
          const duration = normalize(recordCell.querySelector('.timeman-grid-worktime-duration-value')?.innerText || '');
          const intervalText = normalize(recordCell.querySelector('[data-role="start-end"]')?.textContent || '');
          const intervalMatch = intervalText.match(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/);
          const clockIn = intervalMatch ? intervalMatch[1] : '';
          const clockOut = intervalMatch ? intervalMatch[2] : '';

          const cellText = normalize(recordCell.innerText);
          const cinMatch = cellText.match(/C\/In\s*:\s*(.*?)(?=\s+C\/Out\s*:|$)/i);
          const coutMatch = cellText.match(/C\/Out\s*:\s*(.*)$/i);

          records.push({
            bp_employee_id: bpEmployeeId,
            employee_name: employeeName,
            employee_position: employeePosition,
            department: currentDepartment,
            work_date: col.workDate,
            day_label: col.dayLabel,
            duration,
            clock_in: clockIn,
            clock_out: clockOut,
            clock_in_status: cinMatch ? normalize(cinMatch[1]) : '',
            clock_out_status: coutMatch ? normalize(coutMatch[1]) : '',
            clock_in_lat: '',
            clock_in_lon: '',
            clock_out_lat: '',
            clock_out_lon: '',
            supervisor_name: '',
            record_id: recordId,
            report_path: reportPath,
          });
        }
      }

      return { periodTitle, selfBpEmployeeId, selfName, dateColumns, employees, records };
    });

    if (selfOnly) {
      const matchesSelf = row => Boolean(accountId) && String(row.bp_employee_id) === accountId;
      parsed.employees = parsed.employees.filter(matchesSelf);
      parsed.records = parsed.records.filter(matchesSelf);
    }

    if (includeDetails && parsed.records.length > 0) {
      const limit = Math.max(1, Math.min(Number(maxDetails) || 31, 62));
      const targets = parsed.records.filter((r) => Boolean(r.report_path)).slice(0, limit);

      const detailList = await page.evaluate(async (paths) => {
        const results = {};
        const parseReportHtml = (html) => {
          const doc = new DOMParser().parseFromString(html, 'text/html');
          const text = (doc.body?.innerText || '').replace(/\r/g, '');
          const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
          const findAfter = (label) => {
            const idx = lines.findIndex((l) => l.toLowerCase() === label.toLowerCase());
            return idx >= 0 ? lines.slice(idx + 1, idx + 6) : [];
          };
          const toLines = findAfter('To');
          const cinLines = findAfter('Clocked in');
          const coutLines = findAfter('Clocked out');

          const parseLatLon = (arr) => {
            const latLine = arr.find((l) => /Lat\s*,\s*Lon\s*:/i.test(l));
            if (!latLine) return { lat: '', lon: '' };
            const m = latLine.match(/Lat\s*,\s*Lon\s*:\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)/i);
            return m ? { lat: m[1], lon: m[2] } : { lat: '', lon: '' };
          };
          const parseReason = (arr) => {
            const idx = arr.findIndex((l) => /^Reason\s*:/i.test(l));
            if (idx < 0) return '';
            const inline = arr[idx].replace(/^Reason\s*:\s*/i, '').trim();
            if (inline) return inline;
            const next = (arr[idx + 1] || '').trim();
            return /^(Clocked (in|out)|Position|Lat\s*,)/i.test(next) ? '' : next;
          };
          const cinLatLon = parseLatLon(cinLines);
          const coutLatLon = parseLatLon(coutLines);
          return {
            supervisor_name: toLines[0] || '',
            clock_in_lat: cinLatLon.lat,
            clock_in_lon: cinLatLon.lon,
            clock_out_lat: coutLatLon.lat,
            clock_out_lon: coutLatLon.lon,
            clock_in_reason: parseReason(cinLines),
            clock_out_reason: parseReason(coutLines),
          };
        };

        for (const reportPath of paths) {
          try {
            const res = await fetch(reportPath, { credentials: 'include' });
            const html = await res.text();
            results[reportPath] = parseReportHtml(html);
          } catch {
            // Abaikan error per record
          }
        }
        return results;
      }, targets.map((t) => t.report_path));

      for (const rec of parsed.records) {
        const d = rec.report_path ? detailList[rec.report_path] : null;
        if (d) {
          rec.supervisor_name = d.supervisor_name || '';
          rec.clock_in_lat = d.clock_in_lat || '';
          rec.clock_in_lon = d.clock_in_lon || '';
          rec.clock_out_lat = d.clock_out_lat || '';
          rec.clock_out_lon = d.clock_out_lon || '';
          rec.clock_in_reason = d.clock_in_reason || '';
          rec.clock_out_reason = d.clock_out_reason || '';
        }
      }
    }

    return {
      url: page.url(),
      periodTitle: parsed.periodTitle,
      selfBpEmployeeId: parsed.selfBpEmployeeId || '',
      selfName: parsed.selfName || '',
      dateColumns: parsed.dateColumns,
      employees: parsed.employees,
      records: parsed.records,
    };
  });
}

function dmyToIso(dmy) {
  const m = String(dmy || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
}

function mapLemburApprovalStatus(rawStatus) {
  const upper = String(rawStatus || '').toUpperCase();
  if (/REJECT|DECLINE|BATAL|CANCEL/.test(upper)) return 'DECLINED';
  if (/DEPT\s*HEAD\s*\(APPROVED\)|DIV\s*HEAD\s*\(APPROVED\)|APPROVED/.test(upper)) return 'APPROVED';
  return 'PENDING';
}

/**
 * Menarik riwayat SPL yang sudah diajukan di BP NET (/ess/list_lembur.php + detail /ess/form_lembur.php?id=...)
 * untuk mencegah pengajuan lembur dobel pada tanggal yang sama.
 */
export async function fetchLemburHistoryWithPlaywright({
  cookies,
  username,
  password,
  periode = '',
  maxDetails = 20,
  selfOnly = true,
  accountId = '',
  pageOneOnly = false,
  targetNoRegistrasi = '',
} = {}) {
  const targetPeriode = String(periode || '').trim().toLowerCase();
  const targetReg = String(targetNoRegistrasi || '').trim().toUpperCase();

  return withAuthenticatedPage({ cookies, username, password, accountId }, LIST_LEMBUR_URL, async (page) => {
    const extractListFromCurrentPage = () => page.evaluate(() => {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
      const selfName = norm(document.querySelector('#user-name, .user-name')?.innerText || '');
      const rows = [];
      for (const tr of document.querySelectorAll('tr.main-grid-row')) {
        if (tr.getAttribute('hidden') === 'true' || tr.classList.contains('main-grid-row-empty')) continue;
        const cells = Array.from(tr.querySelectorAll('td')).map((c) => norm(c.innerText));
        if (cells.length < 7 || !cells[1]) continue;
        const dataId = Number(tr.getAttribute('data-id') || 0);
        rows.push({
          ess_lembur_id: Number.isFinite(dataId) && dataId > 0 ? dataId : null,
          no_registrasi: cells[1],
          pemohon: cells[2] || '',
          nrp: cells[3] || '',
          dept: cells[4] || '',
          periode: cells[5] || '',
          tgl_created: cells[6] || '',
          raw_status: cells[7] || '',
        });
      }
      const pageUrls = Array.from(document.querySelectorAll('.main-ui-pagination-page'))
        .map((a) => a.getAttribute('href'))
        .filter(Boolean);
      return { rows, pageUrls, selfName };
    });

    const firstPage = await extractListFromCurrentPage();
    const allListRows = [...firstPage.rows];
    const visitedPages = new Set([LIST_LEMBUR_URL]);

    for (const relUrl of pageOneOnly ? [] : firstPage.pageUrls) {
      const fullUrl = resolveSafeBpUrl(relUrl, '/ess/');
      if (!fullUrl || visitedPages.has(fullUrl)) continue;
      visitedPages.add(fullUrl);
      await gotoWithFallback(page, fullUrl);
      const nextData = await extractListFromCurrentPage();
      allListRows.push(...nextData.rows);
    }

    const filteredRows = allListRows.filter(row =>
      (!targetPeriode || String(row.periode || '').trim().toLowerCase() === targetPeriode)
      && (!selfOnly || isBpOwner(row.nrp, username))
      && (!targetReg || String(row.no_registrasi || '').trim().toUpperCase() === targetReg)
    );

    const dedupedSpl = [];
    const seenIds = new Set();
    for (const r of filteredRows) {
      if (!r.ess_lembur_id || seenIds.has(r.ess_lembur_id)) continue;
      seenIds.add(r.ess_lembur_id);
      dedupedSpl.push(r);
      if (dedupedSpl.length >= maxDetails) break;
    }

    const splList = [];
    for (const spl of dedupedSpl) {
      await gotoWithFallback(page, `${FORM_LEMBUR_URL}?id=${spl.ess_lembur_id}`);
      if (selfOnly && extractAuthenticatedBitrixUserId(await page.content()) !== accountId) continue;
      const detailRows = await page.evaluate(() => {
        const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
        const readCellVal = (td) => {
          if (!td) return '';
          const inp = td.querySelector('input');
          if (inp) return norm(inp.value);
          return norm(td.innerText);
        };
        const parseTimeCell = (td) => {
          if (!td) return '';
          const inputs = Array.from(td.querySelectorAll('input'));
          if (inputs.length >= 2) {
            return `${String(inputs[0].value || '00').padStart(2, '0')}:${String(inputs[1].value || '00').padStart(2, '0')}`;
          }
          const txt = norm(td.innerText);
          const m = txt.match(/(\d{1,2}:\d{2})/);
          return m ? m[1] : '';
        };
        const parseNum = (raw) => {
          const m = String(raw || '').match(/([\d.]+)/);
          return m ? Number(m[1]) : 0;
        };

        const out = [];
        for (const tr of document.querySelectorAll('#bodyLembur tr')) {
          const tds = Array.from(tr.querySelectorAll('td'));
          if (tds.length < 10) continue;
          const tgl = readCellVal(tds[0]);
          if (!/^\d{2}\/\d{2}\/\d{4}$/.test(tgl)) continue;
          out.push({
            tgl_dmy: tgl,
            day_name: readCellVal(tds[1]),
            keterangan: readCellVal(tds[2]),
            keperluan: readCellVal(tds[3]),
            start_time: parseTimeCell(tds[4]),
            end_time: parseTimeCell(tds[5]),
            total_lembur: parseNum(readCellVal(tds[8])),
            total_faktor: parseNum(readCellVal(tds[9])),
          });
        }
        return out;
      });

      const items = [];
      let totalJam = 0;
      let totalFaktor = 0;
      for (const d of detailRows) {
        const workDate = dmyToIso(d.tgl_dmy);
        if (!workDate) continue;
        totalJam += d.total_lembur || 0;
        totalFaktor += d.total_faktor || 0;
        items.push({
          work_date: workDate,
          day_name: d.day_name,
          keterangan: d.keterangan || 'Hari Kerja',
          keperluan: d.keperluan || 'Lembur BP NET',
          start_time: d.start_time || '17:00',
          end_time: d.end_time || '18:00',
          total_lembur: d.total_lembur || 0,
          total_faktor: d.total_faktor || 0,
        });
      }

      splList.push({
        ...spl,
        status: mapLemburApprovalStatus(spl.raw_status),
        total_jam: Number(totalJam.toFixed(2)),
        total_faktor: Number(totalFaktor.toFixed(2)),
        items,
      });
    }

    return { splList };
  });
}
