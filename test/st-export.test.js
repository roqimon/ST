import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildXlsx, STYLE, STYLE_COUNT, dateSerial } from '../backend/xlsx-lite.js';
import { buildZipBuffer, crc32 } from '../backend/zip-lite.js';
import {
  parseStIds,
  stFolderName,
  formatDmy,
  buildStWorkbook,
  buildDeklarasiSheet,
  deklarasiColumnFor,
  collectStExport,
  MAX_EXPORT_STS,
} from '../backend/st-export.js';

const root = path.dirname(new URL(import.meta.url).pathname);
const readSource = (rel) => fs.readFileSync(path.join(root, '..', rel), 'utf8');

// Pembaca ZIP kecil untuk menguji hasil writer tanpa dependensi baru.
function unzipBuffer(buf) {
  const eocdIndex = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocdIndex >= 0, 'EOCD tidak ditemukan');
  const count = buf.readUInt16LE(eocdIndex + 10);
  const cdOffset = buf.readUInt32LE(eocdIndex + 16);
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i += 1) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, 'central directory rusak');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const raw = buf.slice(dataStart, dataStart + compSize);
    const data = method === 0 ? raw : zlib.inflateRawSync(raw);
    assert.equal(data.length, uncompSize, `ukuran ${name} tidak cocok`);
    entries.push({ name, data, method });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

test('ZIP writer menghasilkan arsip yang bisa dibaca ulang', () => {
  const payload = Buffer.from('halo nota '.repeat(100), 'utf8');
  const zip = buildZipBuffer([
    { name: 'a/teks.txt', data: payload },
    { name: 'a/gambar.jpg', data: Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]), store: true },
  ]);
  const entries = unzipBuffer(zip);
  assert.deepEqual(entries.map((e) => e.name), ['a/teks.txt', 'a/gambar.jpg']);
  assert.equal(entries[0].data.toString('utf8'), payload.toString('utf8'));
  assert.equal(entries[0].method, 8, 'teks dikompresi');
  assert.equal(entries[1].method, 0, 'gambar disimpan apa adanya');
  assert.equal(entries[1].data[0], 0xff);
  assert.equal(crc32(payload), crc32(Buffer.from(payload.toString('utf8'), 'utf8')));
});

test('XLSX berisi struktur minimal yang dikenali Excel', () => {
  const xlsx = buildXlsx([
    {
      name: 'Rincian',
      cols: [5, 20, 14],
      autoFilter: true,
      rows: [
        [{ v: 'No', s: STYLE.header }, { v: 'Kategori', s: STYLE.header }, { v: 'Nominal', s: STYLE.header }],
        [{ v: '1' }, { v: 'Fuel' }, { v: 526473, s: STYLE.money }],
      ],
    },
    { name: 'Info ST', cols: [20, 40], rows: [['Nomor ST', 'BP/1']], freeze: false },
  ]);
  const entries = unzipBuffer(xlsx);
  const names = entries.map((e) => e.name);
  for (const required of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']) {
    assert.ok(names.includes(required), `bagian ${required} hilang`);
  }
  const workbook = entries.find((e) => e.name === 'xl/workbook.xml').data.toString('utf8');
  assert.match(workbook, /name="Rincian"/);
  assert.match(workbook, /name="Info ST"/);
  const sheet1 = entries.find((e) => e.name === 'xl/worksheets/sheet1.xml').data.toString('utf8');
  assert.match(sheet1, /r="A1" s="1"/, 'header memakai style header');
  assert.match(sheet1, /<v>526473<\/v>/, 'nominal ditulis sebagai angka');
  assert.match(sheet1, /<autoFilter ref="A1:C2"\/>/);
  // semua indeks style harus ada di cellXfs
  for (const m of sheet1.matchAll(/ s="(\d+)"/g)) {
    assert.ok(Number(m[1]) < STYLE_COUNT, `style ${m[1]} tidak terdaftar`);
  }
});

test('XLSX meng-escape teks dan membuang karakter kontrol', () => {
  const xlsx = buildXlsx([{ name: 'Rincian', rows: [['a<b>&"c"', 'baris\u0001dua']] }]);
  const sheet = unzipBuffer(xlsx).find((e) => e.name === 'xl/worksheets/sheet1.xml').data.toString('utf8');
  assert.match(sheet, /a&lt;b&gt;&amp;&quot;c&quot;/);
  assert.match(sheet, /baris dua/);
  assert.ok(!sheet.includes('<b>'), 'tag mentah tidak boleh lolos');
});

