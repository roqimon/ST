import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const readAsset = (name) => fs.readFile(path.join(root, 'public', name), 'utf8');

async function loadHelpers(lemburRequests = []) {
  const source = await readAsset('app.js');
  const start = source.indexOf('function lemburStatusMeta');
  const end = source.indexOf('const LEMBUR_CAL_ICON');
  assert.ok(start > 0 && end > start, 'helper kartu grup lembur harus ada');
  return new Function('lemburRequests', `${source.slice(start, end)}; return { lemburStatusMeta, titleCaseLemburRole, parseLemburApprovalSteps, buildLemburLockedGroups, getLemburWaitingText };`)(lemburRequests);
}

test('baris sudah diajukan dikelompokkan per pengajuan', async () => {
  const h = await loadHelpers([]);
  const rows = [
    { work_date: '2026-12-08', existing_request: { no_registrasi: 'BP/HC/LBR/12/26/10523', status: 'PENDING' } },
    { work_date: '2026-12-07', existing_request: { no_registrasi: 'BP/HC/LBR/12/26/10523', status: 'PENDING' } },
    { work_date: '2026-12-09', existing_request: { no_registrasi: 'BP/HC/LBR/12/26/10523', status: 'PENDING' } },
    { work_date: '2026-12-10', existing_request: { no_registrasi: 'BP/HC/LBR/12/26/99999', status: 'APPROVED' } },
  ];
  const groups = h.buildLemburLockedGroups(rows);
  assert.equal(groups.length, 2, 'tiga hari satu pengajuan jadi satu grup');
  assert.equal(groups[0].ref, 'BP/HC/LBR/12/26/10523');
  assert.deepEqual(groups[0].rows.map((r) => r.work_date), ['2026-12-07', '2026-12-08', '2026-12-09']);
  assert.equal(groups[1].ref, 'BP/HC/LBR/12/26/99999');

  assert.equal(h.lemburStatusMeta('PENDING').label, 'Sudah Diajukan');
  assert.equal(h.lemburStatusMeta('APPROVED').label, '✓ Disetujui');
  assert.equal(h.lemburStatusMeta('DRAFT').label, 'Draft');
  assert.equal(h.lemburStatusMeta('DECLINED').label, 'Ditolak');

  const ungrouped = h.buildLemburLockedGroups([{ work_date: '2026-12-01' }, { work_date: '2026-12-02' }]);
  assert.equal(ungrouped.length, 2, 'baris tanpa referensi tidak boleh digabung');
});

test('timeline persetujuan dibaca dari raw_status BP NET', async () => {
  const h = await loadHelpers([
    { id: 32, status: 'PENDING', raw_status: 'AUTHOR -> SPV/SECT HEAD (NEED CONFIRMATION)' },
    { id: 33, status: 'APPROVED', raw_status: 'AUTHOR -> DEPT HEAD (APPROVED)' },
  ]);
  const pending = h.parseLemburApprovalSteps('AUTHOR -> SPV/SECT HEAD (NEED CONFIRMATION)', 'PENDING');
  assert.deepEqual(pending.map((s) => `${s.label}:${s.state}`), [
    'Diajukan:done',
    'SPV/Sect Head:current',
    'Disetujui:pending',
  ]);
  const approved = h.parseLemburApprovalSteps('AUTHOR -> DEPT HEAD (APPROVED)', 'APPROVED');
  assert.deepEqual(approved.map((s) => `${s.label}:${s.state}`), [
    'Diajukan:done',
    'Dept Head:done',
    'Disetujui:done',
  ]);
  const bare = h.parseLemburApprovalSteps('', 'PENDING');
  assert.deepEqual(bare.map((s) => `${s.label}:${s.state}`), ['Diajukan:done', 'Disetujui:current']);
  assert.deepEqual(h.parseLemburApprovalSteps('AUTHOR -> X (A)', 'DRAFT'), [], 'draft tidak punya timeline');

  const rows = [{ existing_request: { lembur_id: 32 } }];
  assert.equal(h.getLemburWaitingText(rows), 'menunggu SPV/Sect Head');
  assert.equal(h.getLemburWaitingText([{ existing_request: { lembur_id: 33 } }]), 'semua sudah disetujui');
  assert.equal(h.getLemburWaitingText([{ existing_request: {} }]), '');
});

