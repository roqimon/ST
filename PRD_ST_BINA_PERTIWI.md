# Product Requirements Document (PRD) & Technical Specification
## Aplikasi Deklarasi Surat Tugas (ST) & Work Order — PT Bina Pertiwi

**Nama Paket:** `bina-pertiwi-st-deklarasi` (`v1.0.0`)  
**Tipe Aplikasi:** Mobile-First Progressive Web App (PWA) + Node.js Backend + Headless Browser Automation  
**Target Pengguna:** Mekanik / Teknisi Lapangan PT Bina Pertiwi  
**Sumber Kebenaran Dokumen:** Audit menyeluruh codebase `/home/ubuntu/ST`

---

## 1. Ringkasan Produk & Tujuan Bisnis

Aplikasi **Deklarasi ST Bina Pertiwi (`ST-BP`)** adalah aplikasi web mobile-first (PWA) yang dirancang untuk membantu mekanik/teknisi lapangan mencatat seluruh biaya perjalanan dinas secara real-time, memetakannya ke **Surat Tugas (ST)** dan **Work Order (WO)**, memvalidasi kelengkapan bukti/nota, serta mengotomatisasi pengisian formulir **Deklarasi Dinas** ke portal internal **Bitrix24 ESS Bina Pertiwi (`https://apps.binapertiwi.co.id`)**.

### Masalah yang Diselesaikan
1. Pencatatan pengeluaran lapangan sering tercecer atau dilakukan sebelum Surat Tugas resmi terbit di sistem ESS.
2. Satu bukti transaksi (seperti tagihan hotel atau sewa transport) sering perlu dibagi ke beberapa tanggal dinas dan beberapa nomor Work Order berbeda.
3. Pengisian form deklarasi di portal web desktop Bitrix24 ESS memakan waktu jika dilakukan manual satu per satu dari ponsel di lapangan.
4. Risiko tanggal dinas bertabrakan antar Surat Tugas atau kekurangan nomor WO/nota saat proses verifikasi.

---

## 2. Arsitektur Sistem & Tech Stack

### 2.1 Tech Stack
| Lapisan | Teknologi / Library | Keterangan |
| :--- | :--- | :--- |
| **Runtime** | Node.js (ES Modules, `"type": "module"`) | Entrypoint: `backend/server.js` |
| **Web Server** | `express` (`^4.21.2`) | Port `3005`, bind `0.0.0.0` |
| **Database** | `node:sqlite` (`DatabaseSync`) | File `data.sqlite` dengan mode `WAL` & `PRAGMA foreign_keys = ON` |
| **Upload File** | `multer` (`^1.4.5-lts.1`) | Storage lokal ke `uploads/`, max `5 MB`, filter MIME |
| **CORS** | `cors` (`^2.8.5`) | Whitelist via `process.env.ALLOWED_ORIGINS` |
| **Automasi Browser** | `playwright` (`^1.50.1` - Chromium headless) | Autofill & submit form deklarasi Bitrix24 |
| **Ekspor Excel** | `exceljs` (`^4.4.0`) | Generator `.xlsx` di `backend/excel-export.js` |
| **Frontend** | Vanilla HTML5, CSS3, ES6+ JavaScript | Single-page mobile layout (`max-width: 440px`) + PWA |
| **Font** | Google Fonts (`Plus Jakarta Sans`) | Bobot 400, 500, 600, 700, 800 |

### 2.2 Struktur Direktori Codebase
```text
/home/ubuntu/ST
├── package.json
├── data.sqlite                 # Database SQLite (+ -shm, -wal)
├── backend/
│   ├── server.js               # Express server, auth middleware, seluruh REST API, scheduler auto-sync 24 jam
│   ├── db.js                   # Inisialisasi skema SQLite, auto-migration kolom, seed user default
│   ├── crypto-utils.js         # Enkripsi AES-256-GCM & token sesi HMAC-SHA256
│   ├── date-lock.js            # Validasi bentrok rentang tanggal antar ST per user
│   ├── bp-sync.js              # HTTP client & HTML parser sinkronisasi portal apps.binapertiwi.co.id
│   ├── job-queue.js            # Antrean sekuensial in-memory untuk job autofill deklarasi
│   ├── bitrix-autofill.js      # Playwright headless autofill form deklarasi & screenshot
│   └── excel-export.js         # Generator file Excel (.xlsx) rekap deklarasi
├── public/
│   ├── index.html              # Markup seluruh halaman inline & modal-modal aplikasi
│   ├── style.css               # Design system, palet warna BP, layout mobile, accordion & modal sheet
│   ├── app.js                  # Seluruh logika state, rendering, event, kalkulasi, gesture, & API client
│   ├── manifest.json           # Konfigurasi PWA (ST-BP)
│   ├── sw.js                   # Service Worker (Network-first + fallback cache)
│   ├── bp_logo.png
│   ├── icon-192.png
│   └── icon-512.png
└── uploads/
    ├── <file nota>             # Foto/PDF bukti transaksi
    └── screenshots/            # Screenshot hasil preview/submit Bitrix24 Playwright
```

### 2.3 Konfigurasi Server & CORS (`backend/server.js`)
- **Port:** `3005`, listen di `0.0.0.0`.
- **Static Files:**
  - `/` -> `public/`
  - `/uploads` -> `uploads/`
- **CORS Allowed Origins:** Diambil dari `process.env.ALLOWED_ORIGINS` atau default:
  - `http://localhost:3005`
  - `http://127.0.0.1:3005`
  - `https://st.bpservice.web.id`
  - `https://st.bpservice.web.id`
  - Request tanpa header `origin` (misal mobile/same-origin/curl) diizinkan.

---

## 3. Skema Database SQLite (`backend/db.js`)

Database menggunakan `node:sqlite` (`DatabaseSync`) pada `data.sqlite` dengan `journal_mode = WAL` dan `foreign_keys = ON`.

### 3.1 Tabel `users`
Menyimpan akun pengguna, kredensial portal Bina Pertiwi, profil karyawan, dan cookie sesi Bitrix24.
| Kolom | Tipe | Constraint / Default | Keterangan |
| :--- | :--- | :--- | :--- |
| `id` | `INTEGER` | `PRIMARY KEY AUTOINCREMENT` | ID internal user |
| `username` | `TEXT` | `UNIQUE NOT NULL` | Username / NRP login |
| `fullname` | `TEXT` | - | Nama lengkap karyawan (hasil sync atau username) |
| `bp_login` | `TEXT` | - | Username portal `apps.binapertiwi.co.id` |
| `bp_password` | `TEXT` | - | Password portal BP (dienkripsi AES-256-GCM saat `/api/auth/login`) |
| `nrp` | `TEXT` | - | Nomor Registrasi Pokok karyawan (auto-migrated) |
| `dept` | `TEXT` | - | Departemen/cabang karyawan (auto-migrated) |
| `position` | `TEXT` | - | Jabatan karyawan (auto-migrated) |
| `bp_cookies` | `TEXT` | - | Cookie sesi Bitrix24 untuk reuse |
| `bp_cookies_updated_at` | `DATETIME` | - | Timestamp pembaruan cookie (auto-migrated) |
| `created_at` | `DATETIME` | `DEFAULT CURRENT_TIMESTAMP` | Waktu pembuatan |

- **Seed Default:** Jika tabel `users` kosong (`COUNT(*) === 0`), otomatis menyisipkan 1 user: `username = 'mekanik'`, `fullname = 'Mekanik Lapangan'`, `bp_login = ''`, `bp_password = ''`.

### 3.2 Tabel `surat_tugas`
Menyimpan daftar Surat Tugas Dinas milik pengguna.
| Kolom | Tipe | Constraint / Default | Keterangan |
| :--- | :--- | :--- | :--- |
| `id` | `INTEGER` | `PRIMARY KEY AUTOINCREMENT` | ID ST lokal |
| `user_id` | `INTEGER` | `NOT NULL`, `FK -> users(id)` | Pemilik ST |
| `st_number` | `TEXT` | `NOT NULL` | Nomor registrasi pengajuan / ST (misal `BP/HC/PST/...`) |
| `title` | `TEXT` | `NOT NULL` | Keperluan dinas + `(lokasi)` |
| `advance_money` | `INTEGER` | `DEFAULT 0` | Total uang muka (Rp) |
| `start_date` | `DATE` | `NOT NULL` | Tanggal mulai (`YYYY-MM-DD`) |
| `end_date` | `DATE` | `NOT NULL` | Tanggal selesai (`YYYY-MM-DD`) |
| `status` | `TEXT` | `DEFAULT 'ACTIVE'` | `ACTIVE`, `ON_PROGRESS`, `DECLARED`, dll. |
| `ess_form_id` | `INTEGER` | - | ID form deklarasi pada `form_deklarasidinas.php?id=...` (auto-migrated) |
| `wo_required` | `INTEGER` | `DEFAULT 1` | Flag apakah deklarasi wajib mencantumkan No WO (`1`/`0`) (auto-migrated) |
| `created_at` | `DATETIME` | `DEFAULT CURRENT_TIMESTAMP` | Waktu dibuat |

