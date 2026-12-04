/**
 * Modul Sinkronisasi Bitrix Bina Pertiwi (Lightweight HTTP Client)
 * Dilengkapi Smart Session Persistence (Reusable Cookie)
 */

const BASE_URL = 'https://apps.binapertiwi.co.id';
const LIST_WO_URL = `${BASE_URL}/workorder/lists.php`;
const DASHBOARD_WO_URL = `${BASE_URL}/workorder/dashboardwo.php`;
const LIST_ST_URL = `${BASE_URL}/ess/list_deklarasidinas.php`;
const LIST_PENGAJUAN_URL = `${BASE_URL}/ess/list_pengajuandinas.php`;
const LOGIN_ACTION_URL = `${BASE_URL}/workorder/lists.php?login=yes`;

/**
 * Bersihkan nama customer dari tag HTML, nilai placeholder '-', serta kode ID SAP di depan (mis. "48558 - PT ...")
 */
function cleanCustomerName(raw) {
  if (!raw) return '';
  let val = String(raw).replace(/&amp;/g, '&').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!val || val === '-' || val === '—') return '';
  val = val.replace(/^\d+\s*-\s*/, '').trim();
  if (!val || val === '-' || val === '—') return '';
  return val;
}

/**
 * Parsing HTML tabel Bitrix Work Order (dashboardwo.php & lists.php)
 */
export function parseWorkOrderHtml(html) {
  const workOrders = [];

  if (html.includes('USER_LOGIN') && html.includes('USER_PASSWORD') && html.includes('form_auth')) {
    throw new Error('AUTH_EXPIRED');
  }

  // Petakan indeks kolom berdasarkan header <th> (mis. data-name="custname" & "unitmodel" pada dashboardwo.php)
  const headers = [...html.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map(m => {
    const nameMatch = m[0].match(/data-name="([^"]*)"/i);
    const dataName = (nameMatch ? nameMatch[1] : '').toLowerCase().trim();
    const text = m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    return { dataName, text };
  });
  const findColIdx = (dataNames, textKeywords) => headers.findIndex(
    h => dataNames.includes(h.dataName) || textKeywords.some(k => h.text.includes(k))
  );
  const custColIdx = findColIdx(['custname', 'customer', 'customer_name'], ['customer', 'pelanggan']);
  const unitColIdx = findColIdx(['unitmodel', 'unit_model', 'material'], ['unit model', 'material']);

  const rowMatches = html.match(/<tr[^>]*class="[^"]*main-grid-row[^"]*"[\s\S]*?<\/tr>/gi) || [];

  for (const row of rowMatches) {
    if (row.includes('template_0') || row.includes('hidden="true"')) continue;

    const titleMatch = row.match(/<a[^>]*href="([^"]*)"[^>]*class="[^"]*task-title[^"]*"[^>]*>([\s\S]*?)<\/a>/i)
      || row.match(/<a[^>]*class="[^"]*task-title[^"]*"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!titleMatch) continue;

    const detail_path = (titleMatch[1] || '').trim();
    const rawTitle = titleMatch[2].replace(/&amp;/g, '&').replace(/<[^>]+>/g, '').trim();
    const splitDash = rawTitle.split(/\s*-\s*/);
    const wo_number = (splitDash[0] || '').trim();
    const job_description = splitDash.slice(1).join(' - ').trim() || 'Servis / Inspeksi Unit';

    if (!wo_number || wo_number.length < 5) continue;

    let status = 'ACTIVE';
    if (/task-status-text-color-completed|completed|closed|selesai/i.test(row)) {
      status = 'CLOSED';
    }

    const cells = (custColIdx >= 0 || unitColIdx >= 0)
      ? [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m => m[1].replace(/&amp;/g, '&').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
      : [];

    let customer = '';
    const projectLinkMatch = row.match(/<a[^>]*target="_blank"[^>]*>([\s\S]*?)<\/a>/i);
    if (projectLinkMatch) {
      customer = cleanCustomerName(projectLinkMatch[1]);
    } else if (custColIdx >= 0 && cells[custColIdx]) {
      customer = cleanCustomerName(cells[custColIdx]);
    }

    let unit_model = '';
    if (unitColIdx >= 0 && cells[unitColIdx] && cells[unitColIdx] !== '-') {
      unit_model = cells[unitColIdx].split('/')[0].trim();
    }

    workOrders.push({
      wo_number,
      customer,
      unit_model,
      serial_number: '',
      job_description: job_description || 'Pekerjaan Servis Lapangan',
      status,
      detail_path
    });
  }

  const seen = new Set();
  const deduped = [];
  for (const item of workOrders) {
    if (!seen.has(item.wo_number)) {
      seen.add(item.wo_number);
      deduped.push(item);
    }
  }

  return deduped;
}

