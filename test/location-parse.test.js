// Regresi parser titik lokasi absen: format tempelan Google Maps, DMS, dan
// desimal ber-koma Indonesia harus terbaca sama di backend maupun di app.js.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { parseLocationInput, coerceCoordinatePair, makeLocationPoint, looksLikePlusCode, extractPlusCode, decodePlusCode } from '../backend/location-parse.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const appSource = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');

function sliceFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start > 0, `fungsi ${name} tidak ditemukan di app.js`);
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

// Fungsi frontend dijalankan apa adanya dari app.js yang dikirim ke browser.
const context = vm.createContext({
  String, Number, Math, RegExp, Array, JSON, Date, decodeURIComponent, console,
});
for (const name of [
  'locationToNumber', 'makeLocationPoint', 'looksLikeMapsLink', 'looksLikePlusCode', 'parseMapsLink',
  'pickLatLonEntries', 'parseDmsPair', 'parseHemisphereDecimals', 'parseDecimalPair',
  'parseLocationInput', 'distanceMetersBetween', 'formatLocationPoint', 'formatLocationDistance',
]) {
  vm.runInContext(sliceFunction(appSource, name), context);
}
const frontendParse = (raw) => vm.runInContext(`parseLocationInput(${JSON.stringify(raw)})`, context);

const SAMPLE = { lat: -2.9410296, lon: 104.7142101 };

const CASES = [
  ['desimal titik', '-2.9410296, 104.7142101'],
  ['desimal koma Indonesia', '-2,9410296, 104,7142101'],
  ['tanpa spasi', '-2.9410296,104.7142101'],
  ['label titik dua', 'Titik: -2,9410296 / 104,7142101'],
  ['label longitude/latitude', 'Latitude: -2.9410296 Longitude: 104.7142101'],
  ['link google maps @', 'https://www.google.com/maps/place/Palembang/@-2.9410296,104.7142101,17z/data=!3m1!4b1'],
  ['link google maps penanda tempat', 'https://www.google.com/maps/place/X/data=!4m5!3m4!1s0x0:0x0!8m2!3d-2.9410296!4d104.7142101'],
  ['link q=', 'https://maps.google.com/?q=-2.9410296,104.7142101'],
  ['link directions', 'https://www.google.com/maps/dir/?api=1&destination=-2.9410296,104.7142101'],
  ['geo uri', 'geo:-2.9410296,104.7142101'],
  ['DMS', `2°56'27.7"S 104°43'01.6"E`],
  ['desimal dengan arah', '2.9410296S 104.7142101E'],
  ['urutan tertukar', '104.7142101, -2.9410296'],
  ['tempelan ter-encode', 'https%3A%2F%2Fwww.google.com%2Fmaps%2F%40-2.9410296%2C104.7142101%2C17z'],
  ['ada tanggal di depan', '13-12-2026 -2.9410296, 104.7142101'],
];

test('backend membaca semua format tempelan titik lokasi', () => {
  for (const [label, input] of CASES) {
    const point = parseLocationInput(input);
    assert.ok(point, `format "${label}" tidak terbaca`);
    // DMS memang dibulatkan dari detik, jadi bandingkan dengan toleransi kecil.
    assert.ok(Math.abs(point.lat - SAMPLE.lat) < 0.001, `${label}: lat ${point.lat}`);
    assert.ok(Math.abs(point.lon - SAMPLE.lon) < 0.01, `${label}: lon ${point.lon}`);
  }
});

test('parseLocationInput memakai titik dari penanda tempat, bukan pusat peta', () => {
  const url = 'https://www.google.com/maps/place/X/@-2.9000000,104.7000000,15z/data=!3d-2.9410296!4d104.7142101';
  assert.deepEqual(parseLocationInput(url), SAMPLE);
});

test('frontend (app.js) memberi hasil identik dengan backend', () => {
  for (const [label, input] of CASES) {
    const backend = parseLocationInput(input);
    const frontend = frontendParse(input);
    assert.ok(frontend, `frontend gagal membaca "${label}"`);
    assert.ok(Math.abs(frontend.lat - backend.lat) < 1e-9, `${label}: lat beda`);
    assert.ok(Math.abs(frontend.lon - backend.lon) < 1e-9, `${label}: lon beda`);
  }
});

test('teks tanpa koordinat tidak menghasilkan titik', () => {
  for (const input of ['', '   ', 'bukan koordinat', 'jalan merdeka no 5']) {
    assert.equal(parseLocationInput(input), null, `"${input}" seharusnya null`);
    assert.equal(frontendParse(input), null, `"${input}" seharusnya null di frontend`);
  }
});