### 3.3 Tabel `daily_plans`
Menyimpan rencana harian, pembebanan WO default harian, dan nominal UPD harian per ST.
| Kolom | Tipe | Constraint / Default | Keterangan |
| :--- | :--- | :--- | :--- |
| `id` | `INTEGER` | `PRIMARY KEY AUTOINCREMENT` | ID daily plan |
| `st_id` | `INTEGER` | `NOT NULL`, `FK -> surat_tugas(id)` | Referensi ST |
| `date` | `DATE` | `NOT NULL` | Tanggal (`YYYY-MM-DD`) |
| `wo_number` | `TEXT` | - | Nomor WO harian |
| `job_description` | `TEXT` | - | Deskripsi pekerjaan / unit & SN |
| `customer` | `TEXT` | - | Nama pelanggan |
| `upd_amount` | `INTEGER` | `DEFAULT 0` | Nominal UPD harian (mis. `0`, `79500`, `132500`) |
| `created_at` | `DATETIME` | `DEFAULT CURRENT_TIMESTAMP` | Waktu dibuat |
| **Unique Key** | - | `UNIQUE(st_id, date)` | Satu baris per tanggal per ST |

### 3.4 Tabel `work_orders`
Master daftar Work Order hasil sinkronisasi Bitrix atau input manual.
| Kolom | Tipe | Constraint / Default | Keterangan |
| :--- | :--- | :--- | :--- |
| `id` | `INTEGER` | `PRIMARY KEY AUTOINCREMENT` | ID WO lokal |
| `wo_number` | `TEXT` | `UNIQUE NOT NULL` | Nomor WO (mis. `4200066042`, `6000073004`) |
| `customer` | `TEXT` | - | Nama customer |
| `unit_model` | `TEXT` | - | Model unit / Material (sebelum `/`) |
| `serial_number` | `TEXT` | - | Serial Number unit (auto-migrated) |
| `job_description` | `TEXT` | - | Deskripsi pekerjaan |
| `status` | `TEXT` | `DEFAULT 'ACTIVE'` | `ACTIVE` atau `CLOSED` |
| `user_id` | `INTEGER` | `DEFAULT 1` | ID user pemilik data WO (auto-migrated) |
| `bp_created_at` | `TEXT` | `DEFAULT ''` | Tanggal pembuatan task di Bitrix (`YYYY-MM-DD HH:mm:ss`) (auto-migrated di `server.js`) |
| `created_at` | `DATETIME` | `DEFAULT CURRENT_TIMESTAMP` | Waktu simpan lokal |

### 3.5 Tabel `expenses`
Menyimpan seluruh transaksi pengeluaran, baik yang terikat ST maupun yang berada di Staging (`st_id IS NULL`).
| Kolom | Tipe | Constraint / Default | Keterangan |
| :--- | :--- | :--- | :--- |
| `id` | `INTEGER` | `PRIMARY KEY AUTOINCREMENT` | ID transaksi |
| `st_id` | `INTEGER` | `FK -> surat_tugas(id)` (nullable) | `NULL` jika transaksi Non-ST (Staging) |
| `daily_plan_id` | `INTEGER` | `FK -> daily_plans(id)` (nullable) | Relasi ke hari di `daily_plans` |
| `date` | `DATE` | `NOT NULL` | Tanggal transaksi (`YYYY-MM-DD`) |
| `category` | `TEXT` | `NOT NULL` | Kategori pengeluaran |
| `amount` | `INTEGER` | `NOT NULL` | Nominal dalam Rupiah |
| `keterangan` | `TEXT` | - | Deskripsi transaksi |
| `wo_number` | `TEXT` | - | Nomor WO pembebanan |
| `receipt_path` | `TEXT` | - | Path lokal (`/uploads/...`) atau URL eksternal dari sync |
| `is_shared_split` | `INTEGER` | `DEFAULT 0` | `1` jika dibuat dari fitur Bulk Input / Split Nota |
| `created_at` | `DATETIME` | `DEFAULT CURRENT_TIMESTAMP` | Waktu pencatatan |

### 3.6 Tabel `deklarasi_jobs`
Menyimpan antrean dan riwayat eksekusi automasi Playwright ke Bitrix24.
| Kolom | Tipe | Constraint / Default | Keterangan |
| :--- | :--- | :--- | :--- |
| `id` | `INTEGER` | `PRIMARY KEY AUTOINCREMENT` | ID job |
| `st_id` | `INTEGER` | `NOT NULL`, `FK -> surat_tugas(id)` | ST yang dideklarasikan |
| `user_id` | `INTEGER` | `NOT NULL` | ID user pengeksekusi |
| `status` | `TEXT` | `DEFAULT 'pending'` | `pending`, `running`, `completed`, `failed` |
| `progress` | `TEXT` | `DEFAULT 'Menunggu antrean...'` | Pesan status progres live |
| `screenshot_path` | `TEXT` | - | URL relatif screenshot hasil pengisian (`/uploads/screenshots/...`) |
| `error_message` | `TEXT` | - | Pesan error jika status `failed` |
| `created_at` | `DATETIME` | `DEFAULT CURRENT_TIMESTAMP` | Waktu job masuk antrean |
| `updated_at` | `DATETIME` | `DEFAULT CURRENT_TIMESTAMP` | Waktu update terakhir |

---

## 4. Keamanan, Kriptografi & Autentikasi Multi-User

### 4.1 Kriptografi (`backend/crypto-utils.js`)
- **Secret Key Derivation:** `SHA-256` dari `process.env.APP_SECRET || 'bp-st-deklarasi-default-secret-2026'`.
- **Enkripsi Password BP (`encryptSecret` / `decryptSecret`):**
  - Algoritma: `AES-256-GCM` dengan 12-byte random IV.
  - Format tersimpan: `enc:<ivHex>:<tagHex>:<encryptedHex>`.
  - Backward compatibility: jika string tidak diawali `enc:`, `decryptSecret` mengembalikan plaintext apa adanya; jika gagal dekripsi, mengembalikan `null`.
- **Token Sesi (`signToken` / `verifyToken`):**
  - Token gaya JWT compact (`header.body.sig` base64url) menggunakan HMAC-SHA256 (`HS256`) tanpa library eksternal.
  - Masa berlaku default: `7 * 24 * 3600` detik (7 hari).
  - Verifikasi signature menggunakan `crypto.timingSafeEqual` dan validasi `payload.exp`.

### 4.2 Middleware Autentikasi API (`backend/server.js`)
- Berlaku untuk semua rute `/api/*` **kecuali** `/api/auth/login`.
- Mengekstrak `Bearer <token>` dari header `Authorization`, memverifikasi token via `verifyToken(token)`.
- Jika tidak valid atau tidak memiliki `payload.userId`: mengembalikan `401 Unauthorized` dengan pesan `"Sesi tidak valid atau telah berakhir. Silakan login ulang."`.
- Jika valid: menyetel `req.authUserId = Number(payload.userId)` dan menimpa `req.headers['x-user-id'] = String(req.authUserId)`.

### 4.3 Autentikasi Frontend (`public/app.js` - `initMultiUserAuth`)
- Membungkus `window.fetch` global:
  - Untuk setiap request ke `/api/*`, otomatis menyuntikkan header `x-user-id` (dari `localStorage.st_user`) dan `Authorization: Bearer <st_token>` (dari `localStorage.st_token`).
  - Jika respons status `401` (selain `/api/auth/login`), menghapus `st_user` & `st_token` dari `localStorage` dan me-reload halaman jika sebelumnya ada sesi.
- Jika saat `DOMContentLoaded` tidak ditemukan `st_user.id` atau `st_token`, merender overlay fullscreen login **"Masuk Apps Bina Pertiwi"** (`#st-auth-overlay`) dengan:
  - Input NRP (`#st-auth-user`), input Password (`#st-auth-pass`) + tombol toggle lihat password (`#st-toggle-pass`), dukungan submit via tombol `Enter`.
  - Validasi login langsung ke portal Bina Pertiwi melalui `POST /api/auth/login`.
  - Saat berhasil, menyimpan `st_user` dan `st_token` ke `localStorage` dan me-reload aplikasi.

---

## 5. Spesifikasi Lengkap REST API Backend (`backend/server.js`)

