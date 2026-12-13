/**
 * Parser titik lokasi (lat/lon) untuk fitur absen.
 *
 * Menerima tempelan dari mana saja:
 * - Google Maps URL lengkap: https://www.google.com/maps/place/.../@-2.9410296,104.7142101,17z
 * - Google Maps URL dengan penanda tempat: ...!3d-2.9410296!4d104.7142101...
 * - Tautan pendek: https://maps.app.goo.gl/xxxx (perlu dibuka dulu oleh server)
 * - Format geo:-2.9410296,104.7142101
 * - DMS: 2°56'27.7"S 104°43'01.6"E
 * - Desimal ber-koma Indonesia: -2,9410296, 104,7142101
 * - Dengan label: Latitude: -2.9410296 Longitude: 104.7142101
 * - Urutan tertukar (lon dulu) tetap dikenali.
 *
 * Modul ini murni (tanpa I/O) supaya bisa dipakai backend dan diuji langsung.
 */

import openLocationCodePkg from 'open-location-code';

const MAX_LAT = 90;
const MAX_LON = 180;
const DECIMALS = 1e7;

// Plus Code (Open Location Code): "6P84PVFW+2Q" penuh, atau "PVCW+XQM" versi
// pendek yang butuh titik acuan (alamat/kota) untuk memulihkan prefix-nya.
const PLUS_CODE_ALPHABET = '23456789CFGHJMPQRVWX';
const OpenLocationCode = new openLocationCodePkg.OpenLocationCode();
const PLUS_CODE_RE = /(^|[^A-Za-z0-9])([23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3})(?![A-Za-z0-9])/i;

function toNumber(value) {
  if (value === null || value === undefined) return NaN;
  if (typeof value === 'number') return value;
  const text = String(value)
    .trim()
    .replace(/\u2212/g, '-') // tanda minus tipografis
    .replace(/\u00a0/g, ' ');
  if (!text) return NaN;
  return Number(text.replace(',', '.'));
}

function roundCoord(value) {
  return Math.round(value * DECIMALS) / DECIMALS;
}

/**
 * Bentuk titik valid dari dua nilai. Urutan lat/lon ditukar bila jelas tertukar
 * (nilai pertama > 90 derajat sementara nilai kedua masih masuk rentang lintang).
 * @returns {{lat:number, lon:number}|null}
 */
export function makeLocationPoint(lat, lon) {
  let a = toNumber(lat);
  let b = toNumber(lon);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (Math.abs(a) > MAX_LAT && Math.abs(b) <= MAX_LAT) {
    const swap = a;
    a = b;
    b = swap;
  }
  if (Math.abs(a) > MAX_LAT || Math.abs(b) > MAX_LON) return null;
  return { lat: roundCoord(a), lon: roundCoord(b) };
}

export function isCoordinateValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

/** Teks ini tampak seperti tautan Google Maps / geo URI? */
function looksLikeMapsLink(text) {
  return /^geo:/i.test(text)
    || /maps\.app\.goo\.gl/i.test(text)
    || /goo\.gl\/maps/i.test(text)
    || (/google\./i.test(text) && /\/maps/i.test(text));
}

const MAPS_LINK_PATTERNS = [
  // Penanda tempat di URL Google Maps (paling akurat, bukan sekadar pusat peta).
  /!3d(-?\d{1,3}(?:[.,]\d+)?)!4d(-?\d{1,3}(?:[.,]\d+)?)/i,
  // Pusat peta: .../@-2.9410296,104.7142101,17z
  /@(-?\d{1,3}(?:[.,]\d+)?),(-?\d{1,3}(?:[.,]\d+)?)/,
  // Parameter kueri: ?q= / ll= / query= / sll= / daddr= / destination= / center=
  /[?&](?:q|ll|query|sll|daddr|destination|center)=(-?\d{1,3}(?:[.,]\d+)?)(?:,|%2C|\s)(-?\d{1,3}(?:[.,]\d+)?)/i,
  // geo:-2.9410296,104.7142101
  /geo:(-?\d{1,3}(?:[.,]\d+)?)[,;](-?\d{1,3}(?:[.,]\d+)?)/i,
];

