# Rencana implementasi: mode "Banyak Nota" di Bulk Input (aplikasi ST)

Tanggal rencana: 2026-12-14. Disusun setelah membaca kode; belum ada eksekusi.

## Keputusan final dari user
1. Multi-nota: pilih banyak nota sekaligus, semua dibaca AI (tanggal, kategori, nominal, keterangan).
2. Seragam kategori: kategori batch = nota pertama; nota beda kategori → SKIP + info "X nota di-skip".
3. Hotel multi-hari → pecah per hari (buildStayDates + updateSplitCalc sudah ada).
4. Duplikat: identik 100% diblokir (findDuplicateReceipt sudah ada); beda struk lolos.
5. Tanpa batas jumlah nota (rate limit server dilonggarkan).
6. Gagal baca → retry 1x otomatis → baris ⚠️ isi manual.
7. Simpan parsial: yang siap langsung tersimpan; popup daftar gagal + tombol Batal.

## Kondisi kode (titik integrasi)
- index.html PANE 2 (bulk): #split-cat-chips-grid, #split-total, kalender #split-cal-grid, #split-nota-section (input 1 nota: split-file-camera/gallery/file), #split-nota-box preview.
- app.js: handleSplitFileChange (7086), analyzeSplitReceipt (6926), setSplitMode (7041), btn-save-split onclick (7175) POST /api/expenses/split dengan splits_json + 1 receipt file.
- Backend /api/expenses/split: upload.single('receipt') → 1 file nota utk SEMUA baris.

## Keputusan desain teknis (agar aman & tidak merombak backend ganda-nota)
- Mode banyak-nota TIDAK memakai /api/expenses/split. Ia mengirim N permintaan POST /api/expenses
  (satu per nota, masing-masing membawa file notanya sendiri) berurutan (serial, bukan paralel,
  karena rate limiter & anti duplikat per-insert).
  - Endpoint /api/expenses sudah: idempotency-key, hash anti-duplikat, guard periode ST,
    guard UPD, is_manual_non_st, offline fallback (submitExpense + outbox IndexedDB).
  - Nota hotel multi-hari tetap dikirim SATU baris per nota? TIDAK — hotel multi-hari butuh
    split per hari dengan 1 file nota. Solusi: untuk nota hotel multi-malam, pakai
    /api/expenses/split (splits_json per hari + file nota itu) — endpoint ini memang untuk itu.
  - Jadi: nota 1 hari → POST /api/expenses; nota multi-hari → POST /api/expenses/split.
  - Semua POST berurutan; hasil dikumpulkan {ok, failed}.
- Idempotency: tiap permintaan mendapat idempotency key sendiri (generateIdemKey) — replay aman.

## Perubahan yang harus dilakukan
### A. index.html (PANE bulk)
- Ubah #split-file-gallery → multiple, #split-file-file → multiple.
- Tambah baris kontainer hasil multi-nota: #multi-nota-list (hidden default) berisi kartu
  ringkasan + daftar nota + tombol "Simpan N Nota". Bulk klasik (1 nota) tetap utuh; mode
  multi aktif otomatis saat >1 file dipilih.

### B. app.js (dekat blok bulk)
1. State: multiItems = [] ({file, thumb, status: pending|reading|ok|failed|skipped, parsed, retryCount}).
2. Saat input berubah & files.length > 1 → mode multi:
   - sembunyikan form bulk klasik (kategori/nominal/kalender/nota box),
   - tampilkan #multi-nota-list, jalankan pembacaan serial per file (buildAiImages + requestReceiptScan).
3. Kategori batch = parsed pertama yang OK; lainnya beda → status 'skipped'.
4. Retry otomatis 1x utk gagal baca; gagal lagi → status 'failed' (baris ⚠️ + tombol Isi Manual).
5. Tombol Simpan N Nota:
   - serial kirim: 1 hari → /api/expenses (fields date/category/amount/keterangan/wo_number),
     multi-hari → /api/expenses/split (splits_json + receipt).
   - WO per baris: pakai WO hari ST tsb (renderWoCards logic) — default WO tanggal.
   - Duplicat 409 → tandai baris 'duplicate' (kuning) dgn aksi "Tetap Simpan" (allow_duplicate=1)
     atau batal.
   - Setelah selesai: popup hasil (showAppDialog): X tersimpan, daftar gagal + tombol
     "Isi Manual" per gagalan + tombol Batal (buang baris tanpa menyimpan).
   - refreshActiveViewAfterExpenseChange() sekali di akhir.
6. Offline: jika navigator.onLine false → pakai saveExpenseWithOfflineFallback per nota
   (outbox sudah mendukung endpoint /api/expenses & /api/expenses/split).

### C. backend/server.js
- aiEndpointLimiter: max 30 → 150 (tetap per user, 15 menit). Alasan: mode multi-nota;
  pemakaian normal tidak mungkin menyentuh 150; masih menahan spam.

### D. Duplikat identik antar-file dalam SATU batch
- Bandingkan sha256 file di klien (crypto.subtle) sebelum scan; file identik dalam satu
  pilihan → langsung status 'skipped' (identik). Ini sesuai keputusan user: identik 100% tidak boleh.

## Urutan commit
1. feat(st): input banyak nota di Bulk Input (baca AI per nota, skip beda kategori)
2. feat(st): simpan parsial + popup isi manual (batal tersedia)
3. chore(st): longgarkan rate limit scan nota 30→150/15m

## Pengujian
- npm test (unit) + uji manual staging: 3 nota fuel, 1 hotel 2 malam, 1 skip,
  1 file identik, 1 file korup, offline saat simpan.

## STATUS (2026-12-14): SEBAGIAN LIVE
- Commit 175da1b: mode multi di Bulk Input (live, terverifikasi md5).
- Commit 703eb85: jalur multi dari Catat Cepat (galeri multi-pilih).
- Commit aeb2424: fix — pindah otomatis pane quick→bulk saat multi dipilih.
- Uji server: nota identik ditolak 409 DUPLICATE_RECEIPT dengan pesan jelas. ✅
- LACAK: kasus user "tes kirim belum bisa" — perlu uji manual di HP:
  1) Catat Cepat → Dari Galeri → pilih 2+ nota → HARUS pindah ke pane Bulk + daftar tampil.
  2) Nota sama/sudah dideklarasikan → saat SIMPAN muncul sheet duplikat (bukan saat pilih).
  NB: pemeriksaan duplikat DI KLIEN (hash identik) hanya antar-file dalam satu pilihan.
  Duplikat vs data server BARU terdeteksi SAAT SIMPAN (server 409) — bukan saat pilih.