/**
 * Parsing HTML halaman detail Work Order (/workorder/view.php?id=...)
 * Mengambil Material (sebelum '/'), Serial Number, dan Customer Name.
 */
export function parseWorkOrderDetailHtml(html) {
  const result = { unit_model: '', serial_number: '', customer: '' };
  const rowMatches = [...html.matchAll(/<tr[^>]*>[\s\S]*?<td[^>]*class="[^"]*task-detail-property-name[^"]*"[^>]*>([\s\S]*?)<\/td>[\s\S]*?<td[^>]*class="[^"]*task-detail-property-value[^"]*"[^>]*>([\s\S]*?)<\/td>[\s\S]*?<\/tr>/gi)];

  for (const m of rowMatches) {
    const label = m[1].replace(/<[^>]+>/g, '').trim().toLowerCase();
    const rawVal = m[2].replace(/&amp;/g, '&').replace(/<[^>]+>/g, '').trim();
    if (!rawVal || rawVal === '-') continue;

    if (label === 'material') {
      result.unit_model = rawVal.split('/')[0].trim();
    } else if (label === 'serial number') {
      result.serial_number = rawVal;
    } else if (label === 'customer name' || label === 'customer' || label === 'nama customer') {
      result.customer = cleanCustomerName(rawVal);
    }
  }
  const tcMatch = html.match(/(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}:\d{2}:\d{2})[\s\S]{0,200}?Task\s+created/i);
  if (tcMatch) {
    const [, dd, mm, yyyy, hhmmss] = tcMatch;
    result.task_created_at = `${yyyy}-${mm}-${dd} ${hhmmss}`;
  }
  return result;
}

/**
 * Parsing HTML tabel Daftar Surat Tugas Dinas dari ESS (/ess/list_deklarasidinas.php)
 */