test('UI: kartu grup kaya, copy Sudah Diajukan, counter tab satu angka, action bar state selesai', async () => {
  const app = await readAsset('app.js');
  const html = await readAsset('index.html');
  const css = await readAsset('style.css');

  assert.ok(!app.includes('Sudah Ajukan'), 'typo Sudah Ajukan harus diganti Sudah Diajukan');
  assert.ok(app.includes('Sudah Diajukan'));
  assert.ok(!app.includes('lembur-card-locked'), 'kartu locked per hari sudah diganti kartu grup');
  assert.ok(app.includes('lembur-group-card'));
  assert.ok(app.includes('lembur-day-bar-fill'), 'bar durasi per hari harus ada');
  assert.ok(app.includes('lembur-steps'), 'timeline persetujuan harus ada');
  assert.ok(app.includes('Total jam'));
  assert.ok(app.includes('Faktor BP NET'));
  assert.ok(app.includes('data-action="lembur-tab" data-arg="history"'));
  assert.ok(app.includes('renderLemburLockedGroups(lemburEditorRows.filter((r) => r.already_requested))'));
  assert.ok(app.includes('bReady.textContent = `Lembur (${totalInMonthCount})`'), 'counter tab Lembur satu angka');
  assert.ok(!app.includes('readyToSubmitCount}/${totalInMonthCount}'));

  assert.ok(html.includes('id="lembur-action-bar"'));
  assert.ok(html.includes('id="lembur-action-done"'));
  assert.ok(html.includes('id="lembur-action-done-text"'));
  assert.ok(html.includes('id="lembur-action-meta"'));
  assert.ok(html.includes('id="lembur-action-btns"'));
  assert.ok(app.includes('function updateLemburActionBarState'));
  assert.ok(app.includes('updateLemburActionBarState(lemburEditorRows)'));
  assert.ok(app.includes('sudah diajukan'));
  assert.ok(app.includes("bar.classList.toggle('is-sticky', !showDone)"), 'bar aksi harus menempel saat ada yang bisa diajukan');
  assert.ok(css.includes('.lembur-action-bar.is-sticky'), 'gaya sticky bar aksi harus ada');

  assert.ok(css.includes('.lembur-group-card'));
  assert.ok(css.includes('.lembur-day-bar'));
  assert.ok(css.includes('.lembur-action-done'));
  assert.ok(!css.includes('.lembur-card-locked'));
});

test('kartu Riwayat memakai komponen premium yang sama dengan kartu Lembur', async () => {
  const app = await readAsset('app.js');
  const css = await readAsset('style.css');
  assert.ok(app.includes('function renderLemburHistoryCard(reqRow, item, index, totalItems)'));
  assert.ok(app.includes('monthRequests.flatMap((reqRow) => {'));
  assert.ok(app.includes('items.map((item, i) => renderLemburHistoryCard(reqRow, item, i, items.length))'));
  assert.ok(app.includes('lembur-history-time'));
  assert.ok(app.includes('lembur-history-approval'));
  assert.ok(app.includes('formatLemburFactor(reqRow.total_faktor)'));
  assert.ok(app.includes('getLemburFactorLabel(reqRow)'));
  assert.ok(app.includes("parseLemburApprovalSteps(reqRow.raw_status || '', status)"));
  assert.ok(app.includes('lembur-history-actions'));
  assert.ok(app.includes('btn-lembur-preview-req') && app.includes('btn-lembur-edit-req') && app.includes('btn-lembur-del-req'));
  assert.ok(!app.includes('lembur-history-chain'), 'baris raw status mentah sudah diganti timeline');
  assert.ok(app.includes('lembur-history-card'));
  assert.ok(css.includes('.lembur-group-card--approved::before'));
  assert.ok(css.includes('.lembur-history-lock'));

  const h = await loadHelpers([]);
  const declined = h.parseLemburApprovalSteps('AUTHOR -> DEPT HEAD (DECLINED)', 'DECLINED');
  assert.deepEqual(declined.map((s) => `${s.label}:${s.state}`), ['Diajukan:done', 'Ditolak:danger']);
});
