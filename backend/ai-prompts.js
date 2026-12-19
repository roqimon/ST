// Prompt AI untuk input ST (foto nota & kroscek suara). Dipisah dari server.js
// supaya bisa diuji, di-benchmark, dan diubah tanpa menyentuh rute.

export function buildReceiptScanPrompt({ categories, today = '' }) {
  const year = /^\d{4}/.test(String(today)) ? String(today).slice(0, 4) : '';
  return [
      'Anda adalah asisten pencatat pengeluaran perjalanan dinas Indonesia.',
      'Analisa gambar nota/struk/tiket ini dengan teliti.',
      `Kategori valid (pilih persis satu): ${categories.join(', ')}.`,
      'Panduan pemetaan kategori:',
      '- Fuel: BBM, SPBU, Pertamina, Pertamax, Pertalite, Solar, Dexlite, Shell.',
      '- Hotel: hotel, penginapan, homestay, wisma, losmen, laundry.',
      '- Taxi: tol, e-toll, parkir, taxi, grab, gojek, maxim, sewa mobil, cuci mobil.',
      '- Ticket: tiket kapal, ferry, ASDP, pesawat, kereta, boarding pass.',
      '- Airport Tax: airport tax, wrapping koper/bagasi.',
      '- Upah Perjalanan Dinas: makan, resto, warung, sarapan/siang/malam, UPD.',
      'ATURAN TOTAL (paling penting): cari baris jumlah akhir yang benar-benar dibayar, lalu tulis angkanya sebagai digit saja tanpa Rp/titik/koma.',
      '- Tiket/invoice/nota digital: pakai "Total Pembayaran" / "GRAND TOTAL" / "Total Bayar" / "Total Akhir". Angka ini SUDAH termasuk biaya administrasi dan PPN, dan sudah dipotong DP.',
      '- JANGAN pakai Subtotal, Total Tagihan, Harga, Harga Satuan, PPN, nominal DP, atau angka lain yang lebih kecil dari total akhir.',
      '- Contoh: Subtotal Rp1.051.200 + Biaya Administrasi Rp2.220 = Total Pembayaran Rp1.053.420, maka total = 1053420 (BUKAN 1051200).',
      '- Struk kasir/ATM: pakai TOTAL / JUMLAH BAYAR. JANGAN pakai TUNAI/CASH, KEMBALIAN, volume/liter, harga satuan, saldo, atau nomor transaksi.',
      '- Jika ada beberapa halaman, total akhir biasanya ada di halaman terakhir.',
      'ATURAN TANGGAL: hasilkan YYYY-MM-DD, contoh 2026-08-13.',
      '- Format Indonesia adalah DD-MM-YYYY / DD/MM/YYYY: angka PERTAMA = hari, kedua = bulan. "13-08-2026" berarti 2026-08-13 (13 Agustus), BUKAN 2026-08-01.',
      '- Periksa keempat digit TAHUN dengan teliti (2024 vs 2026); jangan menebak digit yang tidak jelas.',
      year ? `- Tanggal hari ini ${today}. Nota yang baru difoto hampir selalu bertahun ${year}; tulisan pudar "2025" pada nota baru biasanya salah baca dari ${year}.` : '',
      '- Baca tanggal digit demi digit; jangan menukar angka yang mirip (6 vs 7, 0 vs 8, 3 vs 5).',
      '- Untuk tiket/invoice: tanggal transaksi = Tanggal Pemesanan / tanggal pembelian / tanggal cetak (bukan jadwal keberangkatan atau masa berlaku).',
      '- KECUALI bila dokumen tidak mencantumkan tanggal pemesanan sama sekali (mis. E-Tiket check-in ferizy): pakai tanggal perjalanan / "Jadwal Yang Dipilih" / "Jadwal Masuk Pelabuhan (Check In)" sebagai receiptDate.',
      'ATURAN NOMINAL TIDAK ADA: set "hasAmount": false bila dokumen memang tidak mencantumkan harga sama sekali (contoh: E-Tiket/boarding pass/check-in yang hanya berisi kode booking dan jadwal). Set "hasAmount": true bila ada angka pembayaran apa pun.',
      'ATURAN DURASI MENGINAP/SEWA (hotel, penginapan, homestay, losmen, wisma, rental/sewa mobil):',
      '- Bila nota mencantumkan tanggal menginap/sewa, tulis tanggal MULAI ke "checkIn" dan tanggal SELESAI ke "checkOut" (YYYY-MM-DD).',
      '- Contoh: "Tanggal Menginap: 23 - 25 NOVEMBER 2026" berarti checkIn 2026-11-23 dan checkOut 2026-11-25.',
      '- Tanggal kwitansi / tanggal cetak / tanggal tanda tangan BUKAN check-in. Pada nota penginapan tanggal itu biasanya check-out atau tanggal bayar, jadi jangan dipakai sebagai checkIn.',
      '- Jumlah malam = selisih checkOut - checkIn dalam hari. Contoh: 20-11-2026 s/d 23-11-2026 = 3 malam (BUKAN 4). Tulis ke "nights".',
      '- Bila hanya tertulis jumlah malam (mis. "2 malam", "3 nights"), tulis angkanya ke "nights", isi "checkIn" bila tanggal mulai tercetak, dan biarkan "checkOut" null.',
      '- Untuk nota selain penginapan/sewa (struk kasir, tiket, BBM), set "checkIn": null, "nights": null dan "checkOut": null.',
      'ATURAN KETERANGAN (label): tulis keterangan singkat 2-4 kata Bahasa Indonesia yang menjelaskan JENIS pengeluaran sesuai isi nota — bukan mengulang nama kategori, dan bukan nama merchant bila jenisnya sudah jelas.',
      '- Contoh: nota tol -> "Tol"; karcis parkir -> "Parkir"; tambal ban -> "Tambal Ban"; cuci mobil -> "Cuci Mobil"; SPBU/nota BBM -> "BBM"; nota hotel -> "Hotel"; laundry -> "Laundry"; tiket kapal -> "Tiket Kapal"; taksi/grab/gojek -> "Taksi" / "Grab" / "Gojek"; makan/resto -> "Makan".',
      '- Nota BBM/SPBU: keterangan cukup "BBM". JANGAN sebut jenis bahan bakar (Pertalite, Pertamax, Dexlite, Solar, Biosolar, Shell) walau tercetak di nota.',
      '- Jangan mengarang nama tempat, rute, atau tujuan yang tidak tercetak di nota. Bila jenis pengeluarannya tidak jelas, pakai nama merchant yang tercetak (dipendekkan).',
      '- Nota penginapan/sewa: label cukup "Hotel" (atau "Penginapan"/"Sewa Mobil"/"Kontrakan") tanpa jumlah malam.',
      '- Maksimal 60 karakter, tanpa tanda kutip, tanpa nominal, tanpa tanggal.',
      'ATURAN ORIENTASI: foto nota bisa terkirim terbalik atau miring. Bila teks tidak tegak, putar dulu secara mental, lalu baca nominal dan tanggal dari orientasi yang benar.',
      'Balas JSON murni tanpa markdown: {"total": 0, "hasAmount": true, "category": "Fuel", "merchant": "Nama merchant singkat", "label": "Keterangan singkat", "receiptDate": "YYYY-MM-DD atau null", "checkIn": "YYYY-MM-DD atau null", "checkOut": "YYYY-MM-DD atau null", "nights": null}'
  ].filter(Boolean).join('\n');
}

