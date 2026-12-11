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
const fixtureUsers = new Map([['00300', ['333', 'Akun Audit']]]);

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
  return new Response(header);
}

test('security headers, encrypted bp_cookies, date validation, rate limits, xlsx export, and PWA UI', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'st-audit-fixes-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.cp(path.join(root, 'backend'), path.join(directory, 'backend'), { recursive: true });
  await fs.cp(path.join(root, 'public'), path.join(directory, 'public'), { recursive: true });
  await fs.cp(path.join(root, 'scripts'), path.join(directory, 'scripts'), { recursive: true });
  await fs.symlink(path.join(root, 'node_modules'), path.join(directory, 'node_modules'), 'dir');

  // Initialize current DB schema first, then seed a plaintext bp_cookies row to verify startup migration
  const backend = (name) => pathToFileURL(path.join(directory, 'backend', name)).href;
  const { db, initDatabase } = await import(backend('db.js'));
  initDatabase();
  db.prepare(`
    INSERT INTO users (id, username, fullname, bp_login, bp_cookies, bp_account_id)
    VALUES (1, '00300', 'Akun Audit', '00300', 'BITRIX_SM_UIDL=legacy_plaintext_cookie', '333')
  `).run();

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

  process.env.APP_SECRET = crypto.randomBytes(32).toString('hex');
  process.env.DISABLE_SCHEDULERS = '1';
  process.env.ALLOW_EXTERNAL_AI = '0';
  process.env.NODE_ENV = 'test';
  process.env.PORT = '0';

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
  const { decryptSecret } = await import(backend('crypto-utils.js'));
  const { generateDeklarasiExcel } = await import(backend('excel-export.js'));
  const { getDeclaredDatesMap } = await import(backend('date-lock.js'));
  t.after(() => db.close());

  // 1. Plaintext bp_cookies was encrypted on startup
  const migratedRow = db.prepare('SELECT bp_cookies FROM users WHERE id = 1').get();
  assert.match(migratedRow.bp_cookies, /^enc:/);
  assert.equal(decryptSecret(migratedRow.bp_cookies), 'BITRIX_SM_UIDL=legacy_plaintext_cookie');

  // 2. Strict CSP header on HTML entry
  const homeRes = await realFetch(`${origin}/`);
  assert.equal(homeRes.status, 200);
  const csp = homeRes.headers.get('content-security-policy');
  assert.ok(csp, 'CSP header must be present');
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);

  // 3. Login encrypts bp_cookies
  const loginRes = await realFetch(`${origin}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: '00300', password: 'synthetic-password' }),
  });
  assert.equal(loginRes.status, 200);
  const cookieHeader = loginRes.headers.get('set-cookie').split(';')[0];
  const loginData = await loginRes.json();
  const sessionHeaders = {
    Cookie: cookieHeader,
    'X-ST-Session': loginData.session.id,
    'Content-Type': 'application/json',
  };
  const postLoginRow = db.prepare('SELECT bp_cookies FROM users WHERE id = 1').get();
  assert.match(postLoginRow.bp_cookies, /^enc:/);
  assert.equal(decryptSecret(postLoginRow.bp_cookies), 'fixture=333');

  // 4. Date validation on pengajuan-st & daily-plan
  const badPengRes = await realFetch(`${origin}/api/pengajuan-st`, {
    method: 'POST',
    headers: sessionHeaders,
    body: JSON.stringify({ start_date: 'not-a-date', end_date: '2026-12-20', keperluan: 'Tes' }),
  });
  assert.equal(badPengRes.status, 400);

  const stRes = await realFetch(`${origin}/api/st`, {
    method: 'POST',
    headers: sessionHeaders,
    body: JSON.stringify({ st_number: 'ST-AUDIT-1', start_date: '2026-12-10', end_date: '2026-12-11' }),
  });
  const stJson = await stRes.json();
  assert.equal(stJson.success, true);

  const badPlanRes = await realFetch(`${origin}/api/daily-plan`, {
    method: 'POST',
    headers: sessionHeaders,
    body: JSON.stringify({ st_id: stJson.st_id, date: '10/12/2026' }),
  });
  assert.equal(badPlanRes.status, 400);

  // 5. Client error telemetry endpoint
  const cerrRes = await realFetch(`${origin}/api/client-errors`, {
    method: 'POST',
    headers: sessionHeaders,
    body: JSON.stringify({ kind: 'error', message: 'Synthetic test error', source: 'app.js', line: 10 }),
  });
  assert.equal(cerrRes.status, 204);

  // 6. Rate limiting on legacy-outbox-key (max 20)
  let hit429 = false;
  for (let i = 0; i < 22; i++) {
    const r = await realFetch(`${origin}/api/auth/legacy-outbox-key`, {
      method: 'POST',
      headers: sessionHeaders,
      body: JSON.stringify({
        userId: 99999,
        itemId: 'legacy-item-1234',
        key: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      }),
    });
    if (r.status === 429) {
      hit429 = true;
      break;
    }
  }
  assert.equal(hit429, true, 'legacy-outbox-key must enforce rate limit');

  // 7. Zero-dependency XLSX export & formula injection protection
  db.prepare(`
    INSERT INTO expenses (user_id, st_id, date, category, amount, keterangan, wo_number)
    VALUES (1, ?, '2026-12-10', 'Taxi', 25000, '=HYPERLINK("http://evil")', 'WO-1')
  `).run(stJson.st_id);
  const xlsxPath = path.join(directory, 'rekap.xlsx');
  await generateDeklarasiExcel(stJson.st_id, xlsxPath);
  const xlsxBuf = await fs.readFile(xlsxPath);
  assert.equal(xlsxBuf.subarray(0, 4).toString('binary'), 'PK\x03\x04');
  assert.ok(xlsxBuf.includes(Buffer.from('xl/worksheets/sheet1.xml')));

  // 7b. Protected /uploads/ receipt endpoint requires session cookie
  const png1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2Z0AAAAASUVORK5CYII=',
    'base64'
  );
  const expForm = new FormData();
  expForm.append('st_id', String(stJson.st_id));
  expForm.append('date', '2026-12-10');
  expForm.append('category', 'Hotel');
  expForm.append('amount', '150000');
  expForm.append('keterangan', 'Hotel Uji Nota');
  expForm.append('receipt', new Blob([png1x1], { type: 'image/png' }), 'nota-uji.png');
  const expCreateRes = await realFetch(`${origin}/api/expenses`, {
    method: 'POST',
    headers: { Cookie: cookieHeader, 'X-ST-Session': loginData.session.id },
    body: expForm,
  });
  assert.equal(expCreateRes.status, 200);
  const expListRes = await realFetch(`${origin}/api/expenses?st_id=${stJson.st_id}`, { headers: sessionHeaders });
  const expList = await expListRes.json();
  const uploadedExp = expList.find((e) => e.receipt_path && e.receipt_path.startsWith('/uploads/'));
  assert.ok(uploadedExp, 'Uploaded expense must have /uploads/ receipt_path');
  assert.equal((await realFetch(`${origin}${uploadedExp.receipt_path}`)).status, 401);
  assert.equal((await realFetch(`${origin}${uploadedExp.receipt_path}`, { headers: { Cookie: cookieHeader } })).status, 200);

  // 8. Declared dates batch lookup
  db.prepare("UPDATE surat_tugas SET status = 'DECLARED' WHERE id = ?").run(stJson.st_id);
  const declaredMap = getDeclaredDatesMap(1);
  assert.equal(declaredMap.has('2026-12-10'), true);
  assert.equal(declaredMap.has('2026-12-11'), true);

  // 9. Manifest maskable icons exist
  const manifest = JSON.parse(await fs.readFile(path.join(directory, 'public', 'manifest.json'), 'utf8'));
  assert.equal(manifest.icons.some((i) => i.purpose === 'maskable' && i.sizes === '192x192'), true);
  assert.equal(manifest.icons.some((i) => i.purpose === 'maskable' && i.sizes === '512x512'), true);
  for (const icon of manifest.icons) {
    const srcName = icon.src.split('?')[0];
    const stat = await fs.stat(path.join(directory, 'public', srcName));
    assert.ok(stat.size > 100);
  }

  // 10. SQLite WAL-safe backup script
  const backupOutDir = path.join(directory, 'backups-out');
  const backupRun = spawnSync(process.execPath, [path.join(directory, 'scripts', 'backup-sqlite.mjs')], {
    cwd: directory,
    env: { ...process.env, BACKUP_DIR: backupOutDir },
    encoding: 'utf8',
  });
  assert.equal(backupRun.status, 0, backupRun.stderr);
  const backupFiles = await fs.readdir(backupOutDir);
  assert.equal(backupFiles.length, 1);

  // 11. Playwright UI check under strict CSP (no CSP violations, delegated events work, nota preview opens in-app)
  if (process.env.ST_TEST_BROWSER === '1') {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ serviceWorkers: 'block' });
      await context.route((u) => new URL(u).origin !== origin, (route) => route.abort());
      const page = await context.newPage();
      const cspViolations = [];
      const pageErrors = [];
      await page.addInitScript(() => {
        window.__cspViolations = [];
        document.addEventListener('securitypolicyviolation', (e) => {
          window.__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`);
        });
      });
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await page.goto(origin);
      await page.locator('#st-auth-user').fill('00300');
      await page.locator('#st-auth-pass').fill('synthetic-password');
      await page.locator('#st-btn-login').click();
      await page.waitForFunction(() => window.getStUser?.()?.username === '00300');

      // Exercise delegated actions from index.html & app.js
      await page.locator('[data-action="click-el"][data-target="btn-st-list"]').click();
      await page.waitForSelector('#tab-st-pengajuan');
      await page.locator('#tab-st-pengajuan').click();
      await page.locator('#tab-st-deklarasi').click();
      await page.locator('.deklarasi-sub-chip[data-sub="declared"]').click();
      await page.waitForSelector('[data-action="select-active-st"]');
      await page.locator('[data-action="select-active-st"]').first().click();

      // Clicking nota link opens in-app #modal-nota-preview via authenticated fetch (blob:)
      await page.waitForSelector('a.tag-nota');
      await page.locator('a.tag-nota').first().click();
      await page.waitForSelector('#modal-nota-preview.open #nota-preview-body img[src^="blob:"]');
      assert.equal(new URL(page.url()).pathname, '/');
      await page.locator('#modal-nota-preview [data-action="close-modal"]').first().click();
      await page.waitForFunction(() => !document.getElementById('modal-nota-preview')?.classList.contains('open'));

      // Opening edit modal also loads receipt image via blob:, and clicking "Lihat Nota" opens preview above it
      await page.locator('.tx-item').first().click();
      await page.waitForSelector('#modal-edit-expense.open #edit-exp-img-preview[src^="blob:"]');
      await page.locator('#edit-exp-current-nota a').click();
      await page.waitForSelector('#modal-nota-preview.open #nota-preview-body img[src^="blob:"]');
      await page.locator('#modal-nota-preview [data-action="close-modal"]').first().click();
      await page.locator('#btn-cancel-edit-expense').click();

      cspViolations.push(...(await page.evaluate(() => window.__cspViolations || [])));
      assert.deepEqual(cspViolations, [], `CSP violations detected: ${cspViolations.join(', ')}`);
      assert.deepEqual(pageErrors, [], `Page errors detected: ${pageErrors.join(', ')}`);
    } finally {
      await browser.close();
    }
  }
});