test('parseStIds membatasi jumlah dan membuang nilai tidak sah', () => {
  assert.deepEqual(parseStIds('3, 5,3,abc,-2,0'), [3, 5]);
  assert.deepEqual(parseStIds(''), []);
  const many = Array.from({ length: 30 }, (_, i) => i + 1).join(',');
  assert.equal(parseStIds(many).length, MAX_EXPORT_STS);
});

test('nama folder & tanggal aman dipakai di ZIP', () => {
  assert.equal(stFolderName({ st_number: 'BP/HC/PST/07/25/10147' }), 'BP_HC_PST_07_25_10147');
  assert.equal(stFolderName({ st_number: '   ' , id: 9 }), 'ST_9');
  assert.equal(formatDmy('2026-12-01'), '01-12-2026');
  assert.equal(formatDmy(''), '');
});

test('collectStExport tidak membocorkan ST milik user lain', () => {
  const calls = [];
  const db = {
    prepare(sql) {
      calls.push(sql);
      return {
        get: () => null,
        all: () => [],
      };
    },
  };
  const data = collectStExport(db, 7, 123, { uploadDir: '/tmp', isStFinished: () => false });
  assert.equal(data, null);
  assert.match(calls[0], /visible_surat_tugas WHERE id = \? AND user_id = \?/);
});

test('nomor seri tanggal Excel dihitung dari 1899-12-30', () => {
  assert.equal(dateSerial('2026-09-23'), 46288);
  assert.equal(dateSerial('2026-12-01'), 46357);
  assert.equal(dateSerial('bukan tanggal'), null);
});

test('pemetaan kolom deklarasi memakai kategori, sub-kolom hanya label singkat', () => {
  assert.equal(deklarasiColumnFor({ category: 'Upah Perjalanan Dinas', keterangan: 'PS 2 MX5100 PT STEELINDO - BELITUNG' }), 'upd');
  assert.equal(deklarasiColumnFor({ category: 'Hotel', keterangan: 'Hotel' }), 'hotel');
  assert.equal(deklarasiColumnFor({ category: 'Hotel', keterangan: 'Laundry' }), 'laundry');
  assert.equal(deklarasiColumnFor({ category: 'Ticket', keterangan: 'Tiket Kapal' }), 'tiket');
  assert.equal(deklarasiColumnFor({ category: 'Ticket', keterangan: 'Wrapping' }), 'wrapping');
  assert.equal(deklarasiColumnFor({ category: 'Taxi', keterangan: 'Taxi' }), 'taxi');
  assert.equal(deklarasiColumnFor({ category: 'Taxi', keterangan: 'Tol' }), 'tol');
  assert.equal(deklarasiColumnFor({ category: 'Taxi', keterangan: 'Parkir' }), 'parkir');
  assert.equal(deklarasiColumnFor({ category: 'Taxi', keterangan: 'Cuci Mobil' }), 'cuci');
  // Uraian pekerjaan panjang tidak boleh memindahkan nominal ke sub-kolom.
  assert.equal(deklarasiColumnFor({ category: 'Taxi', keterangan: 'PS 2 MX5100 - TOL PALEMBANG (TOL BBM)' }), 'taxi');
  assert.equal(deklarasiColumnFor({ category: 'Fuel', keterangan: 'BBM' }), 'fuel');
  assert.equal(deklarasiColumnFor({ category: 'Airport Tax', keterangan: 'Airport Tax' }), null);
});

