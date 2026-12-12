import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { detectReceiptOrientation, ensureReceiptUpright, isOrientationOcrAvailable } from '../backend/receipt-orientation.js';

// Nota sintetis: teks mendatar seperti struk, dirender lewat SVG (sharp).
// Dipakai untuk menguji deteksi orientasi tanpa gambar pengguna.
function receiptSvg(width = 1200, height = 900) {
  const lines = [
    'TOKO BANGUN JAYA',
    'Jl. Merdeka No. 12 Palembang',
    'Tanggal 09-12-2026',
    'Pertamax 12 Liter',
    'Harga Satuan 12.500',
    'TOTAL BAYAR 150.000',
    'Terima Kasih',
  ];
  const rows = lines.map((line, i) =>
    `<text x="60" y="${120 + i * 95}" font-family="DejaVu Sans, sans-serif" font-size="46" fill="#111">${line}</text>`).join('');
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
       <rect width="100%" height="100%" fill="#ffffff"/>
       ${rows}
     </svg>`);
}

async function makeReceipt(rotation = 0) {
  const base = await sharp(receiptSvg()).jpeg({ quality: 92 }).toBuffer();
  if (!rotation) return base;
  return sharp(base).rotate(rotation).jpeg({ quality: 92 }).toBuffer();
}

test('deteksi orientasi nota: 0/90/180/270 dikoreksi dengan benar', async (t) => {
  if (!(await isOrientationOcrAvailable())) {
    t.skip('tesseract tidak terpasang di mesin ini');
    return;
  }
  // Berkas yang sudah diputar N derajat searah jarum jam harus dikoreksi
  // dengan putaran (360 - N) derajat.
  const cases = [
    { rotated: 0, expect: 0, axis: 'horizontal' },
    { rotated: 180, expect: 180, axis: 'horizontal' },
    { rotated: 90, expect: 270, axis: 'vertical' },
    { rotated: 270, expect: 90, axis: 'vertical' },
  ];
  for (const item of cases) {
    const buffer = await makeReceipt(item.rotated);
    const result = await detectReceiptOrientation(buffer, { axis: item.axis });
    assert.equal(result.available, true);
    assert.equal(result.rotation, item.expect,
      `foto diputar ${item.rotated}° harus dikoreksi ${item.expect}° (skor: ${JSON.stringify(result.scores)})`);
  }
});

test('deteksi orientasi nota: gambar tanpa teks tidak diputar', async (t) => {
  if (!(await isOrientationOcrAvailable())) {
    t.skip('tesseract tidak terpasang di mesin ini');
    return;
  }
  const blank = await sharp({
    create: { width: 900, height: 700, channels: 3, background: { r: 250, g: 250, b: 250 } }
  }).jpeg().toBuffer();
  const result = await detectReceiptOrientation(blank, { axis: 'horizontal' });
  assert.equal(result.rotation, 0, 'tanpa teks jangan memutar apa pun');
});

test('deteksi orientasi nota: sumbu diabaikan bila tidak ada hasil layak', async (t) => {
  if (!(await isOrientationOcrAvailable())) {
    t.skip('tesseract tidak terpasang di mesin ini');
    return;
  }
  // Sumbu yang salah tidak boleh menghasilkan putaran asal-asalan.
  const buffer = await makeReceipt(0);
  const result = await detectReceiptOrientation(buffer, { axis: 'vertical' });
  assert.equal(result.rotation, 0);
});

test('deteksi orientasi nota: tidak melempar untuk data rusak', async () => {
  const result = await detectReceiptOrientation(Buffer.from('bukan gambar'), { axis: 'horizontal' });
  assert.equal(result.rotation, 0);
});

test('ensureReceiptUpright: memutar berkas di disk sekali saja (idempotent)', async (t) => {
  if (!(await isOrientationOcrAvailable())) {
    t.skip('tesseract tidak terpasang di mesin ini');
    return;
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'st-upright-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'nota-miring.jpg');
  await fs.writeFile(file, await makeReceipt(90));

  const before = await sharp(file).metadata();
  const first = await ensureReceiptUpright(file);
  const after = await sharp(file).metadata();

  assert.equal(first.changed, true, `harus diputar (skor: ${JSON.stringify(first.scores)})`);
  assert.equal(first.rotation, 270);
  // 1200x900 diputar 90° -> 900x1200
  assert.equal(after.width, before.height);
  assert.equal(after.height, before.width);

  // Panggilan kedua tidak boleh memutar lagi (penanda mtime+size).
  const second = await ensureReceiptUpright(file);
  const third = await sharp(file).metadata();
  assert.equal(second.changed, false);
  assert.equal(second.cached, true);
  assert.equal(third.width, after.width, 'dimensi tidak boleh berubah pada panggilan kedua');
});

test('ensureReceiptUpright: EXIF orientation dibakar ke pixel', async (t) => {
  if (!(await isOrientationOcrAvailable())) {
    t.skip('tesseract tidak terpasang di mesin ini');
    return;
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'st-upright-exif-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'nota-exif.jpg');
  // Foto kamera HP yang sebenarnya: pixel tersimpan MIRING (diputar 270°)
  // dengan EXIF 6 yang memberi tahu "putar 90° searah jarum jam saat tampil".
  const base = await makeReceipt(0);
  const withExif = await sharp(base)
    .rotate(270)
    .withMetadata({ orientation: 6 })
    .jpeg({ quality: 92 })
    .toBuffer();
  await fs.writeFile(file, withExif);

  const before = await sharp(file).metadata();
  assert.equal(before.orientation, 6);

  const result = await ensureReceiptUpright(file);
  const after = await sharp(file).metadata();

  assert.equal(result.exifBaked, true);
  assert.equal(result.rotation, 0, 'EXIF sudah benar: tidak perlu putar tambahan');
  assert.ok(!after.orientation || after.orientation === 1, 'EXIF harus hilang setelah dibakar');
  assert.equal(after.width, before.height, 'dimensi ditukar karena rotasi EXIF 90°');
});

test('ensureReceiptUpright: foto tegak & bukan gambar dilewati', async (t) => {
  if (!(await isOrientationOcrAvailable())) {
    t.skip('tesseract tidak terpasang di mesin ini');
    return;
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'st-upright-skip-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const upright = path.join(dir, 'nota-tegak.jpg');
  await fs.writeFile(upright, await makeReceipt(0));
  const result = await ensureReceiptUpright(upright);
  assert.equal(result.changed, false);
  assert.equal(result.rotation, 0);

  const pdf = path.join(dir, 'nota.pdf');
  await fs.writeFile(pdf, 'bukan gambar');
  assert.equal((await ensureReceiptUpright(pdf)).skipped, 'not-image');
  assert.equal((await ensureReceiptUpright(path.join(dir, 'hilang.jpg'))).skipped, 'missing');
});

test('deteksi orientasi nota: mode strict tidak memutar foto nyaris tanpa teks', async (t) => {
  if (!(await isOrientationOcrAvailable())) {
    t.skip('tesseract tidak terpasang di mesin ini');
    return;
  }
  // Kasus nyata dari prod: foto dipstick oli (0:34.9/20 vs 90:46.7/23) dulu
  // dilaporkan "putar 90°" padahal fotonya tegak — tesseract menemukan kata
  // sampah di rotasi lain. Mode strict (dipakai backfill massal) harus menolak.
  const noise = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600">
      <rect width="100%" height="100%" fill="#3a3a3a"/>
      <rect x="120" y="700" width="900" height="70" rx="30" fill="#b9bcc0"/>
      <text x="150" y="750" font-family="DejaVu Sans, sans-serif" font-size="34" fill="#4a4a4a">OPPED</text>
    </svg>`);
  const buffer = await sharp(noise).jpeg({ quality: 90 }).toBuffer();
  const loose = await detectReceiptOrientation(buffer, { axis: 'unknown' });
  const strict = await detectReceiptOrientation(buffer, { axis: 'unknown', strict: true });
  assert.equal(strict.rotation, 0, `strict harus menolak (skor: ${JSON.stringify(strict.scores)})`);
  assert.ok(loose.rotation === 0 || loose.rotation % 90 === 0, 'mode biasa tetap memberi nilai yang sah');
});
