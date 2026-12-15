import { db } from './db.js';

/**
 * Statuses that do NOT lock dates (cancelled/rejected/void).
 * Everything else (ACTIVE, ON_PROGRESS, CLOSED, DECLARED, AUTHOR, etc.) locks dates.
 */
const EXCLUDED_STATUS_SQL = `
  LOWER(COALESCE(st.status, '')) NOT LIKE '%cancel%'
  AND LOWER(COALESCE(st.status, '')) NOT LIKE '%reject%'
  AND LOWER(COALESCE(st.status, '')) NOT LIKE '%tolak%'
  AND LOWER(COALESCE(st.status, '')) NOT LIKE '%void%'
`;

/**
 * Pengajuan ST yang sudah dikirim (menunggu approval atau sudah disetujui) juga
 * mengunci tanggal: pengajuan APPROVED bisa belum muncul di daftar Surat Tugas BP
 * (list_deklarasidinas) sehingga belum ada baris surat_tugas di lokal.
 * DRAFT lokal (wadah submit yang tampil di DB) serta pengajuan ditolak/dibatalkan tidak mengunci.
 */
const PENGAJUAN_ACTIVE_SQL = `
  LOWER(COALESCE(p.status, '')) NOT IN ('draft')
  AND LOWER(COALESCE(p.status, '')) NOT LIKE '%cancel%'
  AND LOWER(COALESCE(p.status, '')) NOT LIKE '%declin%'
  AND LOWER(COALESCE(p.status, '')) NOT LIKE '%reject%'
  AND LOWER(COALESCE(p.status, '')) NOT LIKE '%tolak%'
  AND LOWER(COALESCE(p.status, '')) NOT LIKE '%void%'
`;

/**
 * Returns all effective occupied date ranges for a given user_id across all STs
 * AND pengajuan ST yang masih aktif, optionally excluding one ST (e.g., when editing
 * or extending that ST — baris pengajuan dengan st_number yang sama ikut dikecualikan).
 * Effective range = widest span between surat_tugas (start_date, end_date) and its daily_plans.
 */
export function getOccupiedRanges(userId, excludeStId = null) {
  const params = [userId];
  let excludeClause = '';
  let excludedStNumber = null;
  if (excludeStId !== null && excludeStId !== undefined && excludeStId !== '') {
    excludeClause = 'AND st.id != ?';
    params.push(Number(excludeStId));
    const excluded = db.prepare('SELECT st_number FROM surat_tugas WHERE id = ? AND user_id = ?')
      .get(Number(excludeStId), userId);
    excludedStNumber = excluded?.st_number || null;
  }

  const rows = db.prepare(`
    SELECT
      st.id,
      st.st_number,
      st.title,
      st.status,
      MIN(st.start_date, COALESCE((SELECT MIN(dp.date) FROM daily_plans dp WHERE dp.st_id = st.id), st.start_date)) AS effective_start,
      MAX(st.end_date, COALESCE((SELECT MAX(dp.date) FROM daily_plans dp WHERE dp.st_id = st.id), st.end_date)) AS effective_end
    FROM visible_surat_tugas st
    WHERE st.user_id = ?
      ${excludeClause}
      AND ${EXCLUDED_STATUS_SQL}
      AND st.start_date IS NOT NULL
      AND st.end_date IS NOT NULL
    ORDER BY effective_start ASC
  `).all(...params);

  const stRanges = rows.map((r) => ({
    id: r.id,
    st_number: r.st_number,
    title: r.title,
    status: r.status,
    start_date: r.effective_start,
    end_date: r.effective_end,
    kind: 'st',
  }));

  const pengParams = [userId];
  let pengExclude = '';
  if (excludedStNumber) {
    pengExclude = "AND COALESCE(p.st_number, '') != ?";
    pengParams.push(excludedStNumber);
  }
  const pengRows = db.prepare(`
    SELECT p.id, p.st_number, p.keperluan, p.status, p.start_date, p.end_date
    FROM visible_pengajuan_st p
    WHERE p.user_id = ?
      ${pengExclude}
      AND ${PENGAJUAN_ACTIVE_SQL}
      AND p.start_date IS NOT NULL
      AND p.end_date IS NOT NULL
    ORDER BY p.start_date ASC
  `).all(...pengParams);

  const pengajuanRanges = pengRows.map((r) => ({
    id: r.id,
    st_number: r.st_number || `Pengajuan #${r.id}`,
    title: r.keperluan || '',
    status: r.status,
    start_date: r.start_date,
    end_date: r.end_date,
    kind: 'pengajuan',
  }));

  return [...stRanges, ...pengajuanRanges].sort((a, b) => a.start_date.localeCompare(b.start_date));
}

/**
 * Checks whether [startDate, endDate] overlaps with any other ST / pengajuan aktif
 * for the same user_id. Returns the first conflicting object, or null if no overlap.
 * excludeStNumber dipakai saat membuat ST baru dari nomor pengajuan yang sama.
 */
export function checkDateOverlap(userId, startDate, endDate, excludeStId = null, excludeStNumber = null) {
  if (!startDate || !endDate) return null;
  let ranges = getOccupiedRanges(userId, excludeStId);
  if (excludeStNumber) {
    const norm = String(excludeStNumber).trim();
    ranges = ranges.filter((r) => r.kind !== 'pengajuan' || String(r.st_number || '').trim() !== norm);
  }
  for (const r of ranges) {
    if (r.start_date <= endDate && r.end_date >= startDate) {
      return r;
    }
  }
  return null;
}

