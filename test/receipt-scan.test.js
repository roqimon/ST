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

// Nota ferizy asli: Total Pembayaran Rp1.053.420 (subtotal + biaya admin),
// tanggal pemesanan 13-08-2026. Model kadang membalas dengan titik ribuan
// dan tanggal format Indonesia — dulu keduanya dibuang (total null, tanggal null).
const AI_REPLY = {
  total: '1.053.420',
  category: 'Ticket',
  merchant: 'Ferizy / ASDP',
  receiptDate: '13-08-2026 07:42',
};

test('scan nota: nominal bertitik & tanggal DD-MM-YYYY dinormalisasi, multi-halaman dikirim', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'st-receipt-scan-'));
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
  process.env.DEEPSEEK_API_KEY = 'test-key-receipt-scan';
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

  let aiRequestBody = null;
  let aiCallCount = 0;
  // Antrean balasan buatan: kosong = pakai AI_REPLY. Dipakai untuk menguji
  // balasan kosong (finish=length) yang harus diulang, bukan langsung 422.
  let replyQueue = [];
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(input);
    if (url.origin === 'https://ai.test.invalid') {
      aiCallCount += 1;
      aiRequestBody = JSON.parse(init.body);
      const queued = replyQueue.shift();
      const payload = queued || { content: JSON.stringify(AI_REPLY), finish: 'stop' };
      return new Response(JSON.stringify({
        choices: [{ message: { content: payload.content }, finish_reason: payload.finish }],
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

  // 1. Dua halaman (PDF halaman 1 + terakhir)
  const res = await realFetch(`${origin}/api/receipts/scan`, {
    method: 'POST', headers,
    body: JSON.stringify({ images: [tinyJpeg, tinyJpeg], mimeType: 'image/jpeg', consent: true }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.total, 1053420, 'nominal bertitik harus jadi angka utuh');
  assert.equal(body.receiptDate, '2026-08-13', 'tanggal DD-MM-YYYY harus dinormalisasi');
  assert.equal(body.category, 'Ticket');
  const imageParts = aiRequestBody.messages[0].content.filter((part) => part.type === 'image_url');
  assert.equal(imageParts.length, 2, 'dua halaman harus dikirim ke AI');

  // 2. Kontrak lama (imageBase64 tunggal) tetap jalan
  const legacy = await realFetch(`${origin}/api/receipts/scan`, {
    method: 'POST', headers,
    body: JSON.stringify({ imageBase64: `data:image/jpeg;base64,${tinyJpeg}`, mimeType: 'image/jpeg', consent: true }),
  });
  assert.equal(legacy.status, 200);
  const legacyBody = await legacy.json();
  assert.equal(legacyBody.total, 1053420);
  assert.equal(legacyBody.receiptDate, '2026-08-13');
  assert.equal(aiRequestBody.messages[0].content.filter((part) => part.type === 'image_url').length, 1);

  // 3. Format AS (MM/DD) dan tahun 2 digit tetap masuk akal
  AI_REPLY.receiptDate = '08/13/26';
  AI_REPLY.total = 'Rp 1.053.420,00';
  const alt = await realFetch(`${origin}/api/receipts/scan`, {
    method: 'POST', headers,
    body: JSON.stringify({ imageBase64: tinyJpeg, mimeType: 'image/jpeg', consent: true }),
  });
  const altBody = await alt.json();
  assert.equal(altBody.receiptDate, '2026-08-13');
  assert.equal(altBody.total, 1053420);

  // 4. Tanggal ngawur tidak boleh lolos sebagai tanggal valid
  AI_REPLY.receiptDate = '31-02-2026';
  const badDate = await realFetch(`${origin}/api/receipts/scan`, {
    method: 'POST', headers,
    body: JSON.stringify({ imageBase64: tinyJpeg, mimeType: 'image/jpeg', consent: true }),
  });
  assert.equal((await badDate.json()).receiptDate, null);

  // 5. Orientasi BUKAN urusan scan AI: hasil scan tidak lagi membawa `rotation`
  // (deteksi orientasi punya endpoint sendiri berbasis OCR).
  const scanWith = async () => {
    const r = await realFetch(`${origin}/api/receipts/scan`, {
      method: 'POST', headers,
      body: JSON.stringify({ imageBase64: tinyJpeg, mimeType: 'image/jpeg', consent: true }),
    });
    assert.equal(r.status, 200);
    return r.json();
  };
  assert.equal((await scanWith()).rotation, undefined);

  // 6. Balasan kosong (kuota token habis untuk reasoning) diulang sekali,
  // bukan langsung dianggap nota tidak terbaca.
  // Tanggal valid dulu: fixture tanggal ngawur dari uji 4 akan memicu model
  // cadangan dan mengacaukan hitungan panggilan di bawah.
  AI_REPLY.receiptDate = '13-08-2026 07:42';
  const callsBefore = aiCallCount;
  replyQueue = [{ content: '', finish: 'length' }, { content: JSON.stringify(AI_REPLY), finish: 'stop' }];
  const retried = await scanWith();
  assert.equal(retried.total, 1053420, 'percobaan kedua harus dipakai');
  assert.equal(aiCallCount - callsBefore, 2, 'harus ada tepat satu percobaan ulang');
  assert.match(aiRequestBody.messages[0].content[0].text, /balas hanya objek JSON/i, 'percobaan ulang memakai prompt tegas');

  // 7. Dua kali kosong tetap gagal dengan pesan yang jelas
  replyQueue = [{ content: '', finish: 'length' }, { content: '', finish: 'length' }];
  const emptyTwice = await realFetch(`${origin}/api/receipts/scan`, {
    method: 'POST', headers,
    body: JSON.stringify({ imageBase64: tinyJpeg, mimeType: 'image/jpeg', consent: true }),
  });
  assert.equal(emptyTwice.status, 422);

  // 7b. Tahun meleset (2025 pada nota bertahun 2026) memicu model cadangan;
  // hasil yang masuk akal dipakai dan ditandai triedFallback agar klien tidak
  // mengulang pemindaian dengan resolusi lain.
  AI_REPLY.receiptDate = '26-11-2025 05:52';
  replyQueue = [
    { content: JSON.stringify(AI_REPLY), finish: 'stop' },
    { content: JSON.stringify({ ...AI_REPLY, receiptDate: '26-11-2026 05:52' }), finish: 'stop' },
  ];
  const callsBeforeFallback = aiCallCount;
  const yearFixed = await scanWith();
  assert.equal(yearFixed.triedFallback, true, 'model cadangan dipakai saat tahun meleset');
  assert.equal(yearFixed.receiptDate, '2026-11-26');
  assert.equal(yearFixed.needsReview, false);
  assert.equal(aiCallCount - callsBeforeFallback, 2, 'fallback cukup satu panggilan');

  // 7c. Dua model sama-sama meragukan: data tetap dikirim supaya form terisi,
  // tetapi ditandai agar pengguna mengecek tanggalnya sebelum menyimpan.
  replyQueue = [
    { content: JSON.stringify(AI_REPLY), finish: 'stop' },
    { content: JSON.stringify(AI_REPLY), finish: 'stop' },
  ];
  const suspicious = await scanWith();
  assert.equal(suspicious.needsReview, true);
  assert.deepEqual(suspicious.reviewIssues, ['tahun']);
  assert.equal(suspicious.receiptDate, '2025-11-26', 'hasil model utama tetap dipakai');

  // 8. Tanpa consent tetap ditolak
  const noConsent = await realFetch(`${origin}/api/receipts/scan`, {
    method: 'POST', headers,
    body: JSON.stringify({ images: [tinyJpeg] }),
  });
  assert.equal(noConsent.status, 400);

  // 9. Nota hotel: jumlah malam dihitung dari check-out, bukan dari angka model.
  //    20-11-2026 s/d 23-11-2026 = 3 malam (bukan 4 hari kalender).
  AI_REPLY.receiptDate = '20-11-2026';
  AI_REPLY.checkOut = '23-11-2026';
  AI_REPLY.nights = 4; // model salah hitung; server harus menang
  AI_REPLY.category = 'Hotel';
  AI_REPLY.total = '1.500.000';
  const hotel = await scanWith();
  assert.equal(hotel.checkOut, '2026-11-23');
  assert.equal(hotel.nights, 3, 'malam = selisih tanggal, bukan angka dari model');

  // 10. Tanpa check-out tapi jumlah malam tercetak: pakai angka nota.
  AI_REPLY.receiptDate = '26-11-2026';
  AI_REPLY.checkOut = null;
  AI_REPLY.nights = 2;
  AI_REPLY.total = '800.000';
  const twoNights = await scanWith();
  assert.equal(twoNights.nights, 2);
  assert.equal(twoNights.checkOut, null);

  // 11. Nota biasa (bukan penginapan) tidak boleh punya malam.
  AI_REPLY.receiptDate = '25-11-2026';
  AI_REPLY.checkOut = null;
  AI_REPLY.nights = null;
  AI_REPLY.category = 'Upah Perjalanan Dinas';
  const daily = await scanWith();
  assert.equal(daily.nights, null);

  // 12. Rentang ngawur ditolak: check-out sebelum check-in, atau terlalu panjang.
  AI_REPLY.receiptDate = '26-11-2026';
  AI_REPLY.checkOut = '20-11-2026';
  AI_REPLY.nights = null;
  assert.equal((await scanWith()).nights, null, 'check-out sebelum check-in tidak dianggap durasi');
  AI_REPLY.checkOut = '30-03-2027';
  assert.equal((await scanWith()).nights, null, 'rentang > 60 malam ditolak');

  // 13. Kwitansi hotel: tanggal kwitansi = check-out, model tidak mengirim checkIn.
  //     "Tanggal Menginap 23 - 25 Nov" + "2 Malam" harus dibebankan 23 & 24 Nov,
  //     bukan 25 & 26 Nov (regresi nota Puri Oasis 800.000).
  AI_REPLY.receiptDate = '25-11-2026';
  AI_REPLY.checkOut = '25-11-2026';
  AI_REPLY.checkIn = null;
  AI_REPLY.nights = 2;
  AI_REPLY.category = 'Hotel';
  AI_REPLY.total = '800.000';
  const printedOnly = await scanWith();
  assert.equal(printedOnly.checkIn, '2026-11-23', 'check-in diturunkan dari check-out - jumlah malam');
  assert.equal(printedOnly.receiptDate, '2026-11-23', 'tanggal pembebanan = malam pertama');
  assert.equal(printedOnly.nights, 2);

  // 14. Model mengirim checkIn eksplisit: pakai itu, jangan tanggal kwitansi.
  AI_REPLY.receiptDate = '25-11-2026';
  AI_REPLY.checkIn = '23-11-2026';
  AI_REPLY.checkOut = '25-11-2026';
  AI_REPLY.nights = 2;
  const explicitCheckIn = await scanWith();
  assert.equal(explicitCheckIn.checkIn, '2026-11-23');
  assert.equal(explicitCheckIn.receiptDate, '2026-11-23');
  assert.equal(explicitCheckIn.nights, 2);

  // 15. Nota satu hari: checkIn tidak boleh dikarang.
  AI_REPLY.receiptDate = '25-11-2026';
  AI_REPLY.checkIn = null;
  AI_REPLY.checkOut = null;
  AI_REPLY.nights = null;
  AI_REPLY.category = 'Taxi';
  const singleDay = await scanWith();
  assert.equal(singleDay.checkIn, null);
  assert.equal(singleDay.receiptDate, '2026-11-25');

  // 16. Keterangan singkat (label): jenis pengeluaran menurut nota, bukan kategori.
  AI_REPLY.label = 'Tol';
  AI_REPLY.category = 'Taxi';
  AI_REPLY.merchant = 'Jasa Marga';
  AI_REPLY.receiptDate = '20-11-2026';
  const tol = await scanWith();
  assert.equal(tol.label, 'Tol', 'label dipakai apa adanya bila sesuai nota');

  // 17. Label yang cuma mengulang kategori luas (Taxi/UPD) diganti merchant.
  AI_REPLY.label = 'Taxi';
  assert.equal((await scanWith()).label, 'Jasa Marga');

  // 18. Label kotor dibersihkan; nominal / angka bukan keterangan.
  AI_REPLY.label = '  "Tambal\nBan"  ';
  assert.equal((await scanWith()).label, 'Tambal Ban');
  AI_REPLY.label = 'Rp 50.000';
  assert.equal((await scanWith()).label, null);
  AI_REPLY.label = null;
  assert.equal((await scanWith()).label, null);

  // 19. Hotel 1 malam: kwitansi tercetak di tanggal check-out (09), menginap 08.
  //     Tanggal pembebanan harus check-in (08), bukan tanggal cetak.
  AI_REPLY.category = 'Hotel';
  AI_REPLY.receiptDate = '09-12-2026';
  AI_REPLY.checkIn = '08-12-2026';
  AI_REPLY.checkOut = '09-12-2026';
  AI_REPLY.nights = 1;
  const oneNight = await scanWith();
  assert.equal(oneNight.checkIn, '2026-12-08');
  assert.equal(oneNight.receiptDate, '2026-12-08', 'satu malam dibebankan di tanggal check-in');
  assert.equal(oneNight.nights, null, 'jumlah malam tetap tidak dipaksa untuk 1 malam');

  // 19b. Model tidak mengirim checkIn tapi mencetak check-out + "1 malam".
  AI_REPLY.checkIn = null;
  AI_REPLY.checkOut = '09-12-2026';
  AI_REPLY.nights = 1;
  const oneNightDerived = await scanWith();
  assert.equal(oneNightDerived.checkIn, '2026-12-08', 'check-in diturunkan dari check-out - 1 malam');
  assert.equal(oneNightDerived.receiptDate, '2026-12-08');

  // 19c. Nota non-penginapan tidak boleh ikut bergeser walau model mengirim checkIn/checkOut.
  AI_REPLY.category = 'Taxi';
  AI_REPLY.receiptDate = '03-12-2026';
  AI_REPLY.checkIn = '05-12-2026';
  AI_REPLY.checkOut = '06-12-2026';
  AI_REPLY.nights = null;
  const taxiNotStay = await scanWith();
  assert.equal(taxiNotStay.receiptDate, '2026-12-03', 'hanya kategori Hotel yang digeser ke check-in');
});
