import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  API_KEY_PROVIDERS,
  parseApiKeys,
  maskApiKey,
  fingerprintApiKey,
  readDropinKeys,
  readEnvKeys,
  providerKeys,
  normalizeCustomBase,
  parseModelList,
  isConfirmAccepted,
  writeRequest,
  readResult,
  ensureApiKeyTable,
} from '../backend/api-key.js';

test('parseApiKeys memisah koma/spasi, membuang duplikat dan format salah', () => {
  const key = 'tg-personal-abcdef1234567890abcdef1234567890xyz';
  const out = parseApiKeys(`  ${key} , ${key}\n pendek `, true);
  assert.deepEqual(out.keys, [key]);
  assert.deepEqual(out.invalid, ['pendek']);
});

test('parseApiKeys hanya mengambil satu key untuk provider non-multiple', () => {
  const a = 'sk-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const b = 'sk-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  assert.deepEqual(parseApiKeys(`${a} ${b}`, false).keys, [a]);
});

test('maskApiKey menyembunyikan bagian tengah', () => {
  const masked = maskApiKey('tg-personal-b9dcaab4471180-X079ve6EBxYnltaZP_roHDRXqkJ8qKccKSvegZQ55v4');
  assert.ok(masked.startsWith('tg-personal-b9dc'));
  assert.ok(masked.endsWith('ZQ55v4'));
  assert.ok(!masked.includes('YnltaZP'));
});

test('fingerprintApiKey stabil dan pendek', () => {
  const a = fingerprintApiKey('kunci-contoh-panjang-1234567890');
  assert.equal(a, fingerprintApiKey('kunci-contoh-panjang-1234567890'));
  assert.equal(a.length, 8);
  assert.notEqual(a, fingerprintApiKey('kunci-contoh-panjang-0987654321'));
});

test('provider registry memuat empat pilihan dengan Fenrir sebagai proxy dan default UI', () => {
  assert.deepEqual(Object.keys(API_KEY_PROVIDERS), ['fenrir', 'sumopod', 'appverse', 'custom']);
  assert.equal(API_KEY_PROVIDERS.fenrir.kind, 'proxy');
  assert.equal(API_KEY_PROVIDERS.sumopod.envVar, 'HERMES_CUSTOM_AI_SUMOPOD_COM_FEDEBA75_API_KEY');
  assert.equal(API_KEY_PROVIDERS.appverse.envVar, 'HERMES_PROVIDER_APPVERSE_API_KEY');
  assert.equal(API_KEY_PROVIDERS.custom.kind, 'custom');
});

test('readDropinKeys membaca daftar key dari drop-in systemd', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-apikey-'));
  const file = path.join(dir, '30-keys.conf');
  fs.writeFileSync(file, [
    '[Service]',
    'Environment="ONI_RATE_PER_MIN=29"',
    'Environment="ONI_API_KEYS=kunci-satu-panjang-1234567890,kunci-dua-panjang-1234567890"',
    '',
  ].join('\n'));
  assert.deepEqual(readDropinKeys(file), ['kunci-satu-panjang-1234567890', 'kunci-dua-panjang-1234567890']);
  assert.deepEqual(readDropinKeys(path.join(dir, 'tidak-ada.conf')), []);
});

test('readEnvKeys membaca variabel .env tanpa tanda kutip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-env-'));
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, 'LAIN=1\nHERMES_PROVIDER_APPVERSE_API_KEY="kunci-appverse-panjang-1234"\n');
  assert.deepEqual(readEnvKeys(file, 'HERMES_PROVIDER_APPVERSE_API_KEY'), ['kunci-appverse-panjang-1234']);
  assert.deepEqual(readEnvKeys(file, 'TIDAK_ADA'), []);
});

