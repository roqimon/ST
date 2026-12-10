import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import { db } from './db.js';

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const compressed = zlib.deflateRawSync(raw);
    const crc = crc32(raw);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, compressed);
    centralParts.push(central);
    offset += local.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, end]);
}

function xmlEscape(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(idx1Based) {
  let n = idx1Based;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function sanitizeSheetText(val) {
  const s = String(val ?? '');
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

function renderRowXml(rowIndex, cells) {
  const cellXml = cells
    .map((cell, idx) => {
      if (cell === undefined || cell === null || cell === '') return '';
      const ref = `${colLetter(idx + 1)}${rowIndex}`;
      if (typeof cell === 'object' && cell.formula) {
        return `<c r="${ref}"><f>${xmlEscape(cell.formula)}</f></c>`;
      }
      if (typeof cell === 'number' && Number.isFinite(cell)) {
        return `<c r="${ref}"><v>${cell}</v></c>`;
      }
      return `<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(sanitizeSheetText(cell))}</t></is></c>`;
    })
    .filter(Boolean)
    .join('');
  return `<row r="${rowIndex}">${cellXml}</row>`;
}

/**
 * Menghasilkan file Excel (.xlsx) rekap deklarasi ST tanpa dependensi eksternal.
 */
export async function generateDeklarasiExcel(stId, outputPath) {
  const st = db.prepare('SELECT * FROM visible_surat_tugas WHERE id = ?').get(stId);
  if (!st) throw new Error('Surat Tugas tidak ditemukan');

  const days = db.prepare('SELECT * FROM daily_plans WHERE st_id = ? ORDER BY date ASC').all(stId);
  const expenses = db.prepare(
    'SELECT * FROM visible_expenses WHERE st_id = ? AND user_id = ? ORDER BY date ASC, id ASC'
  ).all(stId, st.user_id);

  const colMap = {
    UPD: 1,
    Hotel: 2,
    Laundry: 3,
    Tiket: 4,
    Wrapping: 5,
    'Cuci Mobil': 6,
    Taxi: 7,
    TOL: 8,
    Tol: 8,
    Parkir: 9,
    Fuel: 10,
    BBM: 10,
  };

  const rows = [
    ['Tanggal', 'UPD', 'Hotel', '', 'Tiket', '', 'Taxi', '', '', '', 'Fuel', 'Keterangan', 'No WO', 'TOTAL'],
    ['', '', 'Hotel', 'Laundry', 'Tiket', 'Wrapping', 'Cuci Mobil', 'Taxi', 'TOL', 'Parkir', '', '', '', ''],
  ];

  let rowIndex = 3;
  for (const day of days) {
    const dayExpenses = expenses.filter((e) => e.date === day.date);
    const rowVals = new Array(14).fill('');
    rowVals[0] = day.date;
    rowVals[1] = day.upd_amount || 0;
    rowVals[11] = day.job_description || (day.customer ? `${day.customer}` : '');
    rowVals[12] = day.wo_number || '';

    for (const exp of dayExpenses) {
      const cIdx = colMap[exp.category];
      if (cIdx !== undefined) {
        const cur = Number(rowVals[cIdx]) || 0;
        rowVals[cIdx] = cur + exp.amount;
      }
      if (exp.wo_number && !rowVals[12]) rowVals[12] = exp.wo_number;
      if (exp.keterangan && !rowVals[11]) rowVals[11] = exp.keterangan;
    }

    rowVals[13] = { formula: `SUM(B${rowIndex}:K${rowIndex})` };
    rows.push(rowVals);
    rowIndex++;
  }

  const widths = [14, 12, 12, 12, 12, 12, 12, 12, 12, 12, 14, 35, 16, 15];
  const colsXml = widths
    .map((w, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`)
    .join('');
  const sheetDataXml = rows.map((r, idx) => renderRowXml(idx + 1, r)).join('');

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${colsXml}</cols><sheetData>${sheetDataXml}</sheetData></worksheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Deklarasi" sheetId="1" r:id="rId1"/></sheets></workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`;

  const zipBuf = buildZip([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml },
  ]);

  await fs.writeFile(outputPath, zipBuf);
  return outputPath;
}
