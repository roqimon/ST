// Regresi format WIB: tanggal DD-MM-YYYY, jam 24 jam, tidak terpengaruh zona HP.
// Fungsi diambil langsung dari public/app.js supaya tes mengikuti kode yang dikirim.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const source = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');

function sliceFunction(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start > 0, `fungsi ${name} tidak ditemukan di app.js`);
  // Lewati daftar parameter dulu (bisa memuat default object seperti `{ withZone = true }`).
  let parenDepth = 0;
  let i = source.indexOf('(', start);
  for (; i < source.length; i++) {
    if (source[i] === '(') parenDepth++;
    else if (source[i] === ')') {
      parenDepth--;
      if (parenDepth === 0) break;
    }
  }
  const braceStart = source.indexOf('{', i);
  let depth = 0;
  for (let j = braceStart; j < source.length; j++) {
    if (source[j] === '{') depth++;
    else if (source[j] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, j + 1);
    }
  }
  throw new Error(`fungsi ${name} tidak lengkap`);
}

// Eksekusi helper tanggal dengan TZ perangkat yang sengaja bukan WIB.
const context = vm.createContext({ Intl, Date, String, Number, RegExp, Array, Math, console });
context.dayNames = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
context.dayNamesShort = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
context.monthNames = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
context.monthNamesShort = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
context.WIB_TZ = 'Asia/Jakarta';

for (const name of [
  'parseLocalIsoDate', 'getWibParts', 'getWibNow', 'getWibTodayIso',
  'formatDmy', 'formatWibTimestamp', 'formatFullDate', 'formatShortDate', 'getTodayDateStr',
]) {
  vm.runInContext(sliceFunction(name), context);
}

const run = (expr) => vm.runInContext(expr, context);

test('tanggal tampil DD-MM-YYYY, bukan ISO', () => {
  assert.equal(run("formatDmy('2026-11-23')"), '23-11-2026');
  assert.equal(run("formatDmy('2026-01-05')"), '05-01-2026');
  assert.equal(run("formatDmy('Tanpa Tanggal')"), 'Tanpa Tanggal');
  assert.equal(run("formatShortDate('2026-12-04')"), '04-12-2026');
  assert.equal(run("formatFullDate('2026-11-23')"), 'Senin, 23-11-2026');
});

test('timestamp UTC dari DB dikonversi ke WIB (jam 24, +7)', () => {
  // 13:19:40 UTC = 20:19:40 WIB
  assert.equal(run("formatWibTimestamp('2026-12-12 13:19:40')"), '12-12-2026 20:19 WIB');
  assert.equal(run("formatWibTimestamp('2026-12-12T13:19:40Z')"), '12-12-2026 20:19 WIB');
  // lewat tengah malam UTC -> tanggal ikut bergeser ke hari berikutnya di WIB
  assert.equal(run("formatWibTimestamp('2026-12-12 17:30:00')"), '13-12-2026 00:30 WIB');
  // tengah malam WIB tetap jam 00, bukan 24
  assert.equal(run("formatWibTimestamp('2026-12-11 17:00:00')"), '12-12-2026 00:00 WIB');
  // nilai kosong / bukan timestamp
  assert.equal(run("formatWibTimestamp('')"), '-');
  assert.equal(run("formatWibTimestamp('2026-12-12')"), '12-12-2026');
});

test('tanggal "hari ini" memakai WIB, bukan zona perangkat', () => {
  // 2026-12-12 17:30 UTC = 2026-12-13 00:30 WIB
  const today = run("getWibTodayIso()");
  const expected = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
  assert.equal(today, expected);
  assert.match(today, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(run('getTodayDateStr()'), today);
  // getWibNow: field tanggalnya sama dengan tanggal WIB
  const wibNow = run('getWibNow()');
  const pad = (n) => String(n).padStart(2, '0');
  assert.equal(`${wibNow.getFullYear()}-${pad(wibNow.getMonth() + 1)}-${pad(wibNow.getDate())}`, today);
});