test('lembar Deklarasi = grid harian tanpa warna + baris TOTAL', () => {
  const data = {
    st: { start_date: '2026-12-01', end_date: '2026-12-03' },
    rows: [
      { date: '2026-12-01', category: 'Fuel', amount: 500000, keterangan: 'BBM', wo_number: 'W1' },
      { date: '2026-12-01', category: 'Taxi', amount: 100000, keterangan: 'Tol', wo_number: 'W1' },
      { date: '2026-12-02', category: 'Hotel', amount: 400000, keterangan: 'Hotel', wo_number: 'W2' },
    ],
    plans: [{ date: '2026-12-03', wo_number: 'W3', job_description: 'PM KMSI' }],
  };
  const sheet = buildDeklarasiSheet(data);
  assert.equal(sheet.name, 'Deklarasi');
  assert.equal(sheet.freezeRows, 2);
  assert.deepEqual(sheet.rows[0].map((c) => (c ? c.v : '')).filter(Boolean).slice(0, 3), ['Tanggal', 'UPD', 'Hotel']);
  assert.ok(sheet.merges.includes('A1:A2'));
  assert.ok(sheet.merges.includes('C1:D1'), 'grup Hotel menggabungkan 2 kolom');
  assert.ok(sheet.merges.includes('G1:J1'), 'grup Taxi menggabungkan 4 kolom');
  // 3 tanggal (1–3 Des) + 2 baris header + 1 baris TOTAL
  assert.equal(sheet.rows.length, 6);
  const row1 = sheet.rows[2];
  assert.equal(row1[0].d, '2026-12-01');
  assert.equal(row1[2].v, 0); // UPD
  const header = sheet.rows[0].map((c) => (c ? c.v : ''));
  const sub = sheet.rows[1].map((c) => (c ? c.v : ''));
  // UPD dan Fuel digabung vertikal (1:2), jadi baris 2 hanya berisi sub-kolom grup.
  assert.deepEqual(sub.slice(2, 10), ['Hotel', 'Laundry', 'Tiket', 'Wrapping', 'Cuci Mobil', 'Taxi', 'TOL', 'Parkir']);
  assert.ok(sheet.merges.includes('K1:K2'), 'Fuel digabung 2 baris seperti contoh');
  assert.deepEqual(header.slice(-3), ['Keterangan', 'No WO', 'TOTAL']);
  const totalRow = sheet.rows[sheet.rows.length - 1];
  assert.equal(totalRow[0].v, 'TOTAL');
  assert.equal(totalRow[2].v, 400000); // kolom Hotel
  assert.equal(totalRow[8].v, 100000); // TOL (satu baris Taxi berlabel Tol)
  assert.equal(totalRow[13].v, 1000000); // total seluruh hari
  assert.match(sheet.rows[2][13].f, /^SUM\(B3:K3\)$/);
});

test('workbook berisi 5 sheet: Deklarasi pertama + nota tidak tersedia ditandai', () => {
  const data = {
    st: {
      id: 1,
      st_number: 'BP/HC/PST/12/26/10051',
      title: 'Uji',
      status: 'DECLARED',
      start_date: '2026-12-01',
      end_date: '2026-12-11',
      official_end_date: '2026-12-11',
      extend_end_date: null,
      advance_money: 5000000,
    },
    rows: [
      { date: '2026-12-01', category: 'Fuel', amount: 526473, keterangan: 'BBM', wo_number: 'W1', file: 'nota/2026-12-01_Fuel_526473_01.jpg', status: 'Ada', planned: false },
      { date: '2026-12-02', category: 'Hotel', amount: 400000, keterangan: '', wo_number: 'W1', file: '', status: 'Tidak tersedia', planned: false },
      { date: '2026-12-03', category: 'Upah Perjalanan Dinas', amount: 132500, keterangan: 'UPD', wo_number: 'W1', file: '', status: 'Rencana UPD', planned: true },
    ],
    plans: [{ date: '2026-12-03', wo_number: 'W1', job_description: 'PM KMSI' }],
    files: [],
    stats: { rowCount: 3, fileCount: 1, missingCount: 1, noReceiptCount: 0, totalBytes: 100 },
  };
  const entries = unzipBuffer(buildStWorkbook(data, { exportedAt: '2026-12-15 12:00' }));
  const workbook = entries.find((e) => e.name === 'xl/workbook.xml').data.toString('utf8');
  assert.match(workbook, /name="Deklarasi"/);
  assert.match(workbook, /name="Rincian"/);
  assert.match(workbook, /name="Rekap Kategori"/);
  assert.match(workbook, /name="Rekap WO"/);
  assert.match(workbook, /name="Info ST"/);
  assert.ok(workbook.indexOf('name="Deklarasi"') < workbook.indexOf('name="Rincian"'), 'Deklarasi jadi sheet pertama');

  const deklarasi = entries.find((e) => e.name === 'xl/worksheets/sheet1.xml').data.toString('utf8');
  assert.match(deklarasi, /<mergeCells count="\d+">/);
  assert.match(deklarasi, /<mergeCell ref="C1:D1"\/>/);
  assert.match(deklarasi, /Cuci Mobil/);
  assert.match(deklarasi, /<v>46357<\/v>/, 'tanggal ditulis sebagai nomor seri');
  assert.match(deklarasi, /<f>SUM\(B3:K3\)<\/f>/);
  assert.match(deklarasi, /<v>1058973<\/v>/, 'total = jumlah seluruh baris');

  const rincian = entries.find((e) => e.name === 'xl/worksheets/sheet2.xml').data.toString('utf8');
  assert.match(rincian, /Tidak tersedia/);
  assert.match(rincian, /Rencana UPD/);

  const info = entries.find((e) => e.name === 'xl/worksheets/sheet5.xml').data.toString('utf8');
  assert.match(info, /BP\/HC\/PST\/12\/26\/10051/);

  // Tidak ada warna: style hanya punya fill none + gray125 bawaan.
  const styles = entries.find((e) => e.name === 'xl/styles.xml').data.toString('utf8');
  assert.ok(!/patternFill patternType="solid"/.test(styles), 'tidak boleh ada fill solid');
  assert.ok(!/EA580C|1F4E78|92D050/.test(styles), 'tidak boleh ada warna header lama');
});