### 5.1 Autentikasi & Akun BP
| Method & Endpoint | Input | Perilaku & Output |
| :--- | :--- | :--- |
| `POST /api/auth/login` | JSON `{ username, password }` | Validasi wajib isi (`400`). Panggil `authenticateBP(cleanUser, password)` ke Bitrix (`401` jika gagal). Cari user berdasar `username` atau `bp_login`. Enkripsi password dengan `encryptSecret`. Insert atau update user beserta `bp_cookies`. Terbitkan token via `signToken({ userId, username })`. Balas `{ success: true, token, user }`. Memicu `syncBitrixData(..., { skipDetails: true })` di latar belakang (fire-and-forget). |
| `GET /api/user/bp-account` | Query/Header user ID | Mengembalikan `{ id, username, fullname, bp_login }` milik user saat ini. |
| `POST /api/user/bp-account` | JSON `{ bp_login, bp_password?, user_id? }` | Validasi `bp_login` wajib diisi (`400`). Memperbarui `bp_login` (dan `bp_password` jika dikirim) pada tabel `users`. |

### 5.2 Surat Tugas & Perencanaan Harian
| Method & Endpoint | Input | Perilaku & Output |
| :--- | :--- | :--- |
| `GET /api/st` | Query `?limit=N` | Mengambil semua `surat_tugas` milik `req.authUserId` diurutkan `start_date DESC`, disertai subquery agregasi `total_expenses` (`SUM(expenses.amount)`) dan `total_days` (`COUNT(daily_plans)`). |
| `GET /api/st/occupied-dates` | Query `?exclude_st_id=` | Memanggil `getOccupiedRanges(userId, excludeStId)` untuk mengembalikan `{ occupied: [...] }` daftar rentang tanggal yang sudah dikunci ST lain. |
| `POST /api/st` | JSON `{ st_number, title, advance_money, start_date, end_date }` | Validasi kelengkapan (`400`), `end_date >= start_date` (`400`), dan `checkDateOverlap` (`409` jika bentrok). Insert ke `surat_tugas`, auto-generate `daily_plans` untuk tiap hari `start_date..end_date` dengan `upd_amount = 0`, lalu panggil `autoLinkUnassignedExpensesToSt(stId)`. Mengembalikan `{ success: true, st_id, auto_linked_count }`. |
| `POST /api/st/:id/extend` | Param `id`, JSON `{ new_end_date }` | Cek keberadaan ST (`404`), `new_end_date >= st.start_date` (`400`), cek `checkDateOverlap(..., st.id)` (`409`). Update `end_date` ST, auto-generate baris `daily_plans` baru (`INSERT OR IGNORE`) dengan `upd_amount = 132500`, jalankan `autoLinkUnassignedExpensesToSt`. Mengembalikan `{ success: true, st, added_days, auto_linked_count }`. |
| `GET /api/st/:id` | Param `id` | Mengembalikan `{ st, days, total_expenses }`. `days` diurutkan `dp.date DESC` dengan agregasi `day_expenses` per `daily_plan_id`. |
| `PUT /api/daily-plan/:id` | Param `id`, JSON `{ wo_number, job_description, customer, upd_amount }` | Update langsung `wo_number`, `job_description`, `customer`, dan `upd_amount` (default fallback `132500` jika `undefined`). |
| `POST /api/daily-plan` | JSON `{ st_id, date, wo_number, job_description, customer, upd_amount }` | Validasi `st_id` & `date` (`400`), ST exist (`404`), `checkDateOverlap` (`409`). Upsert `daily_plans` (`ON CONFLICT(st_id, date) DO UPDATE`, default `upd_amount = 132500`). Jika `date < st.start_date` atau `date > st.end_date`, otomatis memperbarui `start_date`/`end_date` ST. |

### 5.3 Work Orders & Sinkronisasi Portal BP
| Method & Endpoint | Input | Perilaku & Output |
| :--- | :--- | :--- |
| `GET /api/wo` | Query `?include_closed=true` | Mengambil WO milik user dengan filter `wo_number != 'Worktime'`, diurutkan `COALESCE(NULLIF(bp_created_at, ''), created_at) DESC, id DESC`. Tanpa `include_closed=true`, dibatasi `LIMIT 200`. |
| `POST /api/wo` | JSON `{ wo_number, customer, unit_model, job_description, status }` | Menambah WO manual ke `work_orders` (`status` default `'ACTIVE'`). Error `400` jika `wo_number` kosong atau duplikat. |
| `POST /api/wo/sync` | JSON `{ bp_login?, bp_password?, user_id? }` | Jika tidak dikirim di body, mengambil kredensial user dari DB dan mendekripsi `bp_password` via `decryptSecret`. Memanggil `syncBitrixData(bp_login, bp_password, user.bp_cookies)`. Memperbarui `bp_cookies` & `bp_cookies_updated_at`. Update profil user (`fullname`, `nrp`, `dept`). Upsert seluruh `workOrders` (melindungi data customer agar placeholder `PT Bina Pertiwi` tidak menimpa data valid). Mencari hingga 20 WO lama yang `unit_model`/`customer`-nya masih kosong/placeholder via `lists.php?apply_filter=Y&FIND=<wo_number>` dan mengambil detailnya. Menghapus ST stale berawalan `BP/HC/DKL/` atau ST user yang sudah tidak ada di daftar `result.stList` (cascade hapus `expenses`, `daily_plans`, `deklarasi_jobs`, `surat_tugas`). Upsert ST baru/existing, generate `daily_plans` (`upd_amount = 0`), panggil `autoLinkUnassignedExpensesToSt`. Jika ST belum punya `expenses`, impor semua `st.expenses` dari portal BP; jika sudah punya, lakukan backfill `wo_number` & `receipt_path` pada `expenses` dan `daily_plans` yang masih kosong. Mengembalikan `{ success: true, synced_wo_count, synced_st_count, employee, message, work_orders, surat_tugas }`. |

### 5.4 Pengeluaran (Expenses) & Upload Nota
- **Konfigurasi Multer (`upload.single('receipt')`):**
  - Direktori: `uploads/`.
  - Batas ukuran: `5 MB` (`5 * 1024 * 1024` bytes).
  - MIME yang diizinkan: `image/jpeg`, `image/png`, `image/webp`, `application/pdf`.
  - Penamaan awal acak `<timestamp>_<random>.<ext>`, kemudian pada `POST /api/expenses` & `PUT /api/expenses/:id` diubah oleh `renameReceiptFile` menjadi `<DD-MM-YYYY>_<Kategori>_<Nominal>_<4digitRandom>.<ext>`.

| Method & Endpoint | Input | Perilaku & Output |
| :--- | :--- | :--- |
| `GET /api/expenses` | Query `?st_id=&date=&unassigned=true\|1` | Filter `st_id IS NULL` jika `unassigned`, atau `st_id = ?`, plus opsional `date = ?`. Urutan: `date DESC, id DESC`. |
| `POST /api/expenses` | Multipart form (`receipt`, `date`, `category`, `amount`, `keterangan`, `wo_number`, `st_id?`, `daily_plan_id?`) | Menamakan ulang file nota. Mencocokkan `date` terhadap ST milik `userId` (`start_date <= date AND end_date >= date`, `ORDER BY id DESC LIMIT 1`). Jika cocok, otomatis menetapkan `st_id`, `INSERT OR IGNORE` `daily_plans` (`upd_amount = 0`), dan mengaitkan `daily_plan_id`. Jika tidak ada ST yang cocok, tersimpan sebagai Non-ST (`st_id = NULL`, `daily_plan_id = NULL`). |
| `POST /api/expenses/split` | Multipart form (`receipt`, `st_id`, `category`, `splits_json`, `keterangan`) | Mem-parse `splits_json` (array item `{ date, amount, wo_number, keterangan, daily_plan_id, st_id, is_non_st }`). Menyimpan tiap baris dengan `is_shared_split = 1` dan memakai 1 file `receipt_path` yang sama untuk seluruh baris split. Item dengan `is_non_st` atau `item.st_id === null` disimpan dengan `st_id = NULL`. |
| `POST /api/expenses/assign-to-st` | JSON `{ st_id, expense_ids[] }` | Memvalidasi ST ada (`404`). Untuk tiap `expense_id`, mencari `daily_plan` pada ST tersebut sesuai `exp.date`. Jika tanggal di luar ST (tidak ada `daily_plan`), menggagalkan dengan `400` dan pesan anjuran *Extend Tanggal ST*. Jika ada, meng-update `st_id` dan `daily_plan_id`. |
| `PUT /api/expenses/:id` | Multipart form (`receipt?`, `category`, `amount`, `keterangan`, `wo_number`, `date`, `st_id`) | Memungkinkan pemindahan pengeluaran antar ST atau dilepas ke Non-ST (`st_id = null`). Jika `targetStId && newDate`, mencari atau membuat otomatis `daily_plans` untuk ST tujuan. Memperbarui seluruh field + file nota baru jika diunggah. |
| `DELETE /api/expenses/:id` | Param `id` | Menghapus baris di tabel `expenses` serta menghapus file fisik `receipt_path` dari folder `uploads/` (`deleteReceiptFile`). |
| `POST /api/expenses/bulk-delete` | JSON `{ ids: number[] }` | Validasi integer positif (`400`). Menghapus seluruh baris dalam transaksi `BEGIN IMMEDIATE ... COMMIT` dan membersihkan seluruh file bukti fisiknya dari disk. |

