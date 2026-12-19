// Uji UI alur kroscek suara otomatis (badge, preferensi, editan manual, tolak).
// Prasyarat: server preview di port 3007: cd ST && PORT=3007 DISABLE_SCHEDULERS=1 node backend/server.js
// Jalankan: node scripts/ui-voice-autofix-check.mjs
import { chromium } from 'playwright';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

await page.addInitScript(() => {
  window.__confirmCalls = 0;
  window.__fetchCalls = [];
});
await page.goto('http://127.0.0.1:3007/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);

// Stub: sesi login + layanan pemeriksaan palsu (jeda 400ms agar user bisa mengedit).
await page.evaluate(() => {
  window.getStSession = () => ({ id: 'uji', userId: 3, aiEnabled: true });
  window.showAppConfirm = async () => { window.__confirmCalls += 1; return true; };
  const asli = window.fetch.bind(window);
  window.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/api/voice/parse')) {
      window.__fetchCalls.push(JSON.parse(opts.body || '{}'));
      await new Promise((r) => setTimeout(r, 400));
      return new Response(JSON.stringify({
        success: true, category: 'Upah Perjalanan Dinas', amount: 35000,
        keterangan: 'Makan siang', wo_number: '', date: '2026-12-19', note: 'Nominal & kategori dikoreksi'
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return asli(url, opts);
  };
  localStorage.removeItem('st_voice_auto_ai');
  document.getElementById('modal-voice').classList.add('open');
});

const read = () => page.evaluate(() => ({
  cat: document.getElementById('voice-edit-category').value,
  amount: document.getElementById('voice-edit-amount').value,
  notes: document.getElementById('voice-edit-notes').value,
  badge: document.getElementById('voice-source-badge').textContent,
  note: document.getElementById('voice-ai-note').textContent,
  pref: localStorage.getItem('st_voice_auto_ai'),
  confirmCalls: window.__confirmCalls,
  fetchCalls: window.__fetchCalls.length,
}));

// Tes 1: transkrip kotor "makan siang tiga puluh lima ribu" -> AI membetulkan keterangan
await page.evaluate(() => { parseVoiceInput('makan siang tiga puluh lima ribu', []); });
await page.waitForTimeout(100);
const saatLokal = await read();
await page.waitForTimeout(900);
const setelahAi = await read();
console.log('SAAT LOKAL :', JSON.stringify(saatLokal));
console.log('SETELAH AI :', JSON.stringify(setelahAi));
if (!['⚡ Lokal', '✨ Memeriksa...'].includes(saatLokal.badge)) throw new Error('badge lokal salah');
if (setelahAi.cat !== 'Upah Perjalanan Dinas' || setelahAi.amount !== '35000' || setelahAi.notes !== 'Makan siang') throw new Error('hasil AI tidak diterapkan');
if (setelahAi.pref !== '1') throw new Error('preferensi periksa-otomatis tidak diingat');
if (!setelahAi.badge.includes('Dirapikan')) throw new Error('badge AI salah');

// Tes 2: preferensi sudah diingat -> tidak tanya lagi (confirm tetap 1)
await page.evaluate(() => { parseVoiceInput('tol dua puluh lima ribu', []); });
await page.waitForTimeout(700);
const tes2 = await read();
console.log('TES 2      :', JSON.stringify(tes2));
if (tes2.confirmCalls !== 1) throw new Error('seharusnya tidak konfirmasi ulang saat preferensi sudah tersimpan');
if (tes2.notes !== 'Makan siang') throw new Error('AI tidak jalan pada percobaan kedua');
if (tes2.fetchCalls !== 2) throw new Error('jumlah panggilan AI tidak sesuai');

// Tes 3: pengguna sudah mengedit Keterangan manual sebelum AI selesai -> editan tidak ditimpa
await page.evaluate(() => {
  window.showAppConfirm = async () => true;
  parseVoiceInput('parkir lima ribu', []);
});
await page.waitForTimeout(120);
await page.evaluate(() => {
  const el = document.getElementById('voice-edit-notes');
  el.value = 'Parkir manual saya';
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(800);
const tes3 = await read();
console.log('TES 3      :', JSON.stringify(tes3));
if (tes3.notes !== 'Parkir manual saya') throw new Error('editan manual tertimpa hasil AI');
if (tes3.amount !== '35000') throw new Error('kolom yang tidak diedit seharusnya tetap diperbarui AI');

// Tes 4: pengguna menolak -> hasil lokal dipertahankan, tidak ada panggilan AI
await page.evaluate(() => {
  localStorage.removeItem('st_voice_auto_ai');
  window.__confirmCalls = 0;
  window.showAppConfirm = async () => false;
  document.getElementById('voice-edit-notes').value = '';
  parseVoiceInput('tol dua puluh lima ribu', []);
});
await page.waitForTimeout(400);
const tes4 = await read();
console.log('TES 4      :', JSON.stringify(tes4));
if (tes4.fetchCalls !== 3) throw new Error('tidak boleh memanggil AI bila ditolak');
if (tes4.notes !== 'Tol') throw new Error('hasil lokal harus tetap dipakai saat ditolak; dapat: ' + tes4.notes);
if (tes4.badge !== '⚡ Lokal') throw new Error('badge lokal harus kembali saat ditolak');

if (errors.length) throw new Error('error halaman: ' + errors.join(' | '));
console.log('SEMUA TES UI LULUS');
await browser.close();
