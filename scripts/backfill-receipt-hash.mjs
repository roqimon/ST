// Backfill expenses.receipt_hash untuk nota lama yang tersimpan di /uploads.
// Aman dijalankan berulang: hanya baris yang hash-nya masih kosong.
//   node scripts/backfill-receipt-hash.mjs [--dry-run]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dryRun = process.argv.includes('--dry-run');
const dbPath = path.join(root, 'data.sqlite');
const uploadDir = path.join(root, 'uploads');

const db = new DatabaseSync(dbPath);
const rows = db.prepare(`
  SELECT id, receipt_path FROM expenses
  WHERE COALESCE(receipt_path, '') LIKE '/uploads/%'
    AND COALESCE(receipt_hash, '') = ''
`).all();

let updated = 0;
let missing = 0;
const update = db.prepare('UPDATE expenses SET receipt_hash = ? WHERE id = ?');

for (const row of rows) {
  const fileName = path.basename(row.receipt_path);
  const filePath = path.join(uploadDir, fileName);
  if (!fs.existsSync(filePath)) {
    missing += 1;
    continue;
  }
  const hash = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  if (!dryRun) update.run(hash, row.id);
  updated += 1;
}

console.log(JSON.stringify({
  dryRun,
  scanned: rows.length,
  updated,
  missing_files: missing,
}, null, 2));
db.close();
