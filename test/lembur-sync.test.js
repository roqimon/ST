import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const backend = (name) => pathToFileURL(path.join(root, 'backend', name)).href;

test('lembur LOCAL terkirim diadopsi/digabung ke baris BP_ESS, tidak dobel', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'st-lembur-sync-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  process.env.ST_DB_PATH = path.join(dir, 'test.sqlite');

  const { db, initDatabase } = await import(backend('db.js'));
  const { upsertLemburFromBp } = await import(backend('lembur-sync.js'));
  initDatabase();
  t.after(() => db.close());

  db.prepare("INSERT INTO users (id, username, fullname, bp_login, nrp) VALUES (4, '00402', 'USER DUA', '00402', '30114099')").run();

  const spl = {
    ess_lembur_id: 47880,
    no_registrasi: 'BP/HC/LBR/12/26/10220',
    periode: 'Dec-26',
    status: 'PENDING',
    raw_status: 'AUTHOR -> SPV/SECT HEAD (NEED CONFIRMATION)',
    total_jam: 13.59,
    total_faktor: 27.36,
    items: [
      { work_date: '2026-12-07', day_name: 'Senin', start_time: '17:00', end_time: '18:10', keterangan: 'Hari Kerja' },
      { work_date: '2026-12-08', day_name: 'Selasa', start_time: '17:00', end_time: '21:13', keterangan: 'Hari Kerja' },
      { work_date: '2026-12-09', day_name: 'Rabu', start_time: '17:00', end_time: '17:45', keterangan: 'Hari Kerja' },
    ],
  };

  // --- Kasus 1: LOCAL sudah di-submit (punya no_registrasi), lalu sync BP masuk
  db.prepare(`
    INSERT INTO lembur_requests (id, user_id, periode, title, status, raw_status, source, no_registrasi, total_jam, total_faktor)
    VALUES (6, 4, 'Dec-26', 'Lembur 3 Hari (Dec-26)', 'PENDING', 'Submitted ke BP NET (Menunggu Approval)',
      'LOCAL', 'BP/HC/LBR/12/26/10220', 13.59, 27.36)
  `).run();
  db.prepare("INSERT INTO lembur_items (lembur_id, user_id, work_date, start_time, end_time, duration_minutes, keperluan) VALUES (6, 4, '2026-12-07', '17:00', '18:10', 70, 'Lembur')").run();

  assert.deepEqual(upsertLemburFromBp(4, [spl]), { inserted: 0, updated: 0, adopted: 1, swept: 0 });
  const rows = db.prepare('SELECT id, source, ess_lembur_id FROM lembur_requests WHERE user_id = 4').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, 'BP_ESS');
  assert.equal(rows[0].ess_lembur_id, 47880);
  const row = db.prepare('SELECT * FROM lembur_requests WHERE user_id = 4').get();
  assert.equal(row.title, 'Lembur 3 Hari (Dec-26)', 'judul lokal dipertahankan');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM lembur_items WHERE lembur_id = ?').get(row.id).c, 3);

  // --- Kasus 2: baris BP_ESS sudah terlanjur ada + baris LOCAL dobel (kasus prod)
  db.prepare("INSERT INTO users (id, username, fullname, bp_login, nrp) VALUES (7, '00705', 'USER LIMA', '00705', '30114105')").run();
  db.prepare(`
    INSERT INTO lembur_requests (id, user_id, periode, title, status, raw_status, source, ess_lembur_id, no_registrasi, total_jam, total_faktor)
    VALUES (9, 7, 'Dec-26', 'BP/HC/LBR/12/26/10220 (3 hari)', 'PENDING', 'AUTHOR -> SPV/SECT HEAD (NEED CONFIRMATION)',
      'BP_ESS', 47880, 'BP/HC/LBR/12/26/10220', 13.59, 27.36)
  `).run();
  db.prepare(`
    INSERT INTO lembur_requests (id, user_id, periode, title, status, raw_status, source, no_registrasi, total_jam, total_faktor)
    VALUES (10, 7, 'Dec-26', 'Lembur dobel', 'PENDING', 'Submitted ke BP NET (Menunggu Approval)',
      'LOCAL', 'BP/HC/LBR/12/26/10220', 13.59, 27.36)
  `).run();
  db.prepare("INSERT INTO lembur_jobs (lembur_id, user_id, status, auto_submit) VALUES (10, 7, 'completed', 1)").run();

  assert.deepEqual(upsertLemburFromBp(7, [spl]), { inserted: 0, updated: 1, adopted: 0, swept: 1 });
  const after = db.prepare('SELECT id, source FROM lembur_requests WHERE user_id = 7').all();
  assert.equal(after.length, 1);
  assert.equal(after[0].source, 'BP_ESS');
  assert.equal(after[0].id, 9);
  assert.equal(db.prepare('SELECT lembur_id FROM lembur_jobs WHERE user_id = 7').get().lembur_id, 9, 'riwayat job ikut pindah ke baris yang dipertahankan');
});
