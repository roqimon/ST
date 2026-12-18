import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');

function sliceBetween(text, start, end) {
  const a = text.indexOf(start);
  assert.ok(a >= 0, `penanda awal tidak ditemukan: ${start}`);
  const b = text.indexOf(end, a + start.length);
  assert.ok(b > a, `penanda akhir tidak ditemukan: ${end}`);
  return text.slice(a, b);
}

// Item baru dari Catat Cepat / Manual / Bulk harus langsung muncul di halaman
// Review tanpa perlu pindah halaman lalu kembali.
test('halaman Review ikut disegarkan setiap loadStDetail selesai', () => {
  const fn = sliceBetween(appJs, 'async function loadStDetail(stId) {', 'async function loadNonStDetail() {');
  assert.match(fn, /await window\.refreshReviewListIfActive\?\.\(\);/, 'loadStDetail memanggil refreshReviewListIfActive');
});

test('halaman Review ikut disegarkan pada tampilan Non-ST', () => {
  const fn = sliceBetween(appJs, 'async function loadNonStDetail() {', 'function populateDateDropdowns() {');
  assert.match(fn, /await window\.refreshReviewListIfActive\?\.\(\);/, 'loadNonStDetail memanggil refreshReviewListIfActive');
});

test('refreshReviewListIfActive hanya merender saat section Review tampil', () => {
  const hook = sliceBetween(appJs, 'window.refreshReviewListIfActive = async () => {', 'if (navReviewBtn) navReviewBtn.onclick');
  assert.match(hook, /review-inline-section/);
  assert.match(hook, /display === 'none'\)\s*return;/);
  assert.match(hook, /await renderReviewModal\(\);/);
});
