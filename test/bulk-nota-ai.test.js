import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Bulk Input: nota yang difoto/diupload harus dibaca AI dan mengisi form
// otomatis seperti Catat Cepat (nominal total, kategori, tanggal).
const root = path.dirname(new URL(import.meta.url).pathname);
const appJs = fs.readFileSync(path.join(root, '..', 'public', 'app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(root, '..', 'public', 'index.html'), 'utf8');

const sliceBetween = (src, startToken, endToken) => {
  const start = src.indexOf(startToken);
  assert.ok(start >= 0, `penanda awal tidak ditemukan: ${startToken}`);
  const end = src.indexOf(endToken, start);
  assert.ok(end > start, `penanda akhir tidak ditemukan: ${endToken}`);
  return src.slice(start, end);
};

test('Bulk Input punya kotak status AI di dekat nota', () => {
  assert.match(indexHtml, /id="split-nota-box"[\s\S]*id="split-ai-status"/);
});

test('memilih nota di Bulk memicu pembacaan AI, bukan hanya preview', () => {
  const body = sliceBetween(appJs, 'const handleSplitFileChange = (file', 'btn-split-nota-camera');
  assert.match(body, /analyzeSplitReceipt\(splitSelectedFile/, 'handleSplitFileChange harus memanggil analyzeSplitReceipt');
  assert.match(body, /options\.skipScan/, 'berkas warisan Catat Cepat tidak perlu dibaca ulang');
  assert.match(body, /clearSplitTotalIfAiFilled\(\)/, 'nominal nota lama harus dikosongkan saat nota baru dipilih');
});

test('analyzeSplitReceipt memakai jalur scan yang sama dengan Catat Cepat', () => {
  const body = sliceBetween(appJs, 'const analyzeSplitReceipt = async (file', 'const setSplitMode = (mode)');
  assert.match(body, /buildAiImages\(/);
  assert.match(body, /requestReceiptScan\(/);
  assert.match(body, /normalizeReceiptScan\(/);
  assert.match(body, /ReceiptPdfRender\.receiptPageFiles/, 'PDF juga harus dibaca, bukan ditolak');
});

test('hasil baca mengisi total + mode total, kategori, dan tanggal', () => {
  const body = sliceBetween(appJs, 'const analyzeSplitReceipt = async (file', 'const setSplitMode = (mode)');
  assert.match(body, /setSplitMode\('total'\)/, 'nota memuat total kuitansi, jadi mode total yang membagi rata');
  assert.match(body, /Nominal Total Nota/, 'label nominal harus ikut berubah');
  assert.match(body, /fillSplitTotal\(total\)/);
  assert.match(body, /setSplitCat\(category\)/);
  assert.match(body, /__setSplitDates\?\.\(\[date\]\)/);
  assert.match(body, /__gotoSplitMonth\?\.\(date\)/);
});

test('kegagalan AI memberi pesan yang jelas, bukan diam', () => {
  const body = sliceBetween(appJs, 'const analyzeSplitReceipt = async (file', 'const setSplitMode = (mode)');
  assert.match(body, /kurang jelas/);
  assert.match(body, /nominal belum terbaca/);
  assert.match(body, /Koneksi ke layanan AI gagal/);
  assert.match(body, /aiEnabled === false/, 'sesi tanpa AI harus berhenti dengan pesan');
});

test('hook tanggal Bulk hanya menerima ISO yang sah', () => {
  const body = sliceBetween(appJs, 'window.__setSplitDates =', 'renderSplitCalendar();\n  renderWoCards();');
  assert.match(body, /\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$/, 'hook harus memvalidasi format tanggal');
  assert.match(body, /selectedIsos\.clear\(\)/);
  assert.match(body, /updateSplitCalc\(\)/, 'ringkasan per hari harus ikut diperbarui');
});
