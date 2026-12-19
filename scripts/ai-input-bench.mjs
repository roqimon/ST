// Benchmark akurasi input ST: kroscek suara (teks) & foto nota (vision).
// Memakai prompt produksi dari backend/ai-prompts.js dan gateway AI yang sama.
// Jalankan: node scripts/ai-input-bench.mjs [voice|receipt|all]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { buildReceiptScanPrompt, buildVoiceParsePrompt } from '../backend/ai-prompts.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEY = fs.readFileSync(path.join(root, '.ai-key'), 'utf8').trim();
const BASE = (process.env.AI_BASE || 'https://ai.sumopod.com/v1').replace(/\/+$/, '');
const MODEL = process.env.AI_MODEL || 'glm-5.3-flash';
const VISION_MODEL = process.env.AI_VISION_MODEL || MODEL;
export const CATEGORIES = ['Fuel', 'Hotel', 'Taxi', 'Ticket', 'Airport Tax', 'Upah Perjalanan Dinas'];
const TODAY = '2026-12-19';

async function chat(model, content, extra = {}) {
  const body = { model, temperature: 0.1, max_tokens: extra.max_tokens || 800, messages: [{ role: 'user', content }] };
  // Hanya model reasoning (glm/deepseek) yang mengenal reasoning_effort.
  if (/glm|deepseek/i.test(model)) body.reasoning_effort = 'low';
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`upstream ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const ch = data.choices?.[0];
  const txt = ch?.message?.content || '';
  const m = txt.match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`tanpa JSON (finish=${ch?.finish_reason})`);
  return JSON.parse(m[0]);
}

// ---------- Kasus suara ----------
// expected: category, amount, date, wo, keterangan (substring, case-insensitive; '' = bebas)
export const VOICE_CASES = [
  { text: 'beli bbm pertamax tiga ratus ribu', expect: { category: 'Fuel', amount: 300000, keterangan: 'BBM' } },
  { text: 'isi solar lima ratus ribu', expect: { category: 'Fuel', amount: 500000 } },
  { text: 'bensin dua ratus', expect: { category: 'Fuel', amount: 200000 } },
  { text: 'ups harian', expect: { category: 'Upah Perjalanan Dinas', amount: 79500 } },
  { text: 'upd full', expect: { category: 'Upah Perjalanan Dinas', amount: 132500 } },
  { text: 'ups menginap', expect: { category: 'Upah Perjalanan Dinas', amount: 132500 } },
  { text: 'parkir lima ribu', expect: { category: 'Taxi', amount: 5000, keterangan: 'parkir' } },
  { text: 'tol dua puluh lima ribu', expect: { category: 'Taxi', amount: 25000 } },
  { text: 'etol 25 rb', expect: { category: 'Taxi', amount: 25000 } },
  { text: 'bayar laundry tiga puluh lima ribu', expect: { category: 'Hotel', amount: 35000, keterangan: 'laundry' } },
  { text: 'londri 40 ribu', expect: { category: 'Hotel', amount: 40000 } },
  { text: 'tiket kapal satu juta lima puluh tiga ribu', expect: { category: 'Ticket', amount: 1053000, keterangan: 'tiket' } },
  { text: 'tiket pesawat garuda dua juta', expect: { category: 'Ticket', amount: 2000000 } },
  { text: 'makan siang tiga puluh lima ribu', expect: { category: 'Upah Perjalanan Dinas', amount: 35000, keterangan: 'makan' } },
  { text: 'ngopi 25 rb', expect: { category: 'Upah Perjalanan Dinas', amount: 25000 } },
  { text: 'makan malam di hotel 150 ribu', expect: { category: 'Upah Perjalanan Dinas', amount: 150000 } },
  { text: 'hotel harmoni 700 ribu', expect: { category: 'Hotel', amount: 700000, keterangan: 'hotel' } },
  { text: 'wrapping koper lima puluh ribu', expect: { category: 'Airport Tax', amount: 50000, keterangan: 'wrapping' } },
  { text: 'airport tax 150 ribu', expect: { category: 'Airport Tax', amount: 150000 } },
  { text: 'grab 23 ribu kemarin', expect: { category: 'Taxi', amount: 23000, date: '2026-12-18' } },
  { text: 'beli bensin 20 rb wo 6100033707', expect: { category: 'Fuel', amount: 20000, wo: '6100033707' } },
  { text: 'tambal ban 25 ribu', expect: { category: 'Taxi', amount: 25000, keterangan: 'tambal ban' } },
  { text: 'cuci mobil 40 ribu', expect: { category: 'Taxi', amount: 40000, keterangan: 'cuci mobil' } },
  { text: 'sewa mobil 350 ribu', expect: { category: 'Taxi', amount: 350000 } },
  { text: 'tol 12 ribu tanggal 10 desember', expect: { category: 'Taxi', amount: 12000, date: '2026-12-10' } },
  { text: 'hotel dua malam 600 rb', expect: { category: 'Hotel', amount: 600000 } },
  { text: 'makan gopek', expect: { category: 'Upah Perjalanan Dinas', amount: 500000 } },
  { text: 'beli pulsa 50 ribu', expect: { category: '', amount: 50000 } },
  { text: 'ai 50 ribu', expect: { amount: 50000, keterangan: 'Ai' } },
  { text: 'ei 50 ribu', expect: { amount: 50000, keterangan: 'Ei' } },
  { text: 'upd 79.500 wo 6100033809', expect: { category: 'Upah Perjalanan Dinas', amount: 79500, wo: '6100033809' } },
  { text: 'spbu 1237104', expect: { category: 'Fuel', amount: 1237104 } },
  { text: 'upah perjalanan dinas harian', expect: { category: 'Upah Perjalanan Dinas', amount: 79500 } },
  { text: 'makan 20000', expect: { category: 'Upah Perjalanan Dinas', amount: 20000 } },
  { text: 'grab food 45 ribu', expect: { category: 'Upah Perjalanan Dinas', amount: 45000 } },
  { text: 'bbm 1.237.104', expect: { category: 'Fuel', amount: 1237104 } },
  { text: 'parkir bandara 50 ribu', expect: { category: 'Taxi', amount: 50000, keterangan: 'parkir' } },
  { text: 'tiket ferizy 1.053.420', expect: { category: 'Ticket', amount: 1053420 } },
  { text: 'tol 12 ribu tgl 10 des', expect: { category: 'Taxi', amount: 12000, date: '2026-12-10' } },
  { text: 'e toll 33 ribu', expect: { category: 'Taxi', amount: 33000 } },
  { text: 'bayar hotel 350rb dua malam', expect: { category: 'Hotel', amount: 350000 } },
  { text: 'obat 50 ribu', expect: { amount: 50000 } },
];

function checkVoice(expect, got) {
  const fails = [];
  if (expect.category && got.category !== expect.category) fails.push(`kategori ${got.category} != ${expect.category}`);
  if (expect.amount !== undefined && Number(got.amount) !== expect.amount) fails.push(`nominal ${got.amount} != ${expect.amount}`);
  if (expect.date && got.date !== expect.date) fails.push(`tanggal ${got.date} != ${expect.date}`);
  if (expect.wo && got.wo_number !== expect.wo) fails.push(`wo ${got.wo_number} != ${expect.wo}`);
  if (expect.keterangan && !String(got.keterangan || '').toLowerCase().includes(expect.keterangan.toLowerCase())) {
    fails.push(`keterangan "${got.keterangan}" tidak memuat "${expect.keterangan}"`);
  }
  return fails;
}

export async function runVoice({ verbose = false } = {}) {
  let pass = 0;
  const failures = [];
  for (const c of VOICE_CASES) {
    let got;
    try {
      got = await chat(MODEL, buildVoiceParsePrompt({
        rawInput: c.text, altHint: '', defaultDate: TODAY,
        updRate: { daily: 79500, overnight: 132500 }, categories: CATEGORIES,
      }));
    } catch (err) {
      failures.push({ text: c.text, error: err.message });
      if (verbose) console.log(`ERR  ${c.text} -> ${err.message}`);
      continue;
    }
    const fails = checkVoice(c.expect, got);
    if (fails.length) {
      failures.push({ text: c.text, expects: c.expect, got, fails });
      if (verbose) console.log(`FAIL ${c.text} -> ${fails.join('; ')} | got=${JSON.stringify(got)}`);
    } else {
      pass += 1;
      if (verbose) console.log(`ok   ${c.text} -> ${got.category} ${got.amount} "${got.keterangan}"`);
    }
  }
  return { total: VOICE_CASES.length, pass, failures };
}

// ---------- Kasus foto nota (ground truth dari data tersimpan) ----------
export const RECEIPT_CASES = [
  { file: 'uploads/u3_Fuel_07-12-2026_1237104_56980013d7ac.jpg', expect: { total: 1237104, category: 'Fuel', date: '2026-12-07', label: 'BBM' } },
  { file: 'uploads/u3_Fuel_03-12-2026_150000_bbd291027081.jpg', expect: { total: 150000, category: 'Fuel', date: '2026-12-03', label: 'BBM' } },
  { file: 'uploads/u4_Fuel_05-12-2026_616629_0b6367658c41.jpg', expect: { total: 616629, category: 'Fuel', date: '2026-12-05', label: 'BBM' } },
  { file: 'uploads/u4_Hotel_03-12-2026_350000_47e4f8ea34b6.jpg', expect: { total: 350000, category: 'Hotel', date: '2026-12-03', label: 'hotel' } },
  { file: 'uploads/u4_Hotel_01-12-2026_499199_8a45062e2002.jpg', expect: { total: 499199, category: 'Hotel', date: '2026-12-01', label: 'hotel' } },
  { file: 'uploads/u3_Taxi_24-11-2026_67000_74481164ff6c.jpg', expect: { total: 67000, category: 'Taxi', date: '2026-11-24', label: 'parkir' } },
  { file: 'uploads/u3_Ticket_26-11-2026_1053420_8eab5b4af7ec.jpg', expect: { total: 1053420, category: 'Ticket', date: '2026-11-26', label: 'tiket' } },
  { file: 'uploads/Taxi_09-12-2026_112000_9171.jpg', expect: { total: 112000, category: 'Taxi', date: '2026-12-09', label: '' } },
  { file: 'uploads/u3_Fuel_23-11-2026_594624_347cdbdc5266.jpg', expect: { total: 594624, category: 'Fuel', date: '2026-11-23', label: 'BBM' } },
  { file: 'uploads/u3_Fuel_25-11-2026_525675_a4e1704c268f.jpg', expect: { total: 525675, category: 'Fuel', date: '2026-11-25', label: 'BBM' } },
  { file: 'uploads/u4_Hotel_02-12-2026_385144_8414d6825844.jpg', expect: { total: 385144, category: 'Hotel', date: '2026-12-02', label: 'hotel' } },
  { file: 'uploads/u4_Hotel_04-12-2026_347252_5e577c4c223c.jpg', expect: { total: 347252, category: 'Hotel', date: '2026-12-04', label: 'hotel' } },
  { file: 'uploads/u4_Fuel_04-12-2026_582236_ace535fdf45e.jpg', expect: { total: 582236, category: 'Fuel', date: '2026-12-04', label: 'BBM' } },
  { file: 'uploads/u4_Fuel_01-12-2026_526473_d7e47a168e70.jpg', expect: { total: 526473, category: 'Fuel', date: '2026-12-01', label: 'BBM' } },
  { file: 'uploads/u4_Fuel_03-12-2026_558774_4f6d17ce79b3.jpg', expect: { total: 558774, category: 'Fuel', date: '2026-12-03', label: 'BBM' } },
  { file: 'uploads/u3_Ticket_23-11-2026_1053420_609af18b37d1.jpg', expect: { total: 1053420, category: 'Ticket', date: '2026-11-23', label: 'tiket' } },
  { file: 'uploads/Hotel_08-12-2026_350000_2884.jpg', expect: { total: 350000, category: 'Hotel', date: '2026-12-08', label: 'hotel' } },
  { file: 'uploads/Taxi_08-12-2026_112000_2520.jpg', expect: { total: 112000, category: 'Taxi', date: '2026-12-08', label: '' } },
];

async function buildImages(file) {
  const img = sharp(file).rotate();
  const meta = await img.metadata();
  const srcW = meta.width, srcH = meta.height;
  const width = Math.min(srcW, 1400);
  const ratio = srcH / srcW;
  const bands = ratio > 1.7 ? Math.min(3, Math.ceil(ratio / 1.7)) : 1;
  const out = [];
  for (let i = 0; i < bands; i += 1) {
    const bandH = Math.ceil(srcH / bands);
    const overlap = bands > 1 ? Math.round(bandH * 0.08) : 0;
    const y0 = Math.max(0, i * bandH - overlap);
    const y1 = Math.min(srcH, (i + 1) * bandH + overlap);
    const buf = await sharp(file).rotate().extract({ left: 0, top: y0, width: srcW, height: y1 - y0 }).resize({ width }).jpeg({ quality: 80 }).toBuffer();
    out.push(buf.toString('base64'));
  }
  return out;
}

function numOf(raw) {
  const digits = String(raw ?? '').replace(/[^\d]/g, '');
  return digits ? Number(digits) : null;
}

export async function runReceipts({ verbose = false } = {}) {
  let pass = 0;
  const failures = [];
  const prompt = buildReceiptScanPrompt({ categories: CATEGORIES, today: TODAY });
  const filter = process.env.CASE_FILTER || '';
  for (const c of RECEIPT_CASES.filter((x) => !filter || x.file.includes(filter))) {
    const file = path.join(root, c.file);
    let got;
    const startedAt = Date.now();
    try {
      const images = await buildImages(file);
      const content = [{ type: 'text', text: prompt }, ...images.map((b) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b}` } }))];
      got = await chat(VISION_MODEL, content, { max_tokens: 8192 });
    } catch (err) {
      failures.push({ file: c.file, error: err.message });
      if (verbose) console.log(`ERR  ${path.basename(c.file)} -> ${err.message}`);
      continue;
    }
    const fails = [];
    const total = numOf(got.total);
    if (total !== c.expect.total) fails.push(`total ${total} != ${c.expect.total}`);
    if (got.category !== c.expect.category) fails.push(`kategori ${got.category} != ${c.expect.category}`);
    const gotDate = String(got.receiptDate || '').slice(0, 10);
    const stayIn = String(got.checkIn || '').slice(0, 10);
    // Server memakai tanggal check-in untuk nota penginapan (stayDate).
    if (gotDate !== c.expect.date && stayIn !== c.expect.date) fails.push(`tanggal ${gotDate} != ${c.expect.date}`);
    if (c.expect.label && !String(got.label || '').toLowerCase().includes(c.expect.label.toLowerCase())) {
      fails.push(`label "${got.label}" tidak memuat "${c.expect.label}"`);
    }
    if (fails.length) {
      failures.push({ file: c.file, expects: c.expect, got, fails });
      if (verbose) console.log(`FAIL ${path.basename(c.file)} -> ${fails.join('; ')} (${((Date.now() - startedAt) / 1000).toFixed(1)}s) | got=${JSON.stringify(got)}`);
    } else {
      pass += 1;
      if (verbose) console.log(`ok   ${path.basename(c.file)} -> ${got.category} ${total} ${gotDate} "${got.label}" (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`);
    }
  }
  return { total: RECEIPT_CASES.filter((x) => !filter || x.file.includes(filter)).length, pass, failures };
}