test('providerKeys memilih sumber sesuai jenis provider', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-pick-'));
  const dropin = path.join(dir, '30-keys.conf');
  const envFile = path.join(dir, '.env');
  fs.writeFileSync(dropin, 'Environment="ONI_API_KEYS=kunci-fenrir-panjang-1234567890"\n');
  fs.writeFileSync(envFile, 'HERMES_PROVIDER_APPVERSE_API_KEY=kunci-appverse-panjang-1234\n');
  const paths = { dropin, envFile };
  assert.deepEqual(providerKeys(API_KEY_PROVIDERS.fenrir, paths), ['kunci-fenrir-panjang-1234567890']);
  assert.deepEqual(providerKeys(API_KEY_PROVIDERS.appverse, paths), ['kunci-appverse-panjang-1234']);
});

test('writeRequest + readResult hanya mengembalikan hasil dengan id yang sama', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-req-'));
  const target = writeRequest(dir, { id: 'req-1', provider: 'fenrir', keys: ['x'.repeat(30)] });
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  assert.equal(readResult(dir, 'req-1'), null);
  fs.writeFileSync(path.join(dir, 'pending-key.result.json'), JSON.stringify({ id: 'req-1', ok: true }));
  assert.deepEqual(readResult(dir, 'req-1'), { id: 'req-1', ok: true });
  assert.equal(readResult(dir, 'req-2'), null);
});

test('isConfirmAccepted menerima z, Z, dan titik-titik minimal dua', () => {
  assert.equal(isConfirmAccepted('z', 'z'), true);
  assert.equal(isConfirmAccepted(' Z ', 'z'), true);
  assert.equal(isConfirmAccepted('...', 'z'), true);
  assert.equal(isConfirmAccepted('.........', 'z'), true);
  assert.equal(isConfirmAccepted('.', 'z'), false);
  assert.equal(isConfirmAccepted('zz', 'z'), false);
  assert.equal(isConfirmAccepted('', 'z'), false);
  assert.equal(isConfirmAccepted(null, 'z'), false);
});

test('normalizeCustomBase memakai URL apa adanya dan menambah /v1 hanya untuk host', () => {
  assert.equal(normalizeCustomBase('https://oni.lio.id/v1'), 'https://oni.lio.id/v1');
  assert.equal(normalizeCustomBase('https://oni.lio.id/v1/'), 'https://oni.lio.id/v1');
  assert.equal(normalizeCustomBase('https://api.contoh.id'), 'https://api.contoh.id/v1');
  assert.equal(normalizeCustomBase('https://api.contoh.id/'), 'https://api.contoh.id/v1');
  assert.equal(normalizeCustomBase('https://api.contoh.id/openai/v1'), 'https://api.contoh.id/openai/v1');
  assert.throws(() => normalizeCustomBase('oni.lio.id/v1'), /http/);
  assert.throws(() => normalizeCustomBase(''), /http/);
});

test('parseModelList menerima bentuk data/models/array dan membuang duplikat', () => {
  assert.deepEqual(
    parseModelList({ object: 'list', data: [{ id: 'a' }, { id: 'b' }, { id: 'a' }] }),
    ['a', 'b'],
  );
  assert.deepEqual(parseModelList({ models: [{ name: 'x' }, 'y'] }), ['x', 'y']);
  assert.deepEqual(parseModelList(['p', { model: 'q' }]), ['p', 'q']);
  assert.deepEqual(parseModelList({}), []);
  assert.deepEqual(parseModelList(null), []);
});

test('ensureApiKeyTable membuat tabel log tanpa menyimpan key', () => {
  const db = new DatabaseSync(':memory:');
  ensureApiKeyTable(db);
  const columns = db.prepare('PRAGMA table_info(api_key_log)').all().map((c) => c.name);
  assert.deepEqual(columns, ['id', 'user_id', 'username', 'provider', 'result', 'detail', 'created_at']);
  db.prepare('INSERT INTO api_key_log (user_id, username, provider, result, detail) VALUES (?, ?, ?, ?, ?)')
    .run(3, '30114027', 'fenrir', 'ok', 'Fenrir · tg-personal-b9dc…ZQ55v4 · tersimpan');
  const row = db.prepare('SELECT COUNT(*) AS n FROM api_key_log').get();
  assert.equal(Number(row.n), 1);
});