export function parseSuratTugasHtml(html) {
  const stList = [];

  if (html.includes('USER_LOGIN') && html.includes('USER_PASSWORD') && html.includes('form_auth')) {
    throw new Error('AUTH_EXPIRED');
  }

  const tableMatches = [...html.matchAll(/<table[^>]*>((?:(?!<table\b)[\s\S])*?)<\/table>/gi)];
  let targetTable = '';
  for (const t of tableMatches) {
    if (t[0].includes('No. Registrasi Deklarasi') || t[0].includes('Tanggal Mulai')) {
      targetTable = t[0];
      break;
    }
  }

  let employeeProfile = null;

  if (targetTable) {
    const rows = [...targetTable.matchAll(/<tr[\s\S]*?<\/tr>/gi)];
    // Baca header <th> dari baris pertama untuk pemetaan kolom dinamis
    const headerCells = rows.length > 0
      ? [...rows[0][0].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)]
          .map(m => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase())
      : [];

    const findCol = (keywords, fallbackIdx) => {
      const idx = headerCells.findIndex(h => keywords.some(k => h.includes(k)));
      return idx >= 0 ? idx : fallbackIdx;
    };

    const idxNoDekl = findCol(['no. registrasi deklarasi', 'no registrasi deklarasi'], 1);
    const idxNoSt = findCol(['no. registrasi pengajuan', 'no. surat tugas', 'no surat tugas', 'no. st', 'no st'], 2);
    const idxPemohon = findCol(['pemohon', 'nama'], 4);
    const idxNrp = findCol(['nrp'], 5);
    const idxDept = findCol(['dept', 'departemen', 'jabatan', 'bagian'], 6);
    const idxTglMulai = findCol(['tanggal mulai', 'tgl mulai'], 8);
    const idxTglSelesai = findCol(['tanggal selesai', 'tgl selesai'], 9);
    const idxKeperluan = findCol(['keperluan', 'agenda', 'tujuan'], 10);
    const idxCustomer = findCol(['customer', 'pelanggan', 'perusahaan'], 11);
    const idxLokasi = findCol(['lokasi', 'tempat'], 12);
    const idxStatus = findCol(['status', 'approval'], 14);

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i][0];
      const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)]
        .map(m => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

      if (cells.length >= 10) {
        const no_st = cells[idxNoSt] || cells.find(c => /^BP\/HC\/PST\//i.test(c)) || '';
        if (!no_st) continue;
        const pemohon = cells[idxPemohon] || '';
        const nrp = cells[idxNrp] || '';
        const dept = cells[idxDept] || '';
        const tgl_mulai_raw = cells[idxTglMulai] || ''; // DD/MM/YYYY
        const tgl_selesai_raw = cells[idxTglSelesai] || ''; // DD/MM/YYYY
        const keperluan = cells[idxKeperluan] || 'Dinas Lapangan';
        const customer = cells[idxCustomer] || '';
        const lokasi = cells[idxLokasi] || '';
        const no_deklarasi = (cells[idxNoDekl] || '').trim();
        const rawStatus = (cells[idxStatus] || '').trim();
        const statusSteps = rawStatus.split(/\s*->\s*/).map(s => s.trim()).filter(Boolean);
        const lastStep = statusSteps.length > 0 ? statusSteps[statusSteps.length - 1] : rawStatus;

        let status = 'ACTIVE';
        if (/declined?|reject|tolak|revis[ie]/i.test(lastStep)) {
          status = 'DECLINED';
        } else if (/dept\s*head\s*\(\s*approved\s*\)|completed|closed|selesai/i.test(lastStep)) {
          status = 'DECLARED';
        } else if ((no_deklarasi && no_deklarasi !== '-') || /approved|confirmed/i.test(lastStep)) {
          status = 'ON_PROGRESS';
        }
        const hrefMatch = row.match(/href=["']([^"']*(?:deklarasi|detail|view|ID=)[^"']*)["']/i);
        const detail_path = hrefMatch ? hrefMatch[1].replace(/&amp;/g, '&') : '';

        if (!employeeProfile && pemohon && nrp) {
          employeeProfile = { pemohon, nrp, dept };
        }

        const toIsoDate = (dStr) => {
          if (!dStr) return null;
          const parts = dStr.split('/');
          if (parts.length === 3) {
            return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
          }
          return dStr;
        };

        const start_date = toIsoDate(tgl_mulai_raw);
        const end_date = toIsoDate(tgl_selesai_raw);

        const idMatch = row.match(/form_deklarasidinas\.php\?id=(\d+)/i);
        const ess_form_id = idMatch ? parseInt(idMatch[1]) : null;

        stList.push({
          st_number: no_st,
          title: keperluan + (lokasi ? ` (${lokasi})` : ''),
          pemohon,
          nrp,
          dept,
          start_date,
          end_date,
          advance_money: 0,
          customer,
          lokasi,
          status,
          ess_form_id,
          detail_path: detail_path || (ess_form_id ? `/ess/form_deklarasidinas.php?id=${ess_form_id}` : '')
        });
      }
    }
  }

  return { stList, employeeProfile };
}

/**
 * Parsing HTML tabel Daftar Pengajuan Dinas dari ESS (/ess/list_pengajuandinas.php)
 * Hanya mengambil ST yang sudah disetujui sampai DEPT HEAD (APPROVED) dan tidak di-cancel.
 */