### 5.5 Analisis, Ekspor, Validasi & Deklarasi
| Method & Endpoint | Input | Perilaku & Output |
| :--- | :--- | :--- |
| `GET /api/st/:id/analysis` | Param `id` | Mengembalikan `{ by_wo, by_category }` hasil agregasi `SUM(amount)` & `COUNT(*)` pada `expenses` ST tersebut. Item tanpa WO dikelompokkan sebagai `'Tanpa WO (Overhead)'`. |
| `GET /api/st/:id/export-csv` | Param `id` | Mengunduh file CSV (`Rekap_ST_<st_number>.csv`) berisi header ST (`Nomor ST`, `Nama Tugas`, `Uang Muka`) dan tabel `Tanggal,Kategori,Nominal,Keterangan,Nomor WO` urut `date ASC, id ASC`. |
| `GET /api/st/:id/check-completeness` | Param `id` | Cek kelengkapan data deklarasi. Jika `st.wo_required === 0/false`, langsung mengembalikan `{ missingWo: [], missingReceipt: [] }`. Jika `wo_required` aktif: `missingWo` berisi item tanpa `wo_number`, `missingReceipt` berisi item non-UPD (deteksi regex `/\bupd\b\|upah\s*perjalanan\s*dinas/i` pada `category` / `description`) yang tidak memiliki `receipt_path`. |
| `POST /api/st/:id/declare` | Param `id`, JSON `{ autoSubmit?: boolean }` | Validasi ST ada (`404`). Cek seluruh `expenses` (di-JOIN ke `work_orders`): setiap pengeluaran **wajib** memiliki `keterangan` atau data fallback dari WO (`job_description`, `unit_model`, `serial_number`, `customer`); jika ada yang kosong keduanya, ditolak `400`. Jika lolos, memanggil `enqueueDeclarationJob(stId, userId, Boolean(autoSubmit))` dan mengembalikan `{ success: true, jobId, status: 'pending', autoSubmit }`. |
| `GET /api/jobs/:jobId` | Param `jobId` | Mengembalikan record `deklarasi_jobs` terbaru untuk polling status dari frontend. |

### 5.6 Scheduler Auto-Sync Latar Belakang (`backend/server.js`)
- Saat server menyala, mendaftarkan `setInterval` setiap **24 jam** (`24 * 60 * 60 * 1000` ms) untuk menyinkronkan user `DEFAULT_USER_ID` (`1`) secara otomatis jika memiliki `bp_login` dan `bp_password`. *(Catatan teknis pada Bagian 10 mengenai URL endpoint yang dipanggil oleh interval ini).*

---

## 6. Logika Bisnis & Modul Otomasi Backend

### 6.1 Date-Lock & Anti-Overlap (`backend/date-lock.js`)
- **Tujuan:** Mencegah satu karyawan memiliki dua Surat Tugas aktif/deklarasi pada tanggal yang bertabrakan.
- **Status Pengecualian (`EXCLUDED_STATUS_SQL`):** ST yang berstatus mengandung `cancel`, `reject`, `tolak`, atau `void` (case-insensitive) **tidak** mengunci tanggal. Semua status lain (`ACTIVE`, `ON_PROGRESS`, `DECLARED`, `CLOSED`, dll.) mengunci tanggal.
- **Rentang Efektif (`getOccupiedRanges`):** Rentang terkunci per ST dihitung sebagai span terlebar antara `surat_tugas.start_date..end_date` dengan `MIN(daily_plans.date)..MAX(daily_plans.date)`.
- **Pengecekan (`checkDateOverlap`):** Overlap terjadi jika `r.start_date <= endDate && r.end_date >= startDate` untuk `user_id` yang sama (kecuali `excludeStId` saat melakukan extend/edit).

### 6.2 Auto-Link Pengeluaran Non-ST (`autoLinkUnassignedExpensesToSt`)
Dipanggil saat `POST /api/st`, `POST /api/st/:id/extend`, dan `POST /api/wo/sync`:
1. Mencari seluruh record `expenses` dengan `st_id IS NULL` yang `date`-nya berada di antara `st.start_date` dan `st.end_date`.
2. Memastikan `daily_plans` untuk tanggal tersebut ada (dibuat dengan `upd_amount = 0` jika belum ada).
3. Mengaitkan `st_id` dan `daily_plan_id` pada expense tersebut. Jika `expense.wo_number` kosong, mengisi otomatis dengan `daily_plans.wo_number` jika tersedia.

### 6.3 Sinkronisasi Portal Bitrix24 (`backend/bp-sync.js`)
- **Target URL (`https://apps.binapertiwi.co.id`):**
  - `LIST_WO_URL`: `/workorder/lists.php`
  - `DASHBOARD_WO_URL`: `/workorder/dashboardwo.php`
  - `LIST_ST_URL`: `/ess/list_deklarasidinas.php`
  - `LIST_PENGAJUAN_URL`: `/ess/list_pengajuandinas.php` *(parser tersedia, namun sync aktif difokuskan ke `list_deklarasidinas.php`)*
  - `LOGIN_ACTION_URL`: `/workorder/lists.php?login=yes`
- **Smart Session Reuse & Multi-Session Pool:**
  - `syncBitrixData` mencoba memakai `existingCookies`; jika HTML respons mengandung form login (`USER_LOGIN`, `USER_PASSWORD`, `form_auth`), melempar `AUTH_EXPIRED` dan otomatis melakukan `authenticateBP` ulang.
  - `createSessionPool` membuat pool hingga **5 sesi paralel** (cookie login terpisah) untuk melakukan fetch paralel ke halaman paginasi WO dan detail WO/ST agar terbebas dari **PHP session lock** bawaan server Bitrix.
- **Ekstraksi Work Order:**
  - Mengambil hingga `maxWoPages` (50 halaman penuh atau 5 halaman saat `skipDetails: true`) dari `dashboardwo.php?PAGEN_1=...`, berhenti lebih awal jika tidak ada item baru atau halaman memiliki `< 100` baris.
  - `cleanCustomerName`: menghapus entitas HTML `&amp;`, tag HTML, nilai placeholder `-`/`—`, serta prefix ID customer SAP (`^\d+\s*-\s*`, contoh `"48558 - PT ..."` menjadi `"PT ..."`).
  - Menentukan status `'CLOSED'` jika baris cocok dengan regex `/task-status-text-color-completed|completed|closed|selesai/i`, selainnya `'ACTIVE'`.
  - Memfilter hasil akhir menjadi semua WO berstatus `'ACTIVE'` ditambah top `50` WO terbaru berdasarkan Task ID; kemudian mengambil detail halaman `/workorder/view.php?id=...` untuk mengekstrak `Material` (diambil bagian sebelum `/`), `Serial Number`, `Customer Name`, dan tanggal `Task created` (`DD/MM/YYYY HH:mm:ss` -> `YYYY-MM-DD HH:mm:ss`).
- **Ekstraksi Surat Tugas & Rincian Pengeluaran ESS:**
  - Memetakan indeks kolom tabel secara dinamis dari teks `<th>` pada `list_deklarasidinas.php` (No. Registrasi Deklarasi, No. Registrasi Pengajuan/ST, Pemohon, NRP, Dept, Tanggal Mulai/Selesai `DD/MM/YYYY`, Keperluan, Customer, Lokasi, Status/Approval).
  - Pemetaan Status ST:
    - `DECLARED`: jika kolom status cocok `/dept\s*head\s*\(\s*approved\s*\)|approved|confirmed|selesai|closed/i`.
    - `ON_PROGRESS`: jika belum approved/closed tetapi `No. Registrasi Deklarasi` sudah terisi (bukan kosong / `-`).
    - `ACTIVE`: selain kondisi di atas.
  - Mengekstrak `ess_form_id` dari link `form_deklarasidinas.php?id=<id>` dan `employeeProfile` (`pemohon`, `nrp`, `dept`).
  - Pada detail ST (`parseSuratTugasDetailHtml`): membaca tabel yang mengandung `Uang Muka` dan `Tanggal Kuitansi`, menjumlahkan uang muka (`totalAdvance`), mengekstrak item pengeluaran (`category`, `amount`, `description`, `date`, `receipt_url`, `wo_number` jika `>= 6` digit), serta menentukan `woRequired` (`true` jika tabel memiliki kolom `Nomor WO`, atau jika tidak ditemukan tabel maka `false` apabila `Status Perjalanan` bertipe `Others`).

