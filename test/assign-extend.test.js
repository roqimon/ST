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

test('assign-to-st: extend periode atomik & blokir tabrakan ST', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'st-extend-link-'));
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
  process.env.ALLOW_EXTERNAL_AI = '0';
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

  // ST 23/11 - 04/12 + pengeluaran Non-ST tanggal 09/12
  const stRes = await realFetch(`${origin}/api/st`, {
    method: 'POST', headers,
    body: JSON.stringify({ st_number: 'BP/HC/PST/12/26/10076', start_date: '2026-11-23', end_date: '2026-12-04' }),
  });
  const stId = (await stRes.json()).st_id;
  assert.ok(stId);

  const inPeriod = Number(db.prepare("INSERT INTO expenses (date, category, amount, keterangan, user_id, is_manual_non_st) VALUES ('2026-12-01','Fuel',100000,'dalam',1,1)").run().lastInsertRowid);
  const outPeriod = Number(db.prepare("INSERT INTO expenses (date, category, amount, keterangan, user_id, is_manual_non_st) VALUES ('2026-12-09','Hotel',350000,'luar',1,1)").run().lastInsertRowid);

  // 1. Tanpa extend: ditolak terstruktur, tidak ada perubahan
  const blocked = await realFetch(`${origin}/api/expenses/assign-to-st`, {
    method: 'POST', headers,
    body: JSON.stringify({ st_id: stId, expense_ids: [outPeriod] }),
  });
  assert.equal(blocked.status, 409);
  const blockedBody = await blocked.json();
  assert.equal(blockedBody.code, 'OUT_OF_PERIOD');
  assert.equal(blockedBody.max_out_date, '2026-12-09');
  assert.equal(db.prepare('SELECT st_id FROM expenses WHERE id = ?').get(outPeriod).st_id, null);

  // 2. Extend + tautkan atomik
  const linked = await realFetch(`${origin}/api/expenses/assign-to-st`, {
    method: 'POST', headers,
    body: JSON.stringify({ st_id: stId, expense_ids: [outPeriod], extend_to: '2026-12-09' }),
  });
  assert.equal(linked.status, 200);
  const linkedBody = await linked.json();
  assert.equal(linkedBody.success, true);
  assert.equal(linkedBody.extended_to, '2026-12-09');
  assert.equal(db.prepare('SELECT end_date FROM surat_tugas WHERE id = ?').get(stId).end_date, '2026-12-09');
  const linkedExp = db.prepare('SELECT st_id, daily_plan_id FROM expenses WHERE id = ?').get(outPeriod);
  assert.equal(linkedExp.st_id, stId);
  assert.ok(linkedExp.daily_plan_id);
  assert.ok(db.prepare("SELECT 1 FROM daily_plans WHERE st_id = ? AND date = '2026-12-09'").get(stId));

  // 3. Nota dalam periode tetap bisa ditautkan tanpa extend
  const inPeriodRes = await realFetch(`${origin}/api/expenses/assign-to-st`, {
    method: 'POST', headers,
    body: JSON.stringify({ st_id: stId, expense_ids: [inPeriod] }),
  });
  assert.equal(inPeriodRes.status, 200);

  // 4. Extend yang bertabrakan dengan ST lain harus ditolak tanpa perubahan
  await realFetch(`${origin}/api/st`, {
    method: 'POST', headers,
    body: JSON.stringify({ st_number: 'ST-UJI-2', start_date: '2026-12-10', end_date: '2026-12-12' }),
  });
  const far = Number(db.prepare("INSERT INTO expenses (date, category, amount, keterangan, user_id, is_manual_non_st) VALUES ('2026-12-15','Fuel',132500,'jauh',1,1)").run().lastInsertRowid);
  const overlap = await realFetch(`${origin}/api/expenses/assign-to-st`, {
    method: 'POST', headers,
    body: JSON.stringify({ st_id: stId, expense_ids: [far], extend_to: '2026-12-15' }),
  });
  assert.equal(overlap.status, 409);
  assert.equal((await overlap.json()).code, 'EXTEND_OVERLAP');
  assert.equal(db.prepare('SELECT end_date FROM surat_tugas WHERE id = ?').get(stId).end_date, '2026-12-09');
  assert.equal(db.prepare('SELECT st_id FROM expenses WHERE id = ?').get(far).st_id, null);

  // 5. Perbaiki tanggal nota Non-ST tanpa form penuh
  const wrongDate = Number(db.prepare("INSERT INTO expenses (date, category, amount, keterangan, user_id, is_manual_non_st) VALUES ('2024-11-27','Taxi',50000,'salah tahun',1,1)").run().lastInsertRowid);
  const badDate = await realFetch(`${origin}/api/expenses/${wrongDate}/date`, {
    method: 'PATCH', headers,
    body: JSON.stringify({ date: '27/11/2026' }),
  });
  assert.equal(badDate.status, 400);

  const fixedDate = await realFetch(`${origin}/api/expenses/${wrongDate}/date`, {
    method: 'PATCH', headers,
    body: JSON.stringify({ date: '2026-11-27' }),
  });
  assert.equal(fixedDate.status, 200);
  assert.equal((await fixedDate.json()).success, true);
  assert.equal(db.prepare('SELECT date FROM expenses WHERE id = ?').get(wrongDate).date, '2026-11-27');

  const linkedDate = await realFetch(`${origin}/api/expenses/${inPeriod}/date`, {
    method: 'PATCH', headers,
    body: JSON.stringify({ date: '2026-11-24' }),
  });
  assert.equal(linkedDate.status, 400);
  assert.equal((await linkedDate.json()).code, 'LINKED');
});
