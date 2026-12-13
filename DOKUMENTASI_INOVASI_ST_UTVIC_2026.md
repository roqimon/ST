# Dokumentasi Lengkap Inovasi: Aplikasi ST Deklarasi Otomatis (UTVIC 2026 – LISA Operational)

Dokumen ini berisi data terstruktur sesuai kerangka **United Tractors Value Innovation Championship (UTVIC) 2026 – LISA Operational** untuk inovasi **Aplikasi ST Deklarasi Otomatis** (`bina-pertiwi-st-deklarasi`), disertai **Prompt Siap Pakai** untuk dikerjakan oleh Agentic AI lain (ChatGPT, Claude, dll.).

---

## 1. Identitas Proyek
- **Nama Inovasi:** Aplikasi ST Deklarasi Otomatis (Mobile PWA & Bitrix24 Autofill)
- **Kategori:** LISA – Operational (UTVIC 2026)
- **Perusahaan:** PT Bina Pertiwi
- **Platform:** Mobile Progressive Web App (PWA) + Node.js/Express + SQLite + Playwright Automation
- **Repositori / Workspace:** `d:\Apps\ST`

---

## 2. Alignment Project w/ Company & Background
- **Alignment Strategi Perusahaan:**
  - Mendukung digitalisasi proses operasional lapangan dan efisiensi administrasi perjalanan dinas.
  - Meningkatkan akurasi, transparansi, dan akuntabilitas pelaporan biaya Surat Tugas (ST) & Work Order (WO).
- **Latar Belakang:**
  - Deklarasi biaya perjalanan dinas selama ini dilakukan secara manual dan menumpuk (*batching*) di akhir perjalanan.
  - Pelaksana lapangan sering lupa rincian pengeluaran, kehilangan nota fisik, atau melakukan *double input* saat merekap ke Excel dan Bitrix24.

---

## 3. Mapping Project (Scope & Stakeholder)
- **Scope (Ruang Lingkup):**
  - Proses pencatatan biaya harian Surat Tugas (ST), Rencana Harian (*Daily Plan*), Work Order (WO), penyimpanan bukti struk digital, analisis biaya, Export Excel/CSV, hingga otomasi pengisian form deklarasi ke Bitrix24.
- **Stakeholder:**
  - **Teknisi / Pelaksana Lapangan:** Pengguna utama Mobile PWA untuk mencatat biaya harian & foto struk secara *real-time*.
  - **Admin / Finance:** Penerima laporan deklarasi yang sudah terstruktur, lengkap dengan bukti digital dan alokasi WO yang tepat.
  - **Atasan / Management:** Pemantau realisasi biaya operasional per ST/WO.

---

## 4. Problem Identification & Root Cause Analysis
### Kekurangan Model Awal (Manual)
1. **Batching di Akhir Perjalanan:** Pencatatan dilakukan sekaligus setelah dinas selesai -> rawan lupa nominal/detail.
2. **Nota Fisik Mudah Hilang/Pudar:** Struk kertas sering terselip atau rusak sebelum direkap.
3. **Potensi Double Input & Salah Alokasi WO:** Input berulang dari catatan pribadi ke Excel lalu ke Bitrix24.
4. **Waktu Administrasi Tinggi:** Rekap manual menyita waktu produktif teknisi setelah kembali dari lapangan.

### Akar Masalah (Root Cause)
- Tidak adanya *tool* mobile yang ringkas untuk mencatat biaya saat masih di lapangan.
- Tidak ada integrasi langsung antara daftar Work Order (WO) sistem BP dengan catatan pengeluaran harian.
- Pengisian form Bitrix24 masih dilakukan manual satu per satu.

---

## 5. Idea Exploration & System Architecture
### Konsep Solusi
Membangun **Mobile PWA** yang memungkinkan pencatatan biaya dinas harian secara *real-time* beserta foto struk, terikat langsung ke **Surat Tugas (ST)**, **Daily Plan**, dan **Work Order (WO)**, serta dilengkapi **otomasi pengisian ke Bitrix24**.

### Arsitektur Sistem (Berdasarkan Implementasi Aktual)
1. **Frontend (Mobile PWA – `public/`):**
   - HTML5, CSS3, Vanilla JS, `manifest.json` (dapat diinstal di HP).
   - Input pengeluaran harian, upload/kamera foto struk, tab Analisis, dan status antrean deklarasi.
2. **Backend & Database (`backend/server.js`, `backend/db.js`):**
   - Node.js + Express.js REST API.
   - SQLite dengan 6 tabel utama: `users`, `surat_tugas`, `daily_plans`, `work_orders`, `expenses`, `deklarasi_jobs`.
   - `multer` untuk penyimpanan file foto struk (`uploads/`).
   - `exceljs` (`backend/excel-export.js`) untuk Export Excel/CSV.
3. **Automation Engine:**
   - **BP-Sync (`backend/bp-sync.js`):** Sinkronisasi Work Order otomatis dari akun BP (`/api/wo/sync`).
   - **Job Queue (`backend/job-queue.js`):** Antrean asinkron untuk proses deklarasi (`/api/st/:id/declare`).
   - **Playwright Autofill (`backend/bitrix-autofill.js`):** Otomasi browser untuk mengisi form deklarasi di Bitrix24.

---

