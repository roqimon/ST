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

test('extend & revert periode ST: pengeluaran di luar periode dilepas ke Non-ST', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'st-period-revert-'));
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

  // ST resmi 23/11 s/d 04/12
  const stRes = await realFetch(`${origin}/api/st`, {
    method: 'POST', headers,
    body: JSON.stringify({ st_number: 'BP/HC/PST/12/26/20001', start_date: '2026-11-23', end_date: '2026-12-04' }),
  });
  const stId = (await stRes.json()).st_id;
  assert.ok(stId);

  const row = () => db.prepare('SELECT start_date, end_date, official_end_date, extend_end_date FROM surat_tugas WHERE id = ?').get(stId);

  // 1. Extend ke 09/12: tanggal resmi tetap, perpanjangan tercatat terpisah
  const ext = await realFetch(`${origin}/api/st/${stId}/extend`, {
    method: 'POST', headers,
    body: JSON.stringify({ new_end_date: '2026-12-09' }),
  });
  assert.equal(ext.status, 200);
  const extBody = await ext.json();
  assert.equal(extBody.mode, 'extend');
  assert.equal(extBody.st.end_date, '2026-12-09');
  assert.equal(row().official_end_date, '2026-12-04');
  assert.equal(row().extend_end_date, '2026-12-09');

  // Pengeluaran di hari perpanjangan (07/12 & 09/12) menempel ke ST + daily plan
  const planId = (date) => db.prepare('SELECT id FROM daily_plans WHERE st_id = ? AND date = ?').get(stId, date).id;
  const exp7 = Number(db.prepare(
    "INSERT INTO expenses (date, category, amount, keterangan, user_id, st_id, daily_plan_id) VALUES ('2026-12-07','Hotel',350000,'hari perpanjangan',1,?,?)"
  ).run(stId, planId('2026-12-07')).lastInsertRowid);
  const exp9 = Number(db.prepare(
    "INSERT INTO expenses (date, category, amount, keterangan, user_id, st_id, daily_plan_id) VALUES ('2026-12-09','Fuel',150000,'hari perpanjangan',1,?,?)"
  ).run(stId, planId('2026-12-09')).lastInsertRowid);
  // Pengeluaran di hari resmi tidak boleh ikut terlepas
  const insideDate = '2026-12-01';
  const expInside = Number(db.prepare(
    "INSERT INTO expenses (date, category, amount, keterangan, user_id, st_id, daily_plan_id) VALUES ('2026-12-01','Fuel',100000,'hari resmi',1,?,?)"
  ).run(stId, planId(insideDate)).lastInsertRowid);

  // 2. Pratinjau revert ke 06/12: hitung pengeluaran & hari yang dilepas
  const preview = await realFetch(`${origin}/api/st/${stId}/extend/preview`, {
    method: 'POST', headers,
    body: JSON.stringify({ new_end_date: '2026-12-06' }),
  });
  assert.equal(preview.status, 200);
  const pv = await preview.json();
  assert.equal(pv.mode, 'revert');
  assert.equal(pv.expense_count, 2);
  assert.equal(pv.expense_total, 500000);
  assert.equal(pv.removed_plan_days, 3); // 07, 08, 09
  assert.equal(row().end_date, '2026-12-09', 'preview tidak boleh mengubah data');

  // 3. Revert ke 06/12: pengeluaran 07 & 09 jadi Non-ST, hari rencana dipangkas
  const rev = await realFetch(`${origin}/api/st/${stId}/extend`, {
    method: 'POST', headers,
    body: JSON.stringify({ new_end_date: '2026-12-06' }),
  });
  assert.equal(rev.status, 200);
  const revBody = await rev.json();
  assert.equal(revBody.mode, 'revert');
  assert.equal(revBody.moved_to_non_st, 2);
  assert.equal(revBody.moved_total, 500000);
  assert.equal(revBody.st.end_date, '2026-12-06');
  assert.equal(row().official_end_date, '2026-12-04');
  assert.equal(row().extend_end_date, '2026-12-06');

  for (const id of [exp7, exp9]) {
    const e = db.prepare('SELECT st_id, daily_plan_id FROM expenses WHERE id = ?').get(id);
    assert.equal(e.st_id, null, 'pengeluaran di hari yang dilepas harus jadi Non-ST');
    assert.equal(e.daily_plan_id, null);
    assert.ok(db.prepare('SELECT 1 FROM expenses WHERE id = ?').get(id), 'data pengeluaran tidak boleh terhapus');
  }
  const inside = db.prepare('SELECT st_id FROM expenses WHERE id = ?').get(expInside);
  assert.equal(inside.st_id, stId, 'pengeluaran di hari resmi tetap di ST');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM daily_plans WHERE st_id = ? AND date > '2026-12-06'").get(stId).c, 0);

  // 4. Tidak boleh dipangkas di bawah tanggal resmi (04/12)
  const tooEarly = await realFetch(`${origin}/api/st/${stId}/extend`, {
    method: 'POST', headers,
    body: JSON.stringify({ new_end_date: '2026-12-03' }),
  });
  assert.equal(tooEarly.status, 400);
  const tooEarlyBody = await tooEarly.json();
  assert.equal(tooEarlyBody.code, 'BEFORE_OFFICIAL');
  assert.equal(row().end_date, '2026-12-06', 'penolakan tidak boleh mengubah periode');

  // 5. Kembali tepat ke tanggal resmi: extend_end_date dikosongkan
  const back = await realFetch(`${origin}/api/st/${stId}/extend`, {
    method: 'POST', headers,
    body: JSON.stringify({ new_end_date: '2026-12-04' }),
  });
  assert.equal(back.status, 200);
  assert.equal(row().end_date, '2026-12-04');
  assert.equal(row().extend_end_date, null);
  assert.equal(row().official_end_date, '2026-12-04');

  // 6. Revert tanpa pengeluaran tetap boleh (04 -> 06 -> 05)
  const again = await realFetch(`${origin}/api/st/${stId}/extend`, {
    method: 'POST', headers,
    body: JSON.stringify({ new_end_date: '2026-12-06' }),
  });
  assert.equal(again.status, 200);
  const noImpact = await realFetch(`${origin}/api/st/${stId}/extend`, {
    method: 'POST', headers,
    body: JSON.stringify({ new_end_date: '2026-12-05' }),
  });
  assert.equal(noImpact.status, 200);
  assert.equal((await noImpact.json()).moved_to_non_st, 0);
  assert.equal(row().end_date, '2026-12-05');
});
