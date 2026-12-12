import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { detectReceiptOrientation, isOrientationOcrAvailable } from '../backend/receipt-orientation.js';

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