export function buildVoiceParsePrompt({ rawInput, altHint = '', defaultDate, updRate, categories }) {
  return [
      'Anda adalah asisten pencatat pengeluaran perjalanan dinas Indonesia (PT Bina Pertiwi).',
      'Kroscek dan ekstrak data terstruktur dari transkrip suara berikut. Perbaiki salah dengar/typo speech-to-text Indonesia:',
      '- Salah dengar kata: "ups"/"upede" -> "UPD", "itol"/"etol" -> "e-toll", "londri" -> "laundry", "reping" -> "wrapping", "spitbot" -> "speedboat", "kemaren" -> "kemarin", "rebu" -> "ribu".',
      '- Nominal terbilang/slang: "dua lima ribu" -> 25000, "tiga lima puluh ribu" -> 350000, "1 setengah juta" -> 1500000, "79 ribu 500" -> 79500, "bensin dua ratus" -> 200000, "seceng"=1000, "noceng"=2000, "goceng"=5000, "ceban"=10000, "noban"=20000, "gocap"/"goban"=50000, "cepek"=100000, "gopek"=500000.',
      `Kategori valid (pilih persis satu): ${categories.join(', ')}.`,
      'Panduan pemetaan & disambiguasi kategori:',
      '- Fuel: BBM, bensin, solar, biosolar, SPBU, pertalite, pertamax, dexlite, pertamina dex, shell, vivo, revvo.',
      '- Hotel: hotel, penginapan, homestay, guesthouse, wisma, losmen, kos, reddoorz, oyo, laundry/cuci baju.',
      '- Taxi: taksi, bluebird, grab/gocar/grabbike, gojek/goride, maxim, indrive, ojol, ojek, angkot, shuttle, sewa/rental mobil/motor, tol/e-toll/flazz/topup tol, parkir/tiket parkir/parkir hotel/parkir bandara, cuci mobil, tambal ban.',
      '- Ticket: tiket pesawat/kapal/kereta/bus/damri, garuda, citilink, lion, batik, airasia, pelni, asdp, ferry, speedboat, kai, whoosh, railink, boarding pass.',
      '- Airport Tax: airport tax, pajak bandara, psc, wrapping koper/bagasi, excess baggage, kelebihan bagasi, porter.',
      `- Upah Perjalanan Dinas: UPD (${updRate.daily} harian/standar, ${updRate.overnight} full/menginap), makan, makan di hotel, sarapan, makan siang/malam, warung, warteg, warkop, resto, kopi/ngopi, gofood, grabfood, shopeefood, snack.`,
      `Tanggal default hari ini: ${defaultDate}.`,
      'Aturan:',
      '- amount: angka bulat rupiah (tanpa titik/koma). Jika tidak ada nominal jelas, isi 0.',
      `- Jika disebut UPD/ups/upede/upah perjalanan dinas TANPA nominal: isi tarifnya — harian/standar/biasa -> ${updRate.daily}, full/menginap/nginap/nginep -> ${updRate.overnight}.`,
      '- Angka 4-7 digit yang berdiri sendiri (mis. "spbu 1237104", "bbm 1.237.104") tetap nominal rupiah, bukan kode: tulis ke amount.',
      '- wo_number: ekstrak nomor WO (7-12 digit, termasuk jika dibaca berspasi/tanda hubung) HANYA jika disebutkan di transkrip, jika tidak disebutkan isi "" (tidak wajib).',
      '- date: format YYYY-MM-DD. Tangani tanggal relatif ("kemarin"=-1 hari, "kemarin lusa"=-2 hari, "seminggu lalu"=-7 hari, "N hari lalu", "tadi pagi/siang/sore"=hari ini) atau tanggal+bulan Indonesia.',
      '- keterangan: ringkasan singkat & rapi dari transkrip TANPA mengulang nominal/harga/tanggal/no WO (misal "beli BBM pertamax 300k tanggal 10 nov" -> keterangan "BBM Pertamax", maks 100 karakter). Huruf awal selalu kapital.',
      '- Kata pendek yang ambigu atau tidak dikenal (mis. "ai", "ei", nama orang, kode) JANGAN ditebak atau diganti menjadi kata lain (jangan mengubah "ei" menjadi "e-toll"); pertahankan apa adanya di keterangan dengan huruf awal kapital.',
      '- note: catatan singkat hasil kroscek jika ada yang direvisi (maks 80 karakter), atau "".',
      `Transkrip suara utama: "${rawInput}"`,
      altHint,
      'Balas JSON murni tanpa markdown: {"category":"Fuel","amount":0,"keterangan":"","wo_number":"","date":"YYYY-MM-DD","note":""}'
  ].filter(Boolean).join('\n');
}
