import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const dbPath = path.join(rootDir, 'data.sqlite');
const backupDir = path.resolve(process.env.BACKUP_DIR || path.join(rootDir, 'backups'));
const retainCount = Math.max(1, Number(process.env.BACKUP_RETAIN || 14));

if (!fs.existsSync(dbPath)) {
  console.error('Database data.sqlite tidak ditemukan:', dbPath);
  process.exit(1);
}

fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outPath = path.join(backupDir, `data-${stamp}.sqlite`);
const escapedOut = outPath.replace(/'/g, "''");

const db = new DatabaseSync(dbPath);
try {
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA wal_checkpoint(PASSIVE);');
  db.exec(`VACUUM INTO '${escapedOut}';`);
} finally {
  db.close();
}
fs.chmodSync(outPath, 0o600);

const backups = fs.readdirSync(backupDir)
  .filter((name) => /^data-.*\.sqlite$/.test(name))
  .sort()
  .reverse();

for (const oldName of backups.slice(retainCount)) {
  fs.unlinkSync(path.join(backupDir, oldName));
}

console.log(`Backup SQLite selesai: ${outPath} (tersimpan ${Math.min(backups.length, retainCount)} file)`);
