import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Nota BBM: keterangan harus cukup "BBM" (tanpa Pertalite/Pertamax/Dexlite/Solar).
// File terpisah supaya limiter /api/receipts/scan (30/15 menit per user) tidak
// bertabrakan dengan test/receipt-scan.test.js yang sudah memakai banyak request.

const root = fileURLToPath(new URL('..', import.meta.url));

function portalResponse(url, init) {
  const loginForm = '<form name="form_auth"><input name="USER_LOGIN"><input name="USER_PASSWORD"></form>';
  const cookie = new Headers(init.headers).get('cookie');
  const accountId = cookie?.match(/fixture=(\d+)/)?.[1];
  if (init.method === 'POST' && url.searchParams.get('login') === 'yes') {
    const fields = new URLSearchParams(init.body);
    if (fields.get('USER_LOGIN') === '00301' && fields.get('USER_PASSWORD') === 'synthetic-password') {
      return new Response('', { status: 302, headers: { 'Set-Cookie': 'fixture=444; Path=/' } });
    }
    return new Response(loginForm);
  }
  if (!accountId) return new Response(loginForm);
  return new Response(`<div id="user-block" data-user-id="${accountId}"></div>`);
}

const AI_REPLY = {
  total: '293.200',
  category: 'Fuel',
  merchant: 'SPBU 24.334',
  label: 'BBM Pertalite',
  receiptDate: '22-11-2026',
};

test('scan nota BBM: keterangan cukup "BBM" untuk semua jenis bahan bakar', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'st-fuel-label-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.cp(path.join(root, 'backend'), path.join(directory, 'backend'), { recursive: true });
  await fs.cp(path.join(root, 'public'), path.join(directory, 'public'), { recursive: true });
  await fs.cp(path.join(root, 'scripts'), path.join(directory, 'scripts'), { recursive: true });
  await fs.symlink(path.join(root, 'node_modules'), path.join(directory, 'node_modules'), 'dir');

  const backend = (name) => pathToFileURL(path.join(directory, 'backend', name)).href;
  const { db, initDatabase } = await import(backend('db.js'));
  initDatabase();
  db.prepare("INSERT INTO users (id, username, fullname, bp_login, bp_cookies, bp_account_id) VALUES (1, '00301', 'Akun Uji', '00301', 'fixture=444', '444')").run();
  t.after(() => db.close());

  process.env.APP_SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
  process.env.DISABLE_SCHEDULERS = '1';
  process.env.ALLOW_EXTERNAL_AI = '1';
  process.env.DEEPSEEK_API_KEY = 'test-key-fuel-label';
  process.env.DEEPSEEK_BASE_URL = 'https://ai.test.invalid';
  process.env.NODE_ENV = 'test';
  process.env.PORT = '0';

  const realFetch = globalThis.fetch;
  const originalListen = net.Server.prototype.listen;
  let server;
  t.mock.method(net.Server.prototype, 'listen', function (_port, _address, callback) {
    server = this;
    return originalListen.call(this, 0, '127.0.0.1', callback);
  });
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://apps.binapertiwi.co.id');
    return portalResponse(url, init);
  });

  await import(backend('server.js'));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  t.mock.restoreAll();

  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(input);
    if (url.origin === 'https://ai.test.invalid') {
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(AI_REPLY) }, finish_reason: 'stop' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    assert.equal(url.origin, 'https://apps.binapertiwi.co.id');
    return portalResponse(url, init);
  });

  const origin = `http://127.0.0.1:${server.address().port}`;
  const loginRes = await realFetch(`${origin}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: '00301', password: 'synthetic-password' }),
  });
  assert.equal(loginRes.status, 200);
  const cookieHeader = loginRes.headers.get('set-cookie').split(';')[0];
  const loginData = await loginRes.json();
  const headers = { Cookie: cookieHeader, 'X-ST-Session': loginData.session.id, 'Content-Type': 'application/json' };
  const tinyJpeg = Buffer.from('fake-jpeg-page').toString('base64');

  const scanWith = async (overrides = {}) => {
    Object.assign(AI_REPLY, overrides);
    const r = await realFetch(`${origin}/api/receipts/scan`, {
      method: 'POST', headers,
      body: JSON.stringify({ imageBase64: tinyJpeg, mimeType: 'image/jpeg', consent: true }),
    });
    assert.equal(r.status, 200, `scan harus 200 (${r.status})`);
    return r.json();
  };

  // Semua jenis bahan bakar diringkas menjadi "BBM" pada kategori Fuel.
  for (const raw of ['BBM Pertalite', 'BBM Solar', 'BBM Pertamax', 'BBM Dexlite', 'Dexlite', 'solar', 'Biosolar', 'BBM']) {
    const body = await scanWith({ category: 'Fuel', label: raw });
    assert.equal(body.category, 'Fuel', `${raw}: kategori harus tetap Fuel`);
    assert.equal(body.total, 293200, `${raw}: nominal tidak boleh berubah`);
    assert.equal(body.label, 'BBM', `${raw} harus jadi BBM`);
  }

  // Nama SPBU tanpa kata bahan bakar tetap dipertahankan.
  const spbu = await scanWith({ category: 'Fuel', label: 'SPBU 24.334' });
  assert.equal(spbu.label, 'SPBU 24.334');

  // Kategori lain tidak ikut tersentuh aturan ini.
  const taxi = await scanWith({ category: 'Taxi', label: 'Solar Panel Parkir' });
  assert.equal(taxi.label, 'Solar Panel Parkir');
});
