// Deteksi orientasi foto nota tanpa AI: render gambar ke beberapa rotasi,
// OCR tiap versi dengan tesseract, lalu pilih rotasi yang teksnya paling
// terbaca. Dipakai untuk membetulkan foto yang terbalik/miring sebelum
// disimpan, supaya tampilan nota di daftar pengeluaran ikut tegak.
//
// Kenapa bukan AI: pertanyaan "berapa derajat" dijawab tidak konsisten oleh
// model (uji 3x pada tiket yang sama: 2/3 benar), sedangkan OCR memberi skor
// numerik yang bisa dibandingkan dan diverifikasi. Untuk 0 vs 180 (kasus nota
// landscape yang difoto terbalik) hanya OCR yang bisa membedakan — geometri
// pixel tidak bisa.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const OCR_TIMEOUT_MS = 20000;
// 1300px: pada 800px nota landscape yang kertasnya hanya separuh frame memberi
// terlalu sedikit kata sehingga 0 vs 180 tidak bisa dibedakan (uji nyata).
const OCR_WIDTH = 1300;
const MIN_WORDS = 5;

let tesseractReady = null;
export function isOrientationOcrAvailable() {
  if (tesseractReady !== null) return tesseractReady;
  tesseractReady = new Promise((resolve) => {
    execFile('tesseract', ['--version'], { timeout: 5000 }, (err) => resolve(!err));
  });
  return tesseractReady;
}

function ocrScore(file) {
  return new Promise((resolve) => {
    execFile('tesseract', [file, '-', '-l', 'eng', '--psm', '6', 'tsv'],
      { timeout: OCR_TIMEOUT_MS, maxBuffer: 8 << 20 }, (err, stdout) => {
        if (!stdout) return resolve({ mean: 0, words: 0 });
        let sum = 0;
        let count = 0;
        for (const line of String(stdout).split('\n').slice(1)) {
          const cols = line.split('\t');
          if (cols.length < 12 || !cols[11].trim()) continue;
          const conf = Number(cols[10]);
          if (Number.isFinite(conf) && conf > 0) { sum += conf; count += 1; }
        }
        resolve(count ? { mean: sum / count, words: count } : { mean: 0, words: 0 });
      });
  });
}

/**
 * @param {Buffer} buffer gambar asli
 * @param {{ axis?: 'horizontal'|'vertical'|'unknown' }} options
 * @returns {Promise<{rotation:number, confidence:number, scores:object[], available:boolean}>}
 */