// ---------- Baseline parser lokal (tanpa AI) ----------
export function runLocalVoice() {
  const require = createRequire(import.meta.url);
  require(path.join(root, 'public/voice-parser.js'));
  const P = globalThis.STVoiceParser;
  const results = [];
  for (const c of VOICE_CASES) {
    const r = P.parseTextToExpense(c.text, { dailyRate: 79500, overnightRate: 132500 });
    const fails = checkVoice(c.expect, { ...r, date: '', wo_number: '' });
    results.push({ text: c.text, got: { category: r.category, amount: r.amount, keterangan: r.keterangan }, fails });
  }
  return { total: results.length, pass: results.filter((r) => r.fails.length === 0).length, results };
}

const main = async () => {
  const mode = process.argv[2] || 'all';
  if (mode === 'local' || mode === 'all') {
    const loc = runLocalVoice();
    console.log(`\n== parser lokal: ${loc.pass}/${loc.total} ==`);
    if (process.env.VERBOSE) loc.results.filter((r) => r.fails.length).forEach((r) => console.log(`  FAIL ${r.text} -> ${r.fails.join('; ')}`));
  }
  if (mode === 'voice' || mode === 'all') {
    console.time('voice');
    const r = await runVoice({ verbose: true });
    console.timeEnd('voice');
    console.log(`\n== suara (AI): ${r.pass}/${r.total} lulus ==`);
    console.log(JSON.stringify(r.failures, null, 1));
  }
  if (mode === 'receipt' || mode === 'all') {
    console.time('receipt');
    const r = await runReceipts({ verbose: true });
    console.timeEnd('receipt');
    console.log(`\n== nota foto (AI): ${r.pass}/${r.total} lulus ==`);
    console.log(JSON.stringify(r.failures, null, 1));
  }
};
if (import.meta.url === `file://${process.argv[1]}`) main();
