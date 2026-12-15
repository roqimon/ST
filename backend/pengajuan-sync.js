import { db } from './db.js';

/**
 * Upsert daftar pengajuan ST hasil tarikan ESS (/ess/list_pengajuandinas.php).
 *
 * Satu pengajuan yang diajukan dari aplikasi mula-mula tersimpan sebagai baris LOCAL
 * (status PENDING, st_number kosong) lalu beberapa detik kemudian muncul di ESS dengan
 * nomor ST + ess_pengajuan_id. Karena sync sebelumnya hanya mencocokkan
 * `st_number + source='BP_ESS'`, baris ESS itu ditambahkan sebagai baris BARU sehingga
 * pengajuan yang sama tampil dobel di daftar Menunggu.
 *
 * Di sini baris LOCAL yang sudah di-submit (bukan DRAFT) dengan periode + keperluan yang
 * sama diadopsi menjadi baris BP_ESS: satu baris, nomor ST terisi, data lokal (customer,
 * lokasi, uang muka, catatan) tetap dipertahankan.
 */
export function upsertPengajuanFromEss(userId, pengajuanList) {
  const summary = { inserted: 0, updated: 0, adopted: 0, merged: 0, swept: 0 };
  if (!Array.isArray(pengajuanList) || pengajuanList.length === 0) {
    summary.swept = reconcileLocalDuplicates(userId);
    if (summary.swept > 0) {
      console.warn(`[PengajuanSync] user ${userId}: ${summary.swept} baris lokal dobel dibereskan (sweep)`);
    }
    return summary;
  }

  const checkEssStmt = db.prepare(
    "SELECT id FROM pengajuan_st WHERE user_id = ? AND st_number = ? AND source = 'BP_ESS'"
  );
  const findLocalStmt = db.prepare(`
    SELECT id FROM pengajuan_st
    WHERE user_id = ?
      AND COALESCE(source, 'LOCAL') = 'LOCAL'
      AND status = 'PENDING'
      AND COALESCE(st_number, '') = ''
      AND start_date = ?
      AND end_date = ?
      AND lower(trim(COALESCE(keperluan, ''))) = lower(trim(?))
    ORDER BY id ASC
    LIMIT 1
  `);
  const insPengStmt = db.prepare(`
    INSERT INTO pengajuan_st (
      user_id, st_number, ess_pengajuan_id, detail_path, pemohon, nrp, dept,
      start_date, end_date, keperluan, customer, lokasi, raw_status, status, source, synced_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BP_ESS', CURRENT_TIMESTAMP)
  `);
  const updPengStmt = db.prepare(`
    UPDATE pengajuan_st
    SET ess_pengajuan_id = COALESCE(?, ess_pengajuan_id),
        detail_path = COALESCE(NULLIF(?, ''), detail_path),
        pemohon = COALESCE(NULLIF(?, ''), pemohon),
        nrp = COALESCE(NULLIF(?, ''), nrp),
        dept = COALESCE(NULLIF(?, ''), dept),
        start_date = ?, end_date = ?,
        keperluan = COALESCE(NULLIF(?, ''), keperluan),
        customer = COALESCE(NULLIF(?, ''), customer),
        lokasi = COALESCE(NULLIF(?, ''), lokasi),
        raw_status = ?, status = ?, synced_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);
  const adoptLocalStmt = db.prepare(`
    UPDATE pengajuan_st
    SET source = 'BP_ESS',
        st_number = ?,
        ess_pengajuan_id = COALESCE(?, ess_pengajuan_id),
        detail_path = COALESCE(NULLIF(?, ''), detail_path),
        pemohon = COALESCE(NULLIF(?, ''), pemohon),
        nrp = COALESCE(NULLIF(?, ''), nrp),
        dept = COALESCE(NULLIF(?, ''), dept),
        start_date = ?, end_date = ?,
        keperluan = COALESCE(NULLIF(?, ''), keperluan),
        customer = COALESCE(NULLIF(?, ''), customer),
        lokasi = COALESCE(NULLIF(?, ''), lokasi),
        raw_status = ?, status = ?,
        synced_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);
  // Sisa baris LOCAL terkirim yang masih tertinggal untuk pengajuan yang sama
  // (mis. sync berjalan saat baris lokal belum sempat berubah jadi PENDING).
  const findLeftoverLocalStmt = db.prepare(`
    SELECT id, pemohon, nrp, dept, customer, lokasi, wo_number, advance_money, notes, extra_fields_json
    FROM pengajuan_st
    WHERE user_id = ?
      AND COALESCE(source, 'LOCAL') = 'LOCAL'
      AND status = 'PENDING'
      AND COALESCE(st_number, '') = ''
      AND start_date = ?
      AND end_date = ?
      AND lower(trim(COALESCE(keperluan, ''))) = lower(trim(?))
      AND id != ?
  `);
  const mergeLeftoverStmt = db.prepare(`
    UPDATE pengajuan_st
    SET pemohon = COALESCE(NULLIF(pemohon, ''), ?),
        nrp = COALESCE(NULLIF(nrp, ''), ?),
        dept = COALESCE(NULLIF(dept, ''), ?),
        customer = COALESCE(NULLIF(customer, ''), ?),
        lokasi = COALESCE(NULLIF(lokasi, ''), ?),
        wo_number = COALESCE(NULLIF(wo_number, ''), ?),
        advance_money = CASE WHEN COALESCE(advance_money, 0) = 0 THEN ? ELSE advance_money END,
        notes = COALESCE(NULLIF(notes, ''), ?),
        extra_fields_json = COALESCE(extra_fields_json, ?),
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);
  const deleteLeftoverStmt = db.prepare('DELETE FROM pengajuan_st WHERE id = ?');

  function mergeLeftoverLocals(userId, keptId, p) {
    const leftovers = findLeftoverLocalStmt.all(
      userId, p.start_date, p.end_date, p.keperluan || 'Dinas Lapangan', keptId
    );
    for (const l of leftovers) {
      mergeLeftoverStmt.run(
        l.pemohon || '', l.nrp || '', l.dept || '',
        l.customer || '', l.lokasi || '', l.wo_number || '',
        Number(l.advance_money) || 0, l.notes || '', l.extra_fields_json || null,
        keptId
      );
      deleteLeftoverStmt.run(l.id);
    }
    return leftovers.length;
  }

  for (const p of pengajuanList) {
    if (!p?.st_number || !p.start_date || !p.end_date) continue;
    const keperluan = p.keperluan || 'Dinas Lapangan';
    const item = { ...p, keperluan };

    const existing = checkEssStmt.get(userId, p.st_number);
    if (existing) {
      updPengStmt.run(
        p.ess_pengajuan_id || null,
        p.detail_path || '',
        p.pemohon || '',
        p.nrp || '',
        p.dept || '',
        p.start_date,
        p.end_date,
        keperluan,
        p.customer || '',
        p.lokasi || '',
        p.raw_status || 'Menunggu Approval',
        p.status || 'PENDING',
        existing.id
      );
      summary.updated++;
      summary.merged += mergeLeftoverLocals(userId, existing.id, item);
      continue;
    }

    // Jangan bikin baris kedua untuk pengajuan yang sudah ada sebagai baris LOCAL terkirim.
    const localRow = findLocalStmt.get(userId, p.start_date, p.end_date, keperluan);
    if (localRow) {
      adoptLocalStmt.run(
        p.st_number,
        p.ess_pengajuan_id || null,
        p.detail_path || '',
        p.pemohon || '',
        p.nrp || '',
        p.dept || '',
        p.start_date,
        p.end_date,
        keperluan,
        p.customer || '',
        p.lokasi || '',
        p.raw_status || 'Menunggu Approval',
        p.status || 'PENDING',
        localRow.id
      );
      summary.adopted++;
      summary.merged += mergeLeftoverLocals(userId, localRow.id, item);
      continue;
    }

    insPengStmt.run(
      userId,
      p.st_number,
      p.ess_pengajuan_id || null,
      p.detail_path || '',
      p.pemohon || '',
      p.nrp || '',
      p.dept || '',
      p.start_date,
      p.end_date,
      keperluan,
      p.customer || '',
      p.lokasi || '',
      p.raw_status || 'Menunggu Approval',
      p.status || 'PENDING'
    );
    summary.inserted++;
  }

  // Penjaga terakhir: bila masih ada baris LOCAL terkirim yang menduplikasi baris ESS
  // (apa pun jalur sync-nya), gabungkan ke baris ESS lalu hapus baris lokalnya.
  summary.swept = reconcileLocalDuplicates(userId);

  if (summary.adopted > 0 || summary.merged > 0 || summary.swept > 0) {
    console.warn(`[PengajuanSync] user ${userId}: duplikat lokal dibereskan (adopted=${summary.adopted}, merged=${summary.merged}, swept=${summary.swept})`);
  }
  if (summary.inserted || summary.updated || summary.adopted || summary.merged || summary.swept) {
    console.log(`[PengajuanSync] user ${userId}: inserted=${summary.inserted} updated=${summary.updated} adopted=${summary.adopted} merged=${summary.merged} swept=${summary.swept}`);
  }
  return summary;
}

/**
 * Sapu baris LOCAL berstatus PENDING tanpa nomor ST yang periodenya sama dengan
 * baris BP_ESS milik user yang sama: pindahkan field lokal yang belum ada lalu hapus.
 * Dua baris BP_ESS berbeda nomor ST sengaja TIDAK disentuh (bisa pengajuan ulang).
 */
export function reconcileLocalDuplicates(userId) {
  const locals = db.prepare(`
    SELECT id, pemohon, nrp, dept, customer, lokasi, wo_number, advance_money, notes,
           extra_fields_json, start_date, end_date, keperluan
    FROM pengajuan_st
    WHERE user_id = ?
      AND COALESCE(source, 'LOCAL') = 'LOCAL'
      AND status = 'PENDING'
      AND COALESCE(st_number, '') = ''
  `).all(userId);
  if (locals.length === 0) return 0;

  const findEss = db.prepare(`
    SELECT id FROM pengajuan_st
    WHERE user_id = ? AND source = 'BP_ESS'
      AND start_date = ? AND end_date = ?
      AND lower(trim(COALESCE(keperluan, ''))) = lower(trim(?))
    ORDER BY id DESC LIMIT 1
  `);
  const mergeInto = db.prepare(`
    UPDATE pengajuan_st
    SET pemohon = COALESCE(NULLIF(pemohon, ''), ?),
        nrp = COALESCE(NULLIF(nrp, ''), ?),
        dept = COALESCE(NULLIF(dept, ''), ?),
        customer = COALESCE(NULLIF(customer, ''), ?),
        lokasi = COALESCE(NULLIF(lokasi, ''), ?),
        wo_number = COALESCE(NULLIF(wo_number, ''), ?),
        advance_money = CASE WHEN COALESCE(advance_money, 0) = 0 THEN ? ELSE advance_money END,
        notes = COALESCE(NULLIF(notes, ''), ?),
        extra_fields_json = COALESCE(extra_fields_json, ?),
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);
  const delLocal = db.prepare('DELETE FROM pengajuan_st WHERE id = ?');

  let removed = 0;
  for (const l of locals) {
    const ess = findEss.get(userId, l.start_date, l.end_date, l.keperluan || 'Dinas Lapangan');
    if (!ess) continue;
    mergeInto.run(
      l.pemohon || '', l.nrp || '', l.dept || '',
      l.customer || '', l.lokasi || '', l.wo_number || '',
      Number(l.advance_money) || 0, l.notes || '', l.extra_fields_json || null,
      ess.id
    );
    delLocal.run(l.id);
    removed++;
  }
  return removed;
}