export function parsePengajuanDinasHtml(html) {
  const stList = [];

  if (html.includes('USER_LOGIN') && html.includes('USER_PASSWORD') && html.includes('form_auth')) {
    throw new Error('AUTH_EXPIRED');
  }

  const tableMatches = [...html.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/gi)];
  let targetTable = '';
  for (const t of tableMatches) {
    if (t[0].includes('Tanggal Mulai') && t[0].includes('BP/')) {
      targetTable = t[0];
      break;
    }
  }

  let employeeProfile = null;

  if (targetTable) {
    const rows = [...targetTable.matchAll(/<tr[\s\S]*?<\/tr>/gi)];
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i][0];
      const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)]
        .map(m => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

      if (cells.length >= 12 && cells[1] && cells[1].includes('BP/')) {
        const no_st = cells[1];
        const pemohon = cells[2];
        const nrp = cells[3];
        const dept = cells[4];
        const tgl_mulai_raw = cells[6]; // DD/MM/YYYY
        const tgl_selesai_raw = cells[7]; // DD/MM/YYYY
        const keperluan = cells[8] || 'Dinas Lapangan';
        const customer = cells[9] || '';
        const lokasi = cells[10] || '';
        const rawStatus = (cells[11] || '').trim();

        const isApproved = /dept\s*head\s*\(\s*approved\s*\)/i.test(rawStatus) && !/cancel|reject|tolak/i.test(rawStatus);
        if (!isApproved) continue;

        if (!employeeProfile && pemohon && nrp) {
          employeeProfile = { pemohon, nrp, dept };
        }

        const toIsoDate = (dStr) => {
          if (!dStr) return null;
          const parts = dStr.split('/');
          if (parts.length === 3) {
            return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
          }
          return dStr;
        };

        const start_date = toIsoDate(tgl_mulai_raw);
        const end_date = toIsoDate(tgl_selesai_raw);

        if (no_st && start_date && end_date) {
          stList.push({
            st_number: no_st,
            title: keperluan + (lokasi ? ` (${lokasi})` : ''),
            pemohon,
            nrp,
            dept,
            start_date,
            end_date,
            advance_money: 0,
            customer,
            lokasi,
            status: 'ACTIVE',
            ess_form_id: null,
            detail_path: ''
          });
        }
      }
    }
  }

  return { stList, employeeProfile };
}

/**
 * Lakukan login ke portal Bitrix Bina Pertiwi dan kembalikan Cookie sesi yang valid
 */
export async function authenticateBP(username, password) {
  if (!username || !password) {
    throw new Error('Username atau Password akun Bina Pertiwi belum diisi.');
  }

  const initRes = await fetch(LIST_WO_URL, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
    }
  });

  let cookies = extractCookies(initRes.headers);
  const initHtml = await initRes.text();

  let bitrixSessid = '';
  const sessidMatch = initHtml.match(/'bitrix_sessid'\s*:\s*'([a-f0-9]+)'/);
  if (sessidMatch) {
    bitrixSessid = sessidMatch[1];
  }

  const bodyParams = new URLSearchParams();
  bodyParams.append('AUTH_FORM', 'Y');
  bodyParams.append('TYPE', 'AUTH');
  bodyParams.append('backurl', '/workorder/lists.php');
  bodyParams.append('USER_LOGIN', username.trim());
  bodyParams.append('USER_PASSWORD', password);
  bodyParams.append('USER_REMEMBER', 'Y');
  if (bitrixSessid) {
    bodyParams.append('sessid', bitrixSessid);
  }

  const loginRes = await fetch(LOGIN_ACTION_URL, {
    method: 'POST',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Content-Type': 'application/x-www-form-urlencoded',
      'Cookie': cookies,
      'Referer': LIST_WO_URL
    },
    body: bodyParams.toString(),
    redirect: 'manual'
  });

  const loginCookies = extractCookies(loginRes.headers);
  cookies = mergeCookies(cookies, loginCookies);

  return cookies;
}

/**
 * Sinkronisasi Data Bitrix dengan Session Re-use (Cepat & Hemat)
 * Jika session cookie masih valid, tidak perlu login ulang.
 * Jika session expired, otomatis re-login menggunakan kredensial tersimpan.
 */
