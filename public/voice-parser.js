(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.STVoiceParser = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Pemetaan kategori resmi ESS Bina Pertiwi dengan bobot spesifisitas.
  // Frasa multi-kata/spesifik diberi bobot lebih tinggi agar menang atas kata umum
  // (contoh: "tiket parkir" -> Taxi, bukan Ticket; "parkir hotel" -> Taxi, bukan Hotel;
  // "makan di hotel" -> Upah Perjalanan Dinas, bukan Hotel; "cuci baju" -> Hotel).
  const EXPENSE_CATEGORY_RULES = [
    {
      category: 'Upah Perjalanan Dinas',
      entries: [
        // Frasa spesifik & disambiguator makan di hotel/perjalanan
        ['upah perjalanan dinas', 40], ['uang perjalanan dinas', 38], ['makan di hotel', 38],
        ['sarapan di hotel', 38], ['sarapan hotel', 36], ['makan hotel', 34],
        ['upd full', 38], ['upd menginap', 38], ['upd inap', 36], ['upd nginep', 36],
        ['upd nginap', 36], ['ups full', 36], ['ups menginap', 36],
        ['upd standar', 34], ['upd harian', 34], ['upd biasa', 34], ['upd lapangan', 34],
        ['upd non st', 34], ['uang makan', 32], ['uang harian', 32], ['uang saku', 30],
        ['uang dinas', 30], ['uang lauk', 28], ['makan siang', 28], ['makan malam', 28],
        ['makan pagi', 28], ['makan sore', 28], ['makan berat', 26], ['sarapan pagi', 28],
        ['grab food', 35], ['grabfood', 35], ['go food', 35], ['gofood', 35],
        ['shopee food', 35], ['shopeefood', 35], ['rumah makan', 26], ['warung padang', 28],
        ['nasi padang', 26], ['nasi goreng', 26], ['nasi uduk', 26], ['nasi kuning', 26],
        ['nasi campur', 26], ['nasi rames', 26], ['nasi kotak', 26], ['nasi bungkus', 26],
        ['pecel lele', 26], ['pecel ayam', 26], ['ayam geprek', 26], ['ayam penyet', 26],
        ['ayam bakar', 26], ['ayam goreng', 24], ['mie ayam', 26], ['mi ayam', 26],
        ['bubur ayam', 26], ['ikan bakar', 24], ['gado gado', 24], ['air mineral', 24],
        ['es teh', 22], ['kopi kenangan', 24], ['janji jiwa', 24], ['food court', 22],
        ['coffee shop', 22], ['bakmi gm', 24], ['u pd', 24], ['u p d', 24], ['you pd', 24],
        // Kata tunggal spesifik
        ['upd', 24], ['ups', 20], ['upede', 22], ['sarapan', 22], ['breakfast', 22],
        ['lunch', 22], ['dinner', 22], ['supper', 20], ['brunch', 20], ['makan', 16],
        ['makannya', 16], ['kuliner', 16], ['lauk', 16], ['minum', 14], ['minuman', 14],
        ['aqua', 14], ['teh', 12], ['kopi', 15], ['ngopi', 16], ['starbucks', 18],
        ['fore', 14], ['tomoro', 16], ['mixue', 16], ['snack', 16], ['cemilan', 16],
        ['camilan', 16], ['kudapan', 16], ['jajan', 15], ['jajanan', 15], ['gorengan', 16],
        ['roti', 14], ['kue', 13], ['nasi', 15], ['bakso', 16], ['mie', 14], ['indomie', 16],
        ['ayam', 12], ['soto', 16], ['sate', 16], ['rawon', 16], ['sop', 14], ['gulai', 16],
        ['rendang', 16], ['ketoprak', 16], ['bubur', 15], ['martabak', 16], ['seafood', 16],
        ['lalapan', 16], ['resto', 16], ['restoran', 16], ['rm', 13], ['warung', 16],
        ['warteg', 18], ['padang', 14], ['warkop', 16], ['angkringan', 16], ['kantin', 16],
        ['foodcourt', 18], ['kafe', 15], ['cafe', 15], ['coffeeshop', 16], ['kedai', 14],
        ['depot', 14], ['kfc', 16], ['mcd', 16], ['mekdi', 16], ['hokben', 16],
        ['solaria', 16], ['yoshinoya', 16], ['richeese', 16], ['jco', 15], ['breadtalk', 15]
      ]
    },
    {
      category: 'Hotel',
      entries: [
        // Frasa spesifik
        ['cuci baju', 34], ['cuci pakaian', 34], ['cuci celana', 34], ['cuci seragam', 34],
        ['cuci setrika', 34], ['dry clean', 32], ['guest house', 30], ['home stay', 30],
        ['check in', 22], ['cek in', 22], ['extend kamar', 32], ['perpanjang kamar', 32],
        ['sewa kamar', 34], ['pesan kamar', 32], ['booking kamar', 32], ['kamar hotel', 34],
        ['kos kosan', 28], ['red doors', 26], ['swiss belhotel', 28], ['pop hotel', 28],
        ['traveloka hotel', 28],
        // Kata tunggal
        ['hotel', 16], ['hotell', 16], ['guesthouse', 22], ['homestay', 22],
        ['penginapan', 22], ['menginap', 20], ['nginap', 20], ['nginep', 20], ['inap', 16],
        ['bermalam', 18], ['checkin', 16], ['kamar', 12], ['room', 12], ['wisma', 18],
        ['losmen', 18], ['motel', 18], ['mess', 16], ['asrama', 16], ['kost', 16],
        ['kos', 14], ['kosan', 16], ['kontrakan', 16], ['apartemen', 16], ['resort', 18],
        ['vila', 18], ['villa', 18], ['cottage', 18], ['glamping', 18], ['reddoorz', 22],
        ['oyo', 20], ['fave', 16], ['favehotel', 22], ['swissbel', 22], ['aston', 20],
        ['ibis', 20], ['santika', 20], ['amaroossa', 20], ['harris', 18], ['mercure', 20],
        ['novotel', 20], ['horison', 20], ['whiz', 18], ['cordela', 20], ['dprima', 20],
        ['laundry', 22], ['londri', 22], ['laundri', 22], ['loundry', 22], ['londry', 22],
        ['setrika', 18]
      ]
    },
    {
      category: 'Airport Tax',
      entries: [
        ['airport tax', 40], ['airporttax', 40], ['airporteks', 36], ['airpot tax', 38],
        ['pajak bandara', 40], ['passenger service charge', 40], ['fuel surcharge', 34],
        ['wrapping koper', 40], ['wrapping tas', 38], ['wrapping bagasi', 38],
        ['bungkus koper', 38], ['plastik koper', 38], ['segel koper', 38],
        ['excess baggage', 40], ['kelebihan bagasi', 40], ['overweight bagasi', 38],
        ['lounge bandara', 34],
        ['wrapping', 22], ['wraping', 22], ['reping', 20], ['wrap', 18], ['bagasi', 20],
        ['porter', 22], ['troli', 18], ['trolley', 18], ['packing', 16], ['psc', 22]
      ]
    },
    {
      category: 'Taxi',
      entries: [
        // Disambiguator keras agar mengalahkan "tiket", "hotel", "bandara", "isi"
        ['tiket parkir', 42], ['karcis parkir', 42], ['struk parkir', 42],
        ['tiket tol', 42], ['karcis tol', 42], ['struk tol', 42],
        ['parkir hotel', 42], ['parkir bandara', 42], ['parkir stasiun', 42],
        ['parkir mall', 40], ['parkir pelabuhan', 40], ['parkir inap', 40],
        ['cuci mobil', 38], ['car wash', 38], ['steam mobil', 38],
        ['sewa mobil', 38], ['rental mobil', 38], ['rent car', 38],
        ['sewa motor', 36], ['rental motor', 36], ['lepas kunci', 34],
        ['top up tol', 38], ['topup tol', 38], ['isi tol', 38], ['isi saldo tol', 40],
        ['isi e-toll', 40], ['isi etoll', 40], ['isi flazz', 36], ['isi brizzi', 36],
        ['isi emoney', 36], ['isi tapcash', 36], ['uang tol', 36], ['bayar tol', 36],
        ['gerbang tol', 36], ['jasa marga', 34], ['e-toll', 26], ['e toll', 26],
        ['e tol', 24], ['e-tol', 24], ['blue bird', 32], ['silver bird', 32],
        ['grab car', 32], ['grab bike', 32], ['go car', 32], ['go ride', 32],
        ['in drive', 28], ['ojek online', 30], ['ojek pangkalan', 30],
        ['tambal ban', 34], ['isi angin', 32], ['ban bocor', 30], ['pete pete', 24],
        // Kata tunggal
        ['taxi', 22], ['taksi', 22], ['taxiku', 22], ['bluebird', 24], ['silverbird', 24],
        ['mybluebird', 24], ['express', 14], ['grab', 18], ['grabcar', 24], ['grabbike', 24],
        ['gojek', 20], ['gocar', 24], ['goride', 24], ['maxim', 22], ['maxime', 20],
        ['indrive', 22], ['indriver', 22], ['ojol', 22], ['ojek', 22], ['opang', 20],
        ['bajaj', 20], ['bentor', 20], ['becak', 20], ['angkot', 20], ['mikrolet', 20],
        ['petepete', 20], ['transjakarta', 22], ['busway', 20], ['travel', 15],
        ['shuttle', 18], ['carter', 18], ['carteran', 18], ['sewa', 10], ['rental', 12],
        ['hiace', 16], ['elf', 14], ['driver', 14], ['supir', 16], ['sopir', 16],
        ['etoll', 24], ['etol', 22], ['itol', 20], ['tol', 22], ['toll', 22],
        ['jasamarga', 24], ['flazz', 20], ['brizzi', 20], ['tapcash', 20],
        ['emoney', 20], ['e-money', 20], ['mandiripass', 20], ['parkir', 24],
        ['parkiran', 24], ['parking', 22], ['valet', 20], ['carwash', 24],
        ['doorsmeer', 24], ['steam', 15], ['nitrogen', 18]
      ]
    },
    {
      category: 'Ticket',
      entries: [
        ['tiket pesawat', 38], ['tiket kapal', 38], ['tiket kereta', 38],
        ['tiket ferry', 38], ['tiket feri', 38], ['tiket bus', 36], ['tiket bis', 36],
        ['tiket travel', 34], ['tiket damri', 38], ['tiket whoosh', 38], ['tiket krl', 36],
        ['boarding pass', 36], ['check in pesawat', 34], ['ka bandara', 34],
        ['kereta bandara', 36], ['bus bandara', 34], ['bus damri', 36],
        ['speed boat', 34], ['super air jet', 34], ['nam air', 32], ['lion air', 32],
        ['batik air', 32], ['wings air', 32], ['pelita air', 32], ['air asia', 32],
        ['susi air', 32], ['garuda indonesia', 34], ['kereta api', 32],
        ['commuter line', 30], ['kapal laut', 32], ['kapal cepat', 32],
        ['kapal feri', 32], ['kapal ferry', 32], ['kapal pelni', 34], ['kapal roro', 32],
        ['karcis kereta', 34], ['karcis kapal', 34], ['karcis bus', 32],
        // Kata tunggal
        ['tiket', 14], ['ticket', 16], ['e-ticket', 24], ['eticket', 24],
        ['boardingpas', 24], ['boarding', 18], ['pesawat', 22], ['flight', 22],
        ['penerbangan', 20], ['maskapai', 20], ['garuda', 20], ['citilink', 22],
        ['lion', 16], ['batik', 16], ['airasia', 22], ['superairjet', 24], ['namair', 22],
        ['pelita', 18], ['sriwijaya', 20], ['wings', 18], ['transnusa', 22], ['trigana', 20],
        ['kapal', 18], ['ferry', 22], ['feri', 22], ['fery', 20], ['roro', 20],
        ['asdp', 22], ['pelni', 22], ['ferizy', 22], ['speedboat', 24], ['spitbot', 22],
        ['spidbot', 22], ['perahu', 18], ['kelotok', 20], ['klotok', 20], ['ketinting', 20],
        ['kereta', 20], ['kai', 20], ['whoosh', 24], ['kcic', 22], ['railink', 22],
        ['krl', 20], ['mrt', 20], ['lrt', 20], ['damri', 22], ['bus', 15], ['bis', 14],
        ['akap', 20], ['primajasa', 20], ['rosalia', 18], ['tiketcom', 20]
      ]
    },
    {
      category: 'Fuel',
      entries: [
        ['isi bensin', 36], ['isi solar', 36], ['isi bbm', 36], ['isi pertalite', 36],
        ['isi pertamax', 36], ['isi dexlite', 36], ['isi bio solar', 36], ['isi biosolar', 36],
        ['isi full', 28], ['isi tangki', 30], ['beli bensin', 34], ['beli solar', 34],
        ['beli bbm', 34], ['bensin mobil', 36], ['bensin motor', 34], ['solar mobil', 36],
        ['bbm mobil', 36], ['bbm operasional', 36], ['bio solar', 32],
        ['pertamax turbo', 34], ['pertamax green', 34], ['pertamina dex', 34],
        ['pom bensin', 32], ['full tank', 30], ['v power', 28], ['bp akr', 28],
        // Kata tunggal
        ['bensin', 24], ['bensol', 24], ['solar', 24], ['biosolar', 26], ['bbm', 24],
        ['b.b.m', 24], ['fuel', 22], ['spbu', 24], ['pom', 16], ['pertamina', 20],
        ['pertalite', 24], ['pertalit', 22], ['pertalet', 22], ['pertamax', 24],
        ['pertamak', 22], ['dexlite', 24], ['deklit', 22], ['dekslit', 22], ['dexlit', 22],
        ['dex', 20], ['shell', 20], ['vpower', 24], ['v-power', 24], ['vivo', 18],
        ['revvo', 22], ['pertamini', 22], ['eceran', 14]
      ]
    }
  ];

  const ID_SPOKEN_DIGITS = {
    nol: 0, kosong: 0, satu: 1, dua: 2, tiga: 3, empat: 4,
    lima: 5, enam: 6, tujuh: 7, delapan: 8, sembilan: 9
  };

  const ID_NUM_WORDS = [
    'nol', 'kosong', 'satu', 'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh',
    'delapan', 'sembilan', 'sepuluh', 'sebelas', 'seratus', 'ratus', 'puluh', 'belas'
  ];
  const NUM_WORD_ALT = ID_NUM_WORDS.join('|');

  const ID_MONTH_MAP = {
    jan: 1, januari: 1, january: 1,
    feb: 2, februari: 2, pebruari: 2, february: 2,
    mar: 3, maret: 3, march: 3,
    apr: 4, april: 4,
    mei: 5, may: 5,
    jun: 6, juni: 6, june: 6,
    jul: 7, juli: 7, july: 7,
    agu: 8, agus: 8, agustus: 8, aug: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    okt: 10, oktober: 10, oct: 10, october: 10,
    nov: 11, nop: 11, november: 11, nopember: 11,
    des: 12, desember: 12, dec: 12, december: 12
  };

  const ID_WEEKDAY_MAP = {
    minggu: 0, ahad: 0,
    senin: 1,
    selasa: 2,
    rabu: 3, rebo: 3,
    kamis: 4,
    jumat: 5, "jum'at": 5,
    sabtu: 6
  };

  const NON_CURRENCY_UNITS_RE = /^(?:hari|malam|jam|menit|detik|liter|ltr|l|km|meter|m|kg|gram|gr|orang|org|pax|buah|bh|pcs|botol|btl|bungkus|bks|porsi|kamar|kmr|kali|x|unit)\b/i;

  function normalizeSpokenText(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/['’]/g, "'")
      .replace(/\bse\s+(puluh|belas|ratus|ribu|juta)\b/g, 'se$1')
      .replace(/\b(dua|tiga|empat|lima|enam|tujuh|delapan|sembilan)\s*(ratus|puluh|belas)\b/g, '$1 $2')
      .replace(/\b(?:rebu|rbu|ribo)\b/g, 'ribu')
      .replace(/\bjta\b/g, 'juta')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function wordsToSmallNumber(words) {
    if (!Array.isArray(words) || words.length === 0) return 0;
    let total = 0;
    let current = 0;
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const next = words[i + 1];
      if (w === 'seratus') {
        total += 100;
        current = 0;
      } else if (w === 'sepuluh') {
        total += 10;
        current = 0;
      } else if (w === 'sebelas') {
        total += 11;
        current = 0;
      } else if (w === 'ratus') {
        total += (current || 1) * 100;
        current = 0;
      } else if (w === 'puluh') {
        total += (current || 1) * 10;
        current = 0;
      } else if (w === 'belas') {
        total += (current || 1) + 10;
        current = 0;
      } else if (Object.prototype.hasOwnProperty.call(ID_SPOKEN_DIGITS, w)) {
        const d = ID_SPOKEN_DIGITS[w];
        if (current > 0) {
          if (next === 'puluh' || next === 'belas') {
            total += current * 100;
            current = d;
          } else if (next === 'ratus') {
            current = current * 10 + d;
          } else {
            current = current * 10 + d;
          }
        } else {
          current = d;
        }
      }
    }
    total += current;
    return total;
  }

  function parseFlexibleTokenValue(tokenStr, { allowMixed = true } = {}) {
    const clean = String(tokenStr || '').trim();
    if (!clean) return 0;
    if (/^\d+(?:[.,]\d+)?$/.test(clean)) {
      if (/^\d{1,3}(?:\.\d{3})+$/.test(clean) || /^\d{1,3}(?:,\d{3})+$/.test(clean)) {
        return parseInt(clean.replace(/[.,]/g, ''), 10);
      }
      return parseFloat(clean.replace(',', '.'));
    }
    if (allowMixed) {
      const words = clean.split(/\s+/).filter(Boolean);
      return wordsToSmallNumber(words);
    }
    return 0;
  }

  function parseSpokenIndonesianAmount(text) {
    const rawLower = String(text || '').toLowerCase().trim();
    const norm = normalizeSpokenText(rawLower);
    if (!norm) return { amount: 0, matchedPhrase: '', inferredThousands: false };

    const amtAtom = `(?:\\d+(?:[.,]\\d+)?|(?:${NUM_WORD_ALT})(?:\\s+(?:${NUM_WORD_ALT}))*)`;

    // 1a. Campuran juta + setengah: "1 setengah juta", "dua setengah juta", "sejuta setengah", "1 juta setengah"
    const halfPreJutaRe = new RegExp(`(?:^|[\\s,(]|rp\\.?\\s*)(${amtAtom})\\s+setengah\\s+(?:juta|jt)\\b`);
    const halfPreJutaMatch = norm.match(halfPreJutaRe);
    if (halfPreJutaMatch) {
      const base = parseFlexibleTokenValue(halfPreJutaMatch[1]);
      if (base >= 0) {
        return {
          amount: Math.round(base * 1000000 + 500000),
          matchedPhrase: halfPreJutaMatch[0].trim(),
          inferredThousands: false
        };
      }
    }

    const halfPostJutaRe = new RegExp(`(?:^|[\\s,(]|rp\\.?\\s*)(?:(${amtAtom})\\s+(?:juta|jt)|sejuta)\\s+setengah\\b`);
    const halfPostJutaMatch = norm.match(halfPostJutaRe);
    if (halfPostJutaMatch) {
      const base = halfPostJutaMatch[1] ? parseFlexibleTokenValue(halfPostJutaMatch[1]) : 1;
      if (base > 0) {
        return {
          amount: Math.round(base * 1000000 + 500000),
          matchedPhrase: halfPostJutaMatch[0].trim(),
          inferredThousands: false
        };
      }
    }

    // 1b. Majemuk juta + sisa: "1 juta 200 ribu", "1 jt 250 rb", "satu juta dua ratus", "sejuta dua ratus ribu", "satu juta lima"
    const compoundJutaRe = new RegExp(
      `(?:^|[\\s,(]|rp\\.?\\s*)(?:(${amtAtom})\\s*(?:juta|jt)|sejuta)(?:\\s+(${amtAtom})(\\s*(?:ribu|rb|k))?)?\\b`
    );
    const compoundJutaMatch = norm.match(compoundJutaRe);
    if (compoundJutaMatch) {
      const baseJuta = compoundJutaMatch[1]
        ? parseFlexibleTokenValue(compoundJutaMatch[1])
        : 1;
      let total = baseJuta * 1000000;
      let consumedPhrase = compoundJutaMatch[0].trim();

      if (compoundJutaMatch[2]) {
        const remRaw = compoundJutaMatch[2].trim();
        const remVal = parseFlexibleTokenValue(remRaw);
        const hasRibuUnit = Boolean(compoundJutaMatch[3]);
        // Pastikan sisa tidak diikuti satuan non-uang ("1 juta 2 hari")
        const matchEnd = (compoundJutaMatch.index || 0) + compoundJutaMatch[0].length;
        const trailing = norm.slice(matchEnd).trim();
        if (!hasRibuUnit && NON_CURRENCY_UNITS_RE.test(trailing)) {
          // Hanya ambil bagian juta
          const jutaOnlyMatch = consumedPhrase.match(
            new RegExp(`^(?:rp\\.?\\s*)?(?:${amtAtom}\\s*(?:juta|jt)|sejuta)`)
          );
          if (jutaOnlyMatch) consumedPhrase = jutaOnlyMatch[0].trim();
        } else if (remVal > 0) {
          if (hasRibuUnit) {
            total += remVal * 1000;
          } else if (remVal < 10) {
            // "satu juta lima" -> 1.500.000
            total += remVal * 100000;
          } else if (remVal < 1000) {
            // "satu juta dua ratus" / "1 juta 250" -> 1.250.000
            total += remVal * 1000;
          } else {
            total += remVal;
          }
        }
      }

      if (total > 0) {
        return {
          amount: Math.round(total),
          matchedPhrase: consumedPhrase,
          inferredThousands: false
        };
      }
    }

    // 2a. Campuran setengah ribu: "dua setengah ribu", "1 setengah ribu"
    const halfRibuRe = new RegExp(`(?:^|[\\s,(]|rp\\.?\\s*)(${amtAtom})\\s+setengah\\s*(?:ribu|rb)\\b`);
    const halfRibuMatch = norm.match(halfRibuRe);
    if (halfRibuMatch) {
      const base = parseFlexibleTokenValue(halfRibuMatch[1]);
      if (base > 0) {
        return {
          amount: Math.round(base * 1000 + 500),
          matchedPhrase: halfRibuMatch[0].trim(),
          inferredThousands: false
        };
      }
    }

    // 2b. Majemuk ribu + ratusan: "79 ribu 500", "tujuh puluh sembilan ribu lima ratus", "seribu lima ratus", "300k", "50rb", "Rp50.000rb"
    const compoundRibuRe = new RegExp(
      `(?:^|[\\s,(]|rp\\.?\\s*)(?:(${amtAtom})\\s*(?:ribu|rb|k)|seribu)(?:\\s+(${amtAtom}))?\\b`
    );
    const compoundRibuMatch = norm.match(compoundRibuRe);
    if (compoundRibuMatch) {
      const rawBaseToken = compoundRibuMatch[1] ? compoundRibuMatch[1].trim() : '';
      const baseRibu = rawBaseToken
        ? parseFlexibleTokenValue(rawBaseToken)
        : 1;
      const alreadyThousands = rawBaseToken && /^\d{1,3}(?:[.,]\d{3})+$/.test(rawBaseToken) && baseRibu >= 1000;
      let total = alreadyThousands ? baseRibu : baseRibu * 1000;
      let consumedPhrase = compoundRibuMatch[0].trim();

      if (compoundRibuMatch[2]) {
        const remRaw = compoundRibuMatch[2].trim();
        const remVal = parseFlexibleTokenValue(remRaw);
        const matchEnd = (compoundRibuMatch.index || 0) + compoundRibuMatch[0].length;
        const trailing = norm.slice(matchEnd).trim();
        const isSmallRem = remVal > 0 && remVal < 1000;
        const isNonCurrencyTail = NON_CURRENCY_UNITS_RE.test(trailing);

        // Hanya tambahkan ratusan setelah "ribu" jika >= 100 (mis. "79 ribu 500", "seribu lima ratus")
        if (isSmallRem && remVal >= 100 && !isNonCurrencyTail) {
          total += remVal;
        } else {
          const ribuOnlyMatch = consumedPhrase.match(
            new RegExp(`^(?:rp\\.?\\s*)?(?:${amtAtom}\\s*(?:ribu|rb|k)|seribu)`)
          );
          if (ribuOnlyMatch) consumedPhrase = ribuOnlyMatch[0].trim();
        }
      }

      if (total > 0) {
        return {
          amount: Math.round(total),
          matchedPhrase: consumedPhrase,
          inferredThousands: false
        };
      }
    }

    // 3. Bahasa gaul / slang nominal Indonesia (termasuk pengali: "dua cepek", "tiga ceban")
    const multWords = '(?:\\d+|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan)';
    const slangRules = [
      [/\bsetengah\s+juta\b/, () => 500000],
      [/\bsejuta\b/, () => 1000000],
      [/\bseribu\b/, () => 1000],
      [new RegExp(`\\b(${multWords})\\s+gopek(?:\\s+ribu)?\\b`), (m) => parseFlexibleTokenValue(m[1]) * 500000],
      [/\bgopek(?:\s+ribu)?\b/, () => 500000],
      [new RegExp(`\\b(${multWords})\\s+cepek(?:\\s+ribu)?\\b`), (m) => parseFlexibleTokenValue(m[1]) * 100000],
      [/\bcepek(?:\s+ribu)?\b/, () => 100000],
      [new RegExp(`\\b(${multWords})\\s+(?:goban|gocap)(?:\\s+ribu)?\\b`), (m) => parseFlexibleTokenValue(m[1]) * 50000],
      [/\b(?:goban|gocap)(?:\s+ribu)?\b/, () => 50000],
      [/\bnoban\b/, () => 20000],
      [new RegExp(`\\b(${multWords})\\s+ceban\\b`), (m) => parseFlexibleTokenValue(m[1]) * 10000],
      [/\bceban\b/, () => 10000],
      [new RegExp(`\\b(${multWords})\\s+goceng\\b`), (m) => parseFlexibleTokenValue(m[1]) * 5000],
      [/\bgoceng\b/, () => 5000],
      [/\bnoceng\b/, () => 2000],
      [/\bseceng\b/, () => 1000]
    ];
    for (const [re, calc] of slangRules) {
      const m = norm.match(re);
      if (m) {
        const val = Math.round(calc(m));
        if (val > 0) {
          return { amount: val, matchedPhrase: m[0], inferredThousands: false };
        }
      }
    }

    // 4. Angka polos / Rp (misal "Rp50.000", "300.000", "79500", "60000")
    // Jangan blokir 60000 / 61000 / 600000 — hanya abaikan angka 8-12 digit (WO) atau angka diikuti satuan non-uang.
    const plainNumRe = /(?:rp\.?\s*)?(\d[\d.,]*)/gi;
    const candidates = [];
    let pm;
    while ((pm = plainNumRe.exec(norm)) !== null) {
      const rawToken = pm[1];
      let cleanedNum = rawToken;
      if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(cleanedNum)) {
        cleanedNum = cleanedNum.replace(/,\d{1,2}$/, '');
      } else if (/^\d{1,3}(?:,\d{3})+\.\d{1,2}$/.test(cleanedNum)) {
        cleanedNum = cleanedNum.replace(/\.\d{1,2}$/, '');
      }
      const digitsOnly = cleanedNum.replace(/[.,]/g, '');
      if (!digitsOnly) continue;
      if (digitsOnly.length >= 8) continue; // Kemungkinan nomor WO / ID
      const tail = norm.slice(pm.index + pm[0].length).trim();
      const hasCurrencyUnit = /^(?:rupiah|perak)\b/i.test(tail);
      if (!hasCurrencyUnit && NON_CURRENCY_UNITS_RE.test(tail)) continue;
      const n = parseInt(digitsOnly, 10);
      if (n > 0 && n < 100000000) {
        candidates.push({
          amount: n,
          matchedPhrase: pm[0].trim(),
          hasRp: /^rp/i.test(pm[0]),
          hasCurrencyUnit
        });
      }
    }
    if (candidates.length > 0) {
      const preferred = candidates.find(c => c.hasRp || c.hasCurrencyUnit || c.amount >= 1000) || candidates[0];
      return {
        amount: preferred.amount,
        matchedPhrase: preferred.matchedPhrase,
        inferredThousands: false
      };
    }

    // 5. Terbilang puluhan/ratusan tanpa kata "ribu" ("bensin dua ratus", "tol lima puluh", "parkir sepuluh")
    // Hanya untuk kata majemuk bernilai 10..999 yang tidak diikuti satuan non-uang.
    const spokenNoUnitRe = new RegExp(`\\b((?:${NUM_WORD_ALT})(?:\\s+(?:${NUM_WORD_ALT}))*)\\b`, 'g');
    let sm;
    while ((sm = spokenNoUnitRe.exec(norm)) !== null) {
      const phrase = sm[1].trim();
      const words = phrase.split(/\s+/);
      const hasScaleWord = words.some(w => w === 'puluh' || w === 'ratus' || w === 'belas' || w === 'sepuluh' || w === 'sebelas' || w === 'seratus');
      if (!hasScaleWord) continue;
      const tail = norm.slice(sm.index + sm[0].length).trim();
      if (NON_CURRENCY_UNITS_RE.test(tail)) continue;
      const val = wordsToSmallNumber(words);
      if (val >= 10 && val < 1000) {
        return {
          amount: val * 1000,
          matchedPhrase: phrase,
          inferredThousands: true
        };
      }
    }

    return { amount: 0, matchedPhrase: '', inferredThousands: false };
  }

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function matchExpenseCategory(text) {
    const lowerText = normalizeSpokenText(text);
    const scores = {};
    let bestCategory = 'Fuel';
    let bestScore = 0;

    for (const rule of EXPENSE_CATEGORY_RULES) {
      let ruleScore = 0;
      let maxEntryWeight = 0;
      for (const [kw, weight] of rule.entries) {
        const escaped = escapeRegex(kw).replace(/\\\s+/g, '\\s+');
        const re = new RegExp(`\\b${escaped}\\b`, 'i');
        if (re.test(lowerText)) {
          ruleScore += weight;
          if (weight > maxEntryWeight) maxEntryWeight = weight;
        }
      }
      if (ruleScore > 0) {
        // Kombinasikan skor total + bonus kata terkuat agar disambiguator spesifik selalu menang
        const combined = ruleScore + maxEntryWeight * 0.5;
        scores[rule.category] = combined;
        if (combined > bestScore) {
          bestScore = combined;
          bestCategory = rule.category;
        }
      }
    }

    return {
      category: bestCategory,
      matchedCategory: bestScore > 0,
      score: bestScore,
      scores
    };
  }

  function cleanExpenseDescription(rawText, { matchedPhrase = '', fallbackCategory = 'Fuel' } = {}) {
    let keterangan = String(rawText || '');

    if (matchedPhrase) {
      const trimmedPhrase = matchedPhrase.trim();
      const escapedPhrase = escapeRegex(trimmedPhrase).replace(/\\\s+/g, '\\s+');
      const prefix = /^\w/.test(trimmedPhrase) ? '\\b' : '';
      const suffix = /\w$/.test(trimmedPhrase) ? '\\b' : '';
      keterangan = keterangan.replace(new RegExp(`${prefix}${escapedPhrase}${suffix}`, 'gi'), ' ');
    }

    keterangan = keterangan
      .replace(/\b(?:rp\.?\s*)?(\d+(?:[.,]\d+)?)\s*(?:ribu|rebu|rbu|ribo|rb|k|juta|jt|jta)\b/gi, ' ')
      .replace(/\b(?:rp\.?\s*)?\d{1,3}(?:[.,]\d{3})+\b/gi, ' ')
      .replace(/\b(?:rp\.?\s*)?\d{4,7}\b/gi, ' ')
      .replace(/\b(?:rp|rupiah|perak|sebesar|senilai|nominal|harganya|harga|totalnya|total|biayanya|ongkosnya)\b/gi, ' ')
      .replace(/\b(?:tolong\s+catat|tolong\s+catet|tolong\s+input|catat|catet|input|masukin|tadi|barusan|baru\s+saja|sekarang|abis|habis|udah|sudah|nih|ya|dong|sih|aja|doang)\b/gi, ' ')
      .replace(/\b(?:bayar|beli|keluar|keluarin|kena|seharga)\b/gi, ' ')
      .replace(/\s*[,;:\-–]+\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    // Hapus kata sambung menggantung di awal/akhir kalimat
    keterangan = keterangan
      .replace(/^(?:di|ke|dari|untuk|buat|yang|sama|dan|pada)\s+/i, '')
      .replace(/\s+(?:di|ke|dari|untuk|buat|yang|sama|dan|pada)$/i, '')
      .trim();

    if (!keterangan) return fallbackCategory;
    return keterangan.charAt(0).toUpperCase() + keterangan.slice(1);
  }

  function getDefaultUpdRates(rates) {
    const daily = Number(rates?.dailyRate) > 0 ? Math.round(Number(rates.dailyRate)) : 79500;
    const overnight = Number(rates?.overnightRate) > 0 ? Math.round(Number(rates.overnightRate)) : 132500;
    return { daily, overnight };
  }

  function parseTextToExpense(text, options = {}) {
    const { daily, overnight } = getDefaultUpdRates(options);
    const raw = String(text || '').trim();
    const norm = normalizeSpokenText(raw);
    const { amount, matchedPhrase, inferredThousands } = parseSpokenIndonesianAmount(raw);

    // Deteksi shortcut UPD walaupun ditemani kata pengisi/sapaan ("catat upd full", "ups menginap", "upd harian")
    const strippedForUpd = norm
      .replace(/\b(?:tolong|catat|catet|input|masukin|tadi|barusan|hari ini|sekarang|untuk|buat|ya|dong|nih|aja)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const isUpdFullPhrase = /^(?:upd|ups|upede|u pd|u p d)\s+(?:full|menginap|inap|nginap|nginep)$/.test(strippedForUpd);
    const isUpdDailyPhrase = /^(?:upd|ups|upede|u pd|u p d)(?:\s+(?:standar|harian|biasa|79|79500|79\.500))?$/.test(strippedForUpd);

    if (isUpdFullPhrase && (amount === 0 || amount === overnight)) {
      return {
        category: 'Upah Perjalanan Dinas',
        amount: overnight,
        keterangan: `UPD FULL ${overnight.toLocaleString('id-ID')}`,
        isUpdShortcut: true,
        matchedCategory: true,
        inferredThousands: false,
        updAmount: overnight
      };
    }
    if (isUpdDailyPhrase && (amount === 0 || amount === daily || amount === 79)) {
      return {
        category: 'Upah Perjalanan Dinas',
        amount: daily,
        keterangan: `UPD ${daily.toLocaleString('id-ID')}`,
        isUpdShortcut: true,
        matchedCategory: true,
        inferredThousands: false,
        updAmount: daily
      };
    }

    const { category, matchedCategory, score: categoryScore } = matchExpenseCategory(raw);
    const keterangan = cleanExpenseDescription(raw, {
      matchedPhrase,
      fallbackCategory: matchedCategory ? category : (options.fallbackCategory !== undefined ? options.fallbackCategory : category)
    });

    return {
      category,
      amount,
      keterangan,
      isUpdShortcut: false,
      matchedCategory,
      categoryScore,
      inferredThousands
    };
  }

  function formatLocalIsoDate(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function isValidCalendarYmd(year, month, day) {
    if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
    const dt = new Date(Date.UTC(year, month - 1, day));
    return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
  }

  function parseDayWordToNumber(raw) {
    const trimmed = String(raw || '').trim();
    if (/^\d{1,2}$/.test(trimmed)) return parseInt(trimmed, 10);
    const val = wordsToSmallNumber(normalizeSpokenText(trimmed).split(/\s+/));
    return val >= 1 && val <= 31 ? val : 0;
  }

  function extractDateFromVoiceText(text, fallbackDate, referenceNow = null) {
    const now = referenceNow instanceof Date ? new Date(referenceNow) : new Date();
    const currentYear = now.getFullYear();
    const todayIso = formatLocalIsoDate(now);
    let date = fallbackDate || todayIso;
    let cleanedText = String(text || '');

    // 0. ISO YYYY-MM-DD
    const isoMatch = cleanedText.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
    if (isoMatch) {
      const y = parseInt(isoMatch[1], 10);
      const m = parseInt(isoMatch[2], 10);
      const d = parseInt(isoMatch[3], 10);
      if (isValidCalendarYmd(y, m, d)) {
        date = isoMatch[0];
        cleanedText = cleanedText.replace(isoMatch[0], ' ').replace(/\s+/g, ' ').trim();
        return { date, cleanedText };
      }
    }

    // 1. Tanggal & bulan nama Indonesia/Inggris (angka atau terbilang): "(tgl|tanggal) 10 nov (2026)" / "tanggal sepuluh november"
    const monthNamesPattern = Object.keys(ID_MONTH_MAP).join('|');
    const dayAtom = `(?:\\d{1,2}|(?:${NUM_WORD_ALT})(?:\\s+(?:${NUM_WORD_ALT}))?)`;
    const namedDateRe = new RegExp(
      `\\b(?:(?:tanggal|tgl)\\s+)?(${dayAtom})\\s+(${monthNamesPattern})(?:\\s+(\\d{4}))?\\b`,
      'i'
    );
    const namedMatch = cleanedText.match(namedDateRe);
    if (namedMatch) {
      const day = parseDayWordToNumber(namedMatch[1]);
      const month = ID_MONTH_MAP[namedMatch[2].toLowerCase()];
      const year = namedMatch[3] ? parseInt(namedMatch[3], 10) : currentYear;
      if (day > 0 && isValidCalendarYmd(year, month, day)) {
        date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        cleanedText = cleanedText.replace(namedMatch[0], ' ').replace(/\s+/g, ' ').trim();
        return { date, cleanedText };
      }
    }

    // 2. Format numerik DD/MM/YYYY, DD-MM-YYYY, DD/MM, DD-MM
    const numDateRe = /\b(?:(?:tanggal|tgl)\s+)?(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?\b/i;
    const numMatch = cleanedText.match(numDateRe);
    if (numMatch) {
      const day = parseInt(numMatch[1], 10);
      const month = parseInt(numMatch[2], 10);
      let year = numMatch[3] ? parseInt(numMatch[3], 10) : currentYear;
      if (year < 100) year += 2000;
      if (isValidCalendarYmd(year, month, day)) {
        date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        cleanedText = cleanedText.replace(numMatch[0], ' ').replace(/\s+/g, ' ').trim();
        return { date, cleanedText };
      }
    }

    // 3. Relatif kata Indonesia (cek "kemarin lusa" sebelum "kemarin" dan "lusa")
    const daysAgoWordAtom = `(?:\\d+|${NUM_WORD_ALT}(?:\\s+${NUM_WORD_ALT})?)`;
    const daysAgoRe = new RegExp(`\\b(${daysAgoWordAtom})\\s+hari\\s+(?:yang\\s+)?lalu\\b`, 'i');
    const daysAgoMatch = cleanedText.match(daysAgoRe);

    const sundayLastMatch = cleanedText.match(/\bhari\s+minggu\s+(?:(?:yang\s+)?lalu|kemarin|kemaren)\b/i);
    if (sundayLastMatch) {
      const currentDow = now.getDay();
      const diff = currentDow === 0 ? 7 : currentDow;
      const d = new Date(now);
      d.setDate(d.getDate() - diff);
      date = formatLocalIsoDate(d);
      cleanedText = cleanedText.replace(sundayLastMatch[0], ' ').replace(/\s+/g, ' ').trim();
    } else if (/\b(?:kemarin|kemaren|kmrn)\s+lusa\b/i.test(cleanedText)) {
      const d = new Date(now);
      d.setDate(d.getDate() - 2);
      date = formatLocalIsoDate(d);
      cleanedText = cleanedText.replace(/\b(?:kemarin|kemaren|kmrn)\s+lusa\b/gi, ' ').replace(/\s+/g, ' ').trim();
    } else if (daysAgoMatch) {
      const nDays = parseDayWordToNumber(daysAgoMatch[1]);
      if (nDays > 0) {
        const d = new Date(now);
        d.setDate(d.getDate() - nDays);
        date = formatLocalIsoDate(d);
      }
      cleanedText = cleanedText.replace(daysAgoMatch[0], ' ').replace(/\s+/g, ' ').trim();
    } else if (/\b(?:seminggu|1\s+minggu|satu\s+minggu|minggu|pekan|sepekan)\s+(?:yang\s+)?lalu\b/i.test(cleanedText)) {
      const d = new Date(now);
      d.setDate(d.getDate() - 7);
      date = formatLocalIsoDate(d);
      cleanedText = cleanedText
        .replace(/\b(?:seminggu|1\s+minggu|satu\s+minggu|minggu|pekan|sepekan)\s+(?:yang\s+)?lalu\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    } else if (/\b(?:kemarin|kemaren|kmrn)\b/i.test(cleanedText)) {
      const d = new Date(now);
      d.setDate(d.getDate() - 1);
      date = formatLocalIsoDate(d);
      cleanedText = cleanedText.replace(/\b(?:kemarin|kemaren|kmrn)\b/gi, ' ').replace(/\s+/g, ' ').trim();
    } else if (/\bhari\s+ini\b/i.test(cleanedText)) {
      date = todayIso;
      cleanedText = cleanedText.replace(/\bhari\s+ini\b/gi, ' ').replace(/\s+/g, ' ').trim();
    } else if (/\bbesok\b/i.test(cleanedText)) {
      const d = new Date(now);
      d.setDate(d.getDate() + 1);
      date = formatLocalIsoDate(d);
      cleanedText = cleanedText.replace(/\bbesok\b/gi, ' ').replace(/\s+/g, ' ').trim();
    } else if (/\blusa\b/i.test(cleanedText)) {
      const d = new Date(now);
      d.setDate(d.getDate() + 2);
      date = formatLocalIsoDate(d);
      cleanedText = cleanedText.replace(/\blusa\b/gi, ' ').replace(/\s+/g, ' ').trim();
    } else {
      // 4. Nama hari ("senin lalu", "jumat kemarin", "hari rabu")
      const weekdayPattern = Object.keys(ID_WEEKDAY_MAP).map(escapeRegex).join('|');
      const weekdayRe = new RegExp(`\\b(?:hari\\s+)?(${weekdayPattern})\\s+(?:(?:yang\\s+)?lalu|kemarin|kemaren)\\b`, 'i');
      const wdMatch = cleanedText.match(weekdayRe);
      if (wdMatch) {
        const targetDow = ID_WEEKDAY_MAP[wdMatch[1].toLowerCase()];
        const currentDow = now.getDay();
        let diff = currentDow - targetDow;
        if (diff <= 0) diff += 7;
        const d = new Date(now);
        d.setDate(d.getDate() - diff);
        date = formatLocalIsoDate(d);
        cleanedText = cleanedText.replace(wdMatch[0], ' ').replace(/\s+/g, ' ').trim();
      } else {
        // 5. "tanggal 5" / "tgl sepuluh" (tanpa bulan)
        const bareDateRe = new RegExp(`\\b(?:tanggal|tgl)\\s+(${dayAtom})\\b`, 'i');
        const bareMatch = cleanedText.match(bareDateRe);
        if (bareMatch) {
          const day = parseDayWordToNumber(bareMatch[1]);
          if (day >= 1 && day <= 31) {
            let y = now.getFullYear();
            let m = now.getMonth() + 1;
            if (day > now.getDate() + 2) {
              m -= 1;
              if (m === 0) {
                m = 12;
                y -= 1;
              }
            }
            if (isValidCalendarYmd(y, m, day)) {
              date = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
              cleanedText = cleanedText.replace(bareMatch[0], ' ').replace(/\s+/g, ' ').trim();
            }
          }
        }
      }
    }

    return { date, cleanedText };
  }

  function extractWoFromVoiceText(text) {
    let cleaned = String(text || '');
    let wo = '';

    // 1. Eksplisit dengan label WO + angka berjarak/bertanda hubung ("no wo 600 123 4567", "wo 600-123-4567")
    const labeledDigitsRe = /\b(?:(?:no\.?|nomor)\s+wo|work\s*order|wo(?:\s*nya)?)\s*[:#-]?\s*(\d{2,12}(?:[\s-]+\d{1,4}){0,5})/i;
    const ldMatch = cleaned.match(labeledDigitsRe);
    if (ldMatch) {
      const tail = cleaned.slice((ldMatch.index || 0) + ldMatch[0].length).trim();
      const digits = ldMatch[1].replace(/[^\d]/g, '');
      const collidesWithUnit = /^(?:ribu|rebu|rb|k|juta|jt)\b/i.test(tail);
      if (!collidesWithUnit && digits.length >= 7 && digits.length <= 12) {
        wo = digits;
        cleaned = cleaned.replace(ldMatch[0], ' ').replace(/\s+/g, ' ').trim();
        return { wo, cleanedText: cleaned };
      }
    }

    // 2. Eksplisit dengan label WO + deretan angka terucap ("wo enam nol nol satu dua tiga empat lima")
    const spokenDigitWords = '(?:nol|kosong|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan)';
    const labeledSpokenRe = new RegExp(
      `\\b(?:(?:no\\.?|nomor)\\s+wo|work\\s*order|wo(?:\\s*nya)?)\\s*[:#-]?\\s*((?:${spokenDigitWords}\\s+){6,11}${spokenDigitWords})\\b`,
      'i'
    );
    const lsMatch = cleaned.match(labeledSpokenRe);
    if (lsMatch) {
      const digits = lsMatch[1]
        .toLowerCase()
        .trim()
        .split(/\s+/)
        .map(w => String(ID_SPOKEN_DIGITS[w]))
        .join('');
      if (digits.length >= 7 && digits.length <= 12) {
        wo = digits;
        cleaned = cleaned.replace(lsMatch[0], ' ').replace(/\s+/g, ' ').trim();
        return { wo, cleanedText: cleaned };
      }
    }

    // 3. Angka 8-12 digit berdiri sendiri ("6001234567"), buang juga label "no wo" di dekatnya jika ada
    const standaloneWoRe = /\b\d{8,12}\b/;
    const swMatch = cleaned.match(standaloneWoRe);
    if (swMatch) {
      wo = swMatch[0];
      cleaned = cleaned
        .replace(swMatch[0], ' ')
        .replace(/\b(?:(?:no\.?|nomor)\s+wo|work\s*order|wo(?:\s*nya)?)\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    }

    return { wo, cleanedText: cleaned };
  }

  function isVoiceLocalParseClear(text, parsed) {
    if (!parsed || parsed.amount <= 0) return false;
    if (parsed.isUpdShortcut) return true;
    if (!parsed.matchedCategory) return false;
    if (parsed.inferredThousands) return false;
    if (parsed.amount < 500) return false; // Nominal < Rp500 di IDR rawan kepotong ("100" vs "100 ribu")

    const lower = String(text || '').toLowerCase().trim();
    const words = lower.split(/\s+/).filter(Boolean);
    if (words.length > 16) return false;

    // Multi-item atau kalimat majemuk lebih aman dikroscek AI
    if (/\b(sama|lalu|kemudian|terus|plus)\b/.test(lower)) return false;

    return true;
  }

  function parseVoiceCandidate(text, options = {}) {
    const todayStr = options.todayStr || formatLocalIsoDate(options.referenceNow || new Date());
    const { date, cleanedText: afterDate } = extractDateFromVoiceText(text, todayStr, options.referenceNow);
    const { wo, cleanedText: textForExpense } = extractWoFromVoiceText(afterDate);
    const parsed = parseTextToExpense(textForExpense || text, options);

    return {
      expense: {
        category: parsed.category,
        amount: parsed.amount,
        keterangan: parsed.keterangan || parsed.category,
        wo_number: wo,
        date
      },
      parsed,
      textForExpense: textForExpense || text
    };
  }

  function scoreVoiceCandidate(candidate, index) {
    let score = index === 0 ? 5 : 0;
    const { parsed, expense, textForExpense } = candidate;
    if (expense.amount >= 1000) score += 60;
    else if (expense.amount > 0) score += 20;
    if (parsed.matchedCategory) score += 35 + Math.min(parsed.categoryScore || 0, 30);
    if (parsed.isUpdShortcut) score += 45;
    if (!parsed.inferredThousands && expense.amount >= 1000) score += 10;
    if (isVoiceLocalParseClear(textForExpense, parsed)) score += 25;
    if (expense.wo_number) score += 10;
    return score;
  }

  function pickBestVoiceTranscript(primaryText, alternatives = [], options = {}) {
    const rawList = [primaryText, ...(Array.isArray(alternatives) ? alternatives : [])]
      .map(s => String(s || '').trim())
      .filter(Boolean);
    const unique = [...new Set(rawList)];
    if (unique.length === 0) {
      return { text: '', candidate: parseVoiceCandidate('', options), alternatives: [] };
    }

    let bestText = unique[0];
    let bestCandidate = parseVoiceCandidate(bestText, options);
    let bestScore = scoreVoiceCandidate(bestCandidate, 0);

    for (let i = 1; i < unique.length; i++) {
      const cand = parseVoiceCandidate(unique[i], options);
      const sc = scoreVoiceCandidate(cand, i);
      if (sc > bestScore) {
        bestScore = sc;
        bestText = unique[i];
        bestCandidate = cand;
      }
    }

    return {
      text: bestText,
      candidate: bestCandidate,
      alternatives: unique
    };
  }

  return {
    EXPENSE_CATEGORY_RULES,
    ID_SPOKEN_DIGITS,
    ID_MONTH_MAP,
    normalizeSpokenText,
    wordsToSmallNumber,
    parseSpokenIndonesianAmount,
    matchExpenseCategory,
    parseTextToExpense,
    formatLocalIsoDate,
    isValidCalendarYmd,
    extractDateFromVoiceText,
    extractWoFromVoiceText,
    isVoiceLocalParseClear,
    parseVoiceCandidate,
    pickBestVoiceTranscript
  };
});
