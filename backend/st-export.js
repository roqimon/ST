// Ekspor deklarasi: ZIP berisi Rincian_Deklarasi.xlsx + semua foto/PDF nota
// untuk satu atau beberapa Surat Tugas milik user yang login.
import fs from 'node:fs';
import path from 'node:path';
import { buildXlsx, STYLE } from './xlsx-lite.js';
import { ZipStreamWriter } from './zip-lite.js';

// Kolom lembar "Deklarasi" mengikuti contoh deklarasi BP bulanan milik user:
// Tanggal | UPD | Hotel (Hotel, Laundry) | Tiket (Tiket, Wrapping) |
// Taxi (Cuci Mobil, Taxi, TOL, Parkir) | Fuel | Keterangan | No WO | TOTAL
const DEKLARASI_COLUMNS = [
  { key: 'upd', label: 'UPD', group: null },
  { key: 'hotel', label: 'Hotel', group: 'Hotel' },
  { key: 'laundry', label: 'Laundry', group: 'Hotel' },
  { key: 'tiket', label: 'Tiket', group: 'Tiket' },
  { key: 'wrapping', label: 'Wrapping', group: 'Tiket' },
  { key: 'cuci', label: 'Cuci Mobil', group: 'Taxi' },
  { key: 'taxi', label: 'Taxi', group: 'Taxi' },
  { key: 'tol', label: 'TOL', group: 'Taxi' },
  { key: 'parkir', label: 'Parkir', group: 'Taxi' },
  { key: 'fuel', label: 'Fuel', group: null },
];

// Sub-kolom hanya diisi bila keterangan nota memang label singkat itu
// ("Tol", "Parkir", "Cuci Mobil", "Laundry", "Wrapping"); keterangan berupa
// uraian pekerjaan panjang tidak boleh memindahkan nominal.
export function deklarasiColumnFor(row) {
  const category = String(row?.category || '').trim().toLowerCase();
  const rawLabel = String(row?.keterangan || '').trim().toLowerCase().replace(/[.!:,]+$/, '');
  const label = rawLabel.length <= 20 ? rawLabel : '';
  if (category.includes('upah perjalanan dinas') || category.includes('upd') || category === 'upah') return 'upd';
  if (category.includes('hotel')) return label === 'laundry' ? 'laundry' : 'hotel';
  if (category.includes('ticket') || category.includes('tiket')) return label === 'wrapping' ? 'wrapping' : 'tiket';
  if (category.includes('taxi')) {
    if (label === 'tol') return 'tol';
    if (label === 'parkir') return 'parkir';
    if (label === 'cuci mobil' || label === 'carwash' || label === 'cuci') return 'cuci';
    return 'taxi';
  }
  if (category.includes('fuel') || category.includes('bbm')) return 'fuel';
  return null;
}

function colLetterOf(index) {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function shiftIso(iso, days) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + days * 86400000;
  return new Date(utc).toISOString().slice(0, 10);
}

// Semua tanggal antara start..end + tanggal rencana/pengeluaran di luar rentang.
function deklarasiDates(data) {
  const dates = new Set();
  for (const p of data.plans || []) if (p.date) dates.add(String(p.date).slice(0, 10));
  for (const r of data.rows || []) if (r.date) dates.add(String(r.date).slice(0, 10));
  let start = String(data.st?.start_date || '').slice(0, 10);
  const end = String(data.st?.end_date || '').slice(0, 10);
  if (start && end && start <= end) {
    let guard = 0;
    for (let d = start; d <= end && guard < 400; d = shiftIso(d, 1), guard += 1) dates.add(d);
  }
  return Array.from(dates).filter(Boolean).sort();
}

export const MAX_EXPORT_STS = 20;
export const MAX_TOTAL_BYTES = 900 * 1024 * 1024;

const MONTHS_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