export function parseSuratTugasDetailHtml(html) {
  const expenses = [];
  let totalAdvance = 0;
  let foundExpenseTable = false;
  let hasWoColumn = false;
  if (!html || typeof html !== 'string') return { expenses, totalAdvance, woRequired: false };

  const tableMatches = [...html.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/gi)];
  for (const tbl of tableMatches) {
    const tHtml = tbl[0];
    if (!/Uang Muka/i.test(tHtml) || !/Tanggal Kuitansi/i.test(tHtml)) continue;
    foundExpenseTable = true;
    const rows = [...tHtml.matchAll(/<tr[\s\S]*?<\/tr>/gi)];
    if (rows.length > 0 && /nomor\s*wo|no\.?\s*wo/i.test(rows[0][0])) {
      hasWoColumn = true;
    }
    let currentCategory = 'Lainnya';
    for (let i = 1; i < rows.length; i++) {
      const rawCells = [...rows[i][0].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m => m[1]);
      const cells = rawCells.map(c => c.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      if (cells.length < 2) continue;

      const firstCellUpper = (cells[0] || '').toUpperCase();
      if (firstCellUpper === 'TOTAL' || firstCellUpper.startsWith('KEMBALI KE')) break;

      if (cells[0]) {
        currentCategory = cells[0];
        const umRaw = (cells[1] || '').replace(/Rp\.?\s*/gi, '').replace(/\.\d{2}$/, '').replace(/[^\d]/g, '');
        const umVal = parseInt(umRaw, 10) || 0;
        if (umVal > 0) totalAdvance += umVal;
      }
      if (cells.length < 4) continue;

      const nilaiRaw = cells[2] || '';
      const ketRaw = cells[3] || '';
      const tglRaw = cells[4] || '';
      const uploadHtml = rawCells[5] || '';
      const woRaw = (cells[6] || '').trim();

      const cleanNilai = nilaiRaw.replace(/Rp\.?\s*/gi, '').replace(/\.\d{2}$/, '').replace(/[^\d]/g, '');
      const amount = parseInt(cleanNilai, 10) || 0;
      if (amount <= 0) continue;

      let dateStr = null;
      const dm = tglRaw.match(/(\d{2})[\/\-](\d{2})[\/\-](\d{4})/);
      if (dm) dateStr = `${dm[3]}-${dm[2]}-${dm[1]}`;

      const fileMatch = uploadHtml.match(/href=["']([^"']+)["']/i);
      const receiptUrl = fileMatch ? fileMatch[1].replace(/&amp;/g, '&').trim() : null;

      expenses.push({
        date: dateStr,
        description: ketRaw || currentCategory,
        amount,
        category: currentCategory,
        wo_number: /^\d{6,}$/.test(woRaw) ? woRaw : null,
        receipt_url: receiptUrl
      });
    }
  }
  const isOthersTravel = /Status\s*Perjalanan[\s\S]{0,120}?\bOthers\b/i.test(html);
  const woRequired = foundExpenseTable ? hasWoColumn : !isOthersTravel;
  return { expenses, totalAdvance, woRequired };
}

export function parseUserPositionFromProfileHtml(html) {
  if (!html) return '';
  // Pola umum Bitrix24 Intranet Profile: label "Position" / "Jabatan" diikuti nilai di elemen berikutnya
  const patterns = [
    /Position\s*<\/[^>]+>\s*<[^>]+[^>]*>([^<]+)</i,
    /Position[\s\S]{0,120}?<td[^>]*>([\s\S]*?)<\/td>/i,
    /user-profile-block-title[^>]*>\s*Position\s*<\/[^>]+>[\s\S]{0,120}?<[^>]+>([\s\S]*?)<\/[^>]+>/i,
    /WORK_POSITION["']?\s*[:=]\s*["']([^"']+)["']/i
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m && m[1]) {
      const val = m[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim();
      if (val && val !== '-' && val.toLowerCase() !== 'position') {
        return val;
      }
    }
  }
  return '';
}