## 6. Activity Diagram (Alur Kerja End-to-End)
1. **Login & Sync Akun BP:** User login dan menarik daftar Work Order (WO) aktif otomatis.
2. **Setup ST & Daily Plan:** Membuat Surat Tugas dan rencana aktivitas harian.
3. **Input Biaya Harian (Real-Time):** Mencatat pengeluaran + memotret struk langsung di lokasi.
4. **Split Expense / Assign to ST:** Jika ada transaksi gabungan, sistem mendukung pemecahan biaya (`/api/expenses/split`) dan pengaitan ke ST (`/api/expenses/assign-to-st`).
5. **Analisis & Export:** Mengecek ringkasan biaya di `/api/st/:id/analysis` dan mengunduh Excel/CSV (`/api/st/:id/export-csv`).
6. **One-Click Deklarasi Bitrix24:** Menjalankan `deklarasi_jobs` via Playwright untuk mengisi form Bitrix24 secara otomatis.

---

## 7. Transformation Operational (Before vs After)

| Aspek | BEFORE (Manual) | AFTER (Aplikasi ST) |
| :--- | :--- | :--- |
| **Waktu Pencatatan** | Sekaligus di akhir perjalanan | *Real-time* harian via Mobile PWA |
| **Bukti Transaksi** | Nota kertas (rawan hilang/pudar) | Foto struk digital tersimpan per transaksi |
| **Alokasi WO** | Manual mencocokkan nomor WO | Auto-sync WO dari akun BP + *Split/Assign* |
| **Input ke Bitrix24** | Input manual berulang | Otomasi *autofill* via Playwright + Job Queue |
| **Waktu Rekap** | `[ISI DATA AKTUAL: mis. 60 menit/ST]` | `[ISI DATA AKTUAL: mis. 5 menit/ST]` |

---

## 8. Project Plan & Winning Team
- **Timeline:** `[ISI TANGGAL AKTUAL]` (Fase 1: Desain & Riset -> Fase 2: Backend & PWA -> Fase 3: Integrasi BP-Sync & Playwright -> Fase 4: POC Lapangan).
- **Tim Proyek:**
  - Project Leader: `[ISI NAMA]`
  - Developer / Architect: `[ISI NAMA]`
  - Field Tester: `[ISI NAMA]`
  - Sponsor / Mentor: `[ISI NAMA]`

---

## 9. Potential Benefit, Standardization, Next Action & Scalability
- **Potential Benefit:**
  - Tangible: Penghematan waktu administrasi `[ISI %]`, penurunan kasus nota hilang `[ISI %]`, pengurangan kesalahan input `[ISI %]`.
  - Intangible: Teknisi lebih fokus pada pekerjaan inti, transparansi data biaya dinas, verifikasi admin/finance lebih cepat.
- **Standardization:**
  - SOP pencatatan biaya harian maksimal H+0 di Aplikasi ST.
  - Standar format export Excel/CSV dan antrean deklarasi Bitrix24.
- **Next Action (Roadmap Teknis & Rollout):**
  - Deteksi duplikasi input otomatis (cek kesamaan tanggal + nominal + kategori).
  - *Offline queue / draft lokal* untuk area *blank spot* sinyal.
  - Rollout & sosialisasi ke seluruh tim operasional.
- **Leadership Impact & Scalability:**
  - Mendorong budaya kerja berbasis data di level operasional; arsitektur modular mudah direplikasi ke cabang/departemen lain serta siap dikembangkan ke arah OCR struk otomatis.

---

## 10. Prompt Siap Pakai untuk Agentic AI Lain (ChatGPT / Claude)

Salin dan tempel prompt di bawah ini ke ChatGPT atau Claude jika Anda ingin mereka membuat ulang presentasi, merapikan narasi, atau menghasilkan aset tambahan:

```text
Bertindaklah sebagai Senior Innovation Consultant & Presentation Designer untuk kompetisi United Tractors Value Innovation Championship (UTVIC) 2026 kategori LISA - Operational.

Gunakan data lengkap berikut tentang inovasi "Aplikasi ST Deklarasi Otomatis" (PT Bina Pertiwi):
1. Masalah Awal: Deklarasi biaya dinas manual dilakukan sekaligus di akhir perjalanan (batching), menyebabkan lupa rincian, nota fisik hilang/pudar, potensi double input, salah alokasi Work Order (WO), dan input berulang ke Excel & Bitrix24.
2. Solusi: Mobile PWA (HTML/CSS/JS) + Backend Node.js/Express + SQLite (tabel: surat_tugas, daily_plans, work_orders, expenses, deklarasi_jobs) + BP-Sync (/api/wo/sync) + ExcelJS Export + Otomasi Autofill Bitrix24 menggunakan Playwright & Job Queue.
3. Fitur Kunci: Pencatatan real-time harian, upload foto struk per transaksi, split expense, assign to ST, analisis otomatis, dan one-click Bitrix24 autofill.

Tugasmu:
- Susun materi presentasi 16 slide format 16:9 (Cover, Page 1/14 s.d. Page 14/14 sesuai struktur LISA Operational UTVIC 2026, dan Closing).
- Buat narasi yang tajam, berbasis data, bebas basa-basi, dan menonjolkan perbandingan Before vs After.
- Jika ada metrik angka yang masih berupa placeholder [ISI DATA AKTUAL], tandai dengan jelas agar saya bisa mengisinya.
- Berikan juga script/panduan visual untuk setiap slide agar siap dipresentasikan di hadapan juri.
```
