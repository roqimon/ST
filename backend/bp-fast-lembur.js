import crypto from 'crypto';
import { authenticateBP, extractAuthenticatedBitrixUserId, isBpOwner, resolveSafeBpUrl } from './bp-sync.js';
import {
  fetchAttendanceWithPlaywright,
  fetchLemburHistoryWithPlaywright,
} from './bp-playwright.js';

const BASE_URL = 'https://apps.binapertiwi.co.id';
const TIMEMAN_URL = `${BASE_URL}/timeman/timeman.php`;
const LIST_LEMBUR_URL = `${BASE_URL}/ess/list_lembur.php`;
const FORM_LEMBUR_URL = `${BASE_URL}/ess/form_lembur.php`;

const inFlightReauth = new Map();

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;/g, "'")
    .replace(/&nbsp;/gi, ' ');
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTagsWithNewlines(html) {
  return decodeHtmlEntities(
    String(html || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(div|p|li|tr|td|th|span)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\r/g, '');
}

function toBitrixDmy(dateStr) {
  if (!dateStr) return '';
  const trimmed = String(dateStr).trim();
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
  const dmyMatch = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (dmyMatch) return trimmed;
  return '';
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

function isLoginHtml(html) {
  return (
    html.includes('USER_LOGIN') &&
    html.includes('USER_PASSWORD') &&
    (html.includes('form_auth') || html.includes('name="Login"'))
  );
}

async function getFreshCookies(username, password, accountId) {
  if (!username || !password) {
    throw new Error('AUTH_EXPIRED: Sesi BP NET berakhir dan kredensial login BP belum diatur.');
  }
  const cleanUser = String(username).trim();
  const credHash = crypto.createHash('sha256').update(String(password)).digest('hex').slice(0, 16);
  const key = `${accountId || ""}:${cleanUser}:${credHash}`;
  if (!inFlightReauth.has(key)) {
    const p = authenticateBP(cleanUser, password, accountId).finally(() => {
      inFlightReauth.delete(key);
    });
    inFlightReauth.set(key, p);
  }
  return inFlightReauth.get(key);
}

async function fetchHtml(url, cookies, timeoutMs = 20000) {
  const resp = await fetch(url, {
    headers: {
      Cookie: cookies || '',
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} saat mengambil ${url}`);
  }
  return resp.text();
}

async function fetchAuthedHtml(url, { cookies, username, password, accountId }, timeoutMs = 20000) {
  let activeCookies = cookies || '';
  let refreshedCookies = null;

  const hasIdentity = html => !accountId || extractAuthenticatedBitrixUserId(html) === accountId;
  if (activeCookies) {
    const html = await fetchHtml(url, activeCookies, timeoutMs);
    if (!isLoginHtml(html) && hasIdentity(html)) {
      return { html, activeCookies, refreshedCookies };
    }
  }

  activeCookies = await getFreshCookies(username, password, accountId);
  refreshedCookies = activeCookies;
  const html = await fetchHtml(url, activeCookies, timeoutMs);
  if (isLoginHtml(html) || !hasIdentity(html)) {
    throw new Error('AUTH_FAILED: Gagal login ke portal BP NET dengan kredensial tersimpan.');
  }
  return { html, activeCookies, refreshedCookies };
}

function extractBalancedTagBlock(html, openTagRegex, tagName) {
  const m = openTagRegex.exec(html);
  if (!m) return '';
  const startIdx = m.index;
  const openRe = new RegExp(`<${tagName}\\b[^>]*>`, 'gi');
  const closeRe = new RegExp(`<\\/${tagName}>`, 'gi');
  let depth = 0;
  let pos = startIdx;

  // Scan nested tags so inner <table>/<tbody> do not truncate early
  const tokenRe = new RegExp(`<\\/?${tagName}\\b[^>]*>`, 'gi');
  tokenRe.lastIndex = startIdx;
  let tok;
  while ((tok = tokenRe.exec(html)) !== null) {
    if (tok[0].startsWith('</')) {
      depth -= 1;
      if (depth <= 0) {
        pos = tok.index + tok[0].length;
        return html.slice(startIdx, pos);
      }
    } else if (!tok[0].endsWith('/>')) {
      depth += 1;
    }
  }
  void openRe;
  void closeRe;
  return html.slice(startIdx);
}

function parseAttendanceGridHtml(rawHtml) {
  const html = String(rawHtml || '').replace(/<!--[\s\S]*?-->/g, '');
  const periodTitleMatch = html.match(/class="[^"]*\btimeman-top-title\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span|h\d)>/i);
  const periodTitle = stripTags(periodTitleMatch?.[1] || '');

  const selfBpEmployeeId = extractAuthenticatedBitrixUserId(html);

  const selfNameMatch =
    html.match(/<[^>]*id="user-name"[^>]*>([\s\S]*?)<\/[^>]+>/i) ||
    html.match(/<[^>]*class="[^"]*\buser-name\b[^"]*"[^>]*>([\s\S]*?)<\/[^>]+>/i);
  const selfName = stripTags(selfNameMatch?.[1] || '');

  const tableHtml = extractBalancedTagBlock(
    html,
    /<table\b[^>]*id="TM_WORKTIME_STATS_GRID_table"[^>]*>/i,
    'table'
  );
  if (!tableHtml) {
    return null;
  }

  const theadMatch = tableHtml.match(/<thead\b[^>]*>([\s\S]*?)<\/thead>/i);
  const headerSource = theadMatch ? theadMatch[1] : (tableHtml.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/i)?.[0] || '');
  const headerCells = [...headerSource.matchAll(/<(?:th|td)\b([^>]*)>([\s\S]*?)<\/(?:th|td)>/gi)];
  const dateColumns = [];
  headerCells.forEach((cell, colIdx) => {
    const attrs = cell[1] || '';
    const dataNameMatch = attrs.match(/data-name="([^"]*)"/i);
    const dataName = (dataNameMatch ? dataNameMatch[1] : '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(dataName)) {
      dateColumns.push({
        colIdx,
        workDate: dataName,
        dayLabel: stripTags(cell[2]),
      });
    }
  });

  const tbodyMatch = tableHtml.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i);
  const tbodyHtml = tbodyMatch ? tbodyMatch[1] : tableHtml;
  const bodyRows = tbodyHtml.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];

  let currentDepartment = '';
  const employees = [];
  const records = [];

  for (const tr of bodyRows) {
    if (/hidden="true"/i.test(tr) || /data-id="template_0"/i.test(tr)) continue;

    const deptMatch = tr.match(/class="[^"]*tm-department-name[^"]*"[^>]*>([\s\S]*?)<\/[^>]+>/i);
    if (deptMatch && !tr.includes('timeman-grid-user')) {
      const deptText = stripTags(deptMatch[1]);
      if (deptText) currentDepartment = deptText;
      continue;
    }

    const userLinkMatch = tr.match(
      /<a\b([^>]*class="[^"]*timeman-grid-user-name[^"]*"[^>]*)>([\s\S]*?)<\/a>/i
    );
    if (!userLinkMatch) continue;

    const employeeName = stripTags(userLinkMatch[2]);
    const hrefMatch = userLinkMatch[1].match(/href="([^"]*)"/i);
    const profileHref = hrefMatch ? hrefMatch[1] : '';
    const empIdMatch = profileHref.match(/\/user\/(\d+)\//i);
    const bpEmployeeId = empIdMatch ? empIdMatch[1] : '';

    const posMatch = tr.match(
      /class="[^"]*timeman-grid-user-(?:position|company)[^"]*"[^>]*>([\s\S]*?)<\/span>/i
    );
    let employeePosition = stripTags(posMatch?.[1] || '');
    if (employeePosition === employeeName) employeePosition = '';
    if (!employeePosition) {
      const infoBlock = tr.match(/class="[^"]*timeman-grid-user-info[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
      const fullUserText = stripTags(infoBlock?.[1] || '');
      if (fullUserText.startsWith(employeeName)) {
        employeePosition = fullUserText.slice(employeeName.length).trim();
      }
    }

    employees.push({
      bp_employee_id: bpEmployeeId,
      employee_name: employeeName,
      employee_position: employeePosition,
      department: currentDepartment,
    });

    const tdMatches = [...tr.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)];
    for (const col of dateColumns) {
      const tdHtml = tdMatches[col.colIdx]?.[1];
      if (!tdHtml) continue;
      const rcIdx = tdHtml.indexOf('data-role="worktime-record-cell"');
      if (rcIdx === -1) continue;

      const tagStart = tdHtml.lastIndexOf('<div', rcIdx);
      const cellTagOpen = tdHtml.slice(tagStart, tdHtml.indexOf('>', rcIdx) + 1);
      const recordId = (cellTagOpen.match(/data-id="([^"]*)"/i)?.[1] || '').trim();
      const reportPath = decodeHtmlEntities(cellTagOpen.match(/data-href="([^"]*)"/i)?.[1] || '').trim();

      const cellInner = tdHtml.slice(tagStart);
      const durMatch = cellInner.match(/class="[^"]*timeman-grid-worktime-duration-value[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
      // Duration contains nested <span>h </span><span>m</span>, extract inner block carefully
      let duration = '';
      if (durMatch) {
        const durBlock = extractBalancedTagBlock(
          cellInner,
          /<span\b[^>]*class="[^"]*timeman-grid-worktime-duration-value[^"]*"[^>]*>/i,
          'span'
        );
        duration = decodeHtmlEntities(durBlock.replace(/<[^>]+>/g, ''))
          .replace(/\s+/g, ' ')
          .trim();
      }

      const intervalBlock = extractBalancedTagBlock(
        cellInner,
        /<div\b[^>]*data-role="start-end"[^>]*>/i,
        'div'
      );
      const intervalText = stripTags(intervalBlock);
      const intervalMatch = intervalText.match(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/);
      const clockIn = intervalMatch ? intervalMatch[1] : '';
      const clockOut = intervalMatch ? intervalMatch[2] : '';

      const visibleCellHtml = cellInner
        .replace(/<div\b[^>]*class="[^"]*\btimeman-hide\b[^"]*"[^>]*>[\s\S]*?<\/div>/gi, ' ')
        .replace(/<span\b[^>]*class="[^"]*\btimeman-hide\b[^"]*"[^>]*>[\s\S]*?<\/span>/gi, ' ');
      const cellText = stripTags(visibleCellHtml);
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
        clock_in_status: cinMatch ? cinMatch[1].replace(/\|/g, '').trim() : '',
        clock_out_status: coutMatch ? coutMatch[1].replace(/\|/g, '').trim() : '',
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
}

function parseReportDetailHtml(html) {
  const lines = stripTagsWithNewlines(html)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const findAfter = (label) => {
    const idx = lines.findIndex((l) => l.toLowerCase() === label.toLowerCase());
    return idx >= 0 ? lines.slice(idx + 1, idx + 6) : [];
  };
  const toLines = findAfter('To');
  const cinLines = findAfter('Clocked in');
  const coutLines = findAfter('Clocked out');

  const parseLatLon = (arr) => {
    // BP menulis "Lat,Lon : -3.1,104.2" (tanpa spasi setelah koma) — terima
    // variasi spasi apa pun supaya koordinat tidak hilang.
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
}
export { parseReportDetailHtml };

/**
 * Penarikan data absensi cepat menggunakan HTTP fetch langsung ke /timeman/timeman.php.
 * Otomatis fallback ke Playwright jika struktur HTML tidak sesuai.
 */
export async function fetchAttendanceFast({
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

  let html;
  let activeCookies;
  let refreshedCookies = null;
  try {
    const res = await fetchAuthedHtml(targetUrl, { cookies, username, password, accountId }, 20000);
    html = res.html;
    activeCookies = res.activeCookies;
    refreshedCookies = res.refreshedCookies;
  } catch (err) {
    if (String(err.message || '').startsWith('AUTH_')) throw err;
    return fetchAttendanceWithPlaywright({
      cookies,
      username,
      password,
      from,
      to,
      includeDetails,
      maxDetails,
      selfOnly,
      accountId,
    });
  }

  const parsed = parseAttendanceGridHtml(html);
  if (!parsed) {
    return fetchAttendanceWithPlaywright({
      cookies: activeCookies,
      username,
      password,
      from,
      to,
      includeDetails,
      maxDetails,
      selfOnly,
      accountId,
    });
  }

  if (selfOnly) {
    const ownId = accountId && parsed.selfBpEmployeeId === accountId ? accountId : '';
    const matchesSelf = row => Boolean(ownId) && String(row.bp_employee_id) === ownId;
    parsed.employees = parsed.employees.filter(matchesSelf);
    parsed.records = parsed.records.filter(matchesSelf);
  }

  if (includeDetails && parsed.records.length > 0) {
    const limit = Math.max(1, Math.min(Number(maxDetails) || 31, 62));
    const targets = parsed.records.filter((r) => Boolean(r.report_path)).slice(0, limit);
    const detailMap = new Map();
    const batchSize = 8;
    for (let i = 0; i < targets.length; i += batchSize) {
      const batch = targets.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (t) => {
          try {
            const parsedUrl = new URL(t.report_path, BASE_URL);
            if (parsedUrl.origin !== BASE_URL) return;
            const dHtml = await fetchHtml(parsedUrl.toString(), activeCookies, 12000);
            detailMap.set(t.report_path, parseReportDetailHtml(dHtml));
          } catch {}
        })
      );
    }

    for (const rec of parsed.records) {
      const d = rec.report_path ? detailMap.get(rec.report_path) : null;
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
    url: targetUrl,
    periodTitle: parsed.periodTitle,
    selfBpEmployeeId: parsed.selfBpEmployeeId || '',
    selfName: parsed.selfName || '',
    dateColumns: parsed.dateColumns,
    employees: parsed.employees,
    records: parsed.records,
    refreshedCookies,
  };
}

function parseLemburListHtml(rawHtml) {
  const html = String(rawHtml || '').replace(/<!--[\s\S]*?-->/g, '');
  const selfNameMatch =
    html.match(/<[^>]*id="user-name"[^>]*>([\s\S]*?)<\/[^>]+>/i) ||
    html.match(/<[^>]*class="[^"]*\buser-name\b[^"]*"[^>]*>([\s\S]*?)<\/[^>]+>/i);
  const selfName = stripTags(selfNameMatch?.[1] || '');

  const rows = [];
  const trMatches = html.match(/<tr\b[^>]*class="[^"]*main-grid-row[^"]*"[\s\S]*?<\/tr>/gi) || [];
  let hasGridMarkup = html.includes('main-grid-row');

  for (const tr of trMatches) {
    if (/hidden="true"/i.test(tr) || /main-grid-row-empty/i.test(tr) || /main-grid-row-head/i.test(tr)) {
      continue;
    }
    const cells = [...tr.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => stripTags(m[1]));
    if (cells.length < 7 || !cells[1]) continue;
    const dataIdMatch = tr.match(/data-id="(\d+)"/i);
    const dataId = Number(dataIdMatch ? dataIdMatch[1] : 0);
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

  const pageUrls = [];
  const pagMatches = html.matchAll(/<a\b([^>]*class="[^"]*main-ui-pagination-page[^"]*"[^>]*)>/gi);
  for (const m of pagMatches) {
    const hrefMatch = m[1].match(/href="([^"]+)"/i);
    if (hrefMatch?.[1]) {
      pageUrls.push(decodeHtmlEntities(hrefMatch[1]));
    }
  }

  return { hasGridMarkup, rows, pageUrls, selfName };
}

function parseLemburDetailHtml(rawHtml) {
  const html = String(rawHtml || '').replace(/<!--[\s\S]*?-->/g, '');
  const bodyIdx = html.indexOf('id="bodyLembur"');
  if (bodyIdx === -1) return [];
  const endMarker = html.indexOf('totaltotalvalue', bodyIdx);
  const slice = endMarker > bodyIdx ? html.slice(bodyIdx, endMarker) : html.slice(bodyIdx, bodyIdx + 200000);

  const readCellVal = (tdHtml) => {
    if (!tdHtml) return '';
    const inpMatch = tdHtml.match(/<input\b[^>]*value="([^"]*)"[^>]*>/i);
    if (inpMatch) return decodeHtmlEntities(inpMatch[1]).trim();
    return stripTags(tdHtml);
  };
  const parseTimeCell = (tdHtml) => {
    if (!tdHtml) return '';
    const inputs = [...tdHtml.matchAll(/<input\b[^>]*value="([^"]*)"[^>]*>/gi)];
    if (inputs.length >= 2) {
      return `${String(inputs[0][1] || '00').padStart(2, '0')}:${String(inputs[1][1] || '00').padStart(2, '0')}`;
    }
    const txt = stripTags(tdHtml);
    const m = txt.match(/(\d{1,2}:\d{2})/);
    return m ? m[1] : '';
  };
  const parseNum = (raw) => {
    const m = String(raw || '').match(/([\d.]+)/);
    return m ? Number(m[1]) : 0;
  };

  const out = [];
  const trMatches = slice.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];
  for (const tr of trMatches) {
    const tds = [...tr.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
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
}

/**
 * Penarikan riwayat SPL cepat menggunakan HTTP fetch paralel ke /ess/list_lembur.php dan detailnya.
 * Otomatis fallback ke Playwright jika markup grid tidak ditemukan.
 */
export async function fetchLemburHistoryFast({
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

  let firstHtml;
  let activeCookies;
  let refreshedCookies = null;
  try {
    const res = await fetchAuthedHtml(LIST_LEMBUR_URL, { cookies, username, password, accountId }, 20000);
    firstHtml = res.html;
    activeCookies = res.activeCookies;
    refreshedCookies = res.refreshedCookies;
  } catch (err) {
    if (String(err.message || '').startsWith('AUTH_')) throw err;
    return fetchLemburHistoryWithPlaywright({
      cookies,
      username,
      password,
      periode,
      maxDetails,
      selfOnly,
      accountId,
      pageOneOnly,
      targetNoRegistrasi,
    });
  }

  if (selfOnly && (!accountId || extractAuthenticatedBitrixUserId(firstHtml) !== accountId)) {
    throw new Error('AUTH_FAILED: Identitas portal BP untuk riwayat lembur tidak dapat diverifikasi.');
  }
  const firstPage = parseLemburListHtml(firstHtml);
  if (!firstPage.hasGridMarkup) {
    return fetchLemburHistoryWithPlaywright({
      cookies: activeCookies,
      username,
      password,
      periode,
      maxDetails,
      selfOnly,
      accountId,
      pageOneOnly,
      targetNoRegistrasi,
    });
  }

  const allListRows = [...firstPage.rows];
  if (!pageOneOnly) {
    const visitedPages = new Set([LIST_LEMBUR_URL]);
    const extraUrls = [];
    for (const relUrl of firstPage.pageUrls) {
      const fullUrl = resolveSafeBpUrl(relUrl, '/ess/');
      if (!fullUrl || visitedPages.has(fullUrl)) continue;
      visitedPages.add(fullUrl);
      extraUrls.push(fullUrl);
    }

    if (extraUrls.length > 0) {
      const extraHtmls = await Promise.all(
        extraUrls.map((u) => fetchHtml(u, activeCookies, 20000).catch(() => ''))
      );
      for (const h of extraHtmls) {
        if (!h || isLoginHtml(h)) continue;
        allListRows.push(...parseLemburListHtml(h).rows);
      }
    }
  }

  const filteredRows = allListRows.filter(row =>
    (!targetPeriode || String(row.periode || '').trim().toLowerCase() === targetPeriode)
    && (!selfOnly || isBpOwner(row.nrp, username))
  );

  const targetReg = String(targetNoRegistrasi || '').trim().toUpperCase();
  const dedupedSpl = [];
  const seenIds = new Set();
  for (const r of filteredRows) {
    if (!r.ess_lembur_id || seenIds.has(r.ess_lembur_id)) continue;
    if (targetReg && String(r.no_registrasi || '').trim().toUpperCase() !== targetReg) continue;
    seenIds.add(r.ess_lembur_id);
    dedupedSpl.push(r);
    if (dedupedSpl.length >= maxDetails) break;
  }

  const splList = [];
  const batchSize = 5;
  for (let i = 0; i < dedupedSpl.length; i += batchSize) {
    const batch = dedupedSpl.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      batch.map(async (spl) => {
        try {
          const dHtml = await fetchHtml(`${FORM_LEMBUR_URL}?id=${spl.ess_lembur_id}`, activeCookies, 20000);
          if (selfOnly && extractAuthenticatedBitrixUserId(dHtml) !== accountId) return null;
          const detailRows = parseLemburDetailHtml(dHtml);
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
          return {
            ...spl,
            status: mapLemburApprovalStatus(spl.raw_status),
            total_jam: Number(totalJam.toFixed(2)),
            total_faktor: Number(totalFaktor.toFixed(2)),
            items,
          };
        } catch {
          return null;
        }
      })
    );
    splList.push(...batchResults.filter(Boolean));
  }

  return { splList, refreshedCookies };
}