function parseMapsLink(text) {
  if (!looksLikeMapsLink(text)) return null;
  for (const pattern of MAPS_LINK_PATTERNS) {
    const match = text.match(pattern);
    if (!match) continue;
    const point = makeLocationPoint(match[1], match[2]);
    if (point) return point;
  }
  return null;
}

function pickLatLon(entries) {
  const latEntry = entries.find((e) => e.hemi === 'N' || e.hemi === 'S');
  const lonEntry = entries.find((e) => e.hemi === 'E' || e.hemi === 'W');
  const lat = latEntry ? latEntry.value : entries[0].value;
  const lon = lonEntry ? lonEntry.value : entries[1].value;
  return makeLocationPoint(lat, lon);
}

/** 2°56'27.7"S 104°43'01.6"E */
function parseDmsPair(text) {
  if (!/[°º]/.test(text)) return null;
  const re = /(\d{1,3}(?:[.,]\d+)?)\s*[°º]\s*(?:(\d{1,2}(?:[.,]\d+)?)\s*(?:'|′|’)\s*)?(?:(\d{1,2}(?:[.,]\d+)?)\s*(?:"|″|”|''|′′)\s*)?([NSEW])?/gi;
  const entries = [];
  let match;
  while (entries.length < 2 && (match = re.exec(text)) !== null) {
    const deg = toNumber(match[1]);
    const min = toNumber(match[2] || 0);
    const sec = toNumber(match[3] || 0);
    if (!Number.isFinite(deg)) continue;
    let value = deg + (Number.isFinite(min) ? min : 0) / 60 + (Number.isFinite(sec) ? sec : 0) / 3600;
    const hemi = String(match[4] || '').toUpperCase();
    if (hemi === 'S' || hemi === 'W') value = -value;
    entries.push({ value, hemi });
  }
  if (entries.length < 2) return null;
  return pickLatLon(entries);
}

/** -2.9410296S 104.7142101E (desimal dengan huruf arah, tanpa simbol derajat) */
function parseHemisphereDecimals(text) {
  const re = /(\d{1,3}(?:[.,]\d+)?)\s*([NSEW])(?![A-Za-z])/gi;
  const entries = [];
  let match;
  while (entries.length < 2 && (match = re.exec(text)) !== null) {
    const value = toNumber(match[1]);
    if (!Number.isFinite(value)) continue;
    const hemi = match[2].toUpperCase();
    entries.push({ value: hemi === 'S' || hemi === 'W' ? -value : value, hemi });
  }
  if (entries.length < 2) return null;
  return pickLatLon(entries);
}

/**
 * Dua angka desimal: -2.9410296, 104.7142101  /  -2,9410296, 104,7142101
 * Kalau teks memuat angka lain, pasangan dengan skor terbaik yang dipakai
 * (memakai desimal dan lintang/bujur yang wajar), supaya tanggal/heks di
 * sekitar tempelan tidak terbaca sebagai koordinat.
 */
function parseDecimalPair(text) {
  const cleaned = String(text || '').replace(
    /(?:lat(?:itude)?|lon(?:gitude)?|lng|long|koordinat|coordinate|coordinates|location|loc|titik|point)\s*[:=]?/gi,
    ' ',
  );
  const tokenRe = /[-+]?\d{1,3}(?:[.,]\d+)?/g;
  const tokens = [];
  let match;
  while ((match = tokenRe.exec(cleaned)) !== null) tokens.push(match[0]);

  let best = null;
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    const point = makeLocationPoint(tokens[i], tokens[i + 1]);
    if (!point) continue;
    const score = (/[.,]/.test(tokens[i]) ? 1 : 0)
      + (/[.,]/.test(tokens[i + 1]) ? 1 : 0)
      + (Math.abs(point.lon) > MAX_LAT ? 1 : 0);
    if (!best || score > best.score) best = { point, score };
  }
  return best ? best.point : null;
}

/**
 * Titik dari teks bebas (tempelan Google Maps, ketikan manual, DMS).
 * Plus Code sengaja TIDAK diurai di sini: butuh pustaka OLC dan (untuk kode
 * pendek) titik acuan alamat, jadi ditangani `decodePlusCode` di route server.
 * @returns {{lat:number, lon:number}|null}
 */
export function parseLocationInput(raw) {
  let text = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!text) return null;
  // Tempelan yang ter-encode (mis. dari kolom share/browser mobile).
  if (/%[0-9a-f]{2}/i.test(text)) {
    try {
      text = decodeURIComponent(text.replace(/\+/g, ' ')).trim();
    } catch {
      /* biarkan teks asli */
    }
  }
  // Tautan Maps tanpa koordinat (mis. maps.app.goo.gl/AbCd12) ditangani jalur
  // buka-link di server; jangan sampai angka pada kode tautan terbaca sebagai
  // koordinat (dulu "…/P4xtkK7Y…" menghasilkan lat 4, lon 7).
  if (looksLikeMapsLink(text)) return parseMapsLink(text);
  // Plus code: serahkan ke jalur plus code, jangan diurai sebagai angka.
  if (looksLikePlusCode(text)) return null;
  return parseDmsPair(text)
    || parseHemisphereDecimals(text)
    || parseDecimalPair(text);
}