export function extractBitrixUserId(html) {
  if (!html) return null;
  const m = html.match(/['"]USER_ID['"]\s*:\s*['"]?(\d+)['"]?/i)
    || html.match(/\/company\/personal\/user\/(\d+)\//i);
  return m ? m[1] : null;
}

async function createSessionPool(username, password, primaryCookie, size = 5) {
  const pool = primaryCookie ? [primaryCookie] : [];
  if (!username || !password || size <= pool.length) return pool;
  const needed = size - pool.length;
  const results = await Promise.allSettled(
    Array.from({ length: needed }, () => authenticateBP(username, password))
  );
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value) pool.push(r.value);
  }
  return pool;
}

export async function syncBitrixData(username, password, existingCookies = null, options = {}) {
  let cookies = existingCookies;
  let newCookiesGenerated = false;

  const tryFetchData = async (activeCookie) => {
    const poolSize = options.sessionPoolSize ?? 5;
    const sessionPool = await createSessionPool(username, password, activeCookie, poolSize);

    // 1. Ambil halaman dashboardwo.php menggunakan Multi-Session Pool agar bebas PHP session lock
    const woMap = new Map();
    let bitrixUserId = null;
    const maxPages = options.maxWoPages ?? (options.skipDetails ? 5 : 50);
    const woDateMap = new Map();
    const extractWoDates = (html) => {
      const rowRegex = /<tr[^>]*class="[^"]*main-grid-row[^"]*"[^>]*>([\s\S]*?)<\/tr>/g;
      let m;
      while ((m = rowRegex.exec(html)) !== null) {
        const rowHtml = m[1];
        const woMatch = rowHtml.match(/(\d{10})\s*-/);
        const dateMatch = rowHtml.match(/(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}:\d{2}:\d{2})/);
        if (woMatch && dateMatch && !woDateMap.has(woMatch[1])) {
          const [, dd, mm, yyyy, hhmmss] = dateMatch;
          woDateMap.set(woMatch[1], `${yyyy}-${mm}-${dd} ${hhmmss}`);
        }
      }
    };

    const dashBatch = Math.max(1, sessionPool.length);
    for (let startPage = 1; startPage <= maxPages; startPage += dashBatch) {
      const batchPages = [];
      for (let p = startPage; p < startPage + dashBatch && p <= maxPages; p++) {
        batchPages.push(p);
      }
      const htmlList = await Promise.all(batchPages.map((p, idx) => {
        const url = p === 1 ? DASHBOARD_WO_URL : `${DASHBOARD_WO_URL}?PAGEN_1=${p}`;
        const cookie = sessionPool[idx % sessionPool.length];
        return fetch(url, {
          signal: AbortSignal.timeout(25000),
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Cookie': cookie,
            'Referer': LIST_WO_URL
          }
        }).then(r => r.text()).catch(() => '');
      }));

      let totalAddedInBatch = 0;
      let lastPageCount = 0;
      for (const html of htmlList) {
        if (!html) continue;
        if (!bitrixUserId) bitrixUserId = extractBitrixUserId(html);
        extractWoDates(html);
        const pageWos = parseWorkOrderHtml(html);
        lastPageCount = pageWos.length;
        for (const w of pageWos) {
          if (!woMap.has(w.wo_number)) {
            woMap.set(w.wo_number, w);
            totalAddedInBatch++;
          }
        }
      }
      if (totalAddedInBatch === 0 || lastPageCount < 100) break;
    }

    // Pre-sort berdasarkan Task ID terbaru (urutan pembuatan task di Bitrix) agar top N tidak meleset
    const sortedByTaskId = Array.from(woMap.values()).sort((a, b) => {
      const idDiff = extractWoTaskId(b.detail_path) - extractWoTaskId(a.detail_path);
      if (idDiff !== 0) return idDiff;
      const da = woDateMap.get(a.wo_number) || '';
      const db = woDateMap.get(b.wo_number) || '';
      return db.localeCompare(da);
    });
    const recentLimit = options.maxWorkOrders ?? 50;
    const recentSet = new Set(sortedByTaskId.slice(0, recentLimit).map(w => w.wo_number));
    const workOrders = sortedByTaskId
      .filter(w => w.status === 'ACTIVE' || recentSet.has(w.wo_number))
      .map(w => ({ ...w, bp_created_at: woDateMap.get(w.wo_number) || '' }));

    // 1b. Ambil detail WO (Material -> unit_model, Serial Number, Customer Name, Task created) via worker per session
    if (!options.skipDetails) {
      const maxDetails = options.maxDetailFetch ?? recentLimit;
      const wosToFetch = workOrders.slice(0, maxDetails);
      await Promise.all(sessionPool.map(async (cookie, workerIdx) => {
        for (let i = workerIdx; i < wosToFetch.length; i += sessionPool.length) {
          const wo = wosToFetch[i];
          if (!wo.detail_path) continue;
          try {
            const detailUrl = wo.detail_path.startsWith('http') ? wo.detail_path : `${BASE_URL}${wo.detail_path}`;
            const detailRes = await fetch(detailUrl, {
              signal: AbortSignal.timeout(15000),
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Cookie': cookie,
                'Referer': LIST_WO_URL
              }
            });
            const detailHtml = await detailRes.text();
            const detail = parseWorkOrderDetailHtml(detailHtml);
            if (detail.unit_model) wo.unit_model = detail.unit_model;
            if (detail.serial_number) wo.serial_number = detail.serial_number;
            if (detail.customer) wo.customer = detail.customer;
            if (detail.task_created_at) wo.bp_created_at = detail.task_created_at;
          } catch {
            // Abaikan error per-item agar sinkronisasi WO lain tetap berjalan
          }
        }
      }));
    }

    // Re-sort final berdasarkan tanggal Task Create terbaru (DESC), fallback ke Task ID
    workOrders.sort((a, b) => {
      const da = a.bp_created_at || '';
      const db = b.bp_created_at || '';
      if (da !== db) return db.localeCompare(da);
      return extractWoTaskId(b.detail_path) - extractWoTaskId(a.detail_path);
    });

    if (options.skipSt) {
      return { workOrders, stList: [], employeeProfile: null };
    }

    // 2. Ambil ST ESS (Deklarasi Dinas) menggunakan activeCookie utama
    const fetchHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Cookie': activeCookie,
      'Referer': LIST_WO_URL
    };
    const listStRes = await fetch(LIST_ST_URL, { signal: AbortSignal.timeout(20000), headers: fetchHeaders });
    const stHtml = await listStRes.text();
    const { stList: deklarasiList, employeeProfile } = parseSuratTugasHtml(stHtml);
    const pengajuanProfile = null;
    console.log(`[BP Sync] deklarasi=${deklarasiList.length}`);

    // Fokus hanya pada list_deklarasidinas.php (sumber paling valid)
    const stList = deklarasiList.filter(st => Boolean(st.st_number));
    const finalEmployeeProfile = employeeProfile || pengajuanProfile;

    // 2b. Tarik rincian pengeluaran untuk ST via worker per session agar bebas PHP session lock
    if (!options.skipDetails) {
      const declaredWithPath = stList.filter(s => s.detail_path);
      await Promise.all(sessionPool.map(async (cookie, workerIdx) => {
        for (let i = workerIdx; i < declaredWithPath.length; i += sessionPool.length) {
          const st = declaredWithPath[i];
          try {
            const detailUrl = st.detail_path.startsWith('http') ? st.detail_path : `${BASE_URL}${st.detail_path}`;
            const dRes = await fetch(detailUrl, {
              signal: AbortSignal.timeout(12000),
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Cookie': cookie,
                'Referer': LIST_ST_URL
              }
            });
            const dHtml = await dRes.text();
            const detail = parseSuratTugasDetailHtml(dHtml);
            st.expenses = detail.expenses;
            st.wo_required = detail.woRequired ? 1 : 0;
            if (detail.totalAdvance > 0) st.advance_money = detail.totalAdvance;
          } catch {
            // Abaikan error per-ST agar sync tetap lancar
          }
        }
      }));
    }

    return { workOrders, stList, employeeProfile: finalEmployeeProfile };
  };

  // Coba gunakan cookie lama jika ada
  if (cookies) {
    try {
      const data = await tryFetchData(cookies);
      return {
        success: true,
        session_reused: true,
        cookies,
        ...data
      };
    } catch (err) {
      if (err.message !== 'AUTH_EXPIRED') throw err;
      // Jika expired, lanjutkan ke re-login otomatis di bawah
    }
  }

  // Jika belum ada cookie atau expired, login baru
  cookies = await authenticateBP(username, password);
  newCookiesGenerated = true;

  try {
    const data = await tryFetchData(cookies);
    return {
      success: true,
      session_reused: false,
      cookies,
      ...data
    };
  } catch (err) {
    if (err.message === 'AUTH_EXPIRED') {
      throw new Error('Kredensial akun apps.binapertiwi salah atau akses ditolak.');
    }
    throw err;
  }
}

// Backward compatibility helper
export async function fetchWorkOrdersFromBP(username, password, existingCookies = null, options = {}) {
  const result = await syncBitrixData(username, password, existingCookies, { skipSt: true, ...options });
  return {
    success: true,
    count: result.workOrders.length,
    workOrders: result.workOrders,
    cookies: result.cookies
  };
}

function extractWoTaskId(detailPath) {
  const match = String(detailPath || '').match(/(\d+)/);
  return match ? Number(match[1]) : 0;
}

function extractCookies(headers) {
  const setCookie = headers.get('set-cookie');
  if (!setCookie) return '';
  return setCookie
    .split(/,(?=[^;]+;)/g)
    .map(c => c.split(';')[0].trim())
    .join('; ');
}

function mergeCookies(oldCookies, newCookies) {
  const cookieMap = new Map();
  if (oldCookies) {
    oldCookies.split(';').forEach(c => {
      const [k, v] = c.split('=').map(s => s && s.trim());
      if (k) cookieMap.set(k, v);
    });
  }
  if (newCookies) {
    newCookies.split(';').forEach(c => {
      const [k, v] = c.split('=').map(s => s && s.trim());
      if (k) cookieMap.set(k, v);
    });
  }
  return Array.from(cookieMap.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}
