(function (root) {
  'use strict';

  const MAX_TEXT = 200000;
  const MONTHS = {
    jan: 1, januari: 1, feb: 2, februari: 2, peb: 2, mar: 3, maret: 3, apr: 4, april: 4,
    mei: 5, may: 5, jun: 6, juni: 6, jul: 7, juli: 7, agu: 8, agt: 8, agustus: 8, aug: 8,
    sep: 9, sept: 9, september: 9, okt: 10, oktober: 10, oct: 10, nov: 11, november: 11,
    des: 12, desember: 12, dec: 12
  };

  /* ------------------------------ byte helpers ------------------------------ */

  function toBytes(input) {
    if (!input) return new Uint8Array(0);
    if (input instanceof Uint8Array) return input;
    if (typeof ArrayBuffer !== 'undefined' && input instanceof ArrayBuffer) return new Uint8Array(input);
    if (typeof input.byteLength === 'number' && input.buffer) return new Uint8Array(input.buffer, input.byteOffset || 0, input.byteLength);
    return new Uint8Array(0);
  }

  async function inputBytes(input) {
    if (input && typeof input.arrayBuffer === 'function') return new Uint8Array(await input.arrayBuffer());
    return toBytes(input);
  }

  function latin1(bytes) {
    let out = '';
    const step = 0x4000;
    for (let i = 0; i < bytes.length; i += step) {
      out += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return out;
  }

  /* --------------------------------- inflate -------------------------------- */

  let nodeZlib = null;
  let nodeZlibChecked = false;
  function getNodeZlib() {
    if (nodeZlibChecked) return nodeZlib;
    nodeZlibChecked = true;
    try {
      const isNode = typeof process !== 'undefined' && process.versions && process.versions.node;
      if (isNode && typeof require === 'function') nodeZlib = require('zlib');
    } catch (error) { nodeZlib = null; }
    return nodeZlib;
  }

  async function inflateBytes(bytes) {
    const zlib = getNodeZlib();
    if (zlib) {
      try { return new Uint8Array(zlib.inflateSync(bytes)); } catch (error) { /* raw deflate next */ }
      try { return new Uint8Array(zlib.inflateRawSync(bytes)); } catch (error) { return null; }
    }
    if (typeof DecompressionStream === 'undefined' || typeof Response === 'undefined') return null;
    for (const format of ['deflate', 'deflate-raw']) {
      try {
        const stream = new Response(bytes).body.pipeThrough(new DecompressionStream(format));
        const buffer = await new Response(stream).arrayBuffer();
        if (buffer && buffer.byteLength) return new Uint8Array(buffer);
      } catch (error) { /* try the next format */ }
    }
    return null;
  }

  /* ------------------------------ PDF object scan --------------------------- */

  const OBJ_RE = /(\d{1,10})\s+(\d{1,5})\s+obj\b/g;

  function sliceObjects(source) {
    const list = [];
    OBJ_RE.lastIndex = 0;
    let match;
    while ((match = OBJ_RE.exec(source))) {
      const headerEnd = match.index + match[0].length;
      const endObj = source.indexOf('endobj', headerEnd);
      const limit = endObj === -1 ? source.length : endObj;
      const body = source.slice(headerEnd, limit);
      const entry = { number: Number(match[1]), dict: body, dataStart: -1, dataEnd: -1 };
      const streamMatch = /\bstream(\r\n|\n|\r)/.exec(body);
      if (streamMatch) {
        entry.dict = body.slice(0, streamMatch.index);
        const dataStart = headerEnd + streamMatch.index + streamMatch[0].length;
        let dataEnd = -1;
        const directLength = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(entry.dict);
        if (directLength) {
          const candidate = dataStart + Number(directLength[1]);
          if (/^\s*endstream/.test(source.slice(candidate, candidate + 16))) dataEnd = candidate;
        }
        if (dataEnd === -1) {
          const endStream = source.indexOf('endstream', dataStart);
          dataEnd = endStream === -1 ? limit : endStream;
        }
        entry.dataStart = dataStart;
        entry.dataEnd = Math.min(dataEnd, limit);
      }
      list.push(entry);
      OBJ_RE.lastIndex = Math.max(limit, headerEnd);
    }
    return list;
  }

  /* --------------------------- text string primitives ----------------------- */

  function readLiteral(source, start) {
    let i = start + 1;
    let depth = 1;
    let out = '';
    while (i < source.length) {
      const ch = source[i];
      if (ch === '\\') {
        const next = source[i + 1];
        i += 2;
        if (next === undefined) break;
        if (next === 'n') out += '\n';
        else if (next === 'r') out += '\r';
        else if (next === 't') out += '\t';
        else if (next === 'b') out += '\b';
        else if (next === 'f') out += '\f';
        else if (next === '(' || next === ')' || next === '\\') out += next;
        else if (next >= '0' && next <= '7') {
          let oct = next;
          while (oct.length < 3 && source[i] >= '0' && source[i] <= '7') { oct += source[i]; i++; }
          out += String.fromCharCode(parseInt(oct, 8) & 0xff);
        } else if (next === '\r') { if (source[i] === '\n') i++; }
        else if (next === '\n') { /* escaped line break: ignore */ }
        else out += next;
        continue;
      }
      if (ch === '(') { depth++; out += ch; i++; continue; }
      if (ch === ')') {
        depth--;
        i++;
        if (depth === 0) break;
        out += ch;
        continue;
      }
      out += ch;
      i++;
    }
    return { text: out, next: i };
  }

  function readHexString(source, start) {
    const end = source.indexOf('>', start);
    const stop = end === -1 ? source.length : end;
    const hex = source.slice(start + 1, stop).replace(/[^0-9A-Fa-f]/g, '');
    const bytes = [];
    for (let i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
    if (hex.length % 2) bytes.push(parseInt(hex[hex.length - 1] + '0', 16));
    let text = '';
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      for (let i = 2; i + 1 < bytes.length; i += 2) text += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    } else {
      text = latin1(Uint8Array.from(bytes));
    }
    return { text, next: stop + 1 };
  }

  function skipDictionary(source, start) {
    let depth = 0;
    let i = start;
    while (i < source.length) {
      if (source[i] === '<' && source[i + 1] === '<') { depth++; i += 2; continue; }
      if (source[i] === '>' && source[i + 1] === '>') { depth--; i += 2; if (depth <= 0) return i; continue; }
      i++;
    }
    return i;
  }

  /* -------------------------------- CMap (CID) ------------------------------ */

  function hexToUnicode(hex) {
    let out = '';
    for (let i = 0; i < hex.length; i += 4) {
      const part = hex.slice(i, i + 4);
      if (!part) break;
      out += String.fromCharCode(parseInt(part.padEnd(4, '0'), 16));
    }
    return out;
  }

  function parseCMap(source) {
    const map = new Map();
    let keyBytes = 1;
    const bfcharBlocks = source.match(/beginbfchar[\s\S]*?endbfchar/g) || [];
    for (const block of bfcharBlocks) {
      const re = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
      let match;
      while ((match = re.exec(block))) {
        const code = parseInt(match[1], 16);
        if (match[1].length > 2) keyBytes = 2;
        map.set(code, hexToUnicode(match[2]));
      }
    }
    const bfrangeBlocks = source.match(/beginbfrange[\s\S]*?endbfrange/g) || [];
    for (const block of bfrangeBlocks) {
      const re = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([\s\S]*?)\])/g;
      let match;
      while ((match = re.exec(block))) {
        const low = parseInt(match[1], 16);
        const high = parseInt(match[2], 16);
        if (match[1].length > 2) keyBytes = 2;
        if (!Number.isFinite(low) || !Number.isFinite(high) || high < low || high - low > 65535) continue;
        if (match[3]) {
          const baseHex = match[3];
          const baseCode = parseInt(baseHex.slice(-4), 16) || 0;
          for (let code = low; code <= high; code++) map.set(code, String.fromCharCode(baseCode + (code - low)));
        } else if (match[4]) {
          const items = match[4].match(/<([0-9A-Fa-f]+)>/g) || [];
          items.forEach((item, index) => {
            const code = low + index;
            if (code > high) return;
            map.set(code, hexToUnicode(item.replace(/[<>]/g, '')));
          });
        }
      }
    }
    return { map, keyBytes };
  }

  function decodeWithCMap(text, cmap) {
    const map = cmap.map;
    let out = '';
    for (let i = 0; i < text.length; i++) {
      if (cmap.keyBytes === 2 && i + 1 < text.length) {
        const two = (text.charCodeAt(i) << 8) | text.charCodeAt(i + 1);
        if (map.has(two)) { out += map.get(two); i++; continue; }
      }
      const one = text.charCodeAt(i);
      if (map.has(one)) { out += map.get(one); continue; }
      out += text[i];
    }
    return out;
  }

  function readability(text) {
    const sample = String(text || '').replace(/\s+/g, '');
    if (!sample) return 0;
    let good = 0;
    for (let i = 0; i < sample.length; i++) {
      const code = sample.charCodeAt(i);
      if ((code >= 32 && code <= 126) || (code >= 0xa0 && code <= 0x24f)) good++;
    }
    return good / sample.length;
  }

  /* ------------------------- content stream -> text lines ------------------- */

  // Perkiraan lebar glyph (per mille em, metrik Helvetica) untuk menebak jarak
  // antar-potongan teks. Tanpa ini, potongan seperti "T|anggal" jadi "T anggal".
  const GLYPH_WIDTH = {
    ' ': 278, '!': 278, '"': 355, '#': 556, '$': 556, '%': 889, '&': 667, "'": 191,
    '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278,
    ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '?': 556, '@': 1015,
    A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500,
    K: 667, L: 556, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611,
    U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
    a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222,
    k: 500, l: 222, m: 833, n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278,
    u: 556, v: 500, w: 722, x: 500, y: 500, z: 500
  };

  function estimateWidth(text, size) {
    let units = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      units += GLYPH_WIDTH[ch] || (ch >= '0' && ch <= '9' ? 556 : 556);
    }
    return (units / 1000) * (size || 10);
  }

  function extractContentText(source, cmap) {
    const lines = [];
    let line = '';
    let lineSize = 0;
    let pendingBreak = false;
    let fontSize = 0;
    let leading = 0;
    let blockId = 0;
    let lastShow = null;
    const pos = { x: 0, y: 0 };
    let operands = [];
    const arrays = [];

    const decode = value => (cmap ? decodeWithCMap(value, cmap) : value);

    function flushLine() {
      const text = line.replace(/[ \t]+/g, ' ').trim();
      if (text) lines.push({ text, size: Math.round(lineSize * 10) / 10 });
      line = '';
      lineSize = 0;
    }
    function pushText(raw) {
      if (!raw) return;
      const value = String(raw);
      const size = fontSize || 10;
      if (pendingBreak) { flushLine(); pendingBreak = false; }
      else if (line && lastShow) {
        if (lastShow.block !== blockId) {
          if (Math.abs(pos.y - lastShow.y) > size * 0.5) flushLine();
          else if (!/\s$/.test(line) && !/^\s/.test(value)) line += ' ';
        } else {
          const gap = pos.x - (lastShow.startX + lastShow.width);
          const threshold = size * 0.22 + lastShow.width * 0.04;
          if (gap > threshold || gap < -size * 0.6) {
            if (!/\s$/.test(line) && !/^\s/.test(value)) line += ' ';
          }
        }
      }
      line += value;
      lineSize = Math.max(lineSize, size);
      const width = estimateWidth(value, size);
      lastShow = { block: blockId, y: pos.y, startX: pos.x, width, size };
    }
    function emit(token) {
      if (arrays.length) arrays[arrays.length - 1].push(token);
      else operands.push(token);
    }
    function handleOperator(op) {
      const args = operands;
      operands = [];
      if (op === 'Tj') {
        const str = args.filter(a => a.t === 's').pop();
        if (str) pushText(decode(str.v));
      } else if (op === "'" || op === '"') {
        pendingBreak = true;
        const str = args.filter(a => a.t === 's').pop();
        if (str) pushText(decode(str.v));
      } else if (op === 'TJ') {
        const arr = args.filter(a => a.t === 'a').pop();
        if (arr) {
          let text = '';
          for (const item of arr.v) {
            if (item.t === 's') text += decode(item.v);
            else if (item.t === 'x' && item.v < -180) text += ' ';
          }
          pushText(text);
        }
      } else if (op === 'Td' || op === 'TD') {
        const nums = args.filter(a => a.t === 'x').map(a => a.v);
        if (nums.length >= 2) {
          pos.x += nums[0];
          pos.y += nums[1];
          if (op === 'TD') leading = -nums[1];
          if (Math.abs(nums[1]) > 0.5) pendingBreak = true;
        }
      } else if (op === 'T*') {
        pos.y -= leading;
        pendingBreak = true;
      } else if (op === 'Tm') {
        const nums = args.filter(a => a.t === 'x').map(a => a.v);
        if (nums.length >= 6) { pos.x = nums[4]; pos.y = nums[5]; }
      } else if (op === 'TL') {
        const nums = args.filter(a => a.t === 'x').map(a => a.v);
        if (nums.length) leading = Math.abs(nums[nums.length - 1]);
      } else if (op === 'BT') {
        blockId++;
      } else if (op === 'Tf') {
        const nums = args.filter(a => a.t === 'x').map(a => a.v);
        if (nums.length) fontSize = nums[nums.length - 1];
      }
    }

    let i = 0;
    while (i < source.length) {
      const ch = source[i];
      if (ch === '(') {
        const literal = readLiteral(source, i);
        emit({ t: 's', v: literal.text });
        i = literal.next;
        continue;
      }
      if (ch === '<') {
        if (source[i + 1] === '<') { i = skipDictionary(source, i); continue; }
        const hex = readHexString(source, i);
        emit({ t: 's', v: hex.text });
        i = hex.next;
        continue;
      }
      if (ch === '[') { arrays.push([]); i++; continue; }
      if (ch === ']') {
        const arr = arrays.pop();
        if (arr) emit({ t: 'a', v: arr });
        i++;
        continue;
      }
      if (ch === '%') {
        const nl = source.indexOf('\n', i);
        i = nl === -1 ? source.length : nl + 1;
        continue;
      }
      if (ch === '/') {
        let j = i + 1;
        while (j < source.length && !/[\s/\[\]<>(){}%]/.test(source[j])) j++;
        emit({ t: 'n', v: source.slice(i + 1, j) });
        i = j;
        continue;
      }
      if (/\s/.test(ch)) { i++; continue; }
      if (/[A-Za-z*'"]/.test(ch)) {
        let j = i;
        while (j < source.length && /[A-Za-z*'"]/.test(source[j])) j++;
        const op = source.slice(i, j);
        i = j;
        handleOperator(op);
        continue;
      }
      if (/[+\-\d.]/.test(ch)) {
        let j = i;
        while (j < source.length && /[+\-\d.]/.test(source[j])) j++;
        const num = Number(source.slice(i, j));
        if (Number.isFinite(num)) emit({ t: 'x', v: num });
        i = j;
        continue;
      }
      i++;
    }
    flushLine();
    return { lines, text: lines.map(item => item.text).join('\n') };
  }

  /* -------------------------------- document -------------------------------- */

  async function extractDocument(bytes) {
    const source = latin1(bytes);
    const encrypted = /\/Encrypt\s+\d+\s+\d+\s+R|\/Encrypt\s*<</.test(source);
    const objects = sliceObjects(source);
    const contentSources = [];
    const cmapSources = [];
    const images = [];

    for (const object of objects) {
      if (object.dataStart < 0) continue;
      const dict = object.dict;
      const raw = bytes.subarray(object.dataStart, object.dataEnd);
      if (/\/DCTDecode|\/DCT\b/.test(dict)) { images.push(raw); continue; }
      if (/\/JPXDecode|\/CCITTFaxDecode|\/JBIG2Decode/.test(dict)) continue;
      let data = raw;
      if (/\/FlateDecode|\/Fl\b/.test(dict)) {
        const inflated = await inflateBytes(raw);
        if (!inflated) continue;
        data = inflated;
      } else if (/\/Filter\s*\//.test(dict)) {
        continue;
      }
      const text = latin1(data);
      if (/beginbfchar|beginbfrange/.test(text)) cmapSources.push(text);
      else if (/\bBT\b/.test(text) && (/\bTj\b/.test(text) || /\bTJ\b/.test(text))) contentSources.push(text);
    }

    const firstPass = contentSources.map(item => extractContentText(item, null));
    let lines = [].concat(...firstPass.map(item => item.lines));
    let text = firstPass.map(item => item.text).filter(Boolean).join('\n');

    if (readability(text) < 0.82 && cmapSources.length) {
      const cmap = parseCMap(cmapSources.join('\n'));
      if (cmap.map.size) {
        const secondPass = contentSources.map(item => extractContentText(item, cmap));
        const altText = secondPass.map(item => item.text).filter(Boolean).join('\n');
        if (readability(altText) > readability(text)) {
          text = altText;
          lines = [].concat(...secondPass.map(item => item.lines));
        }
      }
    }

    return { text, lines, images, encrypted, objectCount: objects.length };
  }

  /* -------------------------------- amounts -------------------------------- */

  function parseAmountToken(raw) {
    let value = String(raw == null ? '' : raw).trim().replace(/[^0-9.,]/g, '');
    if (!value) return 0;
    const lastDot = value.lastIndexOf('.');
    const lastComma = value.lastIndexOf(',');
    let separator = null;
    if (lastDot !== -1 && lastComma !== -1) separator = lastDot > lastComma ? '.' : ',';
    else if (lastDot !== -1) separator = '.';
    else if (lastComma !== -1) separator = ',';
    if (!separator) return Number(value) || 0;
    const parts = value.split(separator);
    const tail = parts[parts.length - 1];
    if (parts.length > 2 || tail.length === 3) {
      return Number(value.replace(/[.,]/g, '')) || 0;
    }
    const whole = parts.slice(0, -1).join('').replace(/[.,]/g, '');
    const decimal = Number('0.' + tail);
    return Math.round((Number(whole) || 0) + (Number.isFinite(decimal) ? decimal : 0));
  }

  const TOTAL_STRONG = /grand\s*total|total\s*(?:bayar|pembayaran|tagihan|harga|biaya|amount|due|akhir|transaksi|keseluruhan|sewa)|jumlah\s*(?:bayar|pembayaran|tagihan|total|harga|biaya)|total\s*(?:rp|idr)|amount\s*due|nett?\s*total|total\s*nett/i;
  const TOTAL_WEAK = /(?:^|[^a-z])(?:total|jumlah|nominal|amount|tarif|fare|harga|biaya|tagihan)(?:[^a-z]|$)/i;
  const NEGATIVE = /sub\s*total|kembali|kembalian|change|tunai|cash|dibayar|terbayar|paid|\bdp\b|deposit|ppn|pajak|\btax\b|diskon|discount|biaya\s*admin|sisa|saldo|tarif\s*dasar|harga\s*satuan|per\s*hari|per\s*pax|per\s*orang|npwp|\bnib\b|\btelp?\b|telepon|phone|rekening|\brek\b|@/i;

  function findAmounts(text) {
    const rows = [];
    const lines = String(text || '').split(/\r?\n/);
    lines.forEach((line, index) => {
      const source = line.replace(/\s+/g, ' ').trim();
      if (!source) return;
      const strong = TOTAL_STRONG.test(source);
      const weak = TOTAL_WEAK.test(source);
      const negative = NEGATIVE.test(source);
      const tokens = [];
      const re = /(rp\.?|idr)\s*([0-9][0-9.,]*)|([0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?)|(?:^|[^0-9.,])([0-9]{4,9})(?![0-9])/gi;
      let match;
      while ((match = re.exec(line))) {
        const token = match[2] || match[3] || match[4] || '';
        if (/^[0-9]{1,2}[.,][0-9]{1,2}[.,][0-9]{4}$/.test(token)) continue;
        if (!match[2] && /^(?:19|20)[0-9]{2}$/.test(token)) continue;
        if (!match[2] && token.split(/[.,]/).length > 3) continue;
        const value = parseAmountToken(token);
        if (!value || value < 1000 || value > 1e10) continue;
        tokens.push({ value, raw: token, index: match.index });
      }
      for (const token of tokens) {
        let score = strong ? 130 : (weak ? 70 : 0);
        if (negative) score -= 95;
        const before = line.slice(Math.max(0, token.index - 26), token.index);
        if (/(?:total|jumlah|amount|nominal|tarif|fare|harga|biaya|rp|idr)[^0-9]{0,12}$/i.test(before)) score += 45;
        score += Math.min(26, Math.log10(token.value) * 4.5);
        rows.push({ value: token.value, raw: token.raw, label: source.slice(0, 90), line: index, score });
      }
    });
    return rows;
  }

  function guessTotal(text) {
    const rows = findAmounts(text);
    if (!rows.length) return null;
    const ranked = rows.slice().sort((a, b) => (b.score - a.score) || (b.value - a.value));
    const best = ranked[0];
    const confidence = best.score >= 120 ? 'high' : (best.score >= 45 ? 'medium' : 'low');
    return { value: best.value, raw: best.raw, label: best.label, confidence, score: best.score };
  }

  /* --------------------------------- dates --------------------------------- */

  function isoDate(year, month, day, now) {
    if (!(year >= 2000 && year <= 2100) || !(month >= 1 && month <= 12) || !(day >= 1 && day <= 31)) return null;
    const date = new Date(Date.UTC(year, month - 1, day, 12));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    const reference = now || new Date();
    const diff = date.getTime() - reference.getTime();
    if (diff > 2 * 86400000 || diff < -400 * 86400000) return null;
    return date.toISOString().slice(0, 10);
  }

  function guessDate(text, now) {
    const source = String(text || '');
    const reference = now || new Date();
    const candidates = [];
    const add = (value, index, weight) => { if (value) candidates.push({ value, index, weight }); };
    const keyword = /tanggal|tgl|date|issued|berlaku|departure|keberangkatan|booking|transaksi|cetak|print/i;

    let match;
    const numeric = /(?:^|[^0-9])([0-3]?[0-9])[/\-.]([01]?[0-9])[/\-.]([0-9]{4})(?![0-9])/g;
    while ((match = numeric.exec(source))) {
      add(isoDate(Number(match[3]), Number(match[2]), Number(match[1]), reference), match.index, 0);
    }
    const iso = /([0-9]{4})[/\-.]([0-1]?[0-9])[/\-.]([0-3]?[0-9])(?![0-9])/g;
    while ((match = iso.exec(source))) {
      add(isoDate(Number(match[1]), Number(match[2]), Number(match[3]), reference), match.index, 0);
    }
    const named = /(?:^|[^0-9])([0-3]?[0-9])\s+([A-Za-z]{3,9})\.?\s+([0-9]{4})/g;
    while ((match = named.exec(source))) {
      const month = MONTHS[match[2].toLowerCase()];
      if (month) add(isoDate(Number(match[3]), month, Number(match[1]), reference), match.index, 0);
    }
    if (!candidates.length) return null;

    for (const candidate of candidates) {
      const context = source.slice(Math.max(0, candidate.index - 30), candidate.index + 20);
      candidate.weight += keyword.test(context) ? 50 : 0;
    }
    candidates.sort((a, b) => (b.weight - a.weight) || (a.index - b.index));
    return candidates[0].value;
  }

  /* --------------------------------- titles -------------------------------- */

  function cleanLine(value) {
    return String(value || '').replace(/\s+/g, ' ').replace(/^[\s\-–—:•*|]+/, '').replace(/[\s:•*|]+$/, '').trim();
  }

  function guessTitle(text, lines) {
    const source = Array.isArray(lines) && lines.length
      ? lines
      : String(text || '').split(/\r?\n/).map(item => ({ text: item, size: 0 }));
    const keyword = /(pt\.?|cv\.?|rental|sewa|travel|tiket|kapal|ferry|asdp|pelni|dharma|hotel|resort|tour|transport|biro|invoice|nota|kuitansi|kwitansi)/i;
    const candidates = [];
    source.forEach((item, index) => {
      const value = cleanLine(item.text);
      if (value.length < 3 || value.length > 80) return;
      if ((value.match(/[A-Za-z]/g) || []).length < 3) return;
      if (/^(?:invoice|nota|kuitansi|kwitansi|receipt|bill|faktur|tanda\s*terima|bukti|halaman|page|detail|rincian)\b/i.test(value)) return;
      if (/^[\d\s.,/:%()-]+$/.test(value)) return;
      let score = (item.size || 0) * 6;
      if (keyword.test(value)) score += 40;
      score += Math.max(0, 12 - index);
      if (/[A-Z]{4,}/.test(value)) score += 6;
      if (/@|https?:|www\./i.test(value)) score -= 30;
      if (value.length > 60) score -= 6;
      candidates.push({ value, score, index });
    });
    if (!candidates.length) return '';
    candidates.sort((a, b) => (b.score - a.score) || (a.index - b.index));
    return candidates[0].value.slice(0, 60);
  }

  /* -------------------------------- analyze -------------------------------- */

  function normalizeText(value) {
    return String(value || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
      .split('\n')
      .map(line => line.replace(/[ \t]+/g, ' ').trim())
      .filter(line => line.length > 0)
      .join('\n')
      .slice(0, MAX_TEXT);
  }

  function analyzeText(rawText, now) {
    const text = normalizeText(rawText);
    const total = guessTotal(text);
    return {
      ok: !!(total && total.value > 0),
      text,
      total,
      date: guessDate(text, now),
      title: guessTitle(text, null)
    };
  }

  async function analyze(input, options) {
    const now = (options && options.now) || new Date();
    const bytes = await inputBytes(input);
    if (!bytes.length) return { ok: false, reason: 'Berkas kosong.', images: [] };
    if (!/^%PDF-/.test(latin1(bytes.subarray(0, 8)))) return { ok: false, reason: 'Bukan berkas PDF.', images: [] };
    const doc = await extractDocument(bytes);
    if (doc.encrypted) {
      return { ok: false, encrypted: true, reason: 'PDF terkunci (butuh kata sandi).', images: doc.images, text: '' };
    }
    const text = normalizeText(doc.text);
    const total = guessTotal(text);
    const ok = !!(total && total.value > 0);
    return {
      ok,
      text,
      total,
      date: guessDate(text, now),
      title: guessTitle(text, doc.lines),
      lines: doc.lines,
      images: doc.images,
      reason: ok ? '' : 'Nominal tidak ditemukan di teks PDF.'
    };
  }

  const api = {
    analyze,
    analyzeText,
    extractText: async input => {
      const doc = await extractDocument(await inputBytes(input));
      return { text: normalizeText(doc.text), lines: doc.lines, images: doc.images, encrypted: doc.encrypted };
    },
    parseAmountToken,
    findAmounts,
    guessTotal,
    guessDate,
    guessTitle
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.ReceiptPdfText = api;
})(typeof window !== 'undefined' ? window : null);