/** Teks memuat Plus Code (Open Location Code)? */
export function looksLikePlusCode(text) {
  return PLUS_CODE_RE.test(String(text === null || text === undefined ? '' : text));
}

/**
 * Pisahkan Plus Code dari teks tempelan Google Maps.
 * "PVCW+XQM, Watervang, Kec. Lubuk Linggau…" →
 * {code:'PVCW+XQM', addressText:'Watervang, Kec. Lubuk Linggau…'}
 */
export function extractPlusCode(raw) {
  const text = String(raw === null || raw === undefined ? '' : raw).trim();
  const match = text.match(PLUS_CODE_RE);
  if (!match) return null;
  const code = match[2].toUpperCase();
  const start = match.index + match[1].length;
  const addressText = `${text.slice(0, start)} ${text.slice(start + match[2].length)}`
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:•·|\-]+/, '')
    .replace(/[\s,;:•·|\-]+$/, '')
    .trim();
  return { code, addressText, beforeLength: code.split('+')[0].length };
}

/**
 * Koordinat dari Plus Code. Kode penuh (8 karakter sebelum '+') diurai langsung;
 * kode pendek dipulihkan memakai titik acuan (alamat hasil geocode atau kantor).
 */
export function decodePlusCode(code, refLat, refLon) {
  const normalized = String(code || '').toUpperCase().trim();
  if (!PLUS_CODE_RE.test(normalized)) return null;
  try {
    if (normalized.split('+')[0].length >= 8) {
      const area = OpenLocationCode.decode(normalized);
      return { lat: roundCoord(area.latitudeCenter), lon: roundCoord(area.longitudeCenter), recovered: null };
    }
    if (!Number.isFinite(refLat) || !Number.isFinite(refLon)) return null;
    const recovered = OpenLocationCode.recoverNearest(normalized, refLat, refLon);
    const area = OpenLocationCode.decode(recovered);
    return { lat: roundCoord(area.latitudeCenter), lon: roundCoord(area.longitudeCenter), recovered };
  } catch {
    return null;
  }
}

/**
 * Titik dari pasangan nilai mentah (body request). Menerima angka, desimal koma,
 * atau satu string berisi dua koordinat.
 */
export function coerceCoordinatePair(lat, lon) {
  const latGiven = isCoordinateValue(lat);
  const lonGiven = isCoordinateValue(lon);
  if (!latGiven && !lonGiven) return null;
  if (latGiven && lonGiven) {
    const pair = makeLocationPoint(lat, lon);
    if (pair) return pair;
  }
  return parseLocationInput(`${latGiven ? lat : ''} ${lonGiven ? lon : ''}`.trim());
}
