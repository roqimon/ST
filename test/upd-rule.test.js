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

test('aturan UPD: ST ber-WO maksimal 1/hari, ST tanpa WO boleh lebih tanpa blokir', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'st-upd-rule-'));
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
  const json = (res) => res.json();

  // ST ber-WO: 01–05 Des, ST tanpa WO: 08–12 Des
  const woSt = (await json(await realFetch(`${origin}/api/st`, {
    method: 'POST', headers,
    body: JSON.stringify({ st_number: 'BP/HC/PST/12/26/30001', start_date: '2026-12-01', end_date: '2026-12-05' }),
  }))).st_id;
  const noWoSt = (await json(await realFetch(`${origin}/api/st`, {
    method: 'POST', headers,
    body: JSON.stringify({ st_number: 'BP/HC/PST/12/26/30002', start_date: '2026-12-08', end_date: '2026-12-12' }),
  }))).st_id;
  assert.ok(woSt && noWoSt);
  db.prepare('UPDATE surat_tugas SET wo_required = 0 WHERE id = ?').run(noWoSt);
  db.prepare('UPDATE surat_tugas SET wo_required = 1 WHERE id = ?').run(woSt);

  const addExpense = (fields) => realFetch(`${origin}/api/expenses`, {
    method: 'POST', headers,
    body: JSON.stringify(fields),
  });

  const updFields = (date, stId, extra = {}) => ({
    date,
    category: 'Upah Perjalanan Dinas',
    amount: 132500,
    keterangan: 'UPD uji',
    ...(stId ? { st_id: stId } : { is_non_st: '1' }),
    ...extra,
  });

  // 1. ST ber-WO: UPD pertama lolos, UPD kedua ditolak
  const woFirst = await addExpense(updFields('2026-12-02', woSt));
  assert.equal(woFirst.status, 200);
  assert.equal((await json(woFirst)).upd_notice, undefined);

  const woSecond = await addExpense(updFields('2026-12-02', woSt));
  assert.equal(woSecond.status, 400);
  const woSecondBody = await json(woSecond);
  assert.equal(woSecondBody.code, 'UPD_DUPLICATE');
  assert.equal(woSecondBody.wo_required, true);
  assert.match(woSecondBody.error, /maksimal 1 UPD per hari/i);

  // 2. ST tanpa WO: UPD kedua tetap tersimpan + reminder
  const noWoFirst = await addExpense(updFields('2026-12-09', noWoSt));
  assert.equal(noWoFirst.status, 200);
  const noWoSecond = await addExpense(updFields('2026-12-09', noWoSt));
  assert.equal(noWoSecond.status, 200);
  const noWoSecondBody = await json(noWoSecond);
  assert.equal(noWoSecondBody.upd_notice?.reminder, true);
  assert.equal(noWoSecondBody.upd_notice?.existing_count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM expenses WHERE st_id = ? AND date = '2026-12-09'").get(noWoSt).c, 2);

  // 3. Non-ST di tanggal yang dicakup ST ber-WO tetap dibatasi
  const woDay3 = await addExpense(updFields('2026-12-03', woSt));
  assert.equal(woDay3.status, 200);
  const nonStOnWo = await addExpense(updFields('2026-12-03', null));
  assert.equal(nonStOnWo.status, 400);
  assert.equal((await json(nonStOnWo)).code, 'UPD_DUPLICATE');

  // 4. Non-ST di tanggal ST tanpa WO boleh berulang
  const nonStOnNoWo1 = await addExpense(updFields('2026-12-10', null));
  assert.equal(nonStOnNoWo1.status, 200);
  const nonStOnNoWo2 = await addExpense(updFields('2026-12-10', null));
  assert.equal(nonStOnNoWo2.status, 200);

  // 5. Pindah tanggal UPD Non-ST ke hari yang sudah ada UPD (ST ber-WO) ditolak
  const freeUpd = await addExpense(updFields('2026-12-20', null));
  assert.equal(freeUpd.status, 200);
  const freeUpdId = (await json(freeUpd)).id;
  const moved = await realFetch(`${origin}/api/expenses/${freeUpdId}/date`, {
    method: 'PATCH', headers,
    body: JSON.stringify({ date: '2026-12-02' }),
  });
  assert.equal(moved.status, 400);
  assert.equal((await json(moved)).code, 'UPD_DUPLICATE');
  assert.equal(db.prepare('SELECT date FROM expenses WHERE id = ?').get(freeUpdId).date, '2026-12-20');

  // 6. Endpoint status untuk banner
  const statusWo = await json(await realFetch(`${origin}/api/expenses/upd-status?date=2026-12-02`, { headers }));
  assert.equal(statusWo.wo_required, true);
  assert.equal(statusWo.allowed, false);
  assert.equal(statusWo.existing_count, 1);

  const statusNoWo = await json(await realFetch(`${origin}/api/expenses/upd-status?date=2026-12-09`, { headers }));
  assert.equal(statusNoWo.wo_required, false);
  assert.equal(statusNoWo.allowed, true);
  assert.equal(statusNoWo.reminder, true);
  assert.equal(statusNoWo.existing_count, 2);

  const statusFree = await json(await realFetch(`${origin}/api/expenses/upd-status?date=2026-12-20`, { headers }));
  assert.equal(statusFree.wo_required, false);
  assert.equal(statusFree.allowed, true);
});