### 6.4 Antrean Pekerjaan & Playwright Autofill (`backend/job-queue.js` & `backend/bitrix-autofill.js`)
- **Antrean (`job-queue.js`):**
  - Antrean FIFO single-worker (`isProcessing` flag) memproses `deklarasi_jobs` berstatus `'pending'` secara berurutan agar tidak membebani Chromium headless secara paralel.
  - `autoSubmit` disimpan per `jobId` pada map in-memory `jobOptions`.
  - Mengirim query JOIN `expenses` dengan `work_orders` untuk memperkaya keterangan dengan data unit & customer.
- **Penggabungan Detail Perjalanan (`buildMergedTrips`):**
  - Mengelompokkan tanggal unik dari `expenses` (maksimal 1 WO per tanggal; jika di tanggal sama ada item tanpa WO `'0'` dan item ber-WO, WO non-nol akan diprioritaskan).
  - Menggabungkan hari-hari berurutan (selisih `<= 1 hari`) yang memiliki `wo_number` sama menjadi satu rentang perjalanan (`startDmy`, `endDmy`, `woNumbers`).
- **Pemetaan Kategori Form ESS (`CATEGORY_MAP`):**
  | Kategori Aplikasi ST | Kategori Target Bitrix | Prefix ID Input | Fungsi Tambah Baris JS | Upload File Nota |
  | :--- | :--- | :--- | :--- | :--- |
  | `UPD`, `Upah Perjalanan Dinas` | `Upah Perjalanan Dinas` | `upd` | `addUpd` | Tidak |
  | `Hotel`, `Laundry` | `Hotel` | `hotel` | `addHotel` | Ya |
  | `Tiket`, `Wrapping` | `Ticket` | `ticket` | `addTicket` | Ya |
  | `Cuci Mobil`, `Taxi`, `Tol`, `Parkir` | `Taxi` | `taxi` | `addTaxi` | Ya |
  | `Fuel` | `Fuel` | `bbm` | `addBbm` | Ya |
  | *(Fallback lainnya)* | `Taxi` | `taxi` | `addTaxi` | Ya |
  *(Catatan: Kategori UI `Ticket` dan `Airport Tax` di frontend belum terdaftar eksplisit di `CATEGORY_MAP` backend sehingga fallback ke `Taxi` — lihat catatan audit Bagian 10).*
- **Format Keterangan Deklarasi (`formatDeklarasiKeterangan`):**
  - Mengubah teks generik `"Bulk Upah Perjalanan Dinas (N hari)"` -> `"Perjalanan Dinas"` dan `"Split Hotel (N hari)"` -> `"Penginapan Hotel"`.
  - Menggabungkan dengan `woContext` (`"<wo_job_description> <wo_unit_model> <wo_serial_number> - <wo_customer>"`) menjadi `"<ket> - <woContext>"`.
- **Alur Eksekusi Playwright (`runBitrixAutofill`):**
  1. Launch Chromium headless (`1366x900`), suntik cookie `apps.binapertiwi.co.id`, pasang auto-accept `dialog` (alert/confirm).
  2. Buka `form_deklarasidinas.php?id=<ess_form_id>` (atau fallback `list_deklarasidinas.php`). Cek apakah redirect ke form login (`AUTH_EXPIRED`).
  3. **Isi Detail Perjalanan:** Deteksi opsi `#tripLokasi_0` yang cocok dengan `userDept`. Loop `mergedTrips`: panggil `addTrip()` untuk baris `i > 0`, isi `#tripStart_i`, `#tripEnd_i`, pilih `#tripLokasi_i`, tunggu `400ms`, lalu pilih opsi valid pertama pada `#tripDetail_i`.
  4. **Isi Rincian Pengeluaran:** Loop `expenses`: panggil `window[mapping.addFn]()` jika `idx > 0`, isi `#<prefix>Tanggal_i` (`DD/MM/YYYY`), `#<prefix>Nilai_i` (+ trigger event `change` & `blur` agar total form terhitung otomatis), `#<prefix>Keterangan_i`, `#<prefix>Nomor_i` (fallback `'0'`), dan unggah file nota fisik ke `#<prefix>File_i` jika ada dan bukan `upd`.
  5. **Normalisasi Kolom Nomor WO Kosong:** Memastikan seluruh `input[id*="Nomor_"]` di halaman (termasuk baris default form ESS) yang kosong diisi `'0'` beserta event `input` & `change`.
  6. **Capture Screenshot & Submit:** Resize viewport ke `1600x900`, sembunyikan panel sidebar Bitrix (`#left-panel`, `.bx-layout-inner-left`, dll.), perluas container scrollable (`overflow: visible; height: auto`), ambil screenshot `fullPage: true` ke `uploads/screenshots/deklarasi_st_<id>_<ts>.png`. Jika `autoSubmit === true`, klik tombol submit (`button[type="submit"], input[type="submit"], #btnSubmit, .btn-submit`), tunggu `networkidle` + `1500ms`, lalu ambil ulang screenshot final. Mendukung juga parameter `steppedScreenshots` (4 screenshot per scroll 0%, 33%, 66%, 100%).

### 6.5 Ekspor Excel (`backend/excel-export.js`)
- Fungsi `generateDeklarasiExcel(stId, outputPath)` membangun workbook sheet `'Deklarasi'` dengan struktur header 2 baris dan 14 kolom (`Tanggal`, `UPD`, `Hotel`, `Laundry`, `Tiket`, `Wrapping`, `Cuci Mobil`, `Taxi`, `TOL`, `Parkir`, `Fuel`, `Keterangan`, `No WO`, `TOTAL` dengan formula `=SUM(B{row}:K{row})`).
- Saat ini modul belum terpasang pada rute Express mana pun; ekspor aktif di UI menggunakan CSV (`GET /api/st/:id/export-csv`).

---

## 7. Spesifikasi Fitur & Logika Frontend (`public/`)

### 7.1 PWA, Responsive Frame & Tema Visual (`manifest.json`, `sw.js`, `style.css`)
- **PWA (`manifest.json` & `sw.js`):**
  - `display: standalone`, `orientation: portrait`, `short_name: "ST-BP"`, `theme_color: "#1b4965"`, `background_color: "#0d1b2a"`.
  - Service worker meng-cache app shell (`./`, `./index.html`, `./style.css`, `./app.js`, `./manifest.json`, `./bp_logo.png`, `./icon-192.png`, `./icon-512.png`) dengan strategi **Network-First** untuk GET non-API (bypass `/api/`) dan fallback cache saat offline.
- **Design System (`style.css`):**
  - Palet utama: Orange Bina Pertiwi (`--bp-orange: #f25c05`, `--bp-orange-dark: #d84800`, `--bp-orange-light: #fff7ed`), Navy (`#1b2838`), Background (`#f8fafc`), Surface kartu (`#ffffff`, `border-radius: 14px–24px`), Ink (`#0f172a`), Muted (`#64748b`).
  - Kontainer `.phone`: `max-width: 440px`, tinggi penuh `100dvh`; pada viewport desktop (`min-width: 500px`), ditampilkan dalam frame simulasi ponsel (`border: 10px solid #1e293b; border-radius: 44px; height: 920px`).

### 7.2 Navigasi Aplikasi (`index.html`, `app.js`)
- **Top Bar (`.top-bar`):**
  - Kiri: Logo Bina Pertiwi (klik untuk kembali ke halaman `home`).
  - Kanan: Tombol pil `📋 ST` (`#btn-st-list`), `🔧 WO` (`#btn-wo-list`), `🔄 Sync` (`#btn-sync-bp`).
- **Bottom Navigation Bar (`.nav`):**
  1. `📋 Rincian ST` (`#nav-tab-home` -> halaman `home`)
  2. `⚡ Bulk Input` (`#nav-tab-split` -> halaman `split`)
  3. `📋 Review` (`#nav-tab-review` -> halaman `review`)
  4. `⚙️ Pengaturan` (`#nav-tab-settings` -> halaman `settings`)
- **Persisten Halaman Aktif:** `showInlinePage(pageName)` menyimpan `st_active_page` ke `localStorage`. Saat reload/DOMContentLoaded, `restoreLastActivePage()` memulihkan tab `review`, `st`, atau `wo` jika sebelumnya aktif.
- **Background Auto-Sync Frontend (`triggerBackgroundAutoSync`):** Dijalankan setelah `loadInitialData()` dengan cooldown **15 menit** (`localStorage.st_last_sync`).

### 7.3 Halaman 1: Rincian ST (`home` / `.main-content`)

#### A. Kotak Pengeluaran Mandiri / Staging Banner (`#unassigned-staging-banner`)
- Muncul otomatis jika `GET /api/expenses?unassigned=true` mengembalikan minimal 1 transaksi (`st_id IS NULL`).
- Menampilkan badge jumlah nota (`X Nota`), informasi pintar jumlah nota yang tanggalnya cocok dengan periode ST aktif, dan tombol **"📥 Periksa & Tautkan ke ST Ini"** (`#btn-open-staging-modal`).

