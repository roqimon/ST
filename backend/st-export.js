// Ekspor deklarasi: ZIP berisi Rincian_Deklarasi.xlsx + semua foto/PDF nota
// untuk satu atau beberapa Surat Tugas milik user yang login.
import fs from 'node:fs';
import path from 'node:path';
import { buildXlsx, STYLE } from './xlsx-lite.js';
import { ZipStreamWriter } from './zip-lite.js';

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

  // ST yang belum selesai: UPD dari rencana harian yang belum tercatat sebagai
  // pengeluaran ikut diekspor, sama seperti /api/st/:id/export-csv.
  if (typeof isStFinished === 'function' && !isStFinished(st)) {
    const updDates = new Set(rows.filter(isUpdRow).map((r) => r.date));
    const plans = db
      .prepare('SELECT date, wo_number, job_description, upd_amount FROM daily_plans WHERE st_id = ? ORDER BY date ASC')
      .all(stId);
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
