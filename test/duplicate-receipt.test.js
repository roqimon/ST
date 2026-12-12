import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

// PNG 1x1 valid (magic bytes lolos validateUploadedFileMagic).
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const RECEIPT_A = Buffer.concat([Buffer.from(PNG_BASE64, 'base64'), Buffer.from('nota-A')]);
const RECEIPT_B = Buffer.concat([Buffer.from(PNG_BASE64, 'base64'), Buffer.from('nota-B')]);

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function portalResponse(url, init) {
  const loginForm = '<form name="form_auth"><input name="USER_LOGIN"><input name="USER_PASSWORD"></form>';
  const cookie = new Headers(init.headers).get('cookie');
  const accountId = cookie?.match(/fixture=(\d+)/)?.[1];
  if (init.method === 'POST' && url.searchParams.get('login') === 'yes') {
    const fields = new URLSearchParams(init.body);
    const user = fields.get('USER_LOGIN');
    if (user === '00301' && fields.get('USER_PASSWORD') === 'synthetic-password') {
      return new Response('', { status: 302, headers: { 'Set-Cookie': 'fixture=444; Path=/' } });
    }
    if (user === '00302' && fields.get('USER_PASSWORD') === 'synthetic-password') {
      return new Response('', { status: 302, headers: { 'Set-Cookie': 'fixture=555; Path=/' } });
    }
    return new Response(loginForm);
  }
  if (!accountId) return new Response(loginForm);
  return new Response(`<div id="user-block" data-user-id="${accountId}"></div>`);
}

function receiptForm(fields, { file = null, fileName = 'nota.png' } = {}) {
  const form = new FormData();
  Object.entries(fields).forEach(([key, value]) => {
    if (value !== undefined && value !== null) form.append(key, String(value));
  });
  if (file) form.append('receipt', new Blob([file], { type: 'image/png' }), fileName);
  return form;
}

