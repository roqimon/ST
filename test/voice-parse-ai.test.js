import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

// Kroscek suara memakai model reasoning (glm-5.3-flash). Dulu body request
// hanya max_tokens 400 tanpa reasoning_effort: seluruh kuota habis di
// reasoning_content, content kosong (finish=length) -> 422, dan klien jatuh ke
// hasil lokal tanpa koreksi. Uji ini menjaga body request tetap benar.
test('voice/parse: reasoning_effort rendah + kuota cukup, JSON model dipakai', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'st-voice-parse-'));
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
  process.env.DEEPSEEK_API_KEY = 'test-key-voice-parse';
  process.env.DEEPSEEK_BASE_URL = 'https://ai.test.invalid';
  process.env.DEEPSEEK_CHAT_MODEL = 'glm-5.3-flash';
  process.env.NODE_ENV = 'test';
  process.env.PORT = '0';
  delete process.env.DEEPSEEK_VISION_FALLBACK_MODEL;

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

  let aiRequestBody = null;
  let reply = { content: JSON.stringify({ category: 'Fuel', amount: 50000, keterangan: 'Ai', wo_number: '', date: '2026-12-19', note: '' }), finish: 'stop' };
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(input);
    if (url.origin === 'https://ai.test.invalid') {
      aiRequestBody = JSON.parse(init.body);
      return new Response(JSON.stringify({
        choices: [{ message: { content: reply.content, reasoning_content: 'x' }, finish_reason: reply.finish }],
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

  const post = (payload) => realFetch(`${origin}/api/voice/parse`, {
    method: 'POST', headers, body: JSON.stringify(payload),
  });

  // 1. Permintaan ke model membawa reasoning_effort rendah + kuota cukup
  const ok = await post({ text: 'ai 50 ribu', alternatives: [], defaultDate: '2026-12-19', consent: true });
  assert.equal(ok.status, 200);
  const okBody = await ok.json();
  assert.equal(okBody.amount, 50000);
  assert.equal(okBody.keterangan, 'Ai', 'kata pendek yang tidak dikenal dipertahankan');
  assert.equal(aiRequestBody.reasoning_effort, 'low');
  assert.ok(aiRequestBody.max_tokens >= 800, 'kuota token harus cukup untuk reasoning + JSON');
  assert.match(aiRequestBody.messages[0].content, /JANGAN ditebak/i, 'prompt melindungi kata pendek ambigu (ai/ei)');
  assert.match(aiRequestBody.messages[0].content, /TANPA nominal/i, 'UPD tanpa nominal memakai tarif harian/menginap');
  assert.match(aiRequestBody.messages[0].content, /Angka 4-7 digit/i, 'angka ribuan tanpa kata ribu tetap nominal');

  // 2. Model yang membalas kosong (finish=length) tetap 422 — klien lalu
  // memakai hasil lokal, bukan menganggap data tersimpan.
  reply = { content: '', finish: 'length' };
  const empty = await post({ text: 'ei 50 ribu', alternatives: [], defaultDate: '2026-12-19', consent: true });
  assert.equal(empty.status, 422);

  // 3. Tanpa consent ditolak
  const noConsent = await post({ text: 'ai 50 ribu' });
  assert.equal(noConsent.status, 400);
});