test('tautan pendek Maps tanpa koordinat tidak dibaca sebagai angka acak', () => {
  // Dulu "…/P4xtkK7YvTFeQRPH6" menghasilkan lat 4, lon 7 dari digit di kode tautan.
  for (const url of [
    'https://maps.app.goo.gl/P4xtkK7YvTFeQRPH6',
    'https://maps.app.goo.gl/QutjWFJWXW2Kv2ck6',
  ]) {
    assert.equal(parseLocationInput(url), null, `${url} seharusnya null (perlu dibuka server)`);
    assert.equal(frontendParse(url), null, `${url} seharusnya null di frontend`);
  }
});

test('pasangan mentah dari body request ikut dinormalisasi', () => {
  assert.deepEqual(coerceCoordinatePair('-2,9410296', '104,7142101'), SAMPLE);
  assert.deepEqual(coerceCoordinatePair(-2.9410296, 104.7142101), SAMPLE);
  assert.deepEqual(coerceCoordinatePair('-2.9410296, 104.7142101', ''), SAMPLE);
  assert.equal(coerceCoordinatePair(undefined, undefined), null);
  assert.equal(coerceCoordinatePair('', ''), null);
  assert.equal(coerceCoordinatePair(0, 0)?.lat, 0, 'titik 0,0 tetap dianggap koordinat sah');
});

test('lat/lon di luar rentang bumi ditolak', () => {
  assert.equal(makeLocationPoint(120, 200), null);
  assert.equal(parseLocationInput('95.5, 200.7'), null);
});

test('jarak ke titik kantor dihitung wajar', () => {
  const meters = vm.runInContext('distanceMetersBetween(-2.9341389, 104.7170278, -2.9410296, 104.7142101)', context);
  // Hasil haversine untuk titik contoh: ~828 m dari titik kantor Palembang.
  assert.ok(meters > 800 && meters < 860, `jarak ${meters}`);
  assert.equal(vm.runInContext("formatLocationDistance(828)", context), '828 m');
  assert.equal(vm.runInContext("formatLocationDistance(1530)", context), '1.53 km');
});

test('Plus Code: kode penuh & pendek diurai dengan benar', () => {
  assert.equal(looksLikePlusCode('PVCW+XQM, Watervang, Kec. Lubuk Linggau Tim. I'), true);
  assert.equal(looksLikePlusCode('6P84PVFW+2Q'), true);
  assert.equal(looksLikePlusCode('-2.9410296, 104.7142101'), false);

  const extracted = extractPlusCode('PVCW+XQM, Watervang, Kec. Lubuk Linggau Tim. I, Kota Lubuklinggau');
  assert.equal(extracted.code, 'PVCW+XQM');
  assert.equal(extracted.beforeLength, 4);
  assert.ok(extracted.addressText.startsWith('Watervang'), extracted.addressText);

  // Kode penuh tidak butuh acuan.
  const full = decodePlusCode('6P84PVFW+2Q');
  assert.ok(full && Math.abs(full.lat + 3.2774) < 0.002, JSON.stringify(full));
  assert.ok(Math.abs(full.lon - 102.8969) < 0.002, JSON.stringify(full));

  // Kode pendek dipulihkan memakai acuan terdekat (contoh user: -3.277473, 102.896960).
  const short = decodePlusCode('PVCW+XQM', -3.277473, 102.89696);
  assert.equal(short.recovered, '6P84PVCW+XQM');
  assert.ok(Math.abs(short.lat + 3.2775375) < 1e-6, String(short.lat));
  assert.ok(Math.abs(short.lon - 102.8969219) < 1e-6, String(short.lon));

  // Kesalahan acuan = titik melenceng satu sel: sebab itu alamat dipakai sebagai acuan.
  const farRef = decodePlusCode('PVCW+XQM', -2.9341389, 104.7170278);
  assert.ok(Math.abs(farRef.lon - 104.8969219) < 1e-6, String(farRef.lon));
});

test('Parser teks tidak salah membaca angka di dalam Plus Code', () => {
  // "6P84PVFW+2Q" dulu bisa terbaca lat 6, lon 84 oleh parser desimal.
  assert.equal(parseLocationInput('6P84PVFW+2Q'), null);
  assert.equal(frontendParse('6P84PVFW+2Q'), null);
  // ...dan frontend juga mengenalinya supaya jalur server dipakai.
  assert.equal(vm.runInContext("looksLikePlusCode('PVCW+XQM, Watervang')", context), true);
});

