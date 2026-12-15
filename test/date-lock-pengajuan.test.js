import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const backend = (name) => pathToFileURL(path.join(root, 'backend', name)).href;

test('pengajuan ST aktif ikut mengunci tanggal (approved/pending), draft/ditolak tidak', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'st-date-lock-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  process.env.ST_DB_PATH = path.join(dir, 'test.sqlite');

  const { db, initDatabase } = await import(backend('db.js'));
  const { checkDateOverlap, getOccupiedRanges } = await import(backend('date-lock.js'));
  initDatabase();
  t.after(() => db.close());

  db.prepare("INSERT INTO users (id, username, fullname, bp_login, nrp, dept) VALUES (3, '00301', 'ROHIM', '30114027', '30114027', 'MEKANIK PALEMBANG')").run();
  db.prepare("INSERT INTO users (id, username, fullname, bp_login, nrp) VALUES (4, '00402', 'USER DUA', '30114099', '30114099')").run();

  const insPeng = (userId, nrp, stNumber, start, end, status, source = 'BP_ESS') => db.prepare(`
    INSERT INTO pengajuan_st (user_id, st_number, pemohon, nrp, start_date, end_date, keperluan, raw_status, status, source)
    VALUES (?, ?, 'P', ?, ?, ?, 'Dinas', ?, ?, ?)
  `).run(userId, stNumber, nrp, start, end, `raw ${status}`, status, source);

  // Pengajuan APPROVED dari ESS, belum ada baris surat_tugas (kasus 5-19 Des 2026)
  insPeng(3, '30114027', 'BP/HC/PST/12/26/10117', '2026-12-05', '2026-12-19', 'APPROVED');
  assert.equal(checkDateOverlap(3, '2026-12-05', '2026-12-19')?.st_number, 'BP/HC/PST/12/26/10117');
  assert.equal(checkDateOverlap(3, '2026-12-10', '2026-12-12')?.kind, 'pengajuan');
  assert.equal(checkDateOverlap(3, '2026-12-20', '2026-12-22'), null);
  assert.equal(getOccupiedRanges(3).some((r) => r.kind === 'pengajuan' && r.start_date === '2026-12-05'), true);

  // PENDING juga mengunci
  insPeng(4, '30114099', 'BP/HC/PST/12/26/10222', '2026-12-21', '2026-12-23', 'PENDING');
  assert.equal(checkDateOverlap(4, '2026-12-22', '2026-12-22')?.st_number, 'BP/HC/PST/12/26/10222');

  // DRAFT lokal, DECLINED, CANCELED tidak mengunci
  insPeng(4, '30114099', '', '2026-12-24', '2026-12-25', 'DRAFT', 'LOCAL');
  insPeng(4, '30114099', 'BP/HC/PST/12/26/10230', '2026-12-26', '2026-12-27', 'DECLINED');
  insPeng(4, '30114099', 'BP/HC/PST/12/26/10231', '2026-12-28', '2026-12-29', 'CANCELED');
  assert.equal(checkDateOverlap(4, '2026-12-24', '2026-12-29'), null);

  // Pending lokal tanpa nomor ST tetap mengunci dengan label fallback
  db.prepare(`
    INSERT INTO pengajuan_st (user_id, st_number, pemohon, nrp, start_date, end_date, keperluan, raw_status, status, source)
    VALUES (4, '', 'USER DUA', '30114099', '2027-01-02', '2027-01-03', 'Dinas Lokal', 'Submitted', 'PENDING', 'LOCAL')
  `).run();
  const localOverlap = checkDateOverlap(4, '2027-01-03', '2027-01-04');
  assert.equal(localOverlap?.kind, 'pengajuan');
  assert.match(localOverlap.st_number, /^Pengajuan #/);

  // ST yang berasal dari pengajuan yang sama: saat extend/edit ST itu sendiri, pengajuannya ikut dikecualikan
  const stRes = db.prepare(`
    INSERT INTO surat_tugas (user_id, st_number, title, start_date, end_date, status, raw_status, bp_owner_verified)
    VALUES (3, 'BP/HC/PST/12/26/10117', 'T/S', '2026-12-05', '2026-12-19', 'ACTIVE', 'APPROVED', 1)
  `).run();
  const stId = Number(stRes.lastInsertRowid);
  assert.equal(checkDateOverlap(3, '2026-12-05', '2026-12-25', stId), null);
  // membuat ST baru dari nomor pengajuan yang sama tidak diblokir oleh pengajuan itu sendiri
  assert.equal(checkDateOverlap(4, '2026-12-21', '2026-12-23', null, 'BP/HC/PST/12/26/10222'), null);
  // nomor ST lain tidak ikut dikecualikan
  assert.equal(checkDateOverlap(4, '2026-12-21', '2026-12-23', null, 'BP/HC/PST/12/26/99999')?.kind, 'pengajuan');
});