#### B. Balance Hero Card (`.balance`)
- Menampilkan nomor ST (`ST # ...`), badge rentang tanggal (`DD MMM – DD MMM`) yang dapat diklik untuk membuka modal **Extend Tanggal ST**, judul ST, **Uang Muka**, dan **Sisa**.
- **Logika Kalkulasi Total & Sisa (`loadStDetail`):**
  - Memeriksa `hasUpdInExpenses`: bernilai `true` jika ST sudah selesai (`isStFinished(currentSt)`) ATAU jika sudah ada item di `allExpenses` yang kategori/deskripsinya mengandung `UPD` atau `UPAH PERJALANAN DINAS`.
  - Jika `hasUpdInExpenses === false`, `grandTotalExpense` menjumlahkan `daily_plans.upd_amount` ditambah seluruh `expenses.amount` (untuk mencegah *double-counting* UPD antara `daily_plans` dan hasil sync/input `expenses`).
  - `remain = advance_money - grandTotalExpense`. Jika negatif, warna angka berubah menjadi merah (`--danger`).

#### C. Komponen Catat Cepat (`.home-quick-card`)
Disembunyikan otomatis apabila `isStLocked(currentSt)` bernilai `true`.
1. **6 Kategori Cepat (`#quick-cat-grid`):** `Airport Tax`, `Ticket`, `Taxi`, `Hotel`, `Fuel`, `Upah Perjalanan Dinas` (`UPD`).
   - Memilih `Upah Perjalanan Dinas` otomatis membuka modal **`#modal-quick-upd`** untuk memilih tarif **Menginap (Rp 132.500)** atau **Tidak Menginap (Rp 79.500)**.
2. **Input Nominal (`#quick-input-text`) & Tombol Pengali:**
   - Memformat angka dengan pemisah ribuan titik otomatis saat mengetik.
   - Tombol **`RB`** dan **`JT`** mengalikan angka yang diketik dengan `1.000` atau `1.000.000` menggunakan `parseAmountShorthand`.
   - Dukungan shortcut teks UPD (`upd`, `ups`, `upd 79`, `upd 79500`, `upd full`, `upd menginap`) via `parseTextToExpense`. Jika terdeteksi shortcut UPD:
     - Jika tanggal berada dalam `currentDays`, langsung memperbarui `upd_amount` pada `PUT /api/daily-plan/:id`.
     - Jika tanggal di luar ST aktif, menyimpan sebagai transaksi Non-ST kategori `Upah Perjalanan Dinas` ke Staging.
3. **Pemilih Tanggal (`#btn-open-date-picker` -> `#modal-date-picker`):**
   - Default ke tanggal hari ini (`getTodayDateStr()`).
   - Kalender interaktif 7 kolom menandai tanggal **Periode ST Aktif** dengan latar **Biru Solid** + ringkasan total pengeluaran hari itu (`k` / `M`), dan tanggal **Luar ST** dengan abu-abu bertuliskan `Non-ST`.
   - Jika tanggal di luar `start_date..end_date` ST aktif, muncul peringatan `#quick-date-warning`: *"⚠️ Tanggal ini di luar periode ST"*.
4. **Pemilih Beban WO (`#btn-open-wo-picker` -> `#modal-wo-picker`):**
   - Default mengikuti `wo_number` pada `daily_plans` untuk tanggal yang dipilih.
   - Modal pencarian WO memiliki opsi **Tanpa WO (Overhead)** (`NONE`), lalu daftar WO dari `allMasterWos` yang diurutkan: WO terpilih -> `compareWoSearchPriority` -> `ACTIVE` -> ID terbaru.
5. **Live Preview Box (`#quick-preview-box`):** Menampilkan kategori terpilih (atau peringatan belum pilih kategori), nominal terformat, WO, keterangan, dan tanggal.
6. **Foto Nota (`#btn-quick-receipt` -> `#modal-quick-receipt-source`):**
   - Pilihan **Kamera** (`capture="environment"`) atau **Galeri**.
   - Jika kategori bukan `Upah Perjalanan Dinas` dan foto nota belum dilampirkan saat klik **Simpan**, sistem menampilkan konfirmasi: *"Foto nota belum dilampirkan. Tetap simpan tanpa nota?"*.
   - Gambar dikompresi otomatis di client sebelum diupload via `compressReceiptImage` (max dimensi `1400px`, kualitas JPEG `0.78`, dilewati jika ukuran asli `<= 300 KB`).

#### D. Hierarki Rincian Harian & Non-ST (`#st-hierarchy-container`)
- **Logika Status & Penguncian ST (`isStFinished`, `isStOnProgress`, `isStLocked`):**
  - `isStFinished(st)`: status mengandung `APPROVED`, `CONFIRMED`, `COMPLETED`, `CLOSED`, `DECLARED`, `SELESAI`, `DONE`, `VERIFIED`, `FINISH`.
  - `isStOnProgress(st)`: status `=== 'ON_PROGRESS'`.
  - `isStLocked(st)`: bernilai `true` jika `isStFinished(st)` ATAU (`isStOnProgress(st)` dan `st.id` belum ada di `unlockedStIds`).
  - Untuk ST `ON_PROGRESS`, tersedia tombol **`🔓 Unlock Revisi` / `🔒 Kunci Kembali`** (`toggleUnlockSt`) di toolbar.
  - Untuk ST yang sudah `isStFinished`, hanya tanggal yang memiliki transaksi (`allExpenses`) yang ditampilkan (`visibleDays`), dan seluruh accordion otomatis terbuka saat load.
- **Toolbar:** Menampilkan label (`Rincian Harian` / `On Progress` / `Histori Pengeluaran` + jumlah hari), tombol Unlock (jika `ON_PROGRESS`), dan tombol **`▼ Buka Semua` / `▲ Tutup Semua`**.
- **Accordion Per Tanggal (`.date-group`):**
  - Header menampilkan chevron, tanggal lengkap (`Hari, Tgl Bulan`), total biaya hari tersebut (`dayTotal` dengan pencegahan double-count UPD), serta tombol `+` (jika tidak terkunci) yang membuka `modal-manual` untuk tanggal tersebut.
  - Isi accordion:
    - Baris **UPD Harian** (jika `day.upd_amount > 0` dan tidak `skipDailyPlanUpd`): menampilkan badge WO harian (`WO #...` atau `+ Atur WO`), keterangan, nominal, dan klik membuka **`modal-edit-wo`**.
    - Baris **Pengeluaran Riil** (`dayExps`): menampilkan ikon kategori, chip WO (`Tanpa WO` jika kosong), keterangan, nominal, dan link `📷 Nota` (buka tab baru) atau `Tanpa Nota`. Klik baris membuka **`modal-edit-expense`**.
- **Seksi Non-ST (`📦 Di Luar Periode ST (Non-ST)`):**
  - Tampil di bawah daftar hari ST apabila `unassignedExpensesList.length > 0`, lengkap dengan tombol **`🔗 Tautkan ke ST`** untuk membuka `modal-staging`.
- **Mode Bulk Select & Bulk Delete:**
  - **Tekan tahan (`>= 200ms`, toleransi gerak `<= 10px`)** pada baris pengeluaran manapun (baik di dalam ST maupun di seksi Non-ST) mengaktifkan `#bulk-action-bar` sticky dengan checkbox per item, tombol **`Pilih Semua`**, **`🗑️ Hapus (N)`** (`POST /api/expenses/bulk-delete` dengan konfirmasi), dan **`Batal`**.

#### E. Alur Deklarasikan ST (`#btn-deklarasi-action`)
Tombol disembunyikan jika `isStLocked(currentSt)` bernilai `true`. Saat diklik:
1. **Konfirmasi Ganda (`showDeklarasiConfirmModal`):** Pengguna wajib mengetik **`ya`** atau **`yes`** (case-insensitive) untuk mengaktifkan tombol `Lanjutkan`.
2. **Cek Kelengkapan Data (`runDeklarasiWithChecklist`):**
   - Memanggil `GET /api/st/:id/check-completeness` (fallback ke `getDeklarasiMissingItems()`).
   - Jika `wo_required` aktif dan ada item tanpa WO (`missingWo`) atau item non-UPD tanpa nota (`missingReceipt`), menampilkan **`#modal-deklarasi-warning`**.
   - Pengguna dapat menekan item yang kurang untuk langsung membuka `modal-edit-expense` (dengan `window.__deklarasiFixMode = true`, sehingga setelah selesai edit otomatis menjalankan checklist ulang), atau memilih **`Tetap Kirim`**.
