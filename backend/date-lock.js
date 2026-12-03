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
 * Returns all effective occupied date ranges for a given user_id across all STs,
 * optionally excluding one ST (e.g., when editing or extending that ST).
 * Effective range = widest span between surat_tugas (start_date, end_date) and its daily_plans.
 */
export function getOccupiedRanges(userId, excludeStId = null) {
  const params = [userId];
  let excludeClause = '';
  if (excludeStId !== null && excludeStId !== undefined && excludeStId !== '') {
    excludeClause = 'AND st.id != ?';
    params.push(Number(excludeStId));
  }

  const rows = db.prepare(`
    SELECT
      st.id,
      st.st_number,
      st.title,
      st.status,
      MIN(st.start_date, COALESCE((SELECT MIN(dp.date) FROM daily_plans dp WHERE dp.st_id = st.id), st.start_date)) AS effective_start,
      MAX(st.end_date, COALESCE((SELECT MAX(dp.date) FROM daily_plans dp WHERE dp.st_id = st.id), st.end_date)) AS effective_end
    FROM surat_tugas st
    WHERE st.user_id = ?
      ${excludeClause}
      AND ${EXCLUDED_STATUS_SQL}
      AND st.start_date IS NOT NULL
      AND st.end_date IS NOT NULL
    ORDER BY effective_start ASC
  `).all(...params);

  return rows.map((r) => ({
    id: r.id,
    st_number: r.st_number,
    title: r.title,
    status: r.status,
    start_date: r.effective_start,
    end_date: r.effective_end,
  }));
}

/**
 * Checks whether [startDate, endDate] overlaps with any other ST for the same user_id.
 * Returns the first conflicting ST object, or null if no overlap.
 */
export function checkDateOverlap(userId, startDate, endDate, excludeStId = null) {
  if (!startDate || !endDate) return null;
  const ranges = getOccupiedRanges(userId, excludeStId);
  for (const r of ranges) {
    if (r.start_date <= endDate && r.end_date >= startDate) {
      return r;
    }
  }
  return null;
}

/**
 * Formats an ISO date string (YYYY-MM-DD) into dd/mm/yyyy for user-facing messages.
 */
export function formatDateDMY(isoDate) {
  if (!isoDate || typeof isoDate !== 'string') return isoDate || '';
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}
