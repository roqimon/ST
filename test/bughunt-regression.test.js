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

test('regresi: periode ST, aturan UPD, nominal, dan flag Non-ST', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'st-regresi-'));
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
  // Mock dipasang ulang untuk request login Bitrix (server memakai global fetch)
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

  const call = async (method, urlPath, body) => {
    const res = await realFetch(`${origin}${urlPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, body: json };
  };

  const mkSt = async (num, start, end, wo = null) => {
    const res = await call('POST', '/api/st', { st_number: num, title: num, start_date: start, end_date: end });
    assert.equal(res.status, 200, `gagal membuat ST ${num}: ${JSON.stringify(res.body)}`);
    const id = res.body.st_id;
    if (wo !== null) db.prepare('UPDATE surat_tugas SET wo_required = ? WHERE id = ?').run(wo, id);
    return id;
  };

  const failures = [];
  const expect = (id, cond, detail, extra = {}) => {
    if (!cond) failures.push({ id, detail, ...extra });
  };

  // ---- BUG-1: PUT tanggal keluar periode harus ditolak ----
  {
    const stA = await mkSt('REG/A/1', '2027-01-05', '2027-01-09');
    const created = await call('POST', '/api/expenses', { st_id: stA, date: '2027-01-06', category: 'Transport', amount: 50000 });
    expect('setup-ST-A', created.status === 200, `POST expense dalam periode gagal: ${JSON.stringify(created.body)}`);
    const expId = created.body?.id;
    const put = await call('PUT', `/api/expenses/${expId}`, { date: '2027-01-25' });
    expect('BUG-1', put.status === 409 && put.body?.code === 'OUT_OF_PERIOD', `PUT keluar periode → HTTP ${put.status} code=${put.body?.code}`);
    const row = db.prepare('SELECT date, st_id FROM expenses WHERE id = ?').get(expId);
    expect('BUG-1-db', row?.date === '2027-01-06' && Number(row?.st_id) === Number(stA), `baris berubah padahal ditolak: ${JSON.stringify(row)}`);

    // nota lama (import) yang sudah di luar periode tetap bisa diedit tanpa pindah ke Non-ST
    const legacy = Number(db.prepare(`INSERT INTO expenses (user_id, st_id, daily_plan_id, date, category, amount, keterangan)
      VALUES (1, ?, NULL, '2027-01-02', 'Hotel', 100000, 'import portal')`).run(stA).lastInsertRowid);
    const legacyEdit = await call('PUT', `/api/expenses/${legacy}`, { amount: 125000 });
    expect('BUG-1-legacy', legacyEdit.status === 200, `edit nominal nota lama ditolak: HTTP ${legacyEdit.status} ${JSON.stringify(legacyEdit.body)}`);
  }

  // ---- BUG-2: PUT pindah ST di luar periode harus ditolak ----
  {
    const stB = await mkSt('REG/B/1', '2027-02-01', '2027-02-03');
    const stC = await mkSt('REG/C/1', '2027-02-20', '2027-02-22');
    const created = await call('POST', '/api/expenses', { st_id: stB, date: '2027-02-02', category: 'Hotel', amount: 300000 });
    const expId = created.body?.id;
    const put = await call('PUT', `/api/expenses/${expId}`, { st_id: stC });
    expect('BUG-2', put.status === 409 && ['OUT_OF_PERIOD', 'BEFORE_START'].includes(put.body?.code), `PUT ke ST luar periode → HTTP ${put.status} code=${put.body?.code}`);
    const row = db.prepare('SELECT st_id FROM expenses WHERE id = ?').get(expId);
    expect('BUG-2-db', Number(row?.st_id) === Number(stB), `expense berpindah ST padahal ditolak: ${JSON.stringify(row)}`);
    const strayPlan = db.prepare('SELECT COUNT(*) c FROM daily_plans WHERE st_id = ? AND date = ?').get(stC, '2027-02-02');
    expect('BUG-2-plan', Number(strayPlan.c) === 0, `daily_plan liar terbentuk: ${JSON.stringify(strayPlan)}`);
  }

  // ---- BUG-3: split di luar periode harus ditolak & atomik ----
  {
    const stF = await mkSt('REG/F/1', '2027-06-01', '2027-06-03');
    const split = await call('POST', '/api/expenses/split', {
      st_id: stF,
      category: 'BBM',
      splits_json: JSON.stringify([
        { date: '2027-06-02', amount: 50000 },
        { date: '2027-06-20', amount: 60000 },
      ]),
    });
    expect('BUG-3', split.status === 409 && split.body?.code === 'OUT_OF_PERIOD', `split luar periode → HTTP ${split.status} code=${split.body?.code}`);
    expect('BUG-3-rows', Array.isArray(split.body?.rows) && split.body.rows.length === 1, `rows tidak dilaporkan: ${JSON.stringify(split.body?.rows)}`);
    const count = db.prepare('SELECT COUNT(*) c FROM expenses WHERE st_id = ?').get(stF);
    expect('BUG-3-atomic', Number(count.c) === 0, `ada baris tersimpan padahal ditolak: ${JSON.stringify(count)}`);
  }

  // ---- BUG-4: assign-to-st tidak boleh menembus aturan UPD ----
  {
    const stD = await mkSt('REG/D/1', '2027-03-01', '2027-03-05', 1);
    const first = await call('POST', '/api/expenses', { st_id: stD, date: '2027-03-03', category: 'Upah Perjalanan Dinas', amount: 150000 });
    expect('setup-ST-D', first.status === 200, `UPD pertama gagal: ${JSON.stringify(first.body)}`);
    const nonStId = Number(db.prepare(`INSERT INTO expenses (user_id, st_id, daily_plan_id, date, category, amount, keterangan, is_manual_non_st)
      VALUES (1, NULL, NULL, '2027-03-03', 'Upah Perjalanan Dinas', 175000, 'import portal', 0)`).run().lastInsertRowid);
    const link = await call('POST', '/api/expenses/assign-to-st', { st_id: stD, expense_ids: [nonStId] });
    expect('BUG-4', link.status === 400 && link.body?.code === 'UPD_DUPLICATE', `assign-to-st → HTTP ${link.status} code=${link.body?.code}`);
    const stillNonSt = db.prepare('SELECT st_id FROM expenses WHERE id = ?').get(nonStId);
    expect('BUG-4-db', stillNonSt?.st_id === null, `nota tetap tertaut padahal ditolak: ${JSON.stringify(stillNonSt)}`);
  }

  // ---- BUG-5: auto-link tidak boleh menautkan UPD yang melanggar aturan ----
  {
    const stD = db.prepare("SELECT id FROM surat_tugas WHERE st_number = 'REG/D/1'").get().id;
    // nota UPD Non-ST tanggal yang sudah punya UPD di ST ber-WO (simulasi import portal)
    const dupNote = Number(db.prepare(`INSERT INTO expenses (user_id, st_id, daily_plan_id, date, category, amount, keterangan, is_manual_non_st)
      VALUES (1, NULL, NULL, '2027-03-03', 'UPD', 90000, 'import portal', 0)`).run().lastInsertRowid);
    const extend = await call('POST', `/api/st/${stD}/extend`, { new_end_date: '2027-03-08' });
    expect('BUG-5-status', extend.status === 200, `extend gagal: ${JSON.stringify(extend.body)}`);
    const row = db.prepare('SELECT st_id FROM expenses WHERE id = ?').get(dupNote);
    expect('BUG-5', row?.st_id === null, `nota UPD ganda ikut tertaut otomatis: ${JSON.stringify(row)}`);
    const skipped = (extend.body?.auto_link_skipped || []).some((s) => s.reason === 'upd-duplicate' && s.id === dupNote);
    expect('BUG-5-report', skipped, `laporan skip tidak berisi nota ${dupNote}: ${JSON.stringify(extend.body?.auto_link_skipped)}`);

    // nota biasa tetap ditautkan otomatis (perilaku lama dipertahankan)
    const plain = Number(db.prepare(`INSERT INTO expenses (user_id, st_id, daily_plan_id, date, category, amount, keterangan, is_manual_non_st)
      VALUES (1, NULL, NULL, '2027-03-07', 'Parkir', 15000, 'nota baru', 0)`).run().lastInsertRowid);
    const extend2 = await call('POST', `/api/st/${stD}/extend`, { new_end_date: '2027-03-09' });
    const plainRow = db.prepare('SELECT st_id FROM expenses WHERE id = ?').get(plain);
    expect('BUG-5-normal', Number(plainRow?.st_id) === Number(stD), `auto-link normal berhenti bekerja: ${JSON.stringify(plainRow)}`);
    expect('BUG-5-count', Number(extend2.body?.auto_linked_count) >= 1, `auto_linked_count tidak dilaporkan: ${JSON.stringify(extend2.body)}`);
  }

  // ---- BUG-6: nominal 0 / negatif / tahun tidak wajar ----
  {
    const zero = await call('POST', '/api/expenses', { date: '2027-05-02', category: 'Parkir', amount: 0, is_non_st: true });
    expect('BUG-6-zero', zero.status === 400, `amount=0 → HTTP ${zero.status}`);
    const neg = await call('POST', '/api/expenses', { date: '2027-05-02', category: 'Parkir', amount: -5, is_non_st: true });
    expect('BUG-6-neg', neg.status === 400, `amount=-5 → HTTP ${neg.status}`);
    const oldYear = await call('POST', '/api/expenses', { date: '1999-05-02', category: 'Parkir', amount: 1000, is_non_st: true });
    expect('BUG-6-year', oldYear.status === 400, `tahun 1999 → HTTP ${oldYear.status}`);
    const ok = await call('POST', '/api/expenses', { date: '2027-05-02', category: 'Parkir', amount: 1000, is_non_st: true });
    const zeroEdit = await call('PUT', `/api/expenses/${ok.body?.id}`, { amount: 0 });
    expect('BUG-6-put', zeroEdit.status === 400, `PUT amount=0 → HTTP ${zeroEdit.status}`);
  }

  // ---- BUG-7: PATCH tanggal tidak boleh memaksa flag Non-ST manual ----
  {
    const pending = Number(db.prepare(`INSERT INTO expenses (user_id, st_id, daily_plan_id, date, category, amount, is_manual_non_st)
      VALUES (1, NULL, NULL, '2027-07-02', 'Parkir', 10000, 0)`).run().lastInsertRowid);
    const patch = await call('PATCH', `/api/expenses/${pending}/date`, { date: '2027-07-04' });
    expect('BUG-7-status', patch.status === 200, `PATCH tanggal gagal: ${JSON.stringify(patch.body)}`);
    const row = db.prepare('SELECT date, is_manual_non_st FROM expenses WHERE id = ?').get(pending);
    expect('BUG-7', row?.date === '2027-07-04' && Number(row?.is_manual_non_st) === 0, `flag berubah: ${JSON.stringify(row)}`);
  }

  // ---- AUDIT periode: read-only, owner-scoped, dan CSV ----
  {
    const stA = db.prepare("SELECT id FROM surat_tugas WHERE st_number = 'REG/A/1'").get().id;
    const audit = await call('GET', `/api/st/${stA}/period-audit`);
    expect('AUDIT-status', audit.status === 200, `audit → HTTP ${audit.status} ${JSON.stringify(audit.body)}`);
    expect('AUDIT-count', Number(audit.body?.count) >= 1, `audit tidak menemukan nota di luar periode: ${JSON.stringify(audit.body?.count)}`);
    expect('AUDIT-before', Number(audit.body?.before_start?.count) >= 1, `before_start salah: ${JSON.stringify(audit.body?.before_start)}`);
    expect('AUDIT-amount', Number(audit.body?.total_amount) === 125000, `total_amount salah (harus 125000 setelah edit): ${audit.body?.total_amount}`);
    expect('AUDIT-items', Array.isArray(audit.body?.items) && audit.body.items.every((i) => i.date < '2027-01-05'), `items tidak konsisten: ${JSON.stringify(audit.body?.items?.map((i) => i.date))}`);

    // Audit tidak boleh mengubah data
    const before = db.prepare('SELECT COUNT(*) c, SUM(amount) s FROM expenses WHERE st_id = ?').get(stA);
    await call('GET', `/api/st/${stA}/period-audit`);
    const after = db.prepare('SELECT COUNT(*) c, SUM(amount) s FROM expenses WHERE st_id = ?').get(stA);
    expect('AUDIT-readonly', before.c === after.c && before.s === after.s, `audit memutasi data: ${JSON.stringify({ before, after })}`);

    // ST milik user lain → 404 (bukan bocor)
    db.prepare("INSERT INTO users (id, username, fullname) VALUES (2, 'lain', 'User Lain')").run();
    const foreign = Number(db.prepare(`INSERT INTO surat_tugas (user_id, st_number, title, start_date, end_date, status, bp_owner_verified)
      VALUES (2, 'REG/LAIN/1', 'ST lain', '2027-01-05', '2027-01-09', 'ACTIVE', 1)`).run().lastInsertRowid);
    const foreignAudit = await call('GET', `/api/st/${foreign}/period-audit`);
    expect('AUDIT-isolation', foreignAudit.status === 404, `audit ST user lain → HTTP ${foreignAudit.status}`);

    // CSV bisa diunduh dan berisi baris nota
    const csvRes = await realFetch(`${origin}/api/st/${stA}/period-audit?format=csv`, { headers });
    const csvText = await csvRes.text();
    expect('AUDIT-csv-status', csvRes.status === 200, `CSV audit → HTTP ${csvRes.status}`);
    expect('AUDIT-csv-type', String(csvRes.headers.get('content-type') || '').includes('text/csv'), `content-type CSV salah: ${csvRes.headers.get('content-type')}`);
    expect('AUDIT-csv-body', csvText.includes('2027-01-02') && csvText.includes('sebelum mulai'), `CSV tidak memuat nota: ${csvText.slice(0, 200)}`);
  }

  if (failures.length > 0) {
    assert.fail(`Regresi gagal (${failures.length}):\n` + failures.map((f) => `- ${f.id}: ${f.detail}`).join('\n'));
  }
});