export function formatDmy(iso) {
  if (!iso || typeof iso !== 'string') return '';
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

function formatLongDate(iso) {
  if (!iso) return '-';
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  return `${Number(m[3])} ${MONTHS_ID[Number(m[2]) - 1]} ${m[1]}`;
}

function todayWib() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function parseStIds(raw) {
  const list = String(raw || '')
    .split(',')
    .map((s) => Number(String(s).trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  return Array.from(new Set(list)).slice(0, MAX_EXPORT_STS);
}

function safeSegment(value, fallback = 'nota') {
  const cleaned = String(value || '')
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '');
  return cleaned || fallback;
}

export function stFolderName(st) {
  return safeSegment(st?.st_number, `ST_${st?.id || 'x'}`);
}

function resolveReceipt(uploadDir, receiptPath) {
  if (!receiptPath || typeof receiptPath !== 'string') return null;
  if (!receiptPath.startsWith('/uploads/')) return null;
  const rel = receiptPath.slice('/uploads/'.length).replace(/^\/+/, '');
  if (!rel || rel.includes('..') || rel.startsWith('screenshots/')) return null;
  const base = path.resolve(uploadDir);
  const abs = path.resolve(base, rel);
  if (!abs.startsWith(base + path.sep)) return null;
  return { abs, rel };
}

function receiptExt(absPath) {
  const ext = path.extname(absPath).replace('.', '').toLowerCase();
  return ext === 'jpeg' ? 'jpg' : (ext || 'jpg');
}

function isUpdRow(row) {
  const c = String(row.category || '').toUpperCase();
  const k = String(row.keterangan || '').toUpperCase();
  return c.includes('UPD') || c.includes('UPAH PERJALANAN DINAS') || k.includes('UPD') || k.includes('UPAH PERJALANAN DINAS');
}

// Kumpulkan baris rincian + berkas yang benar-benar ada untuk satu ST.
export function collectStExport(db, userId, stId, { uploadDir, isStFinished, withFiles = true }) {
  const st = db
    .prepare('SELECT * FROM visible_surat_tugas WHERE id = ? AND user_id = ?')
    .get(stId, userId);
  if (!st) return null;

  const expenses = db
    .prepare(
      `SELECT e.id, e.date, e.category, e.amount, e.keterangan, e.wo_number, e.receipt_path
       FROM visible_expenses e
       WHERE e.st_id = ? AND e.user_id = ?
       ORDER BY e.date ASC, e.id ASC`
    )
    .all(stId, userId);

  const rows = expenses.map((e) => ({
    date: e.date,
    category: e.category || '-',
    amount: Number(e.amount) || 0,
    keterangan: e.keterangan || '',
    wo_number: e.wo_number || '-',
    receipt_path: e.receipt_path || '',
    planned: false,
  }));

  // Rencana harian dipakai lembar Deklarasi (keterangan + No WO per tanggal)
  // dan untuk menambahkan UPD yang belum tercatat sebagai pengeluaran.
  const plans = db
    .prepare('SELECT date, wo_number, job_description, upd_amount FROM daily_plans WHERE st_id = ? ORDER BY date ASC')
    .all(stId);

  // ST yang belum selesai: UPD dari rencana harian yang belum tercatat sebagai
  // pengeluaran ikut diekspor, sama seperti /api/st/:id/export-csv.
  if (typeof isStFinished === 'function' && !isStFinished(st)) {
    const updDates = new Set(rows.filter(isUpdRow).map((r) => r.date));
    for (const p of plans) {
      const amount = Number(p.upd_amount) || 0;
      if (amount <= 0 || updDates.has(p.date)) continue;
      rows.push({
        date: p.date,
        category: 'Upah Perjalanan Dinas',
        amount,
        keterangan: p.job_description || (amount >= 100000 ? 'UPD FULL' : 'UPD'),
        wo_number: p.wo_number || '-',
        receipt_path: '',
        planned: true,
      });
    }
    rows.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }

  const files = [];
  let missingCount = 0;
  let noReceiptCount = 0;
  let totalBytes = 0;
  const usedNames = new Set();
  let seq = 0;

  for (const row of rows) {
    row.file = '';
    if (row.planned) {
      row.status = 'Rencana UPD';
      continue;
    }
    if (!row.receipt_path) {
      row.status = 'Tanpa nota';
      noReceiptCount += 1;
      continue;
    }
    const info = resolveReceipt(uploadDir, row.receipt_path);
    let exists = false;
    if (info) {
      try {
        const stat = fs.statSync(info.abs);
        exists = stat.isFile();
        if (exists) totalBytes += stat.size;
      } catch {
        exists = false;
      }
    }
    if (!exists) {
      row.status = 'Tidak tersedia';
      missingCount += 1;
      continue;
    }
    seq += 1;
    const baseName = [
      row.date || 'tanpa-tanggal',
      safeSegment(row.category, 'Nota'),
      String(row.amount || 0),
      String(seq).padStart(2, '0'),
    ].join('_');
    let name = `${baseName}.${receiptExt(info.abs)}`;
    let n = 2;
    while (usedNames.has(name.toLowerCase())) {
      name = `${baseName}-${n}.${receiptExt(info.abs)}`;
      n += 1;
    }
    usedNames.add(name.toLowerCase());
    row.file = `nota/${name}`;
    row.status = 'Ada';
    if (withFiles) files.push({ zipPath: row.file, absPath: info.abs, store: true });
  }

  return {
    st,
    rows,
    plans,
    files,
    stats: {
      rowCount: rows.length,
      fileCount: rows.filter((r) => r.status === 'Ada').length,
      missingCount,
      noReceiptCount,
      totalBytes,
    },
  };
}

function periodLabel(st) {
  const official = st.official_end_date || st.end_date;
  const extend = st.extend_end_date;
  if (extend && extend !== official) {
    return `${formatDmy(st.start_date)} – ${formatDmy(st.end_date)} (resmi s/d ${formatDmy(official)})`;
  }
  return `${formatDmy(st.start_date)} – ${formatDmy(st.end_date)}`;
}

// Lembar "Deklarasi": grid harian mengikuti contoh Excel BP milik user
// (satu baris per tanggal, nominal per kategori, TOTAL per baris + baris TOTAL
// di bawah). Tanpa warna, hanya garis tipis dan header tebal.
export function buildDeklarasiSheet(data) {
  const dates = deklarasiDates(data);
  const plansByDate = new Map();
  for (const p of data.plans || []) {
    const iso = String(p.date || '').slice(0, 10);
    if (iso) plansByDate.set(iso, p);
  }

  // Kolom tambahan untuk kategori di luar grid contoh (mis. Airport Tax, Makan)
  // supaya tidak ada nominal yang hilang atau pindah kolom diam-diam.
  const extraKeys = new Map();
  for (const r of data.rows || []) {
    const key = deklarasiColumnFor(r);
    if (key) continue;
    const name = String(r.category || 'Lainnya').trim() || 'Lainnya';
    if (!extraKeys.has(name)) extraKeys.set(name, `extra:${name}`);
  }
  const columns = [
    ...DEKLARASI_COLUMNS,
    ...Array.from(extraKeys.entries()).map(([name, key]) => ({ key, label: name, group: null })),
  ];
  const columnByKey = new Map(columns.map((c) => [c.key, c]));

  const dayMap = new Map();
  const ensureDay = (iso) => {
    if (!dayMap.has(iso)) dayMap.set(iso, { date: iso, amounts: new Map(), labels: [], wo: '' });
    return dayMap.get(iso);
  };
  for (const r of data.rows || []) {
    const iso = String(r.date || '').slice(0, 10);
    if (!iso) continue;
    const day = ensureDay(iso);
    const key = deklarasiColumnFor(r) || extraKeys.get(String(r.category || 'Lainnya').trim() || 'Lainnya');
    if (!key || !columnByKey.has(key)) continue;
    day.amounts.set(key, (day.amounts.get(key) || 0) + (Number(r.amount) || 0));
    const ket = String(r.keterangan || '').trim();
    if (ket && !day.labels.includes(ket)) day.labels.push(ket);
    if (!day.wo && r.wo_number) day.wo = String(r.wo_number).trim();
  }
  for (const iso of dates) ensureDay(iso);

  const amountCount = columns.length;
  const firstAmountCol = 1;
  const lastAmountCol = amountCount;
  const ketCol = lastAmountCol + 1;
  const woCol = ketCol + 1;
  const totalCol = woCol + 1;

  // Baris 1: judul grup (A, Keterangan, No WO, TOTAL digabung 2 baris).
  // Baris 2: nama kolom di dalam grup.
  const headerTop = [];
  const headerBottom = [];
  const merges = [];
  const letter = (i) => colLetterOf(i);

  headerTop[0] = { v: 'Tanggal', s: STYLE.header };
  headerBottom[0] = { v: '', s: STYLE.header };
  merges.push(`A1:A2`);

  let i = 0;
  while (i < columns.length) {
    const col = columns[i];
    const colIdx = firstAmountCol + i;
    if (col.group) {
      let end = i;
      while (end + 1 < columns.length && columns[end + 1].group === col.group) end += 1;
      headerTop[colIdx] = { v: col.group, s: STYLE.header };
      for (let k = i; k <= end; k += 1) {
        headerBottom[firstAmountCol + k] = { v: columns[k].label, s: STYLE.header };
      }
      if (end > i) {
        merges.push(`${letter(colIdx)}1:${letter(firstAmountCol + end)}1`);
      }
      i = end + 1;
      continue;
    }
    headerTop[colIdx] = { v: col.label, s: STYLE.header };
    headerBottom[colIdx] = { v: '', s: STYLE.header };
    merges.push(`${letter(colIdx)}1:${letter(colIdx)}2`);
    i += 1;
  }

  headerTop[ketCol] = { v: 'Keterangan', s: STYLE.header };
  headerTop[woCol] = { v: 'No WO', s: STYLE.header };
  headerTop[totalCol] = { v: 'TOTAL', s: STYLE.header };
  for (const idx of [ketCol, woCol, totalCol]) {
    headerBottom[idx] = { v: '', s: STYLE.header };
    merges.push(`${letter(idx)}1:${letter(idx)}2`);
  }

  const sheetRows = [headerTop, headerBottom];
  const columnTotals = new Array(amountCount).fill(0);
  let grandTotal = 0;

  for (const iso of dates) {
    const day = dayMap.get(iso);
    const plan = plansByDate.get(iso);
    const rowIdx = sheetRows.length + 1;
    const row = [{ d: iso, s: STYLE.date }];
    let rowTotal = 0;
    columns.forEach((col, colIndex) => {
      const amount = Number(day.amounts.get(col.key)) || 0;
      rowTotal += amount;
      columnTotals[colIndex] += amount;
      row.push({ v: amount, s: STYLE.moneyPlain });
    });
    const keterangan = (plan && String(plan.job_description || '').trim()) || day.labels.join(' / ');
    const wo = (plan && String(plan.wo_number || '').trim()) || day.wo;
    row.push({ v: keterangan || '', s: STYLE.textBorder });
    row.push({ v: wo || (rowTotal > 0 ? '-' : ''), s: STYLE.textBorder });
    row.push({ v: rowTotal, f: `SUM(${letter(firstAmountCol)}${rowIdx}:${letter(lastAmountCol)}${rowIdx})`, s: STYLE.totalMoneyPlain });
    grandTotal += rowTotal;
    sheetRows.push(row);
  }

  const totalRow = [{ v: 'TOTAL', s: STYLE.totalText }];
  columns.forEach((_, idx) => totalRow.push({ v: columnTotals[idx], s: STYLE.totalMoneyPlain }));
  totalRow.push({ v: '', s: STYLE.totalText });
  totalRow.push({ v: '', s: STYLE.totalText });
  const totalRowIdx = sheetRows.length + 1;
  totalRow.push({ v: grandTotal, f: `SUM(${letter(totalCol)}3:${letter(totalCol)}${totalRowIdx - 1})`, s: STYLE.totalMoneyPlain });
  sheetRows.push(totalRow);

  const cols = [12, ...columns.map(() => 11.5), 46, 16, 14];
  return {
    name: 'Deklarasi',
    cols,
    rows: sheetRows,
    merges,
    freezeRows: 2,
    rowHeights: { 1: 20, 2: 30 },
    autoFilter: false,
  };
}

export function buildStWorkbook(data, { exportedAt } = {}) {
  const { st, rows, stats } = data;
  const totalExpense = rows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
  const advance = Number(st.advance_money) || 0;
  const diff = advance - totalExpense;

  const byCategory = new Map();
  const byWo = new Map();
  for (const r of rows) {
    const cat = r.category || '-';
    const wo = r.wo_number || 'Tanpa WO';
    const c = byCategory.get(cat) || { count: 0, total: 0 };
    c.count += 1;
    c.total += Number(r.amount) || 0;
    byCategory.set(cat, c);
    const w = byWo.get(wo) || { count: 0, total: 0 };
    w.count += 1;
    w.total += Number(r.amount) || 0;
    byWo.set(wo, w);
  }

  const rincianRows = [
    ['No', 'Tanggal', 'Kategori', 'Nominal', 'Keterangan', 'No WO', 'File Nota', 'Status Nota']
      .map((v) => ({ v, s: STYLE.header })),
    ...rows.map((r, i) => ([
      { v: String(i + 1), s: STYLE.text },
      { v: formatDmy(r.date), s: STYLE.text },
      { v: r.category, s: STYLE.text },
      { v: Number(r.amount) || 0, s: STYLE.money },
      { v: r.keterangan || '', s: STYLE.text },
      { v: r.wo_number || '-', s: STYLE.text },
      { v: r.file || '-', s: STYLE.text },
      { v: r.status, s: STYLE.text },
    ])),
    [
      { v: 'TOTAL', s: STYLE.totalText },
      { v: '', s: STYLE.totalText },
      { v: `${rows.length} baris`, s: STYLE.totalText },
      { v: totalExpense, s: STYLE.totalMoney },
      { v: '', s: STYLE.totalText },
      { v: '', s: STYLE.totalText },
      { v: '', s: STYLE.totalText },
      { v: `${stats.fileCount} file tersedia`, s: STYLE.totalText },
    ],
  ];

  const categoryRows = [
    ['Kategori', 'Jumlah Item', 'Total'].map((v) => ({ v, s: STYLE.header })),
    ...Array.from(byCategory.entries())
      .sort((a, b) => b[1].total - a[1].total)
      .map(([name, agg]) => ([
        { v: name, s: STYLE.text },
        { v: agg.count, s: STYLE.text },
        { v: agg.total, s: STYLE.money },
      ])),
    [
      { v: 'TOTAL', s: STYLE.totalText },
      { v: rows.length, s: STYLE.totalText },
      { v: totalExpense, s: STYLE.totalMoney },
    ],
  ];

  const woRows = [
    ['No WO', 'Jumlah Item', 'Total'].map((v) => ({ v, s: STYLE.header })),
    ...Array.from(byWo.entries())
      .sort((a, b) => b[1].total - a[1].total)
      .map(([name, agg]) => ([
        { v: name, s: STYLE.text },
        { v: agg.count, s: STYLE.text },
        { v: agg.total, s: STYLE.money },
      ])),
    [
      { v: 'TOTAL', s: STYLE.totalText },
      { v: rows.length, s: STYLE.totalText },
      { v: totalExpense, s: STYLE.totalMoney },
    ],
  ];

  const label = (v) => ({ v, s: STYLE.boldText });
  const text = (v) => ({ v: v === null || v === undefined || v === '' ? '-' : String(v), s: STYLE.text });
  const money = (v) => ({ v: Number(v) || 0, s: STYLE.money });

  const infoRows = [
    [{ v: 'INFORMASI SURAT TUGAS', s: STYLE.title }],
    [],
    [label('Nomor ST'), text(st.st_number)],
    [label('Judul / Tugas'), text(st.title)],
    [label('Status'), text(st.status)],
    [label('Periode Resmi'), text(`${formatLongDate(st.start_date)} – ${formatLongDate(st.official_end_date || st.end_date)}`)],
    [label('Perpanjangan'), text(st.extend_end_date ? `s/d ${formatLongDate(st.extend_end_date)}` : 'Tidak ada')],
    [label('Periode Aktual'), text(`${formatLongDate(st.start_date)} – ${formatLongDate(st.end_date)}`)],
    [],
    [label('Uang Muka'), money(advance)],
    [label('Total Pengeluaran'), money(totalExpense)],
    [label(diff >= 0 ? 'Sisa Uang Muka' : 'Kekurangan'), money(Math.abs(diff))],
    [],
    [label('Jumlah Baris'), { v: rows.length, s: STYLE.text }],
    [label('Nota Tersedia'), { v: stats.fileCount, s: STYLE.text }],
    [label('Nota Tidak Tersedia'), { v: stats.missingCount, s: STYLE.text }],
    [label('Baris Tanpa Nota'), { v: stats.noReceiptCount, s: STYLE.text }],
    [],
    [label('Diekspor'), text(exportedAt || new Date().toISOString().slice(0, 16).replace('T', ' '))],
  ];

  return buildXlsx([
    buildDeklarasiSheet({ ...data, plans: data.plans || [] }),
    { name: 'Rincian', cols: [5, 12, 22, 15, 42, 22, 44, 16], rows: rincianRows, autoFilter: true },
    { name: 'Rekap Kategori', cols: [28, 13, 16], rows: categoryRows },
    { name: 'Rekap WO', cols: [28, 13, 16], rows: woRows },
    { name: 'Info ST', cols: [24, 46], rows: infoRows, freeze: false },
  ]);
}

export function listExportSummary(db, userId, ids, options) {
  const { uploadDir, isStFinished } = options;
  const items = [];
  for (const id of ids) {
    const data = collectStExport(db, userId, id, { uploadDir, isStFinished, withFiles: false });
    if (!data) continue;
    items.push({
      id: Number(data.st.id),
      st_number: data.st.st_number,
      title: data.st.title || '',
      status: data.st.status,
      start_date: data.st.start_date,
      end_date: data.st.end_date,
      period: periodLabel(data.st),
      expense_count: data.stats.rowCount,
      file_count: data.stats.fileCount,
      missing_count: data.stats.missingCount,
      no_receipt_count: data.stats.noReceiptCount,
      bytes: data.stats.totalBytes,
    });
  }
  return items;
}

function zipNameFor(items) {
  const stamp = formatDmy(todayWib()).replace(/-/g, '');
  if (items.length === 1) return `Deklarasi_${safeSegment(items[0].st_number, 'ST')}.zip`;
  return `Deklarasi_${items.length}ST_${stamp}.zip`;
}

function contentDisposition(filename) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export async function handleExportSummary(req, res, db, options) {
  const ids = parseStIds(req.query.ids);
  if (ids.length === 0) {
    return res.status(400).json({ error: 'Pilih minimal satu Surat Tugas.' });
  }
  const items = listExportSummary(db, req.authUserId, ids, options);
  if (items.length === 0) {
    return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });
  }
  res.json({
    items,
    totals: {
      st: items.length,
      expenses: items.reduce((s, i) => s + i.expense_count, 0),
      files: items.reduce((s, i) => s + i.file_count, 0),
      missing: items.reduce((s, i) => s + i.missing_count, 0),
      bytes: items.reduce((s, i) => s + i.bytes, 0),
    },
  });
}