export async function detectReceiptOrientation(buffer, options = {}) {
  const axis = options.axis === 'horizontal' || options.axis === 'vertical' ? options.axis : 'unknown';
  if (!(await isOrientationOcrAvailable())) {
    return { rotation: 0, confidence: 0, scores: [], available: false };
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'st-orient-'));
  try {
    // rotate() tanpa argumen = terapkan EXIF dulu, supaya orientasi yang sudah
    // ditulis kamera tidak dihitung dua kali.
    let base;
    try {
      base = await sharp(buffer)
        .rotate()
        .resize({ width: OCR_WIDTH, withoutEnlargement: true })
        .jpeg({ quality: 82 })
        .toBuffer();
    } catch {
      // Buffer bukan gambar yang bisa dibaca: jangan putar, jangan gagal.
      return { rotation: 0, confidence: 0, scores: [], available: true };
    }

    const scoreRotation = async (deg) => {
      const file = path.join(dir, `r${deg}.jpg`);
      const buf = deg === 0 ? base : await sharp(base).rotate(deg).jpeg({ quality: 82 }).toBuffer();
      await fs.writeFile(file, buf);
      const { mean, words } = await ocrScore(file);
      return { deg, mean: Number(mean.toFixed(1)), words };
    };

    // Orientasi 0 dinilai hanya bila sumbu teks tidak diketahui. Untuk sumbu
    // yang sudah pasti (dari geometri pixel), 0 bukan kandidat: teks vertikal
    // memang tidak terbaca di 0, dan tesseract tetap "menemukan kata" palsu di
    // sana sehingga 0 bisa menang secara skor (uji nyata: 46.7 vs 45.7).
    const axes = axis === 'vertical' ? [[90, 270], [0, 90, 180, 270]]
      : axis === 'horizontal' ? [[0, 180], [0, 90, 180, 270]]
        : [[0, 90, 180, 270]];

    let scores = [];
    for (const candidates of axes) {
      scores = await Promise.all(candidates.map(scoreRotation));
      if (scores.some((s) => s.words >= MIN_WORDS)) break;
    }

    const usable = scores.filter((s) => s.words >= MIN_WORDS);
    if (!usable.length) {
      // Tidak ada teks yang bisa dibaca di orientasi mana pun: jangan putar.
      return { rotation: 0, confidence: 0, scores, available: true };
    }
    const ranked = [...usable].sort((a, b) => b.mean - a.mean);
    const best = ranked[0];
    const runnerUp = ranked[1] || null;
    const baseScore = usable.find((s) => s.deg === 0)?.mean ?? 0;
    // Aman: hanya putar bila jelas lebih baik.
    // - Ada pembanding 0 (foto mungkin sudah tegak): harus menang jelas atas 0.
    // - Tanpa pembanding 0 (sumbu sudah pasti miring): harus menang jelas atas
    //   arah sebaliknya, kalau tidak, skornya ambigu dan foto dibiarkan.
    // Uji 20 nota prod: foto tegak menang 36–88 vs 30–50; foto miring menang
    // 1.5x atas arah sebaliknya.
    // `strict` dipakai untuk mutasi massal (backfill): foto yang nyaris tanpa
    // teks (foto dipstick oli: 0:34.9/20 vs 90:46.7/23) bisa lolos ambang biasa
    // karena tesseract "menemukan kata" sampah. Lebih baik melewatkan nota
    // miring daripada memutar foto yang sudah benar.
    const strict = options.strict === true;
    // `strict` dipakai setiap kali server MEMUTASI berkas (view nota, upload
    // deklarasi, backfill): foto yang nyaris tanpa teks (foto dipstick oli:
    // 0:34.9/20 vs 90:46.7/23, rasio 1.22) tidak boleh ikut diputar. Yang
    // menentukan bukan skor mentah (nota miring yang sah bisa berskor ~46)
    // melainkan selisih terhadap arah sebaliknya.
    const floor = strict ? 30 : 25;
    const winRatio = strict ? 1.35 : 1.15;
    const margin = Math.max(floor, baseScore * (strict ? 1.5 : 1.2));
    const clearlyBetter = best.deg !== 0
      && best.mean >= margin
      && (!runnerUp || best.mean >= runnerUp.mean * winRatio);
    const rotation = clearlyBetter ? best.deg : 0;
    const confidence = baseScore > 0 ? Number((best.mean / Math.max(1, baseScore)).toFixed(2)) : 0;
    return { rotation, confidence, scores, available: true };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// Arah baris teks dari pixel: rasio variasi proyeksi baris vs kolom.
// Dipakai untuk mempersempit kandidat rotasi (0/180 vs 90/270) sebelum OCR,
// sehingga notifikasi "miring" tidak pernah menghasilkan putaran salah sumbu.
export async function measureTextAxis(buffer, width = 200) {
  try {
    const { data, info } = await sharp(buffer)
      .rotate() // terapkan EXIF dulu, sama seperti deteksi OCR
      .greyscale()
      .resize({ width, withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const w = info.width;
    const h = info.height;
    if (!w || !h) return 'unknown';
    const rows = new Float64Array(h);
    const cols = new Float64Array(w);
    for (let y = 0; y < h; y++) {
      const base = y * w;
      for (let x = 0; x < w; x++) {
        if (255 - data[base + x] > 90) { rows[y] += 1; cols[x] += 1; }
      }
    }
    const variation = (arr) => {
      let sum = 0;
      for (let i = 0; i < arr.length; i++) sum += arr[i];
      const mean = sum / arr.length;
      if (mean <= 1e-6) return 0;
      let sq = 0;
      for (let i = 0; i < arr.length; i++) sq += (arr[i] - mean) ** 2;
      return Math.sqrt(sq / arr.length) / mean;
    };
    const ratio = variation(rows) / (variation(cols) + 1e-6);
    if (ratio < 0.6) return 'vertical';
    if (ratio > 1.2) return 'horizontal';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

// ==================== Koreksi orientasi berkas tersimpan ====================
// Dipakai server saat nota DILIHAT dan saat diunggah ke BP NET (deklarasi).
// Tidak realtime: hasilnya sekali per berkas, idempotent, dan ditandai supaya
// tidak ada OCR berulang.
//
// Dua hal yang dibetulkan sekaligus:
// 1. EXIF orientation dibakar ke pixel (viewer BP NET belum tentu menghormati
//    EXIF; browser HP biasanya iya, jadi bug hanya muncul di sisi BP).
// 2. Foto yang pixel-nya memang terbalik/miring diputar agar teksnya tegak.
//
// receipt_hash di DB sengaja TIDAK diubah: itu sidik jari unggahan asli, jadi
// unggahan ulang foto yang sama tetap terdeteksi duplikat.

const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;
const MARKER_DIR = '.orient';
const MARKER_VERSION = 1;
const uprightLocks = new Map();

function markerPathFor(absPath) {
  return path.join(path.dirname(absPath), MARKER_DIR, `${path.basename(absPath)}.json`);
}

async function readMarker(absPath) {
  try {
    const raw = await fs.readFile(markerPathFor(absPath), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function writeMarker(absPath, data) {
  const target = markerPathFor(absPath);
  try {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, JSON.stringify({ version: MARKER_VERSION, ...data }));
  } catch {
    /* penanda gagal ditulis: hanya berarti OCR diulang lain kali */
  }
}

async function encodeNormalized(buffer, format, rotateDeg) {
  let pipeline = sharp(buffer).rotate();
  if (rotateDeg) pipeline = pipeline.rotate(rotateDeg);
  if (format === 'png') return pipeline.png({ compressionLevel: 9 }).toBuffer();
  if (format === 'webp') return pipeline.webp({ quality: 88 }).toBuffer();
  return pipeline.jpeg({ quality: 88, mozjpeg: true }).toBuffer();
}

async function ensureReceiptUprightInner(absPath, options) {
  const unchanged = { changed: false, rotation: 0, exifBaked: false, cached: false };
  if (!absPath || !IMAGE_EXT.test(absPath)) return { ...unchanged, skipped: 'not-image' };

  let stat;
  try {
    stat = await fs.stat(absPath);
  } catch {
    return { ...unchanged, skipped: 'missing' };
  }

  const marker = await readMarker(absPath);
  if (marker && marker.version === MARKER_VERSION
    && marker.size === stat.size && marker.mtimeMs === Math.round(stat.mtimeMs)) {
    return { ...unchanged, cached: true, rotation: marker.rotation || 0 };
  }

  if (!(await isOrientationOcrAvailable())) return { ...unchanged, skipped: 'no-ocr' };

  let buffer;
  let meta;
  try {
    buffer = await fs.readFile(absPath);
    meta = await sharp(buffer).metadata();
  } catch {
    return { ...unchanged, skipped: 'unreadable' };
  }
  if (!meta?.width || !meta?.height) return { ...unchanged, skipped: 'unreadable' };

  const exifOrientation = Number(meta.orientation) || 1;
  const axis = await measureTextAxis(buffer);
  const detected = await detectReceiptOrientation(buffer, { axis, strict: options.strict !== false });
  const rotation = detected.rotation || 0;
  const exifBaked = exifOrientation !== 1;

  if (!rotation && !exifBaked) {
    await writeMarker(absPath, { size: stat.size, mtimeMs: Math.round(stat.mtimeMs), rotation: 0, exif: exifOrientation });
    return { ...unchanged, rotation: 0, axis };
  }

  const format = meta.format === 'png' ? 'png' : meta.format === 'webp' ? 'webp' : 'jpeg';
  let next;
  try {
    next = await encodeNormalized(buffer, format, rotation);
  } catch {
    return { ...unchanged, skipped: 'encode-failed' };
  }

  // Tulis atomik: berkas tidak pernah setengah tertulis saat sedang di-serve.
  const tmp = `${absPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    await fs.writeFile(tmp, next);
    await fs.rename(tmp, absPath);
  } catch {
    await fs.rm(tmp, { force: true }).catch(() => {});
    return { ...unchanged, skipped: 'write-failed' };
  }

  const after = await fs.stat(absPath).catch(() => null);
  await writeMarker(absPath, {
    size: after?.size ?? next.length,
    mtimeMs: after ? Math.round(after.mtimeMs) : 0,
    rotation,
    exif: exifOrientation,
  });

  return { changed: true, rotation, exifBaked, axis, scores: detected.scores };
}

/**
 * Pastikan berkas nota tersimpan dalam posisi terbaik (tegak, EXIF dibakar).
 * Aman dipanggil berkali-kali: hasil pertama ditandai dan dilewati berikutnya.
 * @param {string} absPath path absolut berkas di uploads/
 * @param {{ strict?: boolean }} options
 */
export function ensureReceiptUpright(absPath, options = {}) {
  const key = absPath;
  const prev = uprightLocks.get(key) || Promise.resolve();
  const run = prev.then(
    () => ensureReceiptUprightInner(absPath, options),
    () => ensureReceiptUprightInner(absPath, options)
  );
  const guarded = run.catch(() => ({ changed: false, rotation: 0, skipped: 'error' }));
  uprightLocks.set(key, guarded);
  guarded.then(() => {
    if (uprightLocks.get(key) === guarded) uprightLocks.delete(key);
  });
  return run;
}
