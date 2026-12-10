import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixtureUsers = new Map([['00100', ['111', 'Akun A']], ['00200', ['222', 'Akun B']]]);
const testDate = '2026-12-15';

function portalResponse(url, init) {
  const loginForm = '<form name="form_auth"><input name="USER_LOGIN"><input name="USER_PASSWORD"></form>';
  const cookie = new Headers(init.headers).get('cookie');
  const accountId = cookie?.match(/fixture=(\d+)/)?.[1];
  if (init.method === 'POST' && url.searchParams.get('login') === 'yes') {
    const fields = new URLSearchParams(init.body);
    const user = fixtureUsers.get(fields.get('USER_LOGIN'));
    if (user && fields.get('USER_PASSWORD') === 'synthetic-password') {
      return new Response('', { status: 302, headers: { 'Set-Cookie': `fixture=${user[0]}; Path=/` } });
    }
    return new Response(loginForm);
  }
  if (!accountId) return new Response(loginForm);

  const header = `<div id="user-block" data-user-id="${accountId}"></div>`;
  const users = [...fixtureUsers].reverse();
  const list = (columns, rows) => {
    const cells = (values, tag) => values.map(value => `<${tag}>${value}</${tag}>`).join('');
    return `<table><tr>${cells(columns, 'th')}</tr>${rows.map(row => `<tr>${cells(row, 'td')}</tr>`).join('')}</table>`;
  };
  if (url.pathname.includes('list_deklarasidinas')) {
    const rows = users.map(([nrp, [id, name]]) => [
      `<a href="/ess/form_deklarasidinas.php?id=${id}">BP/HC/PST/${id}</a>`,
      '-', name, nrp, 'Operasional', '20/12/2026', '20/12/2026', 'Kunjungan', 'Pelanggan', 'Lokasi', 'Aktif',
    ]);
    return new Response(header + list(['No. ST', 'No. Registrasi Deklarasi', 'Pemohon', 'NRP', 'Departemen',
      'Tanggal Mulai', 'Tanggal Selesai', 'Keperluan', 'Customer', 'Lokasi', 'Status'], rows));
  }
  if (url.pathname.includes('list_pengajuandinas')) {
    const rows = users.map(([nrp, [id, name]]) => [
      '-', `<a href="/ess/form_pengajuandinas.php?id=${id}">BP/HC/PST/P${id}</a>`,
      name, nrp, 'Operasional', '21/12/2026', '21/12/2026', 'Kunjungan', 'Pelanggan', 'Lokasi', 'Aktif',
    ]);
    return new Response(header + list(['-', 'No. Registrasi', 'Pemohon', 'NRP', 'Departemen',
      'Tanggal Mulai', 'Tanggal Selesai', 'Keperluan', 'Customer', 'Lokasi', 'Status'], rows));
  }
  return new Response(header);
}

