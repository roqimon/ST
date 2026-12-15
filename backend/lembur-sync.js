import { db } from './db.js';

/**
 * Upsert riwayat SPL lembur dari BP NET (/ess history lembur).
 *
 * Kasus yang sama dengan pengajuan ST: lembur yang di-submit dari aplikasi
 * tersimpan sebagai baris LOCAL berisi no_registrasi hasil submit, lalu sync BP
 * mencocokkan hanya `source='BP_ESS' AND ess_lembur_id` sehingga pengajuan yang
 * sama ditambahkan sebagai baris BP_ESS kedua (tampil dobel di daftar Lembur).
 *
 * Di sini baris LOCAL PENDING dengan no_registrasi yang sama diadopsi menjadi
 * baris BP_ESS; sisa baris LOCAL dobel dibereskan oleh reconcileLocalLemburDuplicates.
 */
export function upsertLemburFromBp(userId, splList) {
  const summary = { inserted: 0, updated: 0, adopted: 0, swept: 0 };
  if (!Array.isArray(splList) || splList.length === 0) {
    summary.swept = reconcileLocalLemburDuplicates(userId);
    if (summary.swept > 0) {
      console.warn(`[LemburSync] user ${userId}: ${summary.swept} baris lokal dobel dibereskan (sweep)`);
    }
    return summary;
  }

  const findEssById = db.prepare(
    "SELECT id FROM lembur_requests WHERE user_id = ? AND source = 'BP_ESS' AND ess_lembur_id = ? LIMIT 1"
  );
  const findEssByReg = db.prepare(
    "SELECT id FROM lembur_requests WHERE user_id = ? AND source = 'BP_ESS' AND no_registrasi = ? AND no_registrasi <> '' LIMIT 1"
  );
  const findLocalByReg = db.prepare(`
    SELECT id, title FROM lembur_requests
    WHERE user_id = ?
      AND COALESCE(source, 'LOCAL') = 'LOCAL'
      AND status = 'PENDING'
      AND COALESCE(ess_lembur_id, 0) = 0
      AND no_registrasi = ? AND no_registrasi <> ''
    ORDER BY id ASC LIMIT 1
  `);
  const insertReq = db.prepare(`
    INSERT INTO lembur_requests (
      user_id, periode, title, status, raw_status, source,
      ess_lembur_id, no_registrasi, total_jam, total_faktor, bp_owner_verified, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'BP_ESS', ?, ?, ?, ?, 1, CURRENT_TIMESTAMP)
  `);
  const updateReq = db.prepare(`
    UPDATE lembur_requests
    SET periode = ?, title = ?, status = ?, raw_status = ?, no_registrasi = ?,
        ess_lembur_id = COALESCE(?, ess_lembur_id), bp_owner_verified = 1,
        total_jam = ?, total_faktor = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);
  const adoptReq = db.prepare(`
    UPDATE lembur_requests
    SET source = 'BP_ESS', ess_lembur_id = COALESCE(?, ess_lembur_id),
        no_registrasi = ?, periode = COALESCE(NULLIF(?, ''), periode),
        title = CASE WHEN COALESCE(title, '') = '' THEN ? ELSE title END,
        status = ?, raw_status = ?, bp_owner_verified = 1,
        total_jam = CASE WHEN ? > 0 THEN ? ELSE total_jam END,
        total_faktor = CASE WHEN ? > 0 THEN ? ELSE total_faktor END,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);

  const deleteItems = db.prepare('DELETE FROM lembur_items WHERE lembur_id = ?');
  const insItem = db.prepare(`
    INSERT INTO lembur_items (
      lembur_id, user_id, work_date, day_name, keterangan,
      start_time, end_time, duration_minutes, wo_number, keperluan,
      source_clock_in, source_clock_out
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  function replaceItems(lemburId, items) {
    deleteItems.run(lemburId);
    for (const it of items) {
      insItem.run(
        lemburId, userId, it.work_date, it.day_name, it.keterangan,
        it.start_time, it.end_time, it.duration_minutes, it.wo_number, it.keperluan,
        it.source_clock_in, it.source_clock_out
      );
    }
  }

  for (const spl of splList) {
    const noReg = String(spl.no_registrasi || '').trim();
    const periode = spl.periode || '';
    const title = `${noReg} (${spl.items?.length || 0} hari)`;
    const totalJam = Number(spl.total_jam || 0);
    const totalFaktor = Number(spl.total_faktor || 0);

    let existing = spl.ess_lembur_id ? findEssById.get(userId, spl.ess_lembur_id) : null;
    if (!existing && noReg) existing = findEssByReg.get(userId, noReg);

    let lemburId = existing?.id;
    if (lemburId) {
      updateReq.run(
        periode, title, spl.status || 'PENDING', spl.raw_status || '', noReg,
        spl.ess_lembur_id || null, totalJam, totalFaktor, lemburId
      );
      summary.updated++;
    } else {
      const localRow = noReg ? findLocalByReg.get(userId, noReg) : null;
      if (localRow) {
        adoptReq.run(
          spl.ess_lembur_id || null, noReg, periode, title,
          spl.status || 'PENDING', spl.raw_status || '', totalJam, totalJam, totalFaktor, totalFaktor,
          localRow.id
        );
        lemburId = localRow.id;
        summary.adopted++;
      } else {
        const info = insertReq.run(
          userId, periode, title, spl.status || 'PENDING', spl.raw_status || '', spl.ess_lembur_id || null,
          noReg, totalJam, totalFaktor
        );
        lemburId = Number(info.lastInsertRowid);
        summary.inserted++;
      }
    }

    const normalizedItems = (spl.items || []).map((it) => {
      const [sh = '00', sm = '00'] = String(it.start_time || '00:00').split(':');
      const [eh = '00', em = '00'] = String(it.end_time || '00:00').split(':');
      const mins = Math.max(0, (Number(eh) * 60 + Number(em)) - (Number(sh) * 60 + Number(sm)));
      return {
        work_date: it.work_date,
        day_name: it.day_name || '',
        keterangan: it.keterangan || 'Hari Kerja',
        start_time: it.start_time,
        end_time: it.end_time,
        duration_minutes: mins,
        wo_number: '',
        keperluan: it.keperluan || 'Lembur BP NET',
        source_clock_in: '',
        source_clock_out: '',
      };
    });
    replaceItems(lemburId, normalizedItems);
  }

  summary.swept = reconcileLocalLemburDuplicates(userId);

  if (summary.adopted > 0 || summary.swept > 0) {
    console.warn(`[LemburSync] user ${userId}: duplikat lokal dibereskan (adopted=${summary.adopted}, swept=${summary.swept})`);
  }
  if (summary.inserted || summary.updated || summary.adopted || summary.swept) {
    console.log(`[LemburSync] user ${userId}: inserted=${summary.inserted} updated=${summary.updated} adopted=${summary.adopted} swept=${summary.swept}`);
  }
  return summary;
}

/**
 * Baris LOCAL berstatus PENDING yang punya no_registrasi sama dengan baris BP_ESS
 * milik user yang sama adalah duplikat: pindahkan riwayat job ke baris BP_ESS,
 * lalu hapus baris lokal (item ikut terhapus via FK).
 */
export function reconcileLocalLemburDuplicates(userId) {
  const locals = db.prepare(`
    SELECT id FROM lembur_requests
    WHERE user_id = ?
      AND COALESCE(source, 'LOCAL') = 'LOCAL'
      AND status = 'PENDING'
      AND COALESCE(no_registrasi, '') <> ''
  `).all(userId);
  if (locals.length === 0) return 0;

  const findEss = db.prepare(`
    SELECT id FROM lembur_requests
    WHERE user_id = ? AND source = 'BP_ESS' AND no_registrasi = ?
    ORDER BY id DESC LIMIT 1
  `);
  const repointJobs = db.prepare('UPDATE lembur_jobs SET lembur_id = ? WHERE lembur_id = ? AND user_id = ?');
  const delLocal = db.prepare('DELETE FROM lembur_requests WHERE id = ? AND user_id = ?');

  let removed = 0;
  for (const l of locals) {
    const row = db.prepare('SELECT no_registrasi FROM lembur_requests WHERE id = ? AND user_id = ?').get(l.id, userId);
    if (!row?.no_registrasi) continue;
    const ess = findEss.get(userId, row.no_registrasi);
    if (!ess || ess.id === l.id) continue;
    repointJobs.run(ess.id, l.id, userId);
    delLocal.run(l.id, userId);
    removed++;
  }
  return removed;
}