export async function handleExportZip(req, res, db, options) {
  const { uploadDir, isStFinished } = options;
  const ids = parseStIds(req.query.ids);
  if (ids.length === 0) {
    return res.status(400).json({ error: 'Pilih minimal satu Surat Tugas.' });
  }

  const collected = [];
  for (const id of ids) {
    const data = collectStExport(db, req.authUserId, id, { uploadDir, isStFinished, withFiles: true });
    if (data) collected.push(data);
  }
  if (collected.length === 0) {
    return res.status(404).json({ error: 'Surat Tugas tidak ditemukan.' });
  }

  const totalBytes = collected.reduce((s, d) => s + d.stats.totalBytes, 0);
  if (totalBytes > MAX_TOTAL_BYTES) {
    return res.status(413).json({
      error: 'Ukuran nota terlalu besar untuk satu ZIP. Pilih lebih sedikit ST.',
    });
  }

  const filename = zipNameFor(collected.map((d) => d.st));
  const exportedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', contentDisposition(filename));
  res.setHeader('Cache-Control', 'no-store');

  const writer = new ZipStreamWriter(res);
  try {
    for (const data of collected) {
      const folder = stFolderName(data.st);
      const workbook = buildStWorkbook(data, { exportedAt });
      await writer.addBuffer(`${folder}/Rincian_Deklarasi.xlsx`, workbook);
      for (const file of data.files) {
        let buf;
        try {
          buf = fs.readFileSync(file.absPath);
        } catch {
          continue;
        }
        await writer.addBuffer(`${folder}/${file.zipPath}`, buf, { store: file.store });
      }
    }
    await writer.end();
    res.end();
  } catch (err) {
    console.error('[Export] gagal membuat ZIP:', err.message);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Gagal membuat berkas ekspor.' });
    } else {
      res.destroy(err);
    }
  }
}
