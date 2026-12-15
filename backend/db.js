import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const dbPath = process.env.ST_DB_PATH || path.join(__dirname, '..', 'data.sqlite');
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
      user_id INTEGER,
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
      user_id INTEGER,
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

    CREATE TABLE IF NOT EXISTS pengajuan_st (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      st_number TEXT,
      ess_pengajuan_id INTEGER,
      detail_path TEXT,
      pemohon TEXT,
      nrp TEXT,
      dept TEXT,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      keperluan TEXT NOT NULL,
      customer TEXT,
      lokasi TEXT,
      wo_number TEXT,
      advance_money INTEGER DEFAULT 0,
      notes TEXT,
      extra_fields_json TEXT,
      raw_status TEXT DEFAULT 'DRAFT',
      status TEXT DEFAULT 'DRAFT',
      source TEXT DEFAULT 'LOCAL',
      synced_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS ess_form_schemas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      form_key TEXT UNIQUE NOT NULL,
      action_url TEXT,
      fields_json TEXT,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS pengajuan_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pengajuan_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      status TEXT DEFAULT 'pending',
      progress TEXT DEFAULT 'Menunggu antrean...',
      auto_submit INTEGER DEFAULT 0,
      screenshot_path TEXT,
      error_message TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (pengajuan_id) REFERENCES pengajuan_st(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS bp_attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      bp_employee_id TEXT DEFAULT '',
      employee_name TEXT NOT NULL,
      employee_position TEXT DEFAULT '',
      department TEXT DEFAULT '',
      work_date DATE NOT NULL,
      day_label TEXT DEFAULT '',
      duration TEXT DEFAULT '',
      clock_in TEXT DEFAULT '',
      clock_out TEXT DEFAULT '',
      clock_in_status TEXT DEFAULT '',
      clock_out_status TEXT DEFAULT '',
      clock_in_lat TEXT DEFAULT '',
      clock_in_lon TEXT DEFAULT '',
      clock_out_lat TEXT DEFAULT '',
      clock_out_lon TEXT DEFAULT '',
      clock_in_reason TEXT DEFAULT '',
      clock_out_reason TEXT DEFAULT '',
      supervisor_name TEXT DEFAULT '',
      record_id TEXT DEFAULT '',
      report_path TEXT DEFAULT '',
      synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, bp_employee_id, employee_name, work_date),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS absen_offset_state (
      user_id INTEGER PRIMARY KEY,
      step INTEGER NOT NULL DEFAULT 0,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS lembur_holidays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL DEFAULT 0,
      holiday_date DATE NOT NULL,
      name TEXT NOT NULL,
      is_national INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(holiday_date, user_id)
    );

    CREATE TABLE IF NOT EXISTS lembur_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      periode TEXT DEFAULT '',
      title TEXT DEFAULT '',
      status TEXT DEFAULT 'DRAFT',
      raw_status TEXT DEFAULT 'Draft Lokal',
      source TEXT DEFAULT 'LOCAL',
      ess_lembur_id INTEGER,
      no_registrasi TEXT DEFAULT '',
      total_jam REAL DEFAULT 0,
      total_faktor REAL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS lembur_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lembur_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      work_date DATE NOT NULL,
      day_name TEXT DEFAULT '',
      keterangan TEXT DEFAULT 'Hari Kerja',
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      duration_minutes INTEGER DEFAULT 0,
      wo_number TEXT DEFAULT '',
      keperluan TEXT NOT NULL,
      source_clock_in TEXT DEFAULT '',
      source_clock_out TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (lembur_id) REFERENCES lembur_requests(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS lembur_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lembur_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      status TEXT DEFAULT 'pending',
      progress TEXT DEFAULT 'Menunggu antrean...',
      auto_submit INTEGER DEFAULT 0,
      screenshot_path TEXT,
      error_message TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (lembur_id) REFERENCES lembur_requests(id) ON DELETE CASCADE
    );

    -- Standar tarif UPD: perusahaan (ref ''), cabang (ref = users.dept), karyawan (ref = users.id).
    -- Baris yang dipakai = yang paling spesifik; lihat backend/upd-rates.js.
    CREATE TABLE IF NOT EXISTS upd_rates (
      scope TEXT NOT NULL CHECK (scope IN ('company', 'branch', 'user')),
      ref TEXT NOT NULL DEFAULT '',
      daily INTEGER NOT NULL,
      overnight INTEGER NOT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_by INTEGER,
      PRIMARY KEY (scope, ref)
    );
  `);

  // Standar perusahaan hanya diisi sekali; jangan menimpa nilai yang sudah diubah admin.
  db.prepare(`INSERT OR IGNORE INTO upd_rates (scope, ref, daily, overnight)
              VALUES ('company', '', 79500, 132500)`).run();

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

  // Auto-migration bp_attendance: Reason clock in/out dari halaman record BP
  const attColumns = db.prepare('PRAGMA table_info(bp_attendance)').all().map(c => c.name);
  if (!attColumns.includes('clock_in_reason')) {
    db.exec("ALTER TABLE bp_attendance ADD COLUMN clock_in_reason TEXT DEFAULT '';");
  }
  if (!attColumns.includes('clock_out_reason')) {
    db.exec("ALTER TABLE bp_attendance ADD COLUMN clock_out_reason TEXT DEFAULT '';");
  }

  // Auto-migration expenses: penanda versi untuk mencegah dua perangkat saling menimpa.
  const expenseColumns = db.prepare('PRAGMA table_info(expenses)').all().map(c => c.name);
  if (!expenseColumns.includes('updated_at')) {
    db.exec('ALTER TABLE expenses ADD COLUMN updated_at DATETIME;');
    db.exec("UPDATE expenses SET updated_at = created_at WHERE updated_at IS NULL;");
  }

  // Auto-migration columns for surat_tugas table
  const stColumns = db.prepare('PRAGMA table_info(surat_tugas)').all().map(c => c.name);
  if (!stColumns.includes('ess_form_id')) {
    db.exec('ALTER TABLE surat_tugas ADD COLUMN ess_form_id INTEGER;');
  }
  if (!stColumns.includes('wo_required')) {
    db.exec('ALTER TABLE surat_tugas ADD COLUMN wo_required INTEGER DEFAULT 1;');
  }
  if (!stColumns.includes('raw_status')) {
    db.exec("ALTER TABLE surat_tugas ADD COLUMN raw_status TEXT DEFAULT '';");
  }
  // Periode resmi dari BP disimpan terpisah dari perpanjangan lokal, supaya
  // extend tidak tertimpa sync. `end_date` tetap = periode efektif (dipakai semua query lama).
  if (!stColumns.includes('official_end_date')) {
    db.exec('ALTER TABLE surat_tugas ADD COLUMN official_end_date DATE;');
    db.exec('UPDATE surat_tugas SET official_end_date = end_date WHERE official_end_date IS NULL;');
  }
  if (!stColumns.includes('extend_end_date')) {
    db.exec('ALTER TABLE surat_tugas ADD COLUMN extend_end_date DATE;');
  }


  // Auto-migration columns for work_orders table
  const woColumns = db.prepare('PRAGMA table_info(work_orders)').all().map(c => c.name);
  if (!woColumns.includes('serial_number')) {
    db.exec('ALTER TABLE work_orders ADD COLUMN serial_number TEXT;');
  }
  if (!woColumns.includes('user_id')) {
    db.exec('ALTER TABLE work_orders ADD COLUMN user_id INTEGER;');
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
          user_id INTEGER,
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
        SELECT id, user_id, wo_number, customer, unit_model, serial_number, job_description, status, created_at, COALESCE(bp_created_at, ''), detail_checked_at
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

  // Auto-migration columns for expenses table (isolasi multi-akun & penanda Non-ST manual)
  const expColumns = db.prepare('PRAGMA table_info(expenses)').all().map(c => c.name);
  if (!expColumns.includes('user_id')) {
    db.exec('ALTER TABLE expenses ADD COLUMN user_id INTEGER;');
  }
  if (!expColumns.includes('is_manual_non_st')) {
    db.exec('ALTER TABLE expenses ADD COLUMN is_manual_non_st INTEGER DEFAULT 0;');
  }
  // Sidik jari isi nota (SHA-256) untuk menolak nota yang diinput dua kali,
  // plus tautan audit ke nota asli saat user tetap memaksa menyimpan.
  if (!expColumns.includes('receipt_hash')) {
    db.exec('ALTER TABLE expenses ADD COLUMN receipt_hash TEXT;');
  }
  if (!expColumns.includes('duplicate_of_id')) {
    db.exec('ALTER TABLE expenses ADD COLUMN duplicate_of_id INTEGER;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_expenses_receipt_hash ON expenses(receipt_hash);');

  // Auto-migration columns for deklarasi_jobs table
  const jobColumns = db.prepare('PRAGMA table_info(deklarasi_jobs)').all().map(c => c.name);
  if (!jobColumns.includes('auto_submit')) {
    db.exec('ALTER TABLE deklarasi_jobs ADD COLUMN auto_submit INTEGER DEFAULT 0;');
  }

  // Auto-migration columns for pengajuan_st table
  const pengColumns = db.prepare('PRAGMA table_info(pengajuan_st)').all().map(c => c.name);
  if (!pengColumns.includes('detail_json')) {
    db.exec('ALTER TABLE pengajuan_st ADD COLUMN detail_json TEXT;');
  }

  // Migrasi lembur_holidays agar mendukung isolasi per user_id (user_id = 0 untuk libur nasional bersama)
  const holidayCols = db.prepare('PRAGMA table_info(lembur_holidays)').all().map(c => c.name);
  if (!holidayCols.includes('user_id')) {
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(`
        CREATE TABLE lembur_holidays_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL DEFAULT 0,
          holiday_date DATE NOT NULL,
          name TEXT NOT NULL,
          is_national INTEGER DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(holiday_date, user_id)
        );
        INSERT INTO lembur_holidays_new (user_id, holiday_date, name, is_national, created_at)
        SELECT 0, holiday_date, name, COALESCE(is_national, 1), COALESCE(created_at, CURRENT_TIMESTAMP)
        FROM lembur_holidays;
        DROP TABLE lembur_holidays;
        ALTER TABLE lembur_holidays_new RENAME TO lembur_holidays;
      `);
      db.exec('COMMIT;');
      console.log('[Database] Migrated lembur_holidays to per-user scope.');
    } catch (migErr) {
      try { db.exec('ROLLBACK;'); } catch {}
      throw migErr;
    }
  }

  // Auto-migration ess_form_schemas agar terisolasi per user_id: UNIQUE(user_id, form_key)
  const schemaCols = db.prepare('PRAGMA table_info(ess_form_schemas)').all().map(c => c.name);
  if (!schemaCols.includes('user_id')) {
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(`
        CREATE TABLE ess_form_schemas_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL DEFAULT 0,
          form_key TEXT NOT NULL,
          action_url TEXT,
          fields_json TEXT,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(user_id, form_key)
        );
        DROP TABLE ess_form_schemas;
        ALTER TABLE ess_form_schemas_new RENAME TO ess_form_schemas;
      `);
      db.exec('COMMIT;');
      console.log('[Database] Migrated ess_form_schemas to per-user scope (cleared global cache).');
    } catch (migErr) {
      try { db.exec('ROLLBACK;'); } catch {}
      throw migErr;
    }
  }

  db.exec('BEGIN IMMEDIATE;');
  try {
    if (!db.prepare('PRAGMA table_info(users)').all().some(col => col.name === 'offline_key')) {
      db.exec(`
        ALTER TABLE users ADD COLUMN offline_key TEXT;
        ALTER TABLE users ADD COLUMN bp_account_id TEXT;
        ALTER TABLE work_orders ADD COLUMN legacy_owner_id INTEGER;
        ALTER TABLE expenses ADD COLUMN legacy_owner_id INTEGER;
        ALTER TABLE surat_tugas ADD COLUMN bp_owner_verified INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE lembur_requests ADD COLUMN bp_owner_verified INTEGER NOT NULL DEFAULT 1;

        UPDATE work_orders SET legacy_owner_id = user_id, user_id = NULL
        WHERE user_id = 1 OR user_id NOT IN (SELECT id FROM users);

        UPDATE expenses SET user_id = (SELECT user_id FROM surat_tugas WHERE id = expenses.st_id)
        WHERE user_id IS NULL AND st_id IS NOT NULL;

        UPDATE expenses SET legacy_owner_id = user_id, user_id = NULL
        WHERE user_id NOT IN (SELECT id FROM users)
           OR (st_id IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM surat_tugas st WHERE st.id = expenses.st_id AND st.user_id = expenses.user_id
           ))
           OR (daily_plan_id IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM daily_plans dp WHERE dp.id = expenses.daily_plan_id AND dp.st_id = expenses.st_id
           ))
           OR (user_id = 1 AND st_id IS NULL AND COALESCE(receipt_path, '') NOT GLOB '/uploads/u1_*');

        UPDATE surat_tugas SET bp_owner_verified = 0 WHERE ess_form_id IS NOT NULL OR trim(COALESCE(raw_status, '')) != '';
        UPDATE lembur_requests SET bp_owner_verified = 0 WHERE source = 'BP_ESS';
        UPDATE pengajuan_st SET detail_json = NULL WHERE source = 'BP_ESS';
        UPDATE users SET fullname = bp_login, dept = NULL
        WHERE bp_login IS NOT NULL AND lower(trim(COALESCE(nrp, ''))) != lower(trim(bp_login));
        UPDATE users SET bp_cookies = NULL, bp_cookies_updated_at = NULL, nrp = NULLIF(bp_login, '');
        DELETE FROM ess_form_schemas;
      `);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS auth_sessions (
        token_hash TEXT PRIMARY KEY,
        session_id TEXT UNIQUE NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_bp_account_id ON users(bp_account_id) WHERE bp_account_id IS NOT NULL;
      CREATE VIEW IF NOT EXISTS visible_surat_tugas AS SELECT * FROM surat_tugas WHERE bp_owner_verified = 1;
      CREATE VIEW IF NOT EXISTS visible_expenses AS
        SELECT e.* FROM expenses e WHERE e.user_id IS NOT NULL AND (
          e.st_id IS NULL OR EXISTS (SELECT 1 FROM visible_surat_tugas st WHERE st.id = e.st_id AND st.user_id = e.user_id)
        ) AND (
          e.daily_plan_id IS NULL OR EXISTS (SELECT 1 FROM daily_plans dp WHERE dp.id = e.daily_plan_id AND dp.st_id = e.st_id)
        );
      CREATE VIEW IF NOT EXISTS visible_pengajuan_st AS
        SELECT p.* FROM pengajuan_st p JOIN users u ON u.id = p.user_id
        WHERE COALESCE(p.source, 'LOCAL') != 'BP_ESS' OR lower(trim(p.nrp)) = lower(trim(u.bp_login));
      CREATE VIEW IF NOT EXISTS visible_lembur_requests AS SELECT * FROM lembur_requests WHERE bp_owner_verified = 1;
      CREATE VIEW IF NOT EXISTS visible_bp_attendance AS
        SELECT a.* FROM bp_attendance a JOIN users u ON u.id = a.user_id WHERE a.bp_employee_id = u.bp_account_id;
    `);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  // Indexes untuk menjaga query tetap cepat seiring bertambahnya data
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_bp_login_unique ON users(bp_login) WHERE bp_login IS NOT NULL AND bp_login != '';
    CREATE INDEX IF NOT EXISTS idx_ess_form_schemas_user_key ON ess_form_schemas(user_id, form_key);
    CREATE INDEX IF NOT EXISTS idx_work_orders_user_created ON work_orders(user_id, bp_created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_expenses_user_st_date ON expenses(user_id, st_id, date DESC);
    CREATE INDEX IF NOT EXISTS idx_surat_tugas_user_dates ON surat_tugas(user_id, start_date DESC);
    CREATE INDEX IF NOT EXISTS idx_deklarasi_jobs_st_status ON deklarasi_jobs(st_id, status);
    CREATE INDEX IF NOT EXISTS idx_deklarasi_jobs_status_id ON deklarasi_jobs(status, id ASC);
    CREATE INDEX IF NOT EXISTS idx_daily_plans_st_date ON daily_plans(st_id, date DESC);
    CREATE INDEX IF NOT EXISTS idx_pengajuan_st_user_dates ON pengajuan_st(user_id, start_date DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_pengajuan_jobs_status_id ON pengajuan_jobs(status, id ASC);
    CREATE INDEX IF NOT EXISTS idx_bp_attendance_user_date ON bp_attendance(user_id, work_date DESC, employee_name ASC);
    CREATE INDEX IF NOT EXISTS idx_lembur_requests_user_date ON lembur_requests(user_id, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_lembur_items_lembur ON lembur_items(lembur_id, work_date ASC);
    CREATE INDEX IF NOT EXISTS idx_lembur_items_user_date ON lembur_items(user_id, work_date DESC);
    CREATE INDEX IF NOT EXISTS idx_lembur_jobs_status_id ON lembur_jobs(status, id ASC);
  `);

  // Seed hari libur nasional (tanggal merah NON cuti bersama) 2025-2027 jika tabel masih kosong
  const holidayCount = db.prepare('SELECT COUNT(*) AS cnt FROM lembur_holidays').get();
  if (!holidayCount || holidayCount.cnt === 0) {
    const defaultHolidays = [
      ['2025-01-01', 'Tahun Baru 2025 Masehi'],
      ['2025-01-27', 'Isra Mikraj Nabi Muhammad SAW'],
      ['2025-01-29', 'Tahun Baru Imlek 2576 Kongzili'],
      ['2025-03-29', 'Hari Suci Nyepi 1947 Saka'],
      ['2025-03-31', 'Hari Raya Idul Fitri 1446 H (Hari 1)'],
      ['2025-04-01', 'Hari Raya Idul Fitri 1446 H (Hari 2)'],
      ['2025-04-18', 'Wafat Yesus Kristus'],
      ['2025-04-20', 'Kebangkitan Yesus Kristus (Paskah)'],
      ['2025-05-01', 'Hari Buruh Internasional'],
      ['2025-05-12', 'Hari Raya Waisak 2569 BE'],
      ['2025-05-29', 'Kenaikan Yesus Kristus'],
      ['2025-06-01', 'Hari Lahir Pancasila'],
      ['2025-06-06', 'Hari Raya Idul Adha 1446 H'],
      ['2025-06-27', 'Tahun Baru Islam 1447 H'],
      ['2025-08-17', 'Hari Kemerdekaan RI'],
      ['2025-09-05', 'Maulid Nabi Muhammad SAW'],
      ['2025-12-25', 'Hari Raya Natal'],
      ['2026-01-01', 'Tahun Baru 2026 Masehi'],
      ['2026-01-16', 'Isra Mikraj Nabi Muhammad SAW'],
      ['2026-02-17', 'Tahun Baru Imlek 2577 Kongzili'],
      ['2026-03-19', 'Hari Suci Nyepi 1948 Saka'],
      ['2026-03-21', 'Hari Raya Idul Fitri 1447 H (Hari 1)'],
      ['2026-03-22', 'Hari Raya Idul Fitri 1447 H (Hari 2)'],
      ['2026-04-03', 'Wafat Yesus Kristus'],
      ['2026-04-05', 'Kebangkitan Yesus Kristus (Paskah)'],
      ['2026-05-01', 'Hari Buruh Internasional'],
      ['2026-05-14', 'Kenaikan Yesus Kristus'],
      ['2026-05-27', 'Hari Raya Idul Adha 1447 H'],
      ['2026-05-31', 'Hari Raya Waisak 2570 BE'],
      ['2026-06-01', 'Hari Lahir Pancasila'],
      ['2026-06-16', 'Tahun Baru Islam 1448 H'],
      ['2026-08-17', 'Hari Kemerdekaan RI'],
      ['2026-08-25', 'Maulid Nabi Muhammad SAW'],
      ['2026-12-25', 'Hari Raya Natal'],
      ['2027-01-01', 'Tahun Baru 2027 Masehi'],
    ];
    const insHol = db.prepare('INSERT OR IGNORE INTO lembur_holidays (user_id, holiday_date, name, is_national) VALUES (0, ?, ?, 1)');
    for (const [d, name] of defaultHolidays) {
      insHol.run(d, name);
    }
  }

  // Idempotency keys untuk mencegah data ganda saat retry / sinyal putus-nyambung
  db.exec(`
    CREATE TABLE IF NOT EXISTS idempotency_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      idem_key TEXT NOT NULL,
      method TEXT NOT NULL,
      path TEXT NOT NULL,
      status_code INTEGER NOT NULL DEFAULT 200,
      response_json TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, idem_key)
    );
    CREATE INDEX IF NOT EXISTS idx_idempotency_keys_created_at ON idempotency_keys(created_at);
    DELETE FROM idempotency_keys WHERE created_at < datetime('now', '-30 days');
  `);

  console.log('[Database] Native SQLite initialized.');
}