3. **Preview Autofill & Submit (`startDeklarasiAutofill`):**
   - Tahap 1 (`autoSubmit = false`): memanggil `POST /api/st/:id/declare`, melakukan polling `GET /api/jobs/:jobId` setiap `2000ms`, menampilkan progress real-time.
   - Setelah selesai (`status === 'completed'`): menampilkan **Reminder Data (Non-Blocking)** (jumlah item tanpa WO yang diisi `0`, tanpa nota, keterangan fallback WO), menampilkan **Screenshot Full-Page Form Bitrix24** (dengan link buka ukuran penuh), dan tombol **`Konfirmasi & Submit ke Bitrix`**.
   - Tahap 2 (`autoSubmit = true`): memanggil ulang `POST /api/st/:id/declare` dengan `{ autoSubmit: true }`, polling hingga submit final selesai dan screenshot pasca-submit ditampilkan.

### 7.4 Halaman 2: Bulk Input / Split Nota (`split` / `#split-inline-section`)
Dirancang untuk mencatat 1 jenis pengeluaran atau 1 foto nota ke banyak tanggal sekaligus.
- **2 Mode Input (`#split-mode-switcher`):**
  1. **`⚡ Sama Per Hari` (`bulk`):** Nominal yang dimasukkan diterapkan penuh ke setiap tanggal terpilih (`Total = nominal × jumlah hari`).
  2. **`✂️ Bagi Rata` (`split`):** Total nota asli dibagi rata ke jumlah tanggal terpilih (`perDay = Math.round(totalAmount / jumlahHari)`).
- **6 Chip Kategori (`#split-cat-chips-grid`):** `Hotel`, `Taxi`, `Fuel`, `Ticket`, `Airport Tax`, `Upah Perjalanan Dinas`. Jika memilih UPD, bagian upload foto nota (`#split-nota-section`) otomatis disembunyikan.
- **Kalender Multi-Pilih Interaktif (`#split-cal-grid`):**
  - Tanggal di dalam periode ST ditandai warna biru muda, tanggal di luar ST berwarna putih (dapat dipilih sebagai `Non-ST`).
  - **Pilih Rentang:** Klik 1x tanggal awal lalu klik 1x tanggal akhir mengisi seluruh tanggal di antara keduanya.
  - **Pilih/Hapus Acak:** Klik 2x cepat (`< 300ms`) pada sebuah tanggal men-toggle tanggal tersebut tanpa mereset pilihan lain.
  - **Swipe Gesture:** Geser kiri/kanan pada kalender untuk pindah bulan; tombol `Semua` memilih seluruh `currentDays`, `Batal` mengosongkan pilihan.
- **Override WO Per Hari (`#split-days-container`):** Setiap tanggal terpilih memunculkan kartu ringkas dengan label `Non-ST` (jika di luar ST) dan tombol **`Ganti WO ▾`** yang membuka WO picker (`split-day-<dayId>`).
- **Live Summary (`#split-calc-preview`) & Foto Nota:** Menampilkan rincian jumlah hari ST vs Non-ST, estimasi per hari / total, serta 2 tombol lampiran nota (`Foto Kamera` & `Dari Galeri`). Disimpan ke `POST /api/expenses/split`.

### 7.5 Halaman 3: Review Kelengkapan (`review` / `#review-inline-section`)
- **Toggle Grouping:** **`🏷️ Per Kategori`** (default) vs **`📅 Per Tanggal`**.
- **Indikator Kelengkapan (`getExpenseCompleteness`):**
  - Status `OK` (pill hijau) atau `Kurang WO` / `Kurang Nota` / `Kurang WO & Nota` (pill merah).
  - Nota tidak diwajibkan untuk kategori `UPD` / `Upah Perjalanan Dinas`; WO tidak diwajibkan jika `stNeedsWo === false`.
- **Interaksi Item:**
  - Klik baris pengeluaran -> membuka `modal-edit-expense`.
  - Klik ikon `📷` -> membuka bukti nota di tab baru.
  - Tombol `+` pada kartu kategori atau tanggal -> tambah pengeluaran.
- **Mode Bulk Delete di Review:**
  - Tekan tahan `>= 200ms` pada baris item (`.review-item-row` atau `.review-upd-row`), atau `>= 350ms` pada header grup, mengaktifkan `#review-bulk-actions` (`Pilih Semua`, `🗑️ Hapus (N)`, `Batal`).
  - Item pengeluaran dihapus via `DELETE /api/expenses/:id`, sedangkan item UPD harian (`upd-<planId>`) di-nolkan via `PUT /api/daily-plan/:id` (`{ upd_amount: 0 }`).

### 7.6 Halaman 4: Daftar Surat Tugas (`st` / `#st-inline-section`)
- **Pencarian Real-time (`#st-picker-search`):** Mencari di `st_number`, `destination`, `purpose`, `description`, `customer_name`, dan `status`.
- **3 Tab Filter:**
  - `🟠 Belum Selesai` (`active`, default): ST yang `!isStFinished(st)`.
  - `✅ Sudah Deklarasi` (`declared`): ST yang `isStFinished(st)`.
  - `Semua` (`all`): seluruh ST.
- **Pengurutan:** ST belum selesai di atas, lalu diurutkan berdasarkan `end_date` (fallback `start_date`) terbaru, lalu `id DESC`.
- **Informasi Kartu ST:** Nomor ST, badge status (`✅ SUDAH DEKLARASI`, `⏳ ON PROGRESS`, `● BELUM DEKLARASI`), badge `NEED WO` / `NO WO` (hanya pada ST belum deklarasi), judul/tujuan, rentang tanggal, dan durasi hari (menghitung hari berjalan untuk ST aktif). Klik kartu memilih ST aktif dan menyimpannya di `localStorage.st_selected_id`.

### 7.7 Halaman 5: Daftar Work Order (`wo` / `#wo-inline-section`)
- Berfungsi ganda sebagai daftar referensi WO dari tombol header `🔧 WO` sekaligus picker WO untuk `edit-day`, `manual`, `camera`, `edit-expense`, dan `split-day-*`.
- Pencarian real-time (`#full-wo-search`) pada `wo_number`, `customer`, `job_description`, `unit_model`, dan `serial_number`.
- **Algoritma Prioritas Pencarian (`compareWoSearchPriority`):** Memprioritaskan nomor WO yang mengandung query paling dekat dengan akhir string (`lastIndexOf(q)` dari belakang), sehingga mengetik 4 digit terakhir nomor WO langsung memunculkan WO yang dimaksud di posisi teratas.
- Menampilkan opsi paling atas **`Tanpa WO (Overhead / Perjalanan)`**, badge status `ACTIVE` (hijau) vs `CLOSED` (abu-abu), serta format deskripsi + `unit_model - serial_number` + nama customer.

### 7.8 Halaman 6: Pengaturan (`settings` / `#settings-inline-section`)
1. **Nilai UPD per Hari:**
   - Mengatur tarif UPD **Tidak Menginap / Lokal** (`localStorage.st_upd_daily`, default `79.500`) dan **Menginap / Luar Kota** (`localStorage.st_upd_overnight`, default `132.500`).
   - Tombol `Simpan Nilai UPD` dan `Reset Default`.
2. **Download Rangkuman ST (`.csv`):**
   - Menampilkan info ST yang sedang terbuka (`ST Terbuka: <nomor> (<status>)`) dan mengunduh `/api/st/:id/export-csv`.
3. **Keluar / Ganti Akun (`#btn-logout-user`):**
   - Ditampilkan saat user memiliki sesi login; konfirmasi lalu memanggil `window.logoutStUser()` (menghapus `st_user`, `st_token`, `st_last_sync` dan reload).

---

## 8. Modal-Modal Interaktif & Sistem Gesture

### 8.1 Daftar Modal Utama
1. **Modal Extend Tanggal ST (`#modal-extend-st`):**
   - Menampilkan `Mulai (Fix)` dan `Selesai (Pilih)`.
   - Mengambil `GET /api/st/occupied-dates?exclude_st_id=<id>`; tanggal yang dipakai ST lain ditandai merah dan dicoret (`disabled` + tooltip nomor ST konflik), tanggal sebelum `start_date` dinonaktifkan.
   - Mendukung swipe kiri/kanan untuk pindah bulan dan menyimpan via `POST /api/st/:id/extend`.
2. **Modal Edit Pengeluaran (`#modal-edit-expense`):**
   - Edit nominal besar dengan auto-formatting ribuan titik (`edit-exp-amount-display`).
   - Edit tanggal via `#modal-date-picker`, edit kategori via 6 pill chip (`.edit-cat-chip`), pindah ST atau lepas ke Non-ST (`#edit-exp-st-select`), pilih/ubah WO (`#btn-trigger-edit-wo-picker`), edit keterangan (dilengkapi `<datalist id="expense-notes-suggestions">` dari histori transaksi & daftar default), ganti/lihat foto nota (Kamera/Galeri), serta tombol **Hapus** satuan.
3. **Modal Atur WO & Tarif UPD Harian (`#modal-edit-wo`):**
   - Memilih WO harian (`#btn-trigger-wo-list`, mengisi `customer` dan `job_description` read-only), serta memilih tarif UPD melalui segmented button **Menginap** / **Tidak Menginap** (mengambil rate dari Settings) atau dropdown (`132500`, `79500`, `0`). Disimpan ke `PUT /api/daily-plan/:id`.
