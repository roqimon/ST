/**
 * Modul Sinkronisasi Bitrix Bina Pertiwi (Lightweight HTTP Client)
 * Dilengkapi Smart Session Persistence (Reusable Cookie)
 */

import crypto from 'crypto';

const BASE_URL = 'https://apps.binapertiwi.co.id';
const LIST_WO_URL = `${BASE_URL}/workorder/lists.php`;
const DASHBOARD_WO_URL = `${BASE_URL}/workorder/dashboardwo.php`;
const LIST_ST_URL = `${BASE_URL}/ess/list_deklarasidinas.php`;
const LIST_PENGAJUAN_URL = `${BASE_URL}/ess/list_pengajuandinas.php`;
const FORM_PENGAJUAN_URL = `${BASE_URL}/ess/form_pengajuandinas.php?id=0`;
const LOGIN_ACTION_URL = `${BASE_URL}/workorder/lists.php?login=yes`;

function isAuthFormHtml(html) {
  if (!html || typeof html !== 'string') return false;
  return (
    html.includes('USER_LOGIN') &&
    html.includes('USER_PASSWORD') &&
    (html.includes('form_auth') || /name=["']AUTH_FORM["']/i.test(html))
  );
}

function buildSessionCacheKey(username, password) {
  const cleanUser = typeof username === 'string' ? username.trim() : '';
  if (!cleanUser) return '';
  const credHash = crypto.createHash('sha256').update(String(password || '')).digest('hex').slice(0, 16);
  return `${cleanUser}:${credHash}`;
}

export function isBpOwner(nrp, login) {
  const expected = typeof login === 'string' ? login.trim().toLowerCase() : '';
  return Boolean(expected && typeof nrp === 'string' && nrp.trim().toLowerCase() === expected);
}

function ownedRequests(rows, login) {
  return rows.filter(row => isBpOwner(row.nrp, login));
}

function employeeProfileFromOwnedRequest(row) {
  if (!row?.pemohon) return null;
  return { pemohon: row.pemohon, nrp: row.nrp, dept: row.dept };
}

export function resolveSafeBpUrl(rawPath, defaultPrefix = '/') {
  if (!rawPath || typeof rawPath !== 'string') return '';
  const trimmed = rawPath.trim();
  const normalized = /^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')
    ? trimmed
    : `${defaultPrefix}${trimmed}`;
  try {
    const u = new URL(normalized, BASE_URL);
    if (u.origin !== BASE_URL) return '';
    return u.toString();
  } catch {
    return '';
  }
}

/**
 * Bersihkan nama customer dari tag HTML, nilai placeholder '-', serta kode ID SAP di depan (mis. "48558 - PT ...")
 */
function cleanCustomerName(raw) {
  if (!raw) return '';
  let val = String(raw).replace(/&amp;/g, '&').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!val || val === '-' || val === '—' || /^\d+$/.test(val)) return '';
  val = val.replace(/^\d+\s*-\s*/, '').trim();
  if (!val || val === '-' || val === '—' || /^\d+$/.test(val)) return '';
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
  const tcMatch = html.match(/(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}:\d{2}:\d{2})[\s\S]{0,200}?Task\s+created/i)
    || html.match(/Task\s+created[\s\S]{0,100}?(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}:\d{2}:\d{2})/i);
  if (tcMatch) {
    const [, dd, mm, yyyy, hhmmss] = tcMatch;
    result.task_created_at = `${yyyy}-${mm}-${dd} ${hhmmss}`;
  }
  return result;
}

