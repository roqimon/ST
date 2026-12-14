// Regresi hardening hasil audit keamanan (Paket A).
// Static assertions + unit test penjaga SSRF. Tidak memanggil jaringan/BP.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { isBlockedHost } from '../backend/net-guard.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverSource = fs.readFileSync(path.join(root, 'backend', 'server.js'), 'utf8');
const appSource = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');

test('penjaga SSRF menolak host privat/loopback/link-local', () => {
  for (const host of [
    'localhost', 'LOCALHOST.', 'app.localhost', 'server.local', 'printer.internal',
    '127.0.0.1', '127.1.2.3', '10.0.0.5', '172.16.0.1', '172.31.255.254',
    '192.168.1.10', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1',
    '::1', '::', 'fe80::1', 'fd00::1', 'fc00::abcd', '::ffff:127.0.0.1',
    'metadata.google.internal', '',
  ]) {
    assert.equal(isBlockedHost(host), true, `harus diblokir: ${host}`);
  }
});

test('penjaga SSRF membiarkan host publik normal', () => {
  for (const host of [
    'maps.app.goo.gl', 'www.google.com', 'maps.google.com', 'g.co',
    'google.co.id', 'consent.google.com', '8.8.8.8', '2001:4860:4860::8888',
  ]) {
    assert.equal(isBlockedHost(host), false, `harus lolos: ${host}`);
  }
});

test('server hanya listen di loopback dan bisa dioverride lewat HOST', () => {
  assert.ok(serverSource.includes("const LISTEN_HOST = process.env.HOST || '127.0.0.1'"), 'bind host tidak aman');
  assert.ok(serverSource.includes('app.listen(PORT, LISTEN_HOST'), 'listen tidak memakai LISTEN_HOST');
  assert.ok(!serverSource.includes("app.listen(PORT, '0.0.0.0'"), 'masih listen 0.0.0.0');
});

test('fetch link Maps memvalidasi setiap hop redirect (anti-SSRF)', () => {
  assert.ok(serverSource.includes('redirect: \'manual\''), 'redirect masih follow otomatis');
  assert.ok(serverSource.includes('function fetchMapsPage'), 'fetchMapsPage tidak ada');
  assert.ok(serverSource.includes('!isBlockedHost(url.hostname)'), 'host privat tidak dicek');
  assert.ok(serverSource.includes('MAPS_FETCH_MAX_BYTES'), 'isi halaman tidak dibatasi');
  assert.ok(!/redirect: 'follow'/.test(serverSource), 'masih ada fetch dengan redirect follow');
});

test('endpoint mahal dibatasi per user', () => {
  assert.ok(serverSource.includes('createHeavyActionLimiter'), 'limiter endpoint mahal tidak ada');
  for (const route of ["'/api/sync'", "'/api/wo/sync'", "'/api/bp/lembur-form'", "'/api/bp/absen/sync'"]) {
    assert.ok(serverSource.includes(route), `route ${route} tidak terdaftar di limiter`);
  }
});

test('logout menghapus cookie sesi', () => {
  assert.ok(serverSource.includes("res.clearCookie('st_session'"), 'cookie sesi tidak dibersihkan saat logout');
});

test('legacy-outbox-key memakai userId dari sesi, bukan body', () => {
  const start = serverSource.indexOf("app.post('/api/auth/legacy-outbox-key'");
  const body = serverSource.slice(start, start + 500);
  assert.ok(body.includes('const userId = req.authUserId'), 'userId masih dari body (IDOR)');
  assert.ok(!/const \{[^}]*userId[^}]*\} = req\.body/.test(body), 'userId masih diambil dari body');
});

test('/api/health tidak membocorkan pesan error internal', () => {
  const start = serverSource.indexOf("app.get('/api/health'");
  const body = serverSource.slice(start, start + 400);
  assert.ok(!body.includes('error: err.message'), 'health masih mengirim err.message');
});

test('dua sink XSS tersimpan sudah di-escape', () => {
  assert.ok(appSource.includes('${escapeHtml(item.wo || \'-\')}'), 'rekap WO belum di-escape');
  assert.ok(appSource.includes('${escapeHtml(defaultWo)}'), 'label WO split belum di-escape');
  assert.ok(appSource.includes('value="${escapeHtml(defaultWo || \'\')}"'), 'input hidden WO split belum di-escape');
});

test('unduh CSV memakai fetch + header sesi, bukan <a href> langsung', () => {
  assert.ok(appSource.includes('period-audit?format=csv`'), 'URL CSV tidak ada');
  assert.ok(appSource.includes("headers: session?.id ? { 'X-ST-Session': session.id } : {}"), 'header sesi tidak dikirim');
  assert.ok(appSource.includes('URL.createObjectURL(blob)'), 'CSV tidak diunduh lewat blob');
  assert.ok(!appSource.includes('csvLink.href = `/api/st/'), 'masih memakai href langsung');
});
