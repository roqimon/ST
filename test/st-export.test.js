import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildXlsx, STYLE } from '../backend/xlsx-lite.js';
import { buildZipBuffer, crc32 } from '../backend/zip-lite.js';
import {
  parseStIds,
  stFolderName,
  formatDmy,
  buildStWorkbook,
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
  // semua indeks style harus ada di cellXfs (8 style)
  for (const m of sheet1.matchAll(/ s="(\d+)"/g)) {
    assert.ok(Number(m[1]) < 8, `style ${m[1]} tidak terdaftar`);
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

test('workbook berisi 4 sheet dan menandai nota yang tidak tersedia', () => {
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
    files: [],
    stats: { rowCount: 3, fileCount: 1, missingCount: 1, noReceiptCount: 0, totalBytes: 100 },
  };
  const entries = unzipBuffer(buildStWorkbook(data, { exportedAt: '2026-12-15 12:00' }));
  const workbook = entries.find((e) => e.name === 'xl/workbook.xml').data.toString('utf8');
  assert.match(workbook, /name="Rincian"/);
  assert.match(workbook, /name="Rekap Kategori"/);
  assert.match(workbook, /name="Rekap WO"/);
  assert.match(workbook, /name="Info ST"/);
  const rincian = entries.find((e) => e.name === 'xl/worksheets/sheet1.xml').data.toString('utf8');
  assert.match(rincian, /Tidak tersedia/);
  assert.match(rincian, /Rencana UPD/);
  assert.match(rincian, /<v>1058973<\/v>/, 'total = jumlah seluruh baris');
  const info = entries.find((e) => e.name === 'xl/worksheets/sheet4.xml').data.toString('utf8');
  assert.match(info, /BP\/HC\/PST\/12\/26\/10051/);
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
