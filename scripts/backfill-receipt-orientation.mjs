// Backfill orientasi nota lama: foto yang tersimpan terbalik/miring diputar
// supaya tampil tegak di daftar pengeluaran. Deteksi memakai modul yang sama
// dengan endpoint /api/receipts/orientation (OCR lokal, tanpa biaya AI).
//
// Pemakaian:
//   node scripts/backfill-receipt-orientation.mjs --dry-run   (lihat rencana)
//   node scripts/backfill-receipt-orientation.mjs             (terapkan)
//
// Berkas asli disalin dulu ke backups/restore-points/receipt-orientation/<ts>/.
// Nama berkas tidak berubah, jadi receipt_path di DB tetap valid. receipt_hash
// juga tidak disentuh: hash adalah sidik jari unggahan asli, dan hanya dipakai
// untuk mendeteksi unggahan ulang.
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { detectReceiptOrientation, measureTextAxis, ensureReceiptUpright, isOrientationOcrAvailable } from '../backend/receipt-orientation.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const UPLOADS = path.join(ROOT, 'uploads');
const dryRun = process.argv.includes('--dry-run');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const BACKUP = path.join(ROOT, 'backups', 'restore-points', 'receipt-orientation', stamp);

if (!(await isOrientationOcrAvailable())) {
  console.error('tesseract tidak terpasang: tidak bisa mendeteksi orientasi.');
  process.exit(1);
}

const files = (await fs.readdir(UPLOADS))
  .filter((name) => /\.(jpe?g|png|webp)$/i.test(name))
  .sort();

const plan = [];
for (const name of files) {
  const file = path.join(UPLOADS, name);
  const buffer = await fs.readFile(file);
  const meta = await sharp(buffer).metadata().catch(() => null);
  if (!meta) {
    console.log(`  SKIP  ${name} (bukan gambar yang bisa dibaca)`);
    continue;
  }
  const result = await detectReceiptOrientation(buffer, { axis: await measureTextAxis(buffer), strict: true });
  const scores = result.scores.map((s) => `${s.deg}:${s.mean}/${s.words}`).join(' ');
  const label = result.rotation ? `PUTAR ${result.rotation}°` : 'tegak';
  console.log(`${label.padEnd(12)} ${name}  [${meta.width}x${meta.height} exif=${meta.orientation || 1}] ${scores}`);
  if (result.rotation) plan.push({ name, file, rotation: result.rotation });
}

console.log(`\n${plan.length} dari ${files.length} foto perlu diputar.`);
if (!plan.length) process.exit(0);

if (dryRun) {
  console.log('Mode --dry-run: tidak ada berkas yang diubah.');
  process.exit(0);
}

await fs.mkdir(BACKUP, { recursive: true });
for (const item of plan) {
  await fs.copyFile(item.file, path.join(BACKUP, item.name));
  // Jalur yang sama dengan runtime (view nota & upload deklarasi): EXIF dibakar,
  // putaran divalidasi ulang, penanda ditulis supaya tidak diproses dua kali.
  const applied = await ensureReceiptUpright(item.file);
  const meta = await sharp(item.file).metadata();
  console.log(`  OK  ${item.name} -> ${meta.width}x${meta.height} ` +
    `(putar ${applied.rotation}°, exif=${applied.exifBaked ? 'dibakar' : 'tetap'}, ${applied.skipped || 'ok'})`);
}
console.log(`\nSelesai. Cadangan berkas asli: ${BACKUP}`);
