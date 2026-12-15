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

test('lembur: klik hint jam mulai paling awal mengisi Jam Mulai', () => {
  const markup = sliceBetween(appJs, 'const earlyMinStart =', 'updateLemburSelectionSummary();\n\n  container.querySelectorAll(\'.lembur-ready-check\')');
  assert.match(markup, /class="lembur-early-min-hint btn-lembur-early-min"/, 'hint berupa tombol');
  assert.match(markup, /data-time="\$\{escapeHtml\(earlyMinStart\)\}"/, 'tombol membawa jam paling awal');

  const handler = sliceBetween(appJs, "container.querySelectorAll('.btn-lembur-early-min')", "container.querySelectorAll('.btn-lembur-quick-wo')");
  assert.match(handler, /row\.start_time = normalizeLemburTime24\(time\);/);
  assert.match(handler, /renderLemburReadyCards\(\);/);
});
