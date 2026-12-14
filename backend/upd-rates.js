/**
 * Standar tarif UPD berlapis: karyawan → cabang → perusahaan.
 *
 * Sumber data tabel upd_rates (scope, ref, daily, overnight):
 *   company  ref ''            standar dari perusahaan (dipakai kalau tidak ada yang lebih spesifik)
 *   branch   ref = users.dept  standar cabang, diisi admin
 *   user     ref = users.id    tarif yang diatur karyawan lewat menu Pengaturan
 *
 * Urutan resolusi sengaja dari yang paling spesifik supaya tarif per karyawan dan
 * per cabang bisa berbeda tanpa mengubah standar perusahaan.
 */

export const COMPANY_DEFAULT = { daily: 79500, overnight: 132500 };
export const MIN_RATE = 1000;
export const MAX_RATE = 50000000;

export function normalizeRate(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const num = Math.round(value);
    return num >= MIN_RATE && num <= MAX_RATE ? num : null;
  }
  const raw = String(value ?? '').trim();
  if (!raw || raw.startsWith('-')) return null;
  const digits = raw.replace(/[^\d]/g, '');
  if (!digits) return null;
  const num = Number(digits);
  if (!Number.isFinite(num) || num < MIN_RATE || num > MAX_RATE) return null;
  return num;
}

/** Validasi sepasang tarif; mengembalikan { daily, overnight } atau null. */
export function parseRatePair(daily, overnight) {
  const d = normalizeRate(daily);
  const o = normalizeRate(overnight);
  if (d === null || o === null) return null;
  return { daily: d, overnight: o };
}

function readRow(db, scope, ref) {
  try {
    const row = db
      .prepare('SELECT daily, overnight FROM upd_rates WHERE scope = ? AND ref = ?')
      .get(scope, String(ref ?? ''));
    if (!row) return null;
    const daily = Number(row.daily);
    const overnight = Number(row.overnight);
    if (!Number.isFinite(daily) || !Number.isFinite(overnight)) return null;
    return { daily, overnight };
  } catch {
    return null;
  }
}

/**
 * Resolusi tarif efektif untuk satu user.
 * @param {object} db  better-sqlite3 / node:sqlite handle
 * @param {{id?:number|string, dept?:string}} user
 * @returns {{daily:number, overnight:number, source:'user'|'branch'|'company', branch:string|null, levels:object}}
 */
export function resolveUpdRates(db, user) {
  const userId = user?.id;
  const branch = (user?.dept || '').trim();

  const company = readRow(db, 'company', '') || { ...COMPANY_DEFAULT };
  const branchRow = branch ? readRow(db, 'branch', branch) : null;
  const userRow = userId !== undefined && userId !== null ? readRow(db, 'user', userId) : null;

  let effective = company;
  let source = 'company';
  if (branchRow) {
    effective = branchRow;
    source = 'branch';
  }
  if (userRow) {
    effective = userRow;
    source = 'user';
  }

  return {
    daily: effective.daily,
    overnight: effective.overnight,
    source,
    branch: branch || null,
    levels: {
      company,
      branch: branchRow,
      user: userRow,
    },
  };
}

/** Simpan tarif untuk satu lapisan (company/branch/user). */
export function saveRates(db, scope, ref, rates, updatedBy = null) {
  db.prepare(`
    INSERT INTO upd_rates (scope, ref, daily, overnight, updated_at, updated_by)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, ?)
    ON CONFLICT(scope, ref) DO UPDATE SET
      daily = excluded.daily,
      overnight = excluded.overnight,
      updated_at = CURRENT_TIMESTAMP,
      updated_by = excluded.updated_by
  `).run(scope, String(ref ?? ''), rates.daily, rates.overnight, updatedBy);
}

/** Hapus tarif pada satu lapisan. */
export function clearRates(db, scope, ref) {
  db.prepare('DELETE FROM upd_rates WHERE scope = ? AND ref = ?').run(scope, String(ref ?? ''));
}

/** Simpan tarif milik satu karyawan (scope user). */
export function saveUserRates(db, userId, rates, updatedBy = null) {
  saveRates(db, 'user', userId, rates, updatedBy);
  return resolveUpdRates(db, { id: userId });
}

/** Hapus tarif karyawan supaya kembali mengikuti standar cabang/perusahaan. */
export function clearUserRates(db, userId) {
  clearRates(db, 'user', userId);
}

/** Standar bawaan yang berlaku bila user tidak punya dept/tarif sama sekali. */
export function defaultRates() {
  return { ...COMPANY_DEFAULT };
}
