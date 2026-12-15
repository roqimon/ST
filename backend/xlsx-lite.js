// Penulis XLSX minimal (Office Open XML) tanpa dependensi.
// Cukup untuk ekspor rekap: beberapa sheet, header tebal, format Rupiah,
// lebar kolom, baris header dibekukan, sel gabungan, dan rumus sederhana.
// Tanpa warna: seluruh tabel memakai latar putih + garis tipis.
import { buildZipBuffer } from './zip-lite.js';

export const STYLE = {
  text: 0,
  header: 1,
  money: 2,
  boldText: 3,
  boldMoney: 4,
  totalText: 5,
  totalMoney: 6,
  title: 7,
  date: 8,
  moneyPlain: 9,
  textBorder: 10,
  totalMoneyPlain: 11,
};

export const STYLE_COUNT = 12;

const NUM_FMT_RUPIAH = 164;
const NUM_FMT_PLAIN = 165;
const NUM_FMT_DATE = 166;

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="3"><numFmt numFmtId="${NUM_FMT_RUPIAH}" formatCode="&quot;Rp&quot;\\ #,##0"/><numFmt numFmtId="${NUM_FMT_PLAIN}" formatCode="#,##0;-#,##0;&quot;-&quot;"/><numFmt numFmtId="${NUM_FMT_DATE}" formatCode="dd/mm/yyyy"/></numFmts>
<fonts count="4">
<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="12"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="14"/><name val="Calibri"/><family val="2"/></font>
</fonts>
<fills count="2">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${STYLE_COUNT}">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="${NUM_FMT_RUPIAH}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="${NUM_FMT_RUPIAH}" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
<xf numFmtId="${NUM_FMT_RUPIAH}" fontId="1" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="${NUM_FMT_DATE}" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="${NUM_FMT_PLAIN}" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
<xf numFmtId="${NUM_FMT_PLAIN}" fontId="1" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Kontrol karakter yang tidak sah di XML dibuang supaya Excel tidak menolak berkas.
function cleanText(value) {
  return String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');
}

function colLetter(index) {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

// ISO (YYYY-MM-DD) → nomor seri tanggal Excel (basis 1899-12-30).
export function dateSerial(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (!Number.isFinite(utc)) return null;
  return Math.round((utc - Date.UTC(1899, 11, 30)) / 86400000);
}

function sheetXml(sheet) {
  const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
  const cols = Array.isArray(sheet.cols) ? sheet.cols : [];
  const heights = sheet.rowHeights && typeof sheet.rowHeights === 'object' ? sheet.rowHeights : null;
  let maxCols = cols.length;
  const body = [];

  rows.forEach((row, rowIdx) => {
    const cells = Array.isArray(row) ? row : [];
    maxCols = Math.max(maxCols, cells.length);
    const cellXml = [];
    cells.forEach((cell, colIdx) => {
      if (cell === null || cell === undefined || cell === '') return;
      const ref = `${colLetter(colIdx)}${rowIdx + 1}`;
      let value = cell;
      let style = STYLE.text;
      let formula = '';
      if (typeof cell === 'object') {
        if (cell.d !== undefined && cell.d !== null) {
          const serial = dateSerial(cell.d);
          if (serial === null) return;
          value = serial;
          style = cell.s === undefined ? STYLE.date : cell.s;
        } else {
          value = cell.v;
          style = cell.s === undefined ? STYLE.text : cell.s;
        }
        if (cell.f) formula = String(cell.f);
        if (value === null || value === undefined) return;
        if (value === '' && style === STYLE.text && !formula) return;
      }
      const formulaXml = formula ? `<f>${escapeXml(formula)}</f>` : '';
      if (typeof value === 'number' && Number.isFinite(value)) {
        cellXml.push(`<c r="${ref}" s="${style}">${formulaXml}<v>${value}</v></c>`);
      } else if (!formula) {
        cellXml.push(
          `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cleanText(value))}</t></is></c>`
        );
      }
    });
    const heightAttr = heights && heights[rowIdx + 1] ? ` ht="${Number(heights[rowIdx + 1])}" customHeight="1"` : '';
    body.push(`<row r="${rowIdx + 1}"${heightAttr}>${cellXml.join('')}</row>`);
  });

  const colsXml = cols.length
    ? `<cols>${cols.map((c, i) => {
        const width = typeof c === 'number' ? c : Number(c?.width) || 12;
        return `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`;
      }).join('')}</cols>`
    : '';

  const lastRef = `${colLetter(Math.max(maxCols - 1, 0))}${Math.max(rows.length, 1)}`;
  const freezeRows = sheet.freeze === false ? 0 : Number(sheet.freezeRows) > 0 ? Number(sheet.freezeRows) : 1;
  const freeze = freezeRows
    ? `<pane ySplit="${freezeRows}" topLeftCell="A${freezeRows + 1}" activePane="bottomLeft" state="frozen"/>`
    : '';
  const autoFilter = sheet.autoFilter ? `<autoFilter ref="A1:${lastRef}"/>` : '';
  const merges = Array.isArray(sheet.merges) && sheet.merges.length
    ? `<mergeCells count="${sheet.merges.length}">${sheet.merges
        .map((ref) => `<mergeCell ref="${escapeXml(ref)}"/>`)
        .join('')}</mergeCells>`
    : '';

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:${lastRef}"/>
<sheetViews><sheetView showGridLines="0" workbookViewId="0"${sheet.tabSelected ? ' tabSelected="1"' : ''}>${freeze}</sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
${colsXml}
<sheetData>${body.join('')}</sheetData>
${autoFilter}
${merges}
</worksheet>`;
}

function safeSheetName(name, used) {
  let base = cleanText(name || 'Sheet').replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'Sheet';
  let candidate = base;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${n})`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    n += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

export function buildXlsx(sheets) {
  const list = (Array.isArray(sheets) ? sheets : []).filter((s) => s && Array.isArray(s.rows));
  if (list.length === 0) throw new Error('XLSX butuh minimal satu sheet');
  const used = new Set();
  const names = list.map((s) => safeSheetName(s.name, used));

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${list.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n')}
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${names.map((name, i) => `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${list.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('\n')}
<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const entries = [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbook, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(STYLES_XML, 'utf8') },
    ...list.map((sheet, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: Buffer.from(sheetXml({ ...sheet, tabSelected: i === 0 && list.length === 1 }), 'utf8'),
    })),
  ];

  return buildZipBuffer(entries);
}
