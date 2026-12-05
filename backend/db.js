import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const dbPath = path.join(__dirname, '..', 'data.sqlite');
export const db = new DatabaseSync(dbPath);

// Enable WAL for performance & concurrency, busy timeout, and enforce foreign keys
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA foreign_keys = ON;');

export function checkpointWal(mode = 'TRUNCATE') {
  try {
    db.exec(`PRAGMA wal_checkpoint(${mode});`);
  } catch (err) {
    console.warn('[Database] WAL checkpoint warning:', err.message);
  }
}

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      fullname TEXT,
      bp_login TEXT,
      bp_password TEXT,
      nrp TEXT,
      dept TEXT,
      bp_cookies TEXT,
      bp_cookies_updated_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS surat_tugas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      st_number TEXT NOT NULL,
      title TEXT NOT NULL,
      advance_money INTEGER DEFAULT 0,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      status TEXT DEFAULT 'ACTIVE',
      ess_form_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS daily_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      st_id INTEGER NOT NULL,
      date DATE NOT NULL,
      wo_number TEXT,
      job_description TEXT,
      customer TEXT,
      upd_amount INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(st_id, date),
      FOREIGN KEY (st_id) REFERENCES surat_tugas(id)
    );

    CREATE TABLE IF NOT EXISTS work_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT 1,
      wo_number TEXT NOT NULL,
      customer TEXT,
      unit_model TEXT,
      serial_number TEXT,
      job_description TEXT,
      status TEXT DEFAULT 'ACTIVE',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, wo_number)
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT 1,
      st_id INTEGER,
      daily_plan_id INTEGER,
      date DATE NOT NULL,
      category TEXT NOT NULL,
      amount INTEGER NOT NULL,
      keterangan TEXT,
      wo_number TEXT,
      receipt_path TEXT,
      is_shared_split INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (st_id) REFERENCES surat_tugas(id),
      FOREIGN KEY (daily_plan_id) REFERENCES daily_plans(id)
    );

    CREATE TABLE IF NOT EXISTS deklarasi_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      st_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      status TEXT DEFAULT 'pending',
      progress TEXT DEFAULT 'Menunggu antrean...',
      auto_submit INTEGER DEFAULT 0,
      screenshot_path TEXT,
      error_message TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (st_id) REFERENCES surat_tugas(id)
    );
  `);

  // Auto-migration columns for users table
  const userColumns = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
  if (!userColumns.includes('nrp')) {
    db.exec('ALTER TABLE users ADD COLUMN nrp TEXT;');
  }
  if (!userColumns.includes('dept')) {
    db.exec('ALTER TABLE users ADD COLUMN dept TEXT;');
  }
  if (!userColumns.includes('position')) {
    db.exec('ALTER TABLE users ADD COLUMN position TEXT;');
  }
  if (!userColumns.includes('bp_cookies')) {
    db.exec('ALTER TABLE users ADD COLUMN bp_cookies TEXT;');
  }
  if (!userColumns.includes('bp_cookies_updated_at')) {
    db.exec('ALTER TABLE users ADD COLUMN bp_cookies_updated_at DATETIME;');
  }

  // Auto-migration columns for surat_tugas table
  const stColumns = db.prepare('PRAGMA table_info(surat_tugas)').all().map(c => c.name);
  if (!stColumns.includes('ess_form_id')) {
    db.exec('ALTER TABLE surat_tugas ADD COLUMN ess_form_id INTEGER;');
  }
  if (!stColumns.includes('wo_required')) {
    db.exec('ALTER TABLE surat_tugas ADD COLUMN wo_required INTEGER DEFAULT 1;');
  }

  // Auto-migration columns for work_orders table
  const woColumns = db.prepare('PRAGMA table_info(work_orders)').all().map(c => c.name);
  if (!woColumns.includes('serial_number')) {
    db.exec('ALTER TABLE work_orders ADD COLUMN serial_number TEXT;');
  }
  if (!woColumns.includes('user_id')) {
    db.exec('ALTER TABLE work_orders ADD COLUMN user_id INTEGER DEFAULT 1;');
  }
  if (!woColumns.includes('detail_checked_at')) {
    db.exec('ALTER TABLE work_orders ADD COLUMN detail_checked_at DATETIME;');
  }
  if (!woColumns.includes('bp_created_at')) {
    db.exec("ALTER TABLE work_orders ADD COLUMN bp_created_at TEXT DEFAULT '';");
  }

  // Migrasi work_orders dari UNIQUE(wo_number) global menjadi UNIQUE(user_id, wo_number) agar multi-akun tidak saling menimpa WO
  const woSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'work_orders'").get();
  if (woSchema && woSchema.sql && /wo_number\s+TEXT\s+UNIQUE/i.test(woSchema.sql)) {
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(`
        CREATE TABLE work_orders_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER DEFAULT 1,
          wo_number TEXT NOT NULL,
          customer TEXT,
          unit_model TEXT,
          serial_number TEXT,
          job_description TEXT,
          status TEXT DEFAULT 'ACTIVE',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          bp_created_at TEXT DEFAULT '',
          detail_checked_at DATETIME,
          UNIQUE(user_id, wo_number)
        );
        INSERT INTO work_orders_new (id, user_id, wo_number, customer, unit_model, serial_number, job_description, status, created_at, bp_created_at, detail_checked_at)
        SELECT id, COALESCE(user_id, 1), wo_number, customer, unit_model, serial_number, job_description, status, created_at, COALESCE(bp_created_at, ''), detail_checked_at
        FROM work_orders;
        DROP TABLE work_orders;
        ALTER TABLE work_orders_new RENAME TO work_orders;
      `);
      db.exec('COMMIT;');
      console.log('[Database] Migrated work_orders to UNIQUE(user_id, wo_number).');
    } catch (migErr) {
      try { db.exec('ROLLBACK;'); } catch {}
      throw migErr;
    }
  }

  // Auto-migration columns for expenses table (isolasi multi-akun)
  const expColumns = db.prepare('PRAGMA table_info(expenses)').all().map(c => c.name);
  if (!expColumns.includes('user_id')) {
    db.exec('ALTER TABLE expenses ADD COLUMN user_id INTEGER;');
    db.exec(`
      UPDATE expenses
      SET user_id = COALESCE(
        (SELECT st.user_id FROM surat_tugas st WHERE st.id = expenses.st_id),
        1
      )
      WHERE user_id IS NULL;
    `);
  }

  // Auto-migration columns for deklarasi_jobs table
  const jobColumns = db.prepare('PRAGMA table_info(deklarasi_jobs)').all().map(c => c.name);
  if (!jobColumns.includes('auto_submit')) {
    db.exec('ALTER TABLE deklarasi_jobs ADD COLUMN auto_submit INTEGER DEFAULT 0;');
  }

  // Indexes untuk menjaga query tetap cepat seiring bertambahnya data
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_work_orders_user_created ON work_orders(user_id, bp_created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_expenses_user_st_date ON expenses(user_id, st_id, date DESC);
    CREATE INDEX IF NOT EXISTS idx_surat_tugas_user_dates ON surat_tugas(user_id, start_date DESC);
    CREATE INDEX IF NOT EXISTS idx_deklarasi_jobs_st_status ON deklarasi_jobs(st_id, status);
    CREATE INDEX IF NOT EXISTS idx_deklarasi_jobs_status_id ON deklarasi_jobs(status, id ASC);
    CREATE INDEX IF NOT EXISTS idx_daily_plans_st_date ON daily_plans(st_id, date DESC);
  `);

  // Default demo user if empty
  const userCheck = db.prepare('SELECT COUNT(*) as count FROM users').get();
  if (userCheck.count === 0) {
    db.prepare(`
      INSERT INTO users (username, fullname, bp_login, bp_password)
      VALUES (?, ?, ?, ?)
    `).run('mekanik', 'Mekanik Lapangan', '', '');
  }

  console.log('[Database] Native SQLite initialized.');
}
