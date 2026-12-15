import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const readAsset = (name) => fs.readFile(path.join(root, 'public', name), 'utf8');

test('baris sudah diajukan dikelompokkan per pengajuan', async () => {
  const source = await readAsset('app.js');
  const start = source.indexOf('function lemburStatusMeta');
  const end = source.indexOf('function renderLemburLockedGroups');
  assert.ok(start > 0 && end > start, 'helper pengelompokan harus ada');
  const helpers = new Function(`${source.slice(start, end)}; return { lemburStatusMeta, buildLemburLockedGroups };`)();

  const rows = [
    { work_date: '2026-12-08', existing_request: { no_registrasi: 'BP/HC/LBR/12/26/10523', status: 'PENDING' } },
    { work_date: '2026-12-07', existing_request: { no_registrasi: 'BP/HC/LBR/12/26/10523', status: 'PENDING' } },
    { work_date: '2026-12-09', existing_request: { no_registrasi: 'BP/HC/LBR/12/26/10523', status: 'PENDING' } },
    { work_date: '2026-12-10', existing_request: { no_registrasi: 'BP/HC/LBR/12/26/99999', status: 'APPROVED' } },
  ];
  const groups = helpers.buildLemburLockedGroups(rows);
  assert.equal(groups.length, 2, 'tiga hari satu pengajuan jadi satu grup');
  assert.equal(groups[0].ref, 'BP/HC/LBR/12/26/10523');
  assert.deepEqual(groups[0].rows.map((r) => r.work_date), ['2026-12-07', '2026-12-08', '2026-12-09']);
  assert.equal(groups[1].ref, 'BP/HC/LBR/12/26/99999');

  assert.equal(helpers.lemburStatusMeta('PENDING').label, 'Sudah Diajukan');
  assert.equal(helpers.lemburStatusMeta('APPROVED').label, '✓ Disetujui');
  assert.equal(helpers.lemburStatusMeta('DRAFT').label, 'Draft');
  assert.equal(helpers.lemburStatusMeta('DECLINED').label, 'Ditolak');

  const ungrouped = helpers.buildLemburLockedGroups([{ work_date: '2026-12-01' }, { work_date: '2026-12-02' }]);
  assert.equal(ungrouped.length, 2, 'baris tanpa referensi tidak boleh digabung');
});

test('UI: kartu grup, copy Sudah Diajukan, counter tab satu angka, action bar punya state selesai', async () => {
  const app = await readAsset('app.js');
  const html = await readAsset('index.html');
  const css = await readAsset('style.css');

  assert.ok(!app.includes('Sudah Ajukan'), 'typo Sudah Ajukan harus diganti Sudah Diajukan');
  assert.ok(app.includes('Sudah Diajukan'));
  assert.ok(!app.includes('lembur-card-locked'), 'kartu locked per hari sudah diganti kartu grup');
  assert.ok(app.includes('lembur-group-card'));
  assert.ok(app.includes('renderLemburLockedGroups(lemburEditorRows.filter((r) => r.already_requested))'));
  assert.ok(app.includes('bReady.textContent = `Lembur (${totalInMonthCount})`'), 'counter tab Lembur satu angka');
  assert.ok(!app.includes('readyToSubmitCount}/${totalInMonthCount}'));

  // Action bar: state selesai ada dan di-toggle dari render.
  assert.ok(html.includes('id="lembur-action-bar"'));
  assert.ok(html.includes('id="lembur-action-done"'));
  assert.ok(html.includes('id="lembur-action-done-text"'));
  assert.ok(html.includes('id="lembur-action-meta"'));
  assert.ok(html.includes('id="lembur-action-btns"'));
  assert.ok(app.includes('function updateLemburActionBarState'));
  assert.ok(app.includes('updateLemburActionBarState(lemburEditorRows)'));
  assert.ok(app.includes('Semua lembur bulan ini sudah diajukan'));

  // Gaya kartu grup ada; kelas locked lama sudah dibuang.
  assert.ok(css.includes('.lembur-group-card'));
  assert.ok(css.includes('.lembur-action-done'));
  assert.ok(!css.includes('.lembur-card-locked'));
});