4. **Modal Kotak Tampung / Staging (`#modal-staging`):**
   - Pre-select otomatis semua nota Non-ST yang tanggalnya masuk periode ST aktif.
   - Item di luar periode ST di-disable dengan label `Luar Periode (Extend ST dulu)`.
   - Menampilkan ringkasan total rupiah terpilih dan menautkan secara massal via `POST /api/expenses/assign-to-st`.
5. **Modal Sync & Akun Bina Pertiwi (`#modal-bp-sync`):**
   - Mengecek `GET /api/user/bp-account`; jika `bp_login` sudah tersimpan, menampilkan kartu hijau *"Akun BP Terhubung"* dengan nama & NRP dan menyembunyikan form login (bisa dibuka via tombol `Ganti`).
   - Input `NRP / Akun Login BP` & `Password Portal BP` + toggle lihat/sembunyikan password (`👁️`/`🙈`).
   - Klik `🚀 Mulai Tarik Data`: jika password baru diisi, menyimpan dulu ke `POST /api/user/bp-account`, lalu mengeksekusi `POST /api/wo/sync`, me-refresh cache WO & ST, dan otomatis menutup modal setelah `1.5` detik.
6. **Modal Upload Nota & AI Scanner (`#modal-camera`):**
   - Mendukung foto langsung / galeri (image & PDF) + kompresi AI (`800px`, q=0.7) untuk analisis otomatis via Gemini API (`gemini-3.5-flash-lite:generateContent`) apabila `localStorage.st_gemini_api_key`, `aruskas_gemini_api_key`, atau `window.__APP_CONFIG__.GEMINI_API_KEY` tersedia dan perangkat online; mengekstrak JSON `{ merchant, receiptDate, total, category }` lalu mengisi form otomatis, atau fallback ke input manual jika tidak tersedia/gagal.
7. **Modal Input Manual (`#modal-manual`) & Modal Voice (`#modal-voice`):**
   - `modal-manual` memiliki picker tanggal, 6 kategori, toggle tarif UPD khusus saat kategori UPD dipilih, input nominal shorthand, picker WO, keterangan (wajib jika tanpa WO), dan lampiran foto/galeri opsional.
   - `modal-voice` menggunakan Web Speech API (`SpeechRecognition` bahasa `id-ID`) untuk mendiktekan pengeluaran, nominal, dan nomor WO 8–12 digit.

### 8.2 Manajemen Navigasi Back & Swipe Gesture (`app.js`)
- **History Guard (`popstate`):**
  - Menekan tombol Back Android / gesture edge-swipe akan mengeksekusi urutan prioritas:
    1. Tutup modal teratas di `openModalStack`.
    2. Tutup halaman inline `wo` (kembali ke modal asal atau `home`).
    3. Tutup halaman inline lain (`review`, `st`, `split`, `settings`) dan kembali ke `home`.
    4. Pada halaman `home`, menampilkan toast *"Geser/tekan sekali lagi untuk keluar"*; baru benar-benar keluar jika ditekan/digeser 2x dalam `< 2000ms`.
- **Global Modal Swipe Dismissal (`initGlobalModalSwipeGestures`):**
  - Seluruh `.modal-sheet` mendukung swipe horizontal (`absX > 50`, `absX > absY * 1.2`, `< 600ms`) atau tarik ke bawah (`touchDeltaY > 90` dari area atas sheet) serta tap area backdrop gelap untuk menutup modal.
  - Khusus `#modal-date-picker`: swipe horizontal di area grid kalender mengganti bulan (kiri = bulan depan, kanan = bulan lalu), sedangkan swipe dari tepi kiri/kanan sheet (`< 45px`) menutup modal.

---

## 9. Daftar Kunci `localStorage` & Data Sesi Frontend
| Key `localStorage` | Fungsi |
| :--- | :--- |
| `st_user` | JSON objek user login aktif (`{ id, username, fullname, bp_login }`) |
| `st_token` | Token sesi HMAC-SHA256 (`Bearer`) |
| `st_last_sync` | Timestamp (ms) auto-sync latar belakang terakhir (cooldown 15 menit) |
| `st_selected_id` | ID Surat Tugas terakhir yang dipilih pengguna |
| `st_active_page` | Nama halaman inline terakhir (`home`, `split`, `review`, `st`, `wo`, `settings`) |
| `st_upd_daily` | Tarif UPD Tidak Menginap kustom (default `79500`) |
| `st_upd_overnight` | Tarif UPD Menginap kustom (default `132500`) |
| `st_gemini_api_key` | Opsional API key Gemini untuk AI OCR struk di `modal-camera` |

---

## 10. Catatan Audit Teknis & Gap yang Teridentifikasi di Codebase

Bagian ini mendokumentasikan secara objektif ketidaksesuaian atau kode *dormant* (belum terhubung/legacy) yang ditemukan saat mengaudit codebase agar diperhatikan dalam pengembangan atau redesign berikutnya:

1. **Endpoint Auto-Sync Latar Belakang:**
   - Baik scheduler 24 jam di `backend/server.js` (baris 1050) maupun `triggerBackgroundAutoSync()` di `public/app.js` (baris 359) mengirim `POST` ke `/api/sync`, padahal rute yang terdaftar di `backend/server.js` adalah `POST /api/wo/sync`.
2. **Enkripsi Password pada Update Pengaturan Akun BP:**
   - `POST /api/auth/login` mengenkripsi `bp_password` menggunakan `encryptSecret(password)`, namun `POST /api/user/bp-account` menyimpan `bp_password` secara langsung tanpa `encryptSecret`. (Fungsi `decryptSecret` tetap dapat membaca plaintext sebagai fallback, tetapi konsistensi enkripsi perlu disamakan).
3. **Pemetaan Kategori `Ticket` & `Airport Tax` di `CATEGORY_MAP` (`backend/bitrix-autofill.js`):**
   - Frontend memakai nilai kategori `'Ticket'` dan `'Airport Tax'`, sedangkan `CATEGORY_MAP` di `backend/bitrix-autofill.js` memiliki kunci `'Tiket'`, `'Wrapping'`, dll. Akibatnya `'Ticket'` dan `'Airport Tax'` saat ini jatuh ke fallback `CATEGORY_MAP.Taxi` saat autofill Playwright jika tidak ditambahkan ke `CATEGORY_MAP`.
4. **Perbedaan `st_id` pada `POST /api/expenses`:**
   - Endpoint `POST /api/expenses` mengabaikan `req.body.st_id` & `daily_plan_id` dan selalu menentukan `st_id` dengan mencocokkan `date` terhadap rentang `start_date..end_date` ST milik user. Selain itu, `POST /api/expenses/split` langsung menyimpan `req.file.filename` tanpa melewati helper `renameReceiptFile`.
5. **Variabel & Trigger UI Dormant / Minor Bug di `public/app.js`:**
   - `openEditExpenseModal(expOrId)` mencari `currentExpenses` saat menerima ID angka (dari klik item di halaman Review), sedangkan variabel yang selalu diisi saat `loadStDetail` adalah `allExpenses` (`currentExpenses` baru terisi ketika tab Review pernah dirender).
   - Pada `renderReviewModal()`, baris 4484 mengecek `if (rendered === 0)` padahal variabel yang dideklarasikan adalah `renderedGroups`. Selain itu `reviewFilterIncomplete` tidak memiliki tombol UI di `index.html`.
   - Pada `syncCameraWoForDate`, kode merujuk `availableWoList` yang tidak terdefinisi (seharusnya `allMasterWos`).
   - Pada `renderStagingItems()` (baris 6019), terdapat blok long-press untuk item di luar periode yang merujuk `reviewBulkMode` dan `expId` (yang hanya relevan di halaman Review).
   - Beberapa handler legacy di `app.js` tidak memiliki elemen pemicu di `index.html`: `modal-rekap` (`nav-tab-rekap`), `nav-tab-export`, `btn-quick-voice`/`btn-input-voice`, `btn-quick-camera`/`btn-input-camera`, `btn-input-manual` (modal manual hanya dibuka via tombol `+` pada baris hari atau kategori review), serta `btn-quick-upd-half`/`btn-quick-upd-full`.
6. **Modul Backend Dormant:**
   - `backend/excel-export.js` (`generateDeklarasiExcel`) dan `parsePengajuanDinasHtml` / `fetchWorkOrdersFromBP` di `backend/bp-sync.js` tersedia dan fungsional, namun saat ini tidak dipanggil oleh route Express atau flow sinkronisasi utama.
   - `public/style.css` memuat rule untuk `#modal-full-wo-list` dan `.modal-overlay.full-page-mode` dari iterasi sebelumnya sebelum halaman `st` dan `wo` dipindahkan menjadi `<section class="inline-page-section">`.