test('nota ganda: ditolak 409, konfirmasi allow_duplicate, cakupan lintas akun', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'st-dup-nota-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.cp(path.join(root, 'backend'), path.join(directory, 'backend'), { recursive: true });
  await fs.cp(path.join(root, 'public'), path.join(directory, 'public'), { recursive: true });
  await fs.cp(path.join(root, 'scripts'), path.join(directory, 'scripts'), { recursive: true });
  await fs.symlink(path.join(root, 'node_modules'), path.join(directory, 'node_modules'), 'dir');

  const backend = (name) => pathToFileURL(path.join(directory, 'backend', name)).href;
  const { db, initDatabase } = await import(backend('db.js'));
  initDatabase();
  db.prepare("INSERT INTO users (id, username, fullname, bp_login, bp_cookies, bp_account_id) VALUES (1, '00301', 'Budi Santoso', '00301', 'fixture=444', '444')").run();
  db.prepare("INSERT INTO users (id, username, fullname, bp_login, bp_cookies, bp_account_id) VALUES (2, '00302', 'Siti Aminah', '00302', 'fixture=555', '555')").run();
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
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => portalResponse(new URL(input), init));

  await import(backend('server.js'));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => portalResponse(new URL(input), init));

  const origin = `http://127.0.0.1:${server.address().port}`;
  const login = async (username) => {
    const res = await realFetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: 'synthetic-password' }),
    });
    assert.equal(res.status, 200, `login ${username}`);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const data = await res.json();
    return { Cookie: cookie, 'X-ST-Session': data.session.id };
  };

  const headersA = await login('00301');
  const headersB = await login('00302');

  const upload = async (headers, fields, options = {}) => realFetch(`${origin}/api/expenses`, {
    method: 'POST',
    headers,
    body: receiptForm(fields, options),
  });

  const baseFields = { date: '2026-11-23', category: 'Ticket', amount: 1053420, is_non_st: '1' };

  // 1. Nota pertama tersimpan beserta sidik jarinya
  const first = await upload(headersA, baseFields, { file: RECEIPT_A });
  assert.equal(first.status, 200);
  const firstId = (await first.json()).id;
  const storedFirst = db.prepare('SELECT receipt_hash, duplicate_of_id FROM expenses WHERE id = ?').get(firstId);
  assert.equal(storedFirst.receipt_hash, sha256(RECEIPT_A));
  assert.equal(storedFirst.duplicate_of_id, null);

  // 2. File yang sama diunggah lagi -> 409, tidak ada baris baru, file tidak menumpuk
  const uploadsBefore = (await fs.readdir(path.join(directory, 'uploads'))).length;
  const second = await upload(headersA, baseFields, { file: RECEIPT_A });
  assert.equal(second.status, 409);
  const secondBody = await second.json();
  assert.equal(secondBody.code, 'DUPLICATE_RECEIPT');
  assert.equal(secondBody.detail.match_type, 'file');
  assert.equal(secondBody.detail.is_own, true);
  assert.equal(secondBody.detail.expense_id, firstId);
  assert.equal(secondBody.detail.amount, 1053420);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM expenses').get().c, 1);
  assert.equal((await fs.readdir(path.join(directory, 'uploads'))).length, uploadsBefore);

  // 3. Setelah mengetik "lanjut" (allow_duplicate=1) tersimpan + tertaut ke nota asli
  const acked = await upload(headersA, { ...baseFields, allow_duplicate: '1' }, { file: RECEIPT_A });
  assert.equal(acked.status, 200);
  const ackedId = (await acked.json()).id;
  assert.equal(db.prepare('SELECT duplicate_of_id FROM expenses WHERE id = ?').get(ackedId).duplicate_of_id, firstId);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM expenses').get().c, 2);

  // 4. Nota difoto ulang (byte beda, data sama) -> peringatan "mirip"
  const similar = await upload(headersA, baseFields, { file: RECEIPT_B });
  assert.equal(similar.status, 409);
  assert.equal((await similar.json()).detail.match_type, 'similar');

  // 5. Akun lain mengunggah nota yang sama -> terdeteksi, bukan miliknya
  const crossUser = await upload(headersB, baseFields, { file: RECEIPT_A });
  assert.equal(crossUser.status, 409);
  const crossBody = await crossUser.json();
  assert.equal(crossBody.detail.match_type, 'file');
  assert.equal(crossBody.detail.is_own, false);
  assert.equal(crossBody.detail.owner_name, 'Budi Santoso');

  // 6. Pre-check memberi tahu lebih awal tanpa menyimpan
  const check = await realFetch(`${origin}/api/expenses/receipt-check`, {
    method: 'POST',
    headers: { ...headersA, 'Content-Type': 'application/json' },
    body: JSON.stringify({ hash: sha256(RECEIPT_A), date: '2026-11-23', category: 'Ticket', amount: 1053420 }),
  });
  assert.equal(check.status, 200);
  const checkBody = await check.json();
  assert.equal(checkBody.duplicate, true);
  assert.equal(checkBody.detail.match_type, 'file');

  const cleanCheck = await realFetch(`${origin}/api/expenses/receipt-check`, {
    method: 'POST',
    headers: { ...headersA, 'Content-Type': 'application/json' },
    body: JSON.stringify({ hash: 'a'.repeat(64) }),
  });
  assert.equal((await cleanCheck.json()).duplicate, false);

  // 7. Input manual tanpa file dengan data sama TIDAK diblokir (dua nota sah bisa mirip)
  const manual = await realFetch(`${origin}/api/expenses`, {
    method: 'POST',
    headers: { ...headersA, 'Content-Type': 'application/json' },
    body: JSON.stringify(baseFields),
  });
  assert.equal(manual.status, 200);

  // 8. Split dengan nota yang sama juga ditolak, lalu lolos setelah konfirmasi
  const splitBody = {
    category: 'Ticket',
    splits_json: JSON.stringify([{ date: '2026-11-23', amount: 500000, is_non_st: true }, { date: '2026-11-24', amount: 553420, is_non_st: true }]),
  };
  const splitBlocked = await realFetch(`${origin}/api/expenses/split`, {
    method: 'POST',
    headers: headersA,
    body: receiptForm(splitBody, { file: RECEIPT_A }),
  });
  assert.equal(splitBlocked.status, 409);
  assert.equal((await splitBlocked.json()).code, 'DUPLICATE_RECEIPT');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM expenses').get().c, 3);

  const splitOk = await realFetch(`${origin}/api/expenses/split`, {
    method: 'POST',
    headers: headersA,
    body: receiptForm({ ...splitBody, allow_duplicate: '1' }, { file: RECEIPT_A }),
  });
  assert.equal(splitOk.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM expenses').get().c, 5);
  const splitRows = db.prepare('SELECT duplicate_of_id FROM expenses ORDER BY id DESC LIMIT 2').all();
  assert.ok(splitRows.every((row) => row.duplicate_of_id === firstId));

  // 9. Ganti nota pada pengeluaran lain dengan file yang sudah dipakai -> 409
  const replaceBlocked = await realFetch(`${origin}/api/expenses/${ackedId}`, {
    method: 'PUT',
    headers: headersA,
    body: receiptForm({ category: 'Ticket', amount: 1053420 }, { file: RECEIPT_A }),
  });
  // Baris `ackedId` sendiri sudah memakai RECEIPT_A, jadi pengecualian diri sendiri berlaku.
  assert.equal(replaceBlocked.status, 200);

  const manualId = db.prepare("SELECT id FROM expenses WHERE receipt_hash IS NULL OR receipt_hash = '' ORDER BY id DESC LIMIT 1").get().id;
  const replaceConflict = await realFetch(`${origin}/api/expenses/${manualId}`, {
    method: 'PUT',
    headers: headersA,
    body: receiptForm({ category: 'Ticket', amount: 1053420 }, { file: RECEIPT_A }),
  });
  assert.equal(replaceConflict.status, 409);
  assert.equal((await replaceConflict.json()).detail.expense_id, firstId);
});