/**
 * Formats an ISO date string (YYYY-MM-DD) into DD-MM-YYYY for user-facing messages.
 */
export function formatDateDMY(isoDate) {
  if (!isoDate || typeof isoDate !== 'string') return isoDate || '';
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}-${parts[1]}-${parts[0]}`;
}

/**
 * Returns true if an ST is in a declared, in-verification, or closed state
 * (excluding cancelled/rejected/void statuses).
 */
export function isDeclaredOrClosedSt(st) {
  if (!st) return false;
  const combined = `${String(st.status || '')} ${String(st.raw_status || '')}`.trim().toUpperCase();
  if (!combined) return false;
  if (
    combined.includes('CANCEL') ||
    combined.includes('REJECT') ||
    combined.includes('TOLAK') ||
    combined.includes('VOID')
  ) {
    return false;
  }
  return (
    combined.includes('ON_PROGRESS') ||
    combined.includes('DECLARED') ||
    combined === 'CLOSED' ||
    /\bCLOSED\b/.test(combined) ||
    combined.includes('APPROVED') ||
    combined.includes('CONFIRMED') ||
    combined.includes('COMPLETED') ||
    combined.includes('SELESAI') ||
    combined.includes('DONE') ||
    combined.includes('VERIFIED') ||
    combined.includes('FINISH')
  );
}

function expandIsoRange(startIso, endIso, maxDays = 366) {
  if (!startIso || !endIso || startIso > endIso) return [];
  const [sy, sm, sd] = startIso.split('-').map(Number);
  const [ey, em, ed] = endIso.split('-').map(Number);
  if (!sy || !sm || !sd || !ey || !em || !ed) return [];
  const out = [];
  let curMs = Date.UTC(sy, sm - 1, sd);
  const endMs = Date.UTC(ey, em - 1, ed);
  for (let i = 0; i < maxDays && curMs <= endMs; i++) {
    const dt = new Date(curMs);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    out.push(`${y}-${m}-${d}`);
    curMs += 86400000;
  }
  return out;
}

/**
 * Builds a Map<isoDate, { date, st_id, st_number, title, status }> of all dates
 * that belong to STs already in ON_PROGRESS / DECLARED / CLOSED state for a user.
 */
export function getDeclaredDatesMap(userId, excludeStId = null) {
  const params = [userId];
  let excludeClause = '';
  if (excludeStId !== null && excludeStId !== undefined && excludeStId !== '') {
    excludeClause = 'AND st.id != ?';
    params.push(Number(excludeStId));
  }

  const sts = db.prepare(`
    SELECT st.id, st.st_number, st.title, st.status, st.raw_status, st.start_date, st.end_date
    FROM visible_surat_tugas st
    WHERE st.user_id = ?
      ${excludeClause}
      AND ${EXCLUDED_STATUS_SQL}
    ORDER BY st.start_date ASC, st.id ASC
  `).all(...params).filter(isDeclaredOrClosedSt);

  const dateMap = new Map();
  if (sts.length === 0) return dateMap;

  const stIds = sts.map((s) => s.id);
  const placeholders = stIds.map(() => '?').join(',');
  const planRows = db.prepare(
    `SELECT DISTINCT st_id, date FROM daily_plans WHERE st_id IN (${placeholders}) AND date IS NOT NULL`
  ).all(...stIds);
  const expenseRows = db.prepare(
    `SELECT DISTINCT st_id, date FROM visible_expenses WHERE st_id IN (${placeholders}) AND user_id = ? AND date IS NOT NULL`
  ).all(...stIds, userId);

  const extraDatesBySt = new Map();
  for (const row of [...planRows, ...expenseRows]) {
    if (!extraDatesBySt.has(row.st_id)) extraDatesBySt.set(row.st_id, []);
    extraDatesBySt.get(row.st_id).push(row.date);
  }

  for (const st of sts) {
    const info = {
      st_id: st.id,
      st_number: st.st_number || `ST-${st.id}`,
      title: st.title || '',
      status: st.status || st.raw_status || 'DECLARED',
    };
    const recordDate = (iso) => {
      if (!iso || typeof iso !== 'string') return;
      if (!dateMap.has(iso)) {
        dateMap.set(iso, { date: iso, ...info });
      }
    };

    for (const iso of expandIsoRange(st.start_date, st.end_date)) {
      recordDate(iso);
    }
    for (const d of extraDatesBySt.get(st.id) || []) {
      recordDate(d);
    }
  }

  return dateMap;
}

export function getDeclaredDatesList(userId, excludeStId = null) {
  return Array.from(getDeclaredDatesMap(userId, excludeStId).values()).sort((a, b) => a.date.localeCompare(b.date));
}

export function findDeclaredDateConflict(userId, dates, excludeStId = null) {
  if (!Array.isArray(dates) || dates.length === 0) return null;
  const dateMap = getDeclaredDatesMap(userId, excludeStId);
  for (const iso of dates) {
    if (iso && dateMap.has(iso)) {
      return dateMap.get(iso);
    }
  }
  return null;
}