function extractWoDatesFromHtml(html, woDateMap) {
  if (!html) return;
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
          raw_status: rawStatus,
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
 * Mengembalikan:
 * - pengajuanList: seluruh pengajuan ST (Pending, Approved, Declined, Canceled)
 * - stList: hanya ST yang sudah disetujui sampai DEPT HEAD (APPROVED) & tidak di-cancel (backward compatible)
 * - employeeProfile: profil pemohon bila terdeteksi
 */
export function parsePengajuanDinasHtml(html) {
  const stList = [];
  const pengajuanList = [];

  if (!html || typeof html !== 'string') {
    return { stList, pengajuanList, employeeProfile: null };
  }

  if (html.includes('USER_LOGIN') && html.includes('USER_PASSWORD') && html.includes('form_auth')) {
    throw new Error('AUTH_EXPIRED');
  }

  const tableMatches = [...html.matchAll(/<table[^>]*>((?:(?!<table\b)[\s\S])*?)<\/table>/gi)];
  let targetTable = '';
  for (const t of tableMatches) {
    if (t[0].includes('Tanggal Mulai') && (t[0].includes('BP/') || t[0].includes('Keperluan') || t[0].includes('Pemohon'))) {
      targetTable = t[0];
      break;
    }
  }

  let employeeProfile = null;

  const toIsoDate = (dStr) => {
    if (!dStr) return null;
    const cleaned = dStr.trim();
    const parts = cleaned.split('/');
    if (parts.length === 3) {
      return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) return cleaned;
    return null;
  };

  if (targetTable) {
    const rows = [...targetTable.matchAll(/<tr[\s\S]*?<\/tr>/gi)];
    const headerCells = rows.length > 0
      ? [...rows[0][0].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)]
          .map(m => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase())
      : [];

    const findCol = (keywords, fallbackIdx) => {
      const idx = headerCells.findIndex(h => keywords.some(k => h.includes(k)));
      return idx >= 0 ? idx : fallbackIdx;
    };

    const idxNoSt = findCol(['no. registrasi', 'no registrasi', 'no. surat tugas', 'no surat tugas', 'no. pengajuan', 'no st'], 1);
    const idxPemohon = findCol(['pemohon', 'nama'], 2);
    const idxNrp = findCol(['nrp'], 3);
    const idxDept = findCol(['dept', 'departemen', 'jabatan', 'bagian'], 4);
    const idxTglMulai = findCol(['tanggal mulai', 'tgl mulai'], 6);
    const idxTglSelesai = findCol(['tanggal selesai', 'tgl selesai'], 7);
    const idxKeperluan = findCol(['keperluan', 'agenda', 'tujuan'], 8);
    const idxCustomer = findCol(['customer', 'pelanggan', 'perusahaan'], 9);
    const idxLokasi = findCol(['lokasi', 'tempat'], 10);
    const idxStatus = findCol(['status', 'approval'], 11);

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i][0];
      const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)]
        .map(m => m[1].replace(/&amp;/g, '&').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

      if (cells.length < 8) continue;

      const no_st = (cells[idxNoSt] && /BP\//i.test(cells[idxNoSt]))
        ? cells[idxNoSt]
        : (cells.find(c => /^BP\//i.test(c)) || '');
      if (!no_st) continue;

      const pemohon = cells[idxPemohon] || '';
      const nrp = cells[idxNrp] || '';
      const dept = cells[idxDept] || '';
      const tgl_mulai_raw = cells[idxTglMulai] || '';
      const tgl_selesai_raw = cells[idxTglSelesai] || '';
      const keperluan = cells[idxKeperluan] || 'Dinas Lapangan';
      const customer = cells[idxCustomer] || '';
      const lokasi = cells[idxLokasi] || '';
      const rawStatus = (cells[idxStatus] || '').trim();

      const steps = rawStatus.split(/\s*->\s*/).map(s => s.trim()).filter(Boolean);
      const lastStep = steps.length > 0 ? steps[steps.length - 1] : rawStatus;

      const isCanceled = /cancel|batal/i.test(rawStatus);
      const isDeclined = !isCanceled && /declined?|reject|tolak|revis[ie]/i.test(lastStep);
      const isApproved = !isCanceled && !isDeclined && /(?:dept|div)\s*head\s*\(\s*approved\s*\)|completed|closed|selesai/i.test(rawStatus);

      let status = 'PENDING';
      if (isCanceled) status = 'CANCELED';
      else if (isDeclined) status = 'DECLINED';
      else if (isApproved) status = 'APPROVED';

      if (!employeeProfile && pemohon && nrp) {
        employeeProfile = { pemohon, nrp, dept };
      }

      const start_date = toIsoDate(tgl_mulai_raw);
      const end_date = toIsoDate(tgl_selesai_raw) || start_date;

      const hrefMatch = row.match(/href=["']([^"']*form_pengajuandinas\.php[^"']*)["']/i)
        || row.match(/href=["']([^"']*(?:pengajuan|detail|view)[^"']*)["']/i);
      const detail_path = hrefMatch ? hrefMatch[1].replace(/&amp;/g, '&') : '';
      const idMatch = (detail_path || row).match(/form_pengajuandinas\.php\?id=(\d+)/i);
      const ess_pengajuan_id = idMatch ? parseInt(idMatch[1], 10) : null;

      if (start_date && end_date) {
        pengajuanList.push({
          st_number: no_st,
          ess_pengajuan_id,
          detail_path: detail_path || (ess_pengajuan_id ? `/ess/form_pengajuandinas.php?id=${ess_pengajuan_id}` : ''),
          pemohon,
          nrp,
          dept,
          start_date,
          end_date,
          keperluan,
          customer,
          lokasi,
          raw_status: rawStatus || 'Menunggu Approval',
          status,
        });

        if (isApproved) {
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

  return { stList, pengajuanList, employeeProfile };
}

/**
 * Parsing struktur field & dropdown dari halaman form pengajuan ESS (/ess/form_pengajuandinas.php?id=0)
 * Hanya menyimpan metadata form (label, nama input, tipe, dan opsi dropdown) tanpa data sensitif.
 */
export function parsePengajuanFormSchemaHtml(html) {
  if (!html || typeof html !== 'string') return null;
  if (html.includes('USER_LOGIN') && html.includes('USER_PASSWORD') && html.includes('form_auth')) {
    throw new Error('AUTH_EXPIRED');
  }

  const labelByFor = new Map();
  for (const m of html.matchAll(/<label[^>]*for=["']([^"']+)["'][^>]*>([\s\S]*?)<\/label>/gi)) {
    const lblText = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (lblText) labelByFor.set(m[1], lblText);
  }

  // Pilih <form> yang berisi kontrol terbanyak (hindari form search header Bitrix)
  const formMatches = [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)];
  let bestForm = null;
  let bestControlCount = 0;
  for (const fm of formMatches) {
    const body = fm[2] || '';
    const count = (body.match(/<(input|select|textarea)\b/gi) || []).length;
    if (count > bestControlCount) {
      bestControlCount = count;
      bestForm = fm;
    }
  }
  const readAttr = (tag, attr) => {
    const m = tag.match(new RegExp(`${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
    return m ? (m[1] ?? m[2] ?? '').replace(/&amp;/g, '&').trim() : '';
  };
  const actionUrl = bestForm ? (readAttr(bestForm[1], 'action') || '/ess/form_pengajuandinas.php?id=0') : '/ess/form_pengajuandinas.php?id=0';
  const scopeHtml = (bestForm && bestControlCount >= 2) ? bestForm[2] : html;

  // Ekstrak label dari baris tabel <tr><td>Label</td><td>...control...</td></tr>
  const tableLabelByName = new Map();
  for (const tr of scopeHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const tds = [...tr[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)];
    if (tds.length >= 2) {
      const lbl = tds[0][1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/[:*]+$/, '').trim();
      const ctrlMatch = tds[1][1].match(/<(?:input|select|textarea)\b[^>]*?(?:name|id)=["']([^"']+)["']/i);
      if (lbl && ctrlMatch && lbl.length <= 80) {
        tableLabelByName.set(ctrlMatch[1], lbl);
      }
    }
  }

  const fields = [];
  const seen = new Set();
  const skipNames = new Set(['sessid', 'USER_LOGIN', 'USER_PASSWORD', 'AUTH_FORM', 'TYPE', 'q', 'search']);

  for (const m of scopeHtml.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
    const attrs = m[1];
    const name = readAttr(attrs, 'name') || readAttr(attrs, 'id');
    const id = readAttr(attrs, 'id') || name;
    if (!name || skipNames.has(name) || seen.has(`select:${name}`)) continue;
    seen.add(`select:${name}`);

    const options = [];
    for (const opt of m[2].matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi)) {
      const val = readAttr(opt[1], 'value');
      const label = opt[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (!label && !val) continue;
      options.push({ value: val || label, label: label || val });
      if (options.length >= 150) break;
    }

    fields.push({
      tag: 'select',
      type: 'select',
      name,
      id,
      label: labelByFor.get(id) || tableLabelByName.get(name) || tableLabelByName.get(id) || name,
      required: /\brequired\b/i.test(attrs),
      disabled: /\bdisabled\b/i.test(attrs),
      options,
    });
  }

  for (const m of scopeHtml.matchAll(/<(input|textarea)\b([^>]*)>/gi)) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    const type = tag === 'textarea' ? 'textarea' : (readAttr(attrs, 'type').toLowerCase() || 'text');
    if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset') continue;
    const name = readAttr(attrs, 'name') || readAttr(attrs, 'id');
    const id = readAttr(attrs, 'id') || name;
    if (!name || skipNames.has(name) || seen.has(`${tag}:${name}`)) continue;
    seen.add(`${tag}:${name}`);

    fields.push({
      tag,
      type,
      name,
      id,
      label: labelByFor.get(id) || tableLabelByName.get(name) || tableLabelByName.get(id) || readAttr(attrs, 'placeholder') || name,
      placeholder: readAttr(attrs, 'placeholder'),
      required: /\brequired\b/i.test(attrs),
      disabled: /\bdisabled\b/i.test(attrs),
      readonly: /\breadonly\b/i.test(attrs),
    });
  }

  return { actionUrl, fields };
}

/**
 * Lakukan login ke portal Bitrix Bina Pertiwi dan kembalikan Cookie sesi yang valid
 */
export async function authenticateBPAccount(username, password) {
  const cleanUser = typeof username === 'string' ? username.trim() : '';
  if (!cleanUser || typeof password !== 'string' || !password) {
    throw new Error('Username atau Password akun Bina Pertiwi belum diisi.');
  }

  const initRes = await fetch(LIST_WO_URL, {
    signal: AbortSignal.timeout(20000),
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
  bodyParams.append('USER_LOGIN', cleanUser);
  bodyParams.append('USER_PASSWORD', password);
  bodyParams.append('USER_REMEMBER', 'Y');
  if (bitrixSessid) {
    bodyParams.append('sessid', bitrixSessid);
  }

  const loginRes = await fetch(LOGIN_ACTION_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(20000),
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

  // Verifikasi eksplisit agar login gagal tidak pernah dianggap sukses
  const isRedirect = loginRes.status >= 300 && loginRes.status < 400;
  if (!isRedirect) {
    const loginBody = await loginRes.text().catch(() => '');
    if (isAuthFormHtml(loginBody) || /incorrect login|salah|invalid/i.test(loginBody)) {
      throw new Error('Username atau password Apps Bina Pertiwi salah.');
    }
  }

  const verifyHtml = await fetchPageHtml(LIST_WO_URL, cookies, LIST_WO_URL, 15000);
  const accountId = extractAuthenticatedBitrixUserId(verifyHtml);
  if (!cookies || !accountId || isAuthFormHtml(verifyHtml)) {
    throw new Error('Username atau password Apps Bina Pertiwi salah.');
  }

  return { cookies, accountId };
}

export async function authenticateBP(username, password, expectedAccountId) {
  const account = await authenticateBPAccount(username, password);
  if (expectedAccountId && account.accountId !== expectedAccountId) {
    throw new Error('AUTH_FAILED: Identitas portal BP tidak sesuai dengan akun aktif.');
  }
  return account.cookies;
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

export function extractAuthenticatedBitrixUserId(html) {
  const source = String(html || '');
  const userBlock = source.match(/<[^>]+\bid=["']user-block["'][^>]*>/i)?.[0] || '';
  return userBlock.match(/\bdata-user-id=["']([1-9]\d*)["']/i)?.[1]
    || source.match(/['"]USER_ID['"]\s*:\s*['"]?([1-9]\d*)\b/)?.[1]
    || '';
}

const SESSION_POOL_TTL_MS = 20 * 60 * 1000;
const sessionPoolCache = new Map();

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function extractMaxDashboardPage(html) {
  if (!html) return 1;
  let maxPage = 1;
  for (const m of html.matchAll(/PAGEN_1=(\d+)/g)) {
    const p = Number(m[1]);
    if (p > maxPage && p <= 200) maxPage = p;
  }
  return maxPage;
}

async function fetchPageHtml(url, cookie, referer = LIST_WO_URL, timeoutMs = 25000) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'User-Agent': BROWSER_UA,
      'Cookie': cookie,
      'Referer': referer
    }
  });
  if (res.status === 401) throw new Error('AUTH_EXPIRED');
  if (!res.ok) throw new Error(`Portal BP mengembalikan HTTP ${res.status}.`);
  return res.text();
}

async function createSessionPool(username, password, primaryCookie, size = 8, accountId) {
  const cacheKey = `${accountId || ''}:${buildSessionCacheKey(username, password)}`;
  if (cacheKey) {
    const cached = sessionPoolCache.get(cacheKey);
    if (cached && (Date.now() - cached.createdAt) < SESSION_POOL_TTL_MS && cached.pool.length >= size) {
      if (primaryCookie && !cached.pool.includes(primaryCookie)) {
        return [primaryCookie, ...cached.pool.slice(0, size - 1)];
      }
      return cached.pool.slice(0, size);
    }
  }

  const pool = primaryCookie ? [primaryCookie] : [];
  if (!username || !password || size <= pool.length) return pool;
  const needed = size - pool.length;
  const results = await Promise.allSettled(
    Array.from({ length: needed }, () => authenticateBP(username, password, accountId))
  );
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value) pool.push(r.value);
  }
  if (cacheKey && pool.length > 0) {
    sessionPoolCache.set(cacheKey, { pool, createdAt: Date.now() });
  }
  return pool;
}

export async function syncBitrixData(username, password, existingCookies = null, options = {}) {
  let cookies = existingCookies;
  let newCookiesGenerated = false;
  const accountId = options.accountId;
  const cacheKey = `${accountId || ''}:${buildSessionCacheKey(username, password)}`;

  const tryFetchData = async (activeCookie) => {
    const poolSize = options.sessionPoolSize ?? (options.fastOnly ? 2 : 8);
    const knownCompleteWoSet = options.knownCompleteWoSet instanceof Set ? options.knownCompleteWoSet : null;
    const knownStMap = options.knownStMap instanceof Map ? options.knownStMap : null;

    // Fast mode: hanya tarik lists.php + list_deklarasidinas.php + list_pengajuandinas.php (+ enrich item baru/berubah)
    if (options.fastOnly) {
      const sessionPool = await createSessionPool(username, password, activeCookie, poolSize, accountId);
      const [listWoHtml, stHtml, pengajuanHtml, formPengajuanHtml] = await Promise.all([
        fetchPageHtml(LIST_WO_URL, sessionPool[0], LIST_WO_URL, 15000),
        options.skipSt
          ? Promise.resolve('')
          : fetchPageHtml(LIST_ST_URL, sessionPool[1 % sessionPool.length], LIST_WO_URL, 20000).catch(() => ''),
        options.skipSt
          ? Promise.resolve('')
          : fetchPageHtml(LIST_PENGAJUAN_URL, sessionPool[0], LIST_WO_URL, 20000).catch(() => ''),
        (!options.skipSt && options.fetchPengajuanSchema)
          ? fetchPageHtml(FORM_PENGAJUAN_URL, sessionPool[1 % sessionPool.length], LIST_PENGAJUAN_URL, 20000).catch(() => '')
          : Promise.resolve(''),
      ]);
      if (options.accountId && extractAuthenticatedBitrixUserId(listWoHtml) !== options.accountId) {
        throw new Error('AUTH_EXPIRED');
      }

      const woDateMap = new Map();
      if (listWoHtml) extractWoDatesFromHtml(listWoHtml, woDateMap);
      const rawWos = listWoHtml ? parseWorkOrderHtml(listWoHtml) : [];
      const workOrders = rawWos.map(w => ({ ...w, bp_created_at: woDateMap.get(w.wo_number) || '' }));

      if (!options.skipDetails && workOrders.length > 0) {
        const maxDetails = options.maxDetailFetch ?? 10;
        const candidates = knownCompleteWoSet
          ? workOrders.filter(wo => !knownCompleteWoSet.has(wo.wo_number))
          : workOrders;
        const wosToFetch = candidates.slice(0, maxDetails);

        if (wosToFetch.length > 0) {
          await Promise.all(sessionPool.map(async (cookie, workerIdx) => {
            for (let i = workerIdx; i < wosToFetch.length; i += sessionPool.length) {
              const wo = wosToFetch[i];
              if (!wo.detail_path) continue;
              try {
                const detailUrl = resolveSafeBpUrl(wo.detail_path);
                if (!detailUrl) continue;
                const detailHtml = await fetchPageHtml(detailUrl, cookie, LIST_WO_URL, 12000);
                const detail = parseWorkOrderDetailHtml(detailHtml);
                if (detail.unit_model) wo.unit_model = detail.unit_model;
                if (detail.serial_number) wo.serial_number = detail.serial_number;
                if (detail.customer) wo.customer = detail.customer;
                if (detail.task_created_at) wo.bp_created_at = detail.task_created_at;
                wo.detail_fetched = true;
              } catch {
                // Abaikan error per item
              }
            }
          }));
        }
      }

      if (options.skipSt) {
        return { workOrders, stList: [], pengajuanList: [], pengajuanFormSchema: null, employeeProfile: null, sessionPool };
      }

      const { stList: deklarasiList } = parseSuratTugasHtml(stHtml);
      const stList = ownedRequests(deklarasiList, username);
      let pengajuanList = [];
      if (pengajuanHtml) {
        try {
          const parsedPeng = parsePengajuanDinasHtml(pengajuanHtml);
          pengajuanList = ownedRequests(parsedPeng.pengajuanList, username);
        } catch (err) {
          if (err.message === 'AUTH_EXPIRED') throw err;
        }
      }
      const employeeProfile = employeeProfileFromOwnedRequest(stList[0] || pengajuanList[0]);
      let pengajuanFormSchema = null;
      if (formPengajuanHtml && (!options.accountId || extractAuthenticatedBitrixUserId(formPengajuanHtml) === options.accountId)) {
        try {
          pengajuanFormSchema = parsePengajuanFormSchemaHtml(formPengajuanHtml);
        } catch (err) {
          if (err.message === 'AUTH_EXPIRED') throw err;
        }
      }

      if (!options.skipDetails && stList.length > 0) {
        const declaredWithPath = stList.filter((s) => {
          if (!s.detail_path) return false;
          if (!knownStMap) return true;
          const known = knownStMap.get(s.st_number);
          if (!known) return true;
          const isImmutable = s.status === 'DECLARED' || s.status === 'CLOSED';
          if (isImmutable && known.status === s.status && known.woRequired !== null) {
            return false;
          }
          return true;
        });

        if (declaredWithPath.length > 0) {
          await Promise.all(sessionPool.map(async (cookie, workerIdx) => {
            for (let i = workerIdx; i < declaredWithPath.length; i += sessionPool.length) {
              const st = declaredWithPath[i];
              try {
                const detailUrl = resolveSafeBpUrl(st.detail_path);
                if (!detailUrl) continue;
                const dHtml = await fetchPageHtml(detailUrl, cookie, LIST_ST_URL, 12000);
                const detail = parseSuratTugasDetailHtml(dHtml);
                st.expenses = detail.expenses;
                st.wo_required = detail.woRequired ? 1 : 0;
                if (detail.totalAdvance > 0) st.advance_money = detail.totalAdvance;
              } catch {
                // Abaikan error per ST
              }
            }
          }));
        }
      }

      return { workOrders, stList, pengajuanList, pengajuanFormSchema, employeeProfile: employeeProfile || null, sessionPool };
    }

    const cachedEntry = cacheKey ? sessionPoolCache.get(cacheKey) : null;
    const hasWarmPool = Boolean(cachedEntry && (Date.now() - cachedEntry.createdAt) < SESSION_POOL_TTL_MS && cachedEntry.pool.length >= poolSize);

    // 1. Jalankan page 1 dashboardwo + pembuatan sessionPool (+ lists.php, list_deklarasidinas.php, list_pengajuandinas.php jika pool hangat) secara paralel
    const sessionPoolPromise = createSessionPool(username, password, activeCookie, poolSize, accountId);
    let page1Promise;
    let listWoPromise;
    let listStPromise;
    let listPengajuanPromise;
    let formPengajuanPromise;

    if (hasWarmPool) {
      const warmPool = await sessionPoolPromise;
      page1Promise = fetchPageHtml(DASHBOARD_WO_URL, warmPool[0], LIST_WO_URL, 25000);
      listWoPromise = fetchPageHtml(LIST_WO_URL, warmPool[1 % warmPool.length], LIST_WO_URL, 15000).catch(() => '');
      listStPromise = options.skipSt
        ? Promise.resolve('')
        : fetchPageHtml(LIST_ST_URL, warmPool[2 % warmPool.length], LIST_WO_URL, 20000).catch(() => '');
      listPengajuanPromise = options.skipSt
        ? Promise.resolve('')
        : fetchPageHtml(LIST_PENGAJUAN_URL, warmPool[3 % warmPool.length], LIST_WO_URL, 20000).catch(() => '');
      formPengajuanPromise = (!options.skipSt && options.fetchPengajuanSchema)
        ? fetchPageHtml(FORM_PENGAJUAN_URL, warmPool[4 % warmPool.length], LIST_PENGAJUAN_URL, 20000).catch(() => '')
        : Promise.resolve('');
    } else {
      page1Promise = fetchPageHtml(DASHBOARD_WO_URL, activeCookie, LIST_WO_URL, 25000);
      listWoPromise = Promise.resolve('');
      listStPromise = Promise.resolve('');
      listPengajuanPromise = Promise.resolve('');
      formPengajuanPromise = Promise.resolve('');
    }

    const [sessionPool, page1Html, initialListWoHtml, initialListStHtml, initialListPengajuanHtml, initialFormPengajuanHtml] = await Promise.all([
      sessionPoolPromise,
      page1Promise,
      listWoPromise,
      listStPromise,
      listPengajuanPromise,
      formPengajuanPromise
    ]);
    if (options.accountId && extractAuthenticatedBitrixUserId(page1Html) !== options.accountId) {
      throw new Error('AUTH_EXPIRED');
    }

    const maxPages = options.maxWoPages ?? (options.skipDetails ? 5 : 50);
    const maxPageFound = Math.min(maxPages, extractMaxDashboardPage(page1Html));

    const woMap = new Map();
    let bitrixUserId = null;
    const woDateMap = new Map();

    const ingestWoHtml = (html, preferOverwrite = true) => {
      if (!html) return 0;
      if (!bitrixUserId) bitrixUserId = extractBitrixUserId(html);
      extractWoDatesFromHtml(html, woDateMap);
      const pageWos = parseWorkOrderHtml(html);
      for (const w of pageWos) {
        if (!woMap.has(w.wo_number)) {
          woMap.set(w.wo_number, w);
        } else if (preferOverwrite) {
          const prev = woMap.get(w.wo_number);
          woMap.set(w.wo_number, {
            ...prev,
            ...w,
            customer: w.customer || prev.customer,
            unit_model: w.unit_model || prev.unit_model,
          });
        }
      }
      return pageWos.length;
    };

    // Validasi page 1 dulu (akan melempar AUTH_EXPIRED jika cookie mati)
    ingestWoHtml(page1Html);

    // Tarik seluruh halaman dashboardwo (2..maxPageFound) secara paralel penuh agar 0 WO terlewat
    const targetPages = [];
    for (let p = 2; p <= maxPageFound; p++) targetPages.push(p);

    const coldListWoPromise = hasWarmPool
      ? Promise.resolve(initialListWoHtml)
      : fetchPageHtml(LIST_WO_URL, sessionPool[0], LIST_WO_URL, 15000).catch(() => '');
    const coldListStPromise = (hasWarmPool || options.skipSt)
      ? Promise.resolve(initialListStHtml)
      : fetchPageHtml(LIST_ST_URL, sessionPool[1 % sessionPool.length], LIST_WO_URL, 20000).catch(() => '');
    const coldListPengajuanPromise = (hasWarmPool || options.skipSt)
      ? Promise.resolve(initialListPengajuanHtml)
      : fetchPageHtml(LIST_PENGAJUAN_URL, sessionPool[2 % sessionPool.length], LIST_WO_URL, 20000).catch(() => '');
    const coldFormPengajuanPromise = (hasWarmPool || options.skipSt || !options.fetchPengajuanSchema)
      ? Promise.resolve(initialFormPengajuanHtml)
      : fetchPageHtml(FORM_PENGAJUAN_URL, sessionPool[3 % sessionPool.length], LIST_PENGAJUAN_URL, 20000).catch(() => '');

    const dashBatch = Math.max(1, sessionPool.length);
    const fetchedDashHtmls = [];
    for (let i = 0; i < targetPages.length; i += dashBatch) {
      const batch = targetPages.slice(i, i + dashBatch);
      const batchHtmls = await Promise.all(batch.map((p, idx) => {
        const cookie = sessionPool[idx % sessionPool.length];
        return fetchPageHtml(`${DASHBOARD_WO_URL}?PAGEN_1=${p}`, cookie, LIST_WO_URL, 25000).catch(() => '');
      }));
      fetchedDashHtmls.push(...batchHtmls);
    }

    const [listWoHtml, stHtml, pengajuanHtml, formPengajuanHtml] = await Promise.all([
      coldListWoPromise,
      coldListStPromise,
      coldListPengajuanPromise,
      coldFormPengajuanPromise
    ]);

    for (const html of fetchedDashHtmls) {
      ingestWoHtml(html, true);
    }
    // Gabungkan lists.php (punya WO super baru) tanpa menimpa customer/unit_model dari dashboardwo
    if (listWoHtml) {
      try {
        ingestWoHtml(listWoHtml, false);
      } catch {
        // Abaikan jika lists.php tidak valid
      }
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

    // 1b. Ambil detail WO hanya untuk WO baru/belum lengkap di DB (skip yang sudah lengkap)
    if (!options.skipDetails) {
      const maxDetails = options.maxDetailFetch ?? recentLimit;
      const candidates = workOrders.slice(0, maxDetails);
      const wosToFetch = knownCompleteWoSet
        ? candidates.filter(wo => !knownCompleteWoSet.has(wo.wo_number))
        : candidates;

      if (wosToFetch.length > 0) {
        await Promise.all(sessionPool.map(async (cookie, workerIdx) => {
          for (let i = workerIdx; i < wosToFetch.length; i += sessionPool.length) {
            const wo = wosToFetch[i];
            if (!wo.detail_path) continue;
            try {
              const detailUrl = resolveSafeBpUrl(wo.detail_path);
              if (!detailUrl) continue;
              const detailHtml = await fetchPageHtml(detailUrl, cookie, LIST_WO_URL, 15000);
              const detail = parseWorkOrderDetailHtml(detailHtml);
              if (detail.unit_model) wo.unit_model = detail.unit_model;
              if (detail.serial_number) wo.serial_number = detail.serial_number;
              if (detail.customer) wo.customer = detail.customer;
              if (detail.task_created_at) wo.bp_created_at = detail.task_created_at;
              wo.detail_fetched = true;
            } catch {
              // Abaikan error per-item agar sinkronisasi WO lain tetap berjalan
            }
          }
        }));
      }
    }

    // Re-sort final berdasarkan tanggal Task Create terbaru (DESC), fallback ke Task ID
    workOrders.sort((a, b) => {
      const da = a.bp_created_at || '';
      const db = b.bp_created_at || '';
      if (da !== db) return db.localeCompare(da);
      return extractWoTaskId(b.detail_path) - extractWoTaskId(a.detail_path);
    });

    if (options.skipSt) {
      return { workOrders, stList: [], pengajuanList: [], pengajuanFormSchema: null, employeeProfile: null, sessionPool };
    }

    // 2. Parse ST ESS (Deklarasi Dinas) & Pengajuan Dinas yang sudah ditarik paralel di atas
    const { stList: deklarasiList } = parseSuratTugasHtml(stHtml);
    let pengajuanList = [];
    if (pengajuanHtml) {
      try {
        const parsedPeng = parsePengajuanDinasHtml(pengajuanHtml);
        pengajuanList = ownedRequests(parsedPeng.pengajuanList, username);
      } catch (err) {
        if (err.message === 'AUTH_EXPIRED') throw err;
      }
    }
    let pengajuanFormSchema = null;
    if (formPengajuanHtml && (!options.accountId || extractAuthenticatedBitrixUserId(formPengajuanHtml) === options.accountId)) {
      try {
        pengajuanFormSchema = parsePengajuanFormSchemaHtml(formPengajuanHtml);
      } catch (err) {
        if (err.message === 'AUTH_EXPIRED') throw err;
      }
    }
    console.log(`[BP Sync] deklarasi=${deklarasiList.length}, pengajuan=${pengajuanList.length}, schema_fields=${pengajuanFormSchema?.fields?.length || 0}`);

    const stList = ownedRequests(deklarasiList, username);
    const finalEmployeeProfile = employeeProfileFromOwnedRequest(stList[0] || pengajuanList[0]);

    // 2b. Tarik rincian pengeluaran hanya untuk ST aktif/berubah/baru (skip ST DECLARED/CLOSED yang sudah tersimpan)
    if (!options.skipDetails) {
      const declaredWithPath = stList.filter((s) => {
        if (!s.detail_path) return false;
        if (!knownStMap) return true;
        const known = knownStMap.get(s.st_number);
        if (!known) return true;
        const isImmutable = s.status === 'DECLARED' || s.status === 'CLOSED';
        if (isImmutable && known.status === s.status && known.woRequired !== null) {
          return false;
        }
        return true;
      });

      if (declaredWithPath.length > 0) {
        await Promise.all(sessionPool.map(async (cookie, workerIdx) => {
          for (let i = workerIdx; i < declaredWithPath.length; i += sessionPool.length) {
            const st = declaredWithPath[i];
            try {
              const detailUrl = resolveSafeBpUrl(st.detail_path);
              if (!detailUrl) continue;
              const dHtml = await fetchPageHtml(detailUrl, cookie, LIST_ST_URL, 12000);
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
    }

    return { workOrders, stList, pengajuanList, pengajuanFormSchema, employeeProfile: finalEmployeeProfile, sessionPool };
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
      if (cacheKey) sessionPoolCache.delete(cacheKey);
      // Jika expired, lanjutkan ke re-login otomatis di bawah
    }
  }

  // Jika belum ada cookie atau expired, login baru
  cookies = await authenticateBP(username, password, accountId);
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
      if (cacheKey) sessionPoolCache.delete(cacheKey);
      throw new Error('Kredensial akun apps.binapertiwi salah atau akses ditolak.');
    }
    throw err;
  }
}

// Backward compatibility helper
async function withBitrixCookie(username, password, existingCookies, accountId, runner) {
  if (existingCookies) {
    try {
      const data = await runner(existingCookies);
      return { ...data, cookies: existingCookies, refreshedCookies: null };
    } catch (err) {
      if (err.message !== 'AUTH_EXPIRED') throw err;
    }
  }
  const freshCookie = await authenticateBP(username, password, accountId);
  const data = await runner(freshCookie);
  return { ...data, cookies: freshCookie, refreshedCookies: freshCookie };
}

/**
 * Tarik cepat khusus daftar Deklarasi ST (+ opsional 1 detail ST target).
 */
export async function fetchDeklarasiStFast(username, password, existingCookies = null, { targetStNumber = '', accountId } = {}) {
  return withBitrixCookie(username, password, existingCookies, accountId, async (cookie) => {
    const stHtml = await fetchPageHtml(LIST_ST_URL, cookie, LIST_WO_URL, 20000);
    if (accountId && extractAuthenticatedBitrixUserId(stHtml) !== accountId) throw new Error('AUTH_EXPIRED');
    const parsed = parseSuratTugasHtml(stHtml);
    const stList = ownedRequests(parsed.stList, username);

    if (targetStNumber) {
      const target = stList.find((s) => s.st_number === targetStNumber && s.detail_path);
      if (target) {
        try {
          const detailUrl = resolveSafeBpUrl(target.detail_path);
          if (!detailUrl) return { stList, detail: null };
          const dHtml = await fetchPageHtml(detailUrl, cookie, LIST_ST_URL, 12000);
          const detail = parseSuratTugasDetailHtml(dHtml);
          target.expenses = detail.expenses;
          target.wo_required = detail.woRequired ? 1 : 0;
          if (detail.totalAdvance > 0) target.advance_money = detail.totalAdvance;
        } catch {
          // Abaikan error detail per-ST agar daftar tetap tersinkron
        }
      }
    }

    return { stList, employeeProfile: employeeProfileFromOwnedRequest(stList[0]) };
  });
}

/**
 * Tarik cepat khusus daftar Pengajuan ST.
 */
export async function fetchPengajuanStFast(username, password, existingCookies = null, accountId) {
  return withBitrixCookie(username, password, existingCookies, accountId, async (cookie) => {
    const pengHtml = await fetchPageHtml(LIST_PENGAJUAN_URL, cookie, LIST_WO_URL, 20000);
    if (accountId && extractAuthenticatedBitrixUserId(pengHtml) !== accountId) throw new Error('AUTH_EXPIRED');
    const parsed = parsePengajuanDinasHtml(pengHtml);
    const pengajuanList = ownedRequests(parsed.pengajuanList, username);
    return { pengajuanList, employeeProfile: employeeProfileFromOwnedRequest(pengajuanList[0]) };
  });
}

function stripTagsClean(raw) {
  return String(raw || '')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseIdrFloat(raw) {
  const cleaned = String(raw || '').replace(/[^0-9.,-]/g, '').trim();
  if (!cleaned) return 0;
  // Format Bitrix ESS umumnya desimal titik: "132500.00" atau "1,987,500.00"
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(cleaned)) {
    return parseFloat(cleaned.replace(/,/g, '')) || 0;
  }
  if (/^\d+(\.\d+)?$/.test(cleaned)) {
    return parseFloat(cleaned) || 0;
  }
  return parseFloat(cleaned.replace(/\./g, '').replace(',', '.')) || 0;
}

/**
 * Parsing detail Pengajuan ST (/ess/form_pengajuandinas.php?id=...)
 * Mengambil info pengajuan (akomodasi, status perjalanan, keterangan) dan rincian biaya (UPD, Fuel, Hotel, dll).
 */
export function parsePengajuanDetailHtml(html) {
  if (!html || /name=["']USER_LOGIN["']/i.test(html) || /FORM_AUTH/i.test(html)) {
    throw new Error('AUTH_EXPIRED');
  }

  const info = {};
  const rincian = [];
  let totalBiaya = 0;
  let comment = '';

  const tables = html.match(/<table[\s\S]*?<\/table>/gi) || [];
  for (const tbl of tables) {
    const trMatches = tbl.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    const rows = trMatches
      .map((tr) => (tr.match(/<t[hd][^>]*>[\s\S]*?<\/t[hd]>/gi) || []).map((cell) => stripTagsClean(cell)))
      .filter((r) => r.some(Boolean));
    if (rows.length === 0) continue;

    // 1. Tabel Info (4 kolom: Label1, Val1, Label2, Val2)
    const hasInfoHeader = rows.some((r) => r.some((c) => /No\.\s*Register\s*Pengajuan|Akomodasi|Status\s*Perjalanan/i.test(c)));
    if (hasInfoHeader) {
      for (const r of rows) {
        if (r.length >= 2 && r[0] && r[1] && !/Pengajuan Surat Tugas/i.test(r[0])) {
          info[r[0].toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')] = r[1];
        }
        if (r.length >= 4 && r[2] && r[3]) {
          info[r[2].toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')] = r[3];
        }
      }
      continue;
    }

    // 2. Tabel Rincian Biaya (Rincian | Hari | Biaya | Total Biaya)
    const hasRincianHeader = rows.some((r) => r[0] === 'Rincian' && r.some((c) => /Total\s*Biaya/i.test(c)));
    if (hasRincianHeader) {
      for (const r of rows) {
        const nama = r[0] || '';
        if (!nama || /^Rincian$/i.test(nama)) continue;
        if (/^TOTAL$/i.test(nama)) {
          totalBiaya = parseIdrFloat(r[r.length - 1]);
          continue;
        }
        const hari = r.length >= 4 ? (r[1] || '') : '';
        const biaya = r.length >= 4 ? parseIdrFloat(r[2]) : 0;
        const rowTotal = parseIdrFloat(r[r.length - 1]);
        rincian.push({ nama, hari, biaya, total_biaya: rowTotal });
      }
      continue;
    }

    // 3. Tabel Comment
    const hasCommentHeader = rows[0]?.[0] === 'Comment';
    if (hasCommentHeader && rows.length > 1) {
      const comments = rows.slice(1).map((r) => r.slice(1).filter(Boolean).join(' ')).filter(Boolean);
      if (comments.length > 0) comment = comments.join(' • ');
    }
  }

  if (totalBiaya === 0 && rincian.length > 0) {
    totalBiaya = rincian.reduce((sum, it) => sum + (Number(it.total_biaya) || 0), 0);
  }

  return { info, rincian, total_biaya: totalBiaya, comment };
}

/**
 * Tarik cepat detail Pengajuan ST (/ess/form_pengajuandinas.php?id=...)
 */
export async function fetchPengajuanDetailFast(username, password, existingCookies = null, detailPath = '', accountId = '') {
  if (!detailPath) throw new Error('Detail path pengajuan tidak tersedia.');
  const targetUrl = resolveSafeBpUrl(detailPath, '/ess/');
  if (!targetUrl) throw new Error('Path detail pengajuan tidak valid.');
  return withBitrixCookie(username, password, existingCookies, accountId, async (cookie) => {
    const html = await fetchPageHtml(targetUrl, cookie, LIST_PENGAJUAN_URL, 15000);
    if (accountId && extractAuthenticatedBitrixUserId(html) !== accountId) throw new Error('AUTH_EXPIRED');
    const detail = parsePengajuanDetailHtml(html);
    if (detail.info.nrp && !isBpOwner(detail.info.nrp, username)) {
      const err = new Error('Pengajuan ST tidak ditemukan.');
      err.statusCode = 404;
      throw err;
    }
    return { detail };
  });
}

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
  if (typeof headers.getSetCookie === 'function') {
    const list = headers.getSetCookie();
    if (Array.isArray(list) && list.length > 0) {
      return list.map(c => c.split(';')[0].trim()).filter(Boolean).join('; ');
    }
  }
  const setCookie = headers.get('set-cookie');
  if (!setCookie) return '';
  return setCookie
    .split(/,(?=[^;,=\s]+=[^;]+)/g)
    .map(c => c.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

function mergeCookies(oldCookies, newCookies) {
  const cookieMap = new Map();
  const applyHeader = (headerStr) => {
    if (!headerStr) return;
    for (const part of headerStr.split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const k = trimmed.slice(0, eqIdx).trim();
      const v = trimmed.slice(eqIdx + 1).trim();
      if (k) cookieMap.set(k, v);
    }
  };
  applyHeader(oldCookies);
  applyHeader(newCookies);
  return Array.from(cookieMap.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

/**
 * Cek apakah user diizinkan membuat pengajuan ST baru di BP Net (/ess/form_pengajuandinas.php?id=0)
 * atau ditolak karena ada >= 2 ST belum clear by SAP.
 */
export async function checkPengajuanStEligibility(username, password, cachedCookies = '', accountId) {
  let cookies = cachedCookies || '';
  if (!cookies && username && password) {
    try {
      cookies = await authenticateBP(username, password, accountId);
    } catch (err) {
      return { allowed: true, checked: false, reason: err?.message || 'Gagal login BP Net' };
    }
  }
  if (!cookies) {
    return { allowed: true, checked: false, reason: 'Kredensial BP Net belum tersedia' };
  }
  let html = await fetchPageHtml(FORM_PENGAJUAN_URL, cookies, LIST_PENGAJUAN_URL, 15000).catch(() => '');
  const identityMatches = () => !accountId || extractAuthenticatedBitrixUserId(html) === accountId;
  if ((!html || isAuthFormHtml(html) || !identityMatches()) && username && password) {
    try {
      cookies = await authenticateBP(username, password, accountId);
      html = await fetchPageHtml(FORM_PENGAJUAN_URL, cookies, LIST_PENGAJUAN_URL, 15000).catch(() => '');
    } catch {
      html = '';
    }
  }
  if (!html || !identityMatches() || isAuthFormHtml(html)) {
    return { allowed: true, checked: false, reason: 'Gagal memuat halaman form pengajuan BP Net' };
  }
  const isBlocked = /Akses Ditolak/i.test(html) || /Ada Deklarasi Surat Tugas yang belum anda selesaikan/i.test(html);
  if (isBlocked) {
    return {
      allowed: false,
      checked: true,
      cookies,
      reason: 'Akses Ditolak! Ada Deklarasi Surat Tugas yang belum Anda selesaikan / belum clear di SAP.',
      detailUrl: FORM_PENGAJUAN_URL,
    };
  }
  return { allowed: true, checked: true, cookies };
}