function seedLegacyDatabase(directory) {
  const db = new DatabaseSync(path.join(directory, 'data.sqlite'));
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT UNIQUE, fullname TEXT, bp_login TEXT, bp_password TEXT);
    INSERT INTO users VALUES (1, '00100', 'Akun A', '00100', NULL), (2, '00200', 'Akun B', '00200', NULL);
    CREATE TABLE work_orders (
      id INTEGER PRIMARY KEY, wo_number TEXT UNIQUE, customer TEXT, unit_model TEXT, job_description TEXT,
      status TEXT, created_at TEXT
    );
    INSERT INTO work_orders (id, wo_number) VALUES (41, 'WO-LAMA');
    CREATE TABLE expenses (
      id INTEGER PRIMARY KEY, st_id INTEGER, daily_plan_id INTEGER, date DATE, category TEXT, amount INTEGER,
      keterangan TEXT, wo_number TEXT, receipt_path TEXT, is_shared_split INTEGER, created_at DATETIME
    );
    INSERT INTO expenses (id, date, category, amount) VALUES (42, '2026-11-03', 'Taxi', 15000);
  `);
  db.close();
}

test('startup rejects an invalid application secret', () => {
  const result = spawnSync(process.execPath, ['backend/crypto-utils.js'], {
    cwd: root,
    env: { ...process.env, APP_SECRET: 'fixture-invalid' },
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /APP_SECRET.*32 byte/);
});

test('session, legacy data and portal ownership stay scoped to two accounts', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'st-account-tests-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.cp(path.join(root, 'backend'), path.join(directory, 'backend'), { recursive: true });
  await fs.cp(path.join(root, 'public'), path.join(directory, 'public'), { recursive: true });
  await fs.symlink(path.join(root, 'node_modules'), path.join(directory, 'node_modules'), 'dir');
  seedLegacyDatabase(directory);
  const realFetch = globalThis.fetch;
  const originalListen = net.Server.prototype.listen;
  let server;
  t.mock.method(net.Server.prototype, 'listen', function (_port, _address, callback) {
    server = this;
    return originalListen.call(this, 0, '127.0.0.1', callback);
  });
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://apps.binapertiwi.co.id', 'Only the portal fixture is available to the server');
    return portalResponse(url, init);
  });
  process.env.APP_SECRET = crypto.randomBytes(32).toString('hex');
  process.env.DISABLE_SCHEDULERS = '1';
  process.env.ALLOW_EXTERNAL_AI = '0';
  process.env.NODE_ENV = 'test';
  process.env.PORT = '0';
  const backend = name => pathToFileURL(path.join(directory, 'backend', name)).href;
  await import(backend('server.js'));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://apps.binapertiwi.co.id');
    return portalResponse(url, init);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const { db } = await import(backend('db.js'));
  t.after(() => db.close());

  async function request(route, session, { method = 'GET', body } = {}) {
    const headers = new Headers();
    if (session?.cookie) headers.set('Cookie', session.cookie);
    if (session?.marker) headers.set('X-ST-Session', session.marker);
    if (body && !(body instanceof FormData)) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(body);
    }
    return realFetch(origin + route, { method, headers, body });
  }

  async function login(username) {
    const res = await request('/api/auth/login', null, { method: 'POST', body: { username, password: 'synthetic-password' } });
    assert.equal(res.status, 200);
    const cookie = res.headers.get('Set-Cookie');
    assert.match(cookie, /HttpOnly; SameSite=Strict/);
    const data = await res.json();
    assert.equal(data.token, undefined);
    return { cookie: cookie.split(';')[0], marker: data.session.id, user: data.user };
  }

  async function json(route, session, options, status = 200) {
    const res = await request(route, session, options);
    assert.equal(res.status, status, route);
    return res.json();
  }

  const a = await login('00100');
  const b = await login('00200');
  await json('/api/st', { ...b, marker: a.marker }, undefined, 401);
  assert.equal(db.prepare('SELECT user_id FROM work_orders WHERE id = 41').get().user_id, null);
  assert.equal(db.prepare('SELECT user_id FROM expenses WHERE id = 42').get().user_id, null);
  for (const user of [a, b]) {
    await json('/api/st', user, { method: 'POST', body: { st_number: 'ST-UJI', start_date: testDate, end_date: testDate } });
    await json('/api/wo', user, { method: 'POST', body: { wo_number: 'WO-UJI', customer: user.user.username } });
  }
  const [stA] = await json('/api/st', a);
  const [stB] = await json('/api/st', b);
  assert.notEqual(stA.id, stB.id);
  await json(`/api/st/${stA.id}`, b, undefined, 404);

  const receipt = new FormData();
  for (const [key, value] of Object.entries({ st_id: stA.id, date: testDate, category: 'Taxi', amount: 50000 })) {
    receipt.append(key, String(value));
  }
  receipt.append('receipt', new Blob(['%PDF-1.7\nFixture'], { type: 'application/pdf' }), 'fixture.pdf');
  await json('/api/expenses', a, { method: 'POST', body: receipt });
  db.prepare('INSERT INTO expenses (user_id, st_id, date, category, amount) VALUES (?, ?, ?, ?, ?)')
    .run(b.user.id, stA.id, testDate, 'Taxi', 9000);
  assert.equal((await json('/api/st', a))[0].total_expenses, 50000);
  assert.equal((await json(`/api/st/${stA.id}`, a)).total_expenses, 50000);
  assert.equal((await json(`/api/st/${stA.id}/analysis`, a)).by_category[0].total_amount, 50000);
  assert.deepEqual(await json('/api/expenses', b), []);
  const [{ receipt_path: receiptPath }] = await json('/api/expenses', a);
  assert.equal((await request(receiptPath, a)).status, 200);
  assert.equal((await request(receiptPath, b)).status, 403);

  const stream = await request('/api/events', a);
  const reader = stream.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /connected/);
  assert.equal((await request('/api/auth/logout', a, { method: 'POST' })).status, 204);
  assert.equal((await reader.read()).done, true);
  assert.equal((await request(receiptPath, a)).status, 401);
  assert.equal((await request('/api/st', b)).status, 200);

  const newA = await login('00100');
  await json('/api/sync?fast=1', newA, { method: 'POST', body: {} });
  assert.deepEqual((await json('/api/st', newA)).map(row => row.st_number), ['BP/HC/PST/111', 'ST-UJI']);
  const pengajuan = await json('/api/pengajuan-st', newA);
  assert.deepEqual(pengajuan.items.map(row => row.nrp), ['00100']);
  assert.equal(pengajuan.profile.fullname, 'Akun A');
  assert.equal((await request('/api/receipts/scan', newA, { method: 'POST', body: { consent: true } })).status, 503);

  await t.test('browser encrypts receipts and can recover them after changing account', {
    skip: process.env.ST_TEST_BROWSER !== '1',
  }, async () => {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ serviceWorkers: 'block' });
      context.setDefaultTimeout(6000);
      await context.route(url => new URL(url).origin !== origin, route => route.abort());
      await context.route('**/api/sync?fast=1', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
      await context.route('**/api/expenses', route => route.request().method() === 'POST'
        ? route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }) : route.continue());
      const page = await context.newPage();
      await page.goto(origin + '/api/health');
      const legacyId = 'legacy-fixture-b';
      await page.evaluate(({ userId, id }) => new Promise((resolve, reject) => {
        const open = indexedDB.open('st_bp_offline_v1', 1);
        open.onupgradeneeded = () => {
          open.result.createObjectStore('kv_cache', { keyPath: 'key' });
          open.result.createObjectStore('expense_outbox', { keyPath: 'id' }).createIndex('userId', 'userId');
        };
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('expense_outbox', 'readwrite');
          tx.objectStore('expense_outbox').put({
            id, userId, status: 'pending', fields: { date: '2026-12-18', category: 'Taxi', amount: '21000' },
            receiptBlob: new Blob(['nota lama B'], { type: 'application/pdf' }), receiptType: 'application/pdf', createdAt: 1,
          });
          tx.oncomplete = () => { open.result.close(); resolve(); };
          tx.onabort = () => reject(tx.error);
        };
      }), { userId: b.user.id, id: legacyId });
      await page.goto(origin);

      async function switchAccount(username) {
        await page.locator('#st-auth-user').fill(username);
        await page.locator('#st-auth-pass').fill('synthetic-password');
        await page.locator('#st-btn-login').click();
        await page.waitForFunction(user => window.getStUser?.()?.username === user, username);
      }

      await switchAccount('00100');
      await page.evaluate(() => stOffline.protectLegacyOutbox());
      const queued = await page.evaluate(() => stOffline.submitExpense({
        fields: { date: '2026-12-17', category: 'Taxi', amount: '12000', keterangan: 'uji-nota-tertunda' },
        receiptFile: new File(['uji-file'], 'receipt.pdf', { type: 'application/pdf' }),
      }));
      assert.equal(queued.queued, true);
      async function isEncrypted(id) {
        return page.evaluate(id => new Promise(resolve => {
          const req = indexedDB.open('st_bp_offline_v1', 2);
          req.onsuccess = () => {
            const result = req.result.transaction('expense_outbox').objectStore('expense_outbox').get(id);
            result.onsuccess = () => {
              const row = result.result;
              req.result.close();
              resolve(Boolean(row.sealed && row.receipt.sealed && !row.fields));
            };
          };
        }), id);
      }
      assert.equal(await isEncrypted(queued.item.id), true);
      assert.equal(await isEncrypted(legacyId), true);

      const otherTab = await context.newPage();
      await otherTab.goto(origin);
      await otherTab.waitForFunction(() => window.getStUser?.()?.username === '00100');
      let releaseOldResponse;
      const responseHold = new Promise(resolve => { releaseOldResponse = resolve; });
      await context.route('**/api/st?limit=414', async route => {
        await responseHold;
        await route.fulfill({ status: 200, contentType: 'application/json', body: '["stale-account-a"]' }).catch(() => {});
      });
      const started = otherTab.waitForRequest('**/api/st?limit=414');
      await otherTab.evaluate(() => {
        void stOffline.fetchJsonWithCache('/api/st?limit=414', 'account-switch-fixture').catch(() => {});
      });
      await started;
      await page.evaluate(() => { void window.logoutStUser(); });
      await page.waitForSelector('#st-auth-user');
      assert.equal(await page.evaluate(() => sessionStorage.getItem('st_offline_key')), null);
      await switchAccount('00200');
      await otherTab.waitForFunction(() => window.getStUser?.()?.username === '00200');
      releaseOldResponse();
      await context.route('**/api/st?limit=415', route => route.fulfill({ status: 503, body: '' }));
      const staleCache = await otherTab.evaluate(() => stOffline.fetchJsonWithCache('/api/st?limit=415', 'account-switch-fixture')
        .then(result => result.data, () => null));
      assert.equal(staleCache, null);
      const itemsB = await page.evaluate(async () => Promise.all((await stOffline.getOutboxItems()).map(async item => [item.id, await item.receiptBlob.text()])));
      assert.deepEqual(itemsB, [[legacyId, 'nota lama B']]);

      await page.evaluate(() => { void window.logoutStUser(); });
      await page.waitForSelector('#st-auth-user');
      await switchAccount('00100');
      const recovered = await page.evaluate(async () => {
        const [item] = await stOffline.getOutboxItems();
        return item.fields.keterangan + '|' + await item.receiptBlob.text();
      });
      assert.equal(recovered, 'uji-nota-tertunda|uji-file');

      const oldSession = {
        marker: await page.evaluate(() => window.getStSession().id),
        cookie: (await context.cookies()).map(cookie => `${cookie.name}=${cookie.value}`).join('; '),
      };
      await context.route('**/api/auth/logout', route => route.abort());
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'onLine', { value: false });
        void window.logoutStUser();
      });
      await page.waitForSelector('#st-auth-user');
      assert.equal(await page.evaluate(() => sessionStorage.getItem('st_offline_key')), null);
      assert.equal(await page.evaluate(() => localStorage.getItem('st_pending_logout')), oldSession.marker);
      await context.unroute('**/api/auth/logout');
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.waitForFunction(() => !localStorage.getItem('st_pending_logout'));
      assert.equal((await request('/api/st', oldSession)).status, 401);
    } finally {
      await browser.close();
    }
  });
});
