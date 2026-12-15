import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const backend = (name) => pathToFileURL(path.join(root, 'backend', name)).href;

test('pengajuan LOCAL terkirim diadopsi baris ESS; ESS baru di-insert; draft lokal aman', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'st-pengajuan-sync-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  process.env.ST_DB_PATH = path.join(dir, 'test.sqlite');

  const { db, initDatabase } = await import(backend('db.js'));
  const { upsertPengajuanFromEss } = await import(backend('pengajuan-sync.js'));
  initDatabase();
  t.after(() => db.close());

  db.prepare("INSERT INTO users (id, username, fullname, bp_login, nrp, dept) VALUES (3, '00301', 'ROHIM', '00301', '30114027', 'MEKANIK PALEMBANG')").run();
  db.prepare("INSERT INTO users (id, username, fullname, bp_login, nrp) VALUES (4, '00402', 'USER DUA', '00402', '30114099')").run();

  // --- Kasus 1: LOCAL sudah di-submit, lalu ESS mengembalikan pengajuan yang sama
  db.prepare(`
    INSERT INTO pengajuan_st (
      user_id, st_number, pemohon, nrp, dept, start_date, end_date,
      keperluan, customer, lokasi, wo_number, advance_money, notes,
      raw_status, status, source
    ) VALUES (3, '', 'ROHIM', '30114027', 'MEKANIK PALEMBANG', '2026-12-05', '2026-12-19',
      'T/S AFS PT KPP MURATARA', 'PT KALIMANTAN PRIMA PERSADA', 'Lubuklinggau', '', 4937500, 'catatan',
      'Submitted ke Bitrix (Menunggu Approval)', 'PENDING', 'LOCAL')
  `).run();

  const essItem = {
    st_number: 'BP/HC/PST/12/26/10117',
    ess_pengajuan_id: 4230,
    detail_path: '/ess/form_pengajuandinas.php?id=4230',
    pemohon: 'ROHIM',
    nrp: '30114027',
    dept: 'MEKANIK PALEMBANG',
    start_date: '2026-12-05',
    end_date: '2026-12-19',
    keperluan: 'T/S AFS PT KPP MURATARA',
    customer: '',
    lokasi: 'Lubuklinggau',
    raw_status: 'AUTHOR -> SPV/SECT HEAD (NEED CONFIRMATION)',
    status: 'PENDING',
  };

  assert.deepEqual(upsertPengajuanFromEss(3, [essItem]), { inserted: 0, updated: 0, adopted: 1, merged: 0, swept: 0 });

  const rows = db.prepare('SELECT * FROM pengajuan_st WHERE user_id = 3').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, 'BP_ESS');
  assert.equal(rows[0].st_number, 'BP/HC/PST/12/26/10117');
  assert.equal(rows[0].ess_pengajuan_id, 4230);
  assert.equal(rows[0].customer, 'PT KALIMANTAN PRIMA PERSADA'); // data lokal tidak hilang
  assert.equal(rows[0].advance_money, 4937500);
  assert.equal(rows[0].notes, 'catatan');
  assert.equal(rows[0].raw_status, 'AUTHOR -> SPV/SECT HEAD (NEED CONFIRMATION)');

  // Sync berikutnya dengan item ESS yang sama: update di tempat, tetap satu baris.
  assert.deepEqual(
    upsertPengajuanFromEss(3, [{ ...essItem, raw_status: 'AUTHOR -> SPV/SECT HEAD (APPROVED)' }]),
    { inserted: 0, updated: 1, adopted: 0, merged: 0, swept: 0 }
  );
  assert.equal(db.prepare('SELECT COUNT(*) c FROM pengajuan_st WHERE user_id = 3').get().c, 1);
  // Sync berikutnya mengirim customer '' dari ESS — data lokal tidak boleh terhapus.
  const afterResync = db.prepare('SELECT customer, advance_money, raw_status FROM pengajuan_st WHERE user_id = 3').get();
  assert.equal(afterResync.customer, 'PT KALIMANTAN PRIMA PERSADA');
  assert.equal(afterResync.advance_money, 4937500);
  assert.equal(afterResync.raw_status, 'AUTHOR -> SPV/SECT HEAD (APPROVED)');

  // --- Kasus 2: draft lokal tidak boleh diadopsi, ESS baru di-insert
  db.prepare(`
    INSERT INTO pengajuan_st (
      user_id, st_number, pemohon, nrp, start_date, end_date, keperluan,
      raw_status, status, source
    ) VALUES (4, '', 'USER DUA', '30114099', '2026-12-14', '2026-12-20', 'T/S KG15 PT Astra Internasional',
      'Draft Lokal', 'DRAFT', 'LOCAL')
  `).run();

  const essItem2 = {
    st_number: 'BP/HC/PST/12/26/10111', ess_pengajuan_id: 4229,
    detail_path: '/ess/form_pengajuandinas.php?id=4229', pemohon: 'USER DUA', nrp: '30114099', dept: '',
    start_date: '2026-12-14', end_date: '2026-12-20',
    keperluan: 'T/S KG15 PT Astra Internasional', customer: '', lokasi: '',
    raw_status: 'AUTHOR -> SPV/SECT HEAD (NEED CONFIRMATION)', status: 'PENDING',
  };
  assert.deepEqual(upsertPengajuanFromEss(4, [essItem2]), { inserted: 1, updated: 0, adopted: 0, merged: 0, swept: 0 });

  const rows2 = db.prepare('SELECT status, source, st_number FROM pengajuan_st WHERE user_id = 4 ORDER BY id').all();
  assert.equal(rows2.length, 2);
  assert.equal(rows2[0].status, 'DRAFT');
  assert.equal(rows2[0].source, 'LOCAL');
  assert.equal(rows2[1].status, 'PENDING');
  assert.equal(rows2[1].source, 'BP_ESS');

  // --- Kasus 3: baris ESS dan baris LOCAL terkirim sempat sama-sama ada (mis. sync balapan
  //     dengan submit) — sync berikutnya menggabungkan LOCAL ke baris ESS, tidak dobel.
  db.prepare("INSERT INTO users (id, username, fullname, bp_login, nrp) VALUES (5, '00503', 'USER TIGA', '00503', '30114100')").run();
  db.prepare(`
    INSERT INTO pengajuan_st (
      user_id, st_number, ess_pengajuan_id, detail_path, pemohon, nrp, start_date, end_date,
      keperluan, customer, lokasi, raw_status, status, source
    ) VALUES (5, 'BP/HC/PST/12/26/10222', 4300, '/ess/form_pengajuandinas.php?id=4300', 'USER TIGA', '30114100',
      '2026-12-21', '2026-12-23', 'Dinas Uji', '', '', 'AUTHOR -> SPV/SECT HEAD (NEED CONFIRMATION)', 'PENDING', 'BP_ESS')
  `).run();
  db.prepare(`
    INSERT INTO pengajuan_st (
      user_id, st_number, pemohon, nrp, start_date, end_date, keperluan, customer, lokasi,
      advance_money, notes, raw_status, status, source
    ) VALUES (5, '', 'USER TIGA', '30114100', '2026-12-21', '2026-12-23', 'Dinas Uji',
      'PT Uji', 'Lubuklinggau', 250000, 'catatan lokal', 'Submitted ke Bitrix (Menunggu Approval)', 'PENDING', 'LOCAL')
  `).run();
  const essItem3 = {
    st_number: 'BP/HC/PST/12/26/10222', ess_pengajuan_id: 4300,
    detail_path: '/ess/form_pengajuandinas.php?id=4300', pemohon: 'USER TIGA', nrp: '30114100', dept: '',
    start_date: '2026-12-21', end_date: '2026-12-23', keperluan: 'Dinas Uji', customer: '', lokasi: '',
    raw_status: 'AUTHOR -> SPV/SECT HEAD (NEED CONFIRMATION)', status: 'PENDING',
  };
  assert.deepEqual(upsertPengajuanFromEss(5, [essItem3]), { inserted: 0, updated: 1, adopted: 0, merged: 1, swept: 0 });
  const rows3 = db.prepare('SELECT * FROM pengajuan_st WHERE user_id = 5').all();
  assert.equal(rows3.length, 1);
  assert.equal(rows3[0].st_number, 'BP/HC/PST/12/26/10222');
  assert.equal(rows3[0].customer, 'PT Uji');
  assert.equal(rows3[0].advance_money, 250000);
  assert.equal(rows3[0].notes, 'catatan lokal');

  // --- Kasus 4: penjaga akhir (sweep) — baris LOCAL dobel yang tertinggal tetap dibereskan
  //     walau daftar ESS yang masuk kosong.
  db.prepare("INSERT INTO users (id, username, fullname, bp_login, nrp) VALUES (6, '00604', 'USER EMPAT', '00604', '30114101')").run();
  db.prepare(`
    INSERT INTO pengajuan_st (
      user_id, st_number, ess_pengajuan_id, pemohon, nrp, start_date, end_date, keperluan,
      raw_status, status, source
    ) VALUES (6, 'BP/HC/PST/12/26/10333', 4400, 'USER EMPAT', '30114101', '2026-12-27', '2026-12-28',
      'Dinas Sweep', 'AUTHOR -> SPV/SECT HEAD (NEED CONFIRMATION)', 'PENDING', 'BP_ESS')
  `).run();
  db.prepare(`
    INSERT INTO pengajuan_st (
      user_id, st_number, pemohon, nrp, start_date, end_date, keperluan, customer, advance_money,
      raw_status, status, source
    ) VALUES (6, '', 'USER EMPAT', '30114101', '2026-12-27', '2026-12-28', 'Dinas Sweep', 'PT Sweep', 99000,
      'Submitted ke Bitrix (Menunggu Approval)', 'PENDING', 'LOCAL')
  `).run();
  assert.deepEqual(upsertPengajuanFromEss(6, []), { inserted: 0, updated: 0, adopted: 0, merged: 0, swept: 1 });
  const rows4 = db.prepare('SELECT * FROM pengajuan_st WHERE user_id = 6').all();
  assert.equal(rows4.length, 1);
  assert.equal(rows4[0].source, 'BP_ESS');
  assert.equal(rows4[0].customer, 'PT Sweep');
  assert.equal(rows4[0].advance_money, 99000);
});
