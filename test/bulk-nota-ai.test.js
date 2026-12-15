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
  assert.match(body, /setSplitCat\(category, \{ fromScan: true \}\)/);
  assert.match(body, /const stayStart = checkIn \|\| date/, 'pembagian mulai dari check-in, bukan tanggal kwitansi');
  assert.match(body, /buildStayDates\(stayStart, nights\)/, 'nota N malam harus jadi N tanggal');
  assert.match(body, /__setSplitDates\?\.\(picked\)/);
  assert.match(body, /__gotoSplitMonth\?\.\(stayStart\)/);
});

test('nota N malam: tanggal = check-in + (N-1) hari, bukan N+1', () => {
  const body = sliceBetween(appJs, 'const buildStayDates = (startIso, nights)', 'const analyzeReceiptWithAI =');
  assert.match(body, /for \(let i = 0; i < count; i\+\+\)/, 'jumlah tanggal = jumlah malam');
  assert.match(body, /new Date\(Date\.UTC\(y, m - 1, d \+ i\)\)/, 'tanggal berurutan dari check-in');
});

test('keterangan otomatis: Catat Cepat mengisi kolom Keterangan dari nota', () => {
  const body = sliceBetween(appJs, 'const analyzeReceiptWithAI = async (file', '// Peringatan dini: setelah AI selesai membaca');
  assert.match(body, /const \{ total, category, label \} = scanResult/, 'label harus ikut dibaca');
  assert.match(body, /const date = scanResult\.checkIn \|\| scanResult\.date/, 'hotel 1 malam memakai tanggal check-in');
  assert.match(body, /camNotesEl\.value = label/, 'kolom keterangan diisi otomatis');
  assert.match(body, /cameraUserTouched\.notes/, 'tulisan user tidak boleh ditimpa');
});

test('keterangan otomatis: Bulk memakai label nota, bukan nama kategori', () => {
  assert.match(appJs, /let splitAiLabel = null/);
  const scan = sliceBetween(appJs, 'const analyzeSplitReceipt = async (file', 'const setSplitMode = (mode)');
  assert.match(scan, /splitAiLabel = label \|\| null/);
  assert.match(appJs, /keterangan: cat === 'Upah Perjalanan Dinas' \? 'UPD' : \(splitAiLabel \|\| cat\)/, 'keterangan baris = label nota');
  assert.match(appJs, /\(splitAiLabel \|\| cat\)\s*\n\s*\}/, 'keterangan tiap baris split = label nota');
  assert.match(appJs, /splitAiLabel = null/, 'label lama harus direset saat kategori diganti manual');
});

test('pembagian total tidak menghilangkan sisa pembulatan', () => {
  const body = sliceBetween(appJs, "const splitAmounts = (() => {", 'const splits = [];');
  assert.match(body, /Math\.floor\(totalAmount \/ count\)/);
  assert.match(body, /base \+ \(idx < rest \? 1 : 0\)/, 'sisa ditaruh di tanggal awal supaya jumlah tetap sama');
});

test('kegagalan AI memberi pesan yang jelas, bukan diam', () => {
  const body = sliceBetween(appJs, 'const analyzeSplitReceipt = async (file', 'const setSplitMode = (mode)');
  assert.match(body, /kurang jelas/);
  assert.match(body, /nominal belum terbaca/);
  assert.match(body, /Koneksi ke layanan pembacaan gagal/);
  assert.match(body, /aiEnabled === false/, 'sesi tanpa AI harus berhenti dengan pesan');
});

test('tidak ada tulisan AI pada teks yang dilihat user', () => {
  const lines = appJs.split('\n').filter((line) => !/astra/i.test(line));
  const offenders = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
    const strings = line.match(/'[^'\n]*'|`[^`\n]*`/g) || [];
    for (const text of strings) {
      if (/(?<![A-Za-z0-9_])AI(?![A-Za-z0-9_])/.test(text)) offenders.push(text);
    }
  }
  assert.deepEqual(offenders, [], 'teks UI tidak boleh memuat kata AI');
  assert.ok(!appJs.includes('🤖'), 'emoji robot tidak dipakai lagi di UI');
});

test('hook tanggal Bulk hanya menerima ISO yang sah', () => {
  const body = sliceBetween(appJs, 'window.__setSplitDates =', 'renderSplitCalendar();\n  renderWoCards();');
  assert.match(body, /\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$/, 'hook harus memvalidasi format tanggal');
  assert.match(body, /selectedIsos\.clear\(\)/);
  assert.match(body, /updateSplitCalc\(\)/, 'ringkasan per hari harus ikut diperbarui');
});