test('Absen hanya berupa modal yang dibuka tekan lama 3 detik, tanpa bar permanen', () => {
  assert.ok(!indexHtml.includes('lembur-clock-bar'), 'bar absen permanen harus dihapus');
  assert.ok(!indexHtml.includes('btn-clock-in'), 'tombol Clock In di bar harus dihapus');
  assert.ok(indexHtml.includes('id="absen-punch-status-line"'), 'baris status di modal tidak ada');
  assert.ok(appSource.includes('const ABSEN_POINT_HOLD_MS = 3000'), 'durasi tekan lama harus 3000 ms');
  assert.ok(appSource.includes('async function openAbsenModal()'), 'pembuka modal absen tidak ada');
  assert.ok(appSource.includes("'.lembur-subtab[data-lembur-tab=\"all\"]'"), 'tekan lama menempel di tab Semua Absen');
  // Tekan lama tidak boleh memunculkan menu copy teks tab.
  assert.ok(appSource.includes("tab.addEventListener('contextmenu'"), 'contextmenu tab belum dicegah');
  assert.ok(appSource.includes("tab.addEventListener('selectstart'"), 'selectstart tab belum dicegah');
  assert.ok(/user-select: none/.test(fs.readFileSync(path.join(root, 'public', 'style.css'), 'utf8')), 'CSS tab belum user-select:none');
});

test('Halaman absen menampilkan hasil 3 detik lalu kembali, dan mengirim POSITION + keterangan', () => {
  const submitStart = appSource.indexOf('async function submitAbsenPunch()');
  const submitBody = appSource.slice(submitStart, submitStart + 3600);
  assert.ok(submitBody.includes('showAbsenResult({'), 'kartu hasil absen tidak ditampilkan setelah sukses');
  assert.ok(appSource.includes('}, 3000);'), 'hasil absen tidak menutup otomatis setelah 3 detik');
  // Halaman absen bukan popup: tanpa backdrop yang bisa menutup tak sengaja.
  assert.ok(indexHtml.includes('class="absen-page"'), 'wadah halaman absen tidak ada');
  assert.ok(!indexHtml.includes('absen-punch-card'), 'kartu popup absen lama masih ada');
  assert.ok(appSource.includes("absenPunchState.mode === 'jobsite' ? 'Out Site' : 'On Site'"), 'POSITION tidak dikirim');
  assert.ok(appSource.includes('payload.report = report'), 'keterangan tidak dikirim sebagai report');
  assert.ok(appSource.includes('const ABSEN_MIN_REPORT = 5'), 'batas minimal keterangan tidak ada');
  assert.ok(appSource.includes("fetch('/api/bp/absen/resolve-location'"), 'resolusi link/plus code tidak terpasang');
  assert.ok(appSource.includes('loadAbsenStatus'), 'status absen tidak dimuat saat modal dibuka');
  // Sama seperti BPEasy: absen outsite yang menunggu approval mengunci tombol jadi "Waiting Approval".
  assert.ok(appSource.includes("submit.textContent = 'Waiting Approval'"), 'label Waiting Approval tidak ada');
  assert.ok(appSource.includes('absenPunchState.waiting = waiting'), 'flag in_progress dari server tidak dipakai UI');
  assert.ok(appSource.includes("data.code === 'OUTSITE_WAITING_APPROVAL'"), 'penolakan waiting approval tidak ditangani UI');
});

test('Status On Site / Outside ditentukan otomatis dari jarak HP ke kantor', () => {
  assert.ok(indexHtml.includes('id="absen-loc-badge"'), 'badge status lokasi tidak ada');
  assert.ok(!indexHtml.includes('id="absen-mode-select"'), 'dropdown mode manual masih ada');
  assert.ok(appSource.includes('navigator.geolocation.getCurrentPosition'), 'lokasi HP tidak dibaca');
  assert.ok(appSource.includes('let absenSiteRadiusM = 100'), 'radius area kantor tidak ada');
  assert.ok(appSource.includes('dist <= absenSiteRadiusM ? \'office\' : \'jobsite\''), 'mode tidak mengikuti jarak');
  assert.ok(appSource.includes('data.site_radius_m'), 'radius dari server tidak dibaca');
  // Titik tetap dikirim saat On Site supaya server bisa memverifikasi jarak sendiri.
  assert.ok(appSource.includes('payload.lat = absenCurrentPoint.lat'), 'titik tidak dikirim pada mode kantor');
  // On Site = area kantor: kolom keterangan disembunyikan dan tombol tidak menunggu keterangan.
  assert.ok(appSource.includes("reportBox.style.display = jobsite ? 'block' : 'none'"), 'kolom keterangan tidak disembunyikan saat On Site');
  assert.ok(appSource.includes("if (absenPunchState.mode !== 'jobsite') { submit.disabled = false; return; }"), 'tombol On Site masih menunggu keterangan');
});
