import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getMobileAttendance,
  punchMobileAttendance,
  punchMobileAttendanceWithOutsite,
  assertPunchConfirmed,
} from '../backend/bp-absen-mobile.js';

function makeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const params = new URLSearchParams(String(init.body || ''));
    const call = { url: String(url), method: init.method, params };
    calls.push(call);
    const payload = handler(call, calls.length);
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return {
      ok: true,
      status: 200,
      text: async () => text,
    };
  };
  return { fetchImpl, calls };
}

const CREDS = { username: '30114027', password: 'rahasia' };

test('getMobileAttendance memanggil exec.php dengan komponen & parameter yang benar', async () => {
  const { fetchImpl, calls } = makeFetch(() => ({
    status: 'success',
    data: { STATUS: 'OPENED', TIME_START: '2026-12-15T07:32:54+07:00', LAT_OPEN: -2.93, LON_OPEN: 104.71 },
  }));
  const data = await getMobileAttendance({ ...CREDS, lat: -2.9341389, lon: 104.7170278, fetchImpl });
  assert.equal(data.STATUS, 'OPENED');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/custom\/mobile\/exec\.php$/);
  assert.equal(calls[0].method, 'POST');
  const p = calls[0].params;
  assert.equal(p.get('component'), 'askarasoftbpeasy:home');
  assert.equal(p.get('act'), 'get_attendance');
  assert.equal(p.get('username'), CREDS.username);
  assert.equal(p.get('password'), CREDS.password);
  assert.equal(p.get('lat'), '-2.9341389');
  assert.equal(p.get('long'), '104.7170278');
  assert.ok(p.get('apikey'));
});

test('punchMobileAttendance mengirim mode In/Out dan outsite hanya bila diminta', async () => {
  const { fetchImpl, calls } = makeFetch(() => ({
    status: 'success',
    data: { status: '200', result: 'Clock In Success' },
  }));
  await punchMobileAttendance({ ...CREDS, mode: 'in', lat: -2.934, lon: 104.717, fetchImpl });
  assert.equal(calls[0].params.get('act'), 'do_attendance');
  assert.equal(calls[0].params.get('mode'), 'In');
  assert.equal(calls[0].params.get('outsite'), null);

  await punchMobileAttendance({ ...CREDS, mode: 'out', lat: -2.934, lon: 104.717, fetchImpl });
  assert.equal(calls[1].params.get('mode'), 'Out');

  await punchMobileAttendance({
    ...CREDS,
    mode: 'In',
    lat: -3.2,
    lon: 104.7,
    outsite: true,
    reason: '  Jobsite  PT ABC \n ',
    fetchImpl,
  });
  assert.equal(calls[2].params.get('outsite'), 'true');
  assert.equal(calls[2].params.get('reason'), 'Jobsite PT ABC');
});

test('keterangan On Site ikut dikirim sebagai reason tanpa outsite', async () => {
  const { fetchImpl, calls } = makeFetch(() => ({
    status: 'success',
    data: { status: '200', result: 'Clock In Success' },
  }));
  await punchMobileAttendance({
    ...CREDS,
    mode: 'In',
    lat: -2.934,
    lon: 104.717,
    reason: 'Kantor pusat - administrasi',
    fetchImpl,
  });
  assert.equal(calls[0].params.get('outsite'), null);
  assert.equal(calls[0].params.get('reason'), 'Kantor pusat - administrasi');
});

test('punchMobileAttendanceWithOutsite mengirim ulang dengan outsite=true saat server minta alasan', async () => {
  const { fetchImpl, calls } = makeFetch((call) => {
    if (call.params.get('act') === 'do_attendance' && call.params.get('outsite') !== 'true') {
      return { status: 'success', data: { status: '404', reason: 'Anda berada di luar kantor' } };
    }
    return { status: 'success', data: { status: '200', result: 'Clock In Success' } };
  });
  const res = await punchMobileAttendanceWithOutsite({
    ...CREDS,
    mode: 'In',
    lat: -3.2,
    lon: 104.7,
    report: 'Jobsite pelanggan',
    fetchImpl,
  });
  assert.equal(res.outsiteUsed, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].params.get('outsite'), null);
  assert.equal(calls[1].params.get('outsite'), 'true');
  assert.equal(calls[1].params.get('reason'), 'Jobsite pelanggan');
  assert.equal(calls[1].params.get('mode'), 'In');
});

test('punchMobileAttendanceWithOutsite menolak tanpa keterangan dan tidak memanggil ulang', async () => {
  const { fetchImpl, calls } = makeFetch(() => ({
    status: 'success',
    data: { status: '404', reason: 'Anda berada di luar kantor' },
  }));
  await assert.rejects(
    () => punchMobileAttendanceWithOutsite({ ...CREDS, mode: 'Out', lat: -3.2, lon: 104.7, report: '', fetchImpl }),
    (err) => err.code === 'OUTSITE_REASON_REQUIRED' && err.statusCode === 409,
  );
  assert.equal(calls.length, 1);
});

test('respons bukan JSON menjadi error 502 yang jelas', async () => {
  const { fetchImpl } = makeFetch(() => '<html>error</html>');
  await assert.rejects(
    () => getMobileAttendance({ ...CREDS, lat: -2.934, lon: 104.717, fetchImpl }),
    (err) => err.statusCode === 502 && /bukan JSON/i.test(err.message),
  );
});

test('reason kosong/spasi dianggap sukses, bukan outsite', async () => {
  const { fetchImpl, calls } = makeFetch(() => ({
    status: 'success',
    data: { status: '200', result: 'Clock Out Success', reason: '   ' },
  }));
  const res = await punchMobileAttendanceWithOutsite({
    ...CREDS,
    mode: 'Out',
    lat: -2.934,
    lon: 104.717,
    report: '',
    fetchImpl,
  });
  assert.equal(res.outsiteUsed, false);
  assert.equal(calls.length, 1);
});

test('assertPunchConfirmed memastikan status benar-benar berubah', () => {
  assert.deepEqual(
    assertPunchConfirmed({ action: 'open', after: { STATUS: 'OPENED' } }),
    { confirmed: true, pendingApproval: false },
  );
  assert.deepEqual(
    assertPunchConfirmed({ action: 'close', after: { STATUS: 'CLOSED' } }),
    { confirmed: true, pendingApproval: false },
  );
  assert.deepEqual(
    assertPunchConfirmed({ action: 'open', after: { STATUS: 'OPENED', IN_PROGRESS: true } }),
    { confirmed: true, pendingApproval: true },
  );
  assert.throws(
    () => assertPunchConfirmed({ action: 'open', after: { STATUS: 'CLOSED' }, resultText: 'ditolak' }),
    (err) => err.code === 'PUNCH_NOT_CONFIRMED' && /status masih CLOSED/.test(err.message),
  );
  assert.throws(
    () => assertPunchConfirmed({ action: 'close', after: { STATUS: 'OPENED' } }),
    (err) => err.code === 'PUNCH_NOT_CONFIRMED',
  );
});
