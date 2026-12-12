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
    const floor = strict ? 55 : 25;
    const winRatio = strict ? 1.3 : 1.15;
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