test('route ekspor didaftarkan sebelum /api/st/:id', () => {
  const server = readSource('backend/server.js');
  const exportIdx = server.indexOf("app.get('/api/st/export-zip'");
  const summaryIdx = server.indexOf("app.get('/api/st/export-summary'");
  const stIdIdx = server.indexOf("app.get('/api/st/:id',");
  assert.ok(exportIdx > 0 && summaryIdx > 0 && stIdIdx > 0);
  assert.ok(exportIdx < stIdIdx, 'export-zip harus didaftarkan sebelum /api/st/:id');
  assert.ok(summaryIdx < stIdIdx, 'export-summary harus didaftarkan sebelum /api/st/:id');
  assert.match(server, /handleExportZip\(req, res, db, exportOptions\(\)\)/);
});

test('halaman Pengaturan memuat section Ekspor Deklarasi + pemilih ST', () => {
  const html = readSource('public/index.html');
  assert.match(html, /Ekspor Deklarasi/);
  assert.match(html, /id="btn-export-st-picker"/);
  assert.match(html, /id="export-st-chips"/);
  assert.match(html, /id="export-st-summary"/);
  assert.match(html, /id="btn-export-st-download"/);
  assert.match(html, /id="modal-export-st-picker"/);
  assert.match(html, /id="export-st-picker-list"/);

  const app = readSource('public/app.js');
  assert.match(app, /async function initExportStSection/);
  assert.match(app, /void initExportStSection\(\);\s*\};/, 'dipanggil dari renderSettingsPage');
  assert.match(app, /\/api\/st\/export-zip\?ids=/, 'unduhan memakai fetch ber-header sesi');
  assert.match(app, /'X-ST-Session': session\.id/, 'header sesi wajib untuk unduhan');
  assert.match(app, /applyExportStDefaultSelection/, 'bawaan memilih ST yang sedang terbuka');
});

test('preview nota punya kontrol zoom (pinch, ketuk 2x, tombol)', () => {
  const app = readSource('public/app.js');
  assert.match(app, /id="nota-zoom"/);
  assert.match(app, /id="nota-zoom-img"/);
  assert.match(app, /id="nota-zoom-in"/);
  assert.match(app, /id="nota-zoom-out"/);
  assert.match(app, /id="nota-zoom-reset"/);
  assert.match(app, /const NOTA_ZOOM_MAX = 4;/, 'batas zoom 4x');
  assert.match(app, /function initNotaZoom\(\)/, 'zoom dipasang setelah gambar dimuat');
  assert.match(app, /pointermove/, 'geser gambar saat zoom');
  assert.match(app, /dblclick/, 'ketuk dua kali untuk zoom');
  assert.match(app, /initNotaZoom\(\);/, 'dipanggil pada cabang gambar preview');
});

test('preview PDF dirender jadi gambar yang bisa di-zoom', () => {
  const app = readSource('public/app.js');
  assert.match(app, /function renderPdfPreviewPages/, 'cabang PDF merender halaman');
  assert.match(app, /ReceiptPdfRender\b/, 'memakai modul pdf.js yang sudah ada');
  assert.match(app, /pageNumbers: \[1\], maxPages: 1/, 'halaman 1 ditampilkan dulu');
  assert.match(app, /pageNumbers: \[2, 3\]/, 'halaman 2-3 menyusul');
  assert.match(app, /function mountPdfPages/, 'halaman dipasang ke wadah zoom');
  assert.match(app, /nota-zoom-stack/, 'beberapa halaman dalam satu wadah zoom');
  assert.match(app, /overflowY = zoomed \? 'hidden' : 'auto'/, 'gulir saat 1x, geser saat zoom');
  assert.match(app, /pdfPreviewFallbackCard/, 'gagal render jatuh ke kartu PDF biasa');
  const css = readSource('public/style.css');
  assert.match(css, /\.nota-zoom-stack/);
});

test('tautan Buka ukuran penuh pada screenshot tidak dibajak Preview Nota', () => {
  const app = readSource('public/app.js');
  assert.match(app, /data-buka-penuh="1"/, 'penanda pada tautan screenshot');
  assert.match(app, /if \(uploadLink\.hasAttribute\('data-buka-penuh'\)\) return;/, 'delegasi klik menghormati penanda');
  const count = (app.match(/data-buka-penuh="1"/g) || []).length;
  assert.strictEqual(count, 6, 'tautan teks + gambar di deklarasi, pengajuan, lembur');
});
