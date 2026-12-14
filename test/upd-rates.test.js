import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  resolveUpdRates,
  saveUserRates,
  clearUserRates,
  saveRates,
  clearRates,
  parseRatePair,
  normalizeRate,
} from '../backend/upd-rates.js';

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE upd_rates (
      scope TEXT NOT NULL CHECK (scope IN ('company', 'branch', 'user')),
      ref TEXT NOT NULL DEFAULT '',
      daily INTEGER NOT NULL,
      overnight INTEGER NOT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_by INTEGER,
      PRIMARY KEY (scope, ref)
    );
  `);
  return db;
}

test('standar perusahaan dipakai bila tidak ada tarif cabang/karyawan', () => {
  const db = makeDb();
  db.prepare("INSERT INTO upd_rates (scope, ref, daily, overnight) VALUES ('company', '', 79500, 132500)").run();
  const r = resolveUpdRates(db, { id: 7, dept: 'MEKANIK PALEMBANG' });
  assert.equal(r.source, 'company');
  assert.equal(r.daily, 79500);
  assert.equal(r.overnight, 132500);
});

test('tarif cabang menimpa perusahaan, tarif karyawan menimpa cabang', () => {
  const db = makeDb();
  db.prepare("INSERT INTO upd_rates (scope, ref, daily, overnight) VALUES ('company', '', 79500, 132500)").run();
  db.prepare("INSERT INTO upd_rates (scope, ref, daily, overnight) VALUES ('branch', 'MEKANIK PALEMBANG', 90000, 150000)").run();

  const branchOnly = resolveUpdRates(db, { id: 7, dept: 'MEKANIK PALEMBANG' });
  assert.equal(branchOnly.source, 'branch');
  assert.equal(branchOnly.overnight, 150000);

  db.prepare("INSERT INTO upd_rates (scope, ref, daily, overnight) VALUES ('user', '7', 88000, 145000)").run();
  const userRate = resolveUpdRates(db, { id: 7, dept: 'MEKANIK PALEMBANG' });
  assert.equal(userRate.source, 'user');
  assert.equal(userRate.overnight, 145000);

  const otherUser = resolveUpdRates(db, { id: 8, dept: 'MEKANIK PALEMBANG' });
  assert.equal(otherUser.source, 'branch');
  assert.equal(otherUser.overnight, 150000);

  const otherBranch = resolveUpdRates(db, { id: 9, dept: 'ADMINISTRATION DEPARTMENT' });
  assert.equal(otherBranch.source, 'company');
  assert.equal(otherBranch.overnight, 132500);
});

test('saveUserRates menyimpan dan clearUserRates mengembalikan ke lapisan di atasnya', () => {
  const db = makeDb();
  db.prepare("INSERT INTO upd_rates (scope, ref, daily, overnight) VALUES ('company', '', 79500, 132500)").run();
  db.prepare("INSERT INTO upd_rates (scope, ref, daily, overnight) VALUES ('branch', 'MEKANIK PALEMBANG', 90000, 150000)").run();

  const saved = saveUserRates(db, 12, { daily: 100000, overnight: 175000 }, 12);
  assert.equal(saved.source, 'user');
  assert.equal(saved.daily, 100000);

  const again = saveUserRates(db, 12, { daily: 110000, overnight: 180000 }, 12);
  assert.equal(again.daily, 110000);

  clearUserRates(db, 12);
  const after = resolveUpdRates(db, { id: 12, dept: 'MEKANIK PALEMBANG' });
  assert.equal(after.source, 'branch');
  assert.equal(after.daily, 90000);
});

test('parseRatePair menolak nilai kosong, negatif, dan di luar batas', () => {
  assert.deepEqual(parseRatePair('79.500', '132.500'), { daily: 79500, overnight: 132500 });
  assert.deepEqual(parseRatePair(100000, '150000'), { daily: 100000, overnight: 150000 });
  assert.equal(parseRatePair('', 132500), null);
  assert.equal(parseRatePair(-5000, 132500), null);
  assert.equal(parseRatePair(500, 132500), null);
  assert.equal(parseRatePair(100000, 999999999999), null);
  assert.equal(parseRatePair('abc', 132500), null);
});

test('normalizeRate membulatkan angka dan menolak sampah', () => {
  assert.equal(normalizeRate('Rp 79.500'), 79500);
  assert.equal(normalizeRate(132500.4), 132500);
  assert.equal(normalizeRate(null), null);
  assert.equal(normalizeRate('0'), null);
});

test('lapisan cabang dan perusahaan bisa diatur terpisah lalu dihapus', () => {
  const db = makeDb();
  saveRates(db, 'company', '', { daily: 80000, overnight: 135000 });
  saveRates(db, 'branch', 'ADMINISTRATION DEPARTMENT', { daily: 87000, overnight: 145000 });

  const branchUser = resolveUpdRates(db, { id: 3, dept: 'ADMINISTRATION DEPARTMENT' });
  assert.equal(branchUser.source, 'branch');
  assert.equal(branchUser.daily, 87000);

  const otherBranch = resolveUpdRates(db, { id: 4, dept: 'MEKANIK PALEMBANG' });
  assert.equal(otherBranch.source, 'company');
  assert.equal(otherBranch.daily, 80000);

  clearRates(db, 'branch', 'ADMINISTRATION DEPARTMENT');
  const afterClear = resolveUpdRates(db, { id: 3, dept: 'ADMINISTRATION DEPARTMENT' });
  assert.equal(afterClear.source, 'company');
  assert.equal(afterClear.overnight, 135000);

  saveRates(db, 'company', '', { daily: 91000, overnight: 155000 });
  const updated = resolveUpdRates(db, { id: 3, dept: 'ADMINISTRATION DEPARTMENT' });
  assert.equal(updated.daily, 91000);
});
