// ZIP minimal tanpa dependensi (deflate dari zlib bawaan Node).
// Dipakai untuk ekspor deklarasi (xlsx + foto nota) supaya server tidak
// menambah paket archiver/jszip hanya untuk satu fitur.
import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = date.getFullYear();
  const dosTime = ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | ((date.getSeconds() >> 1) & 31);
  const dosDate = (((Math.max(year, 1980) - 1980) & 127) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31);
  return { dosTime, dosDate };
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const FLAG_UTF8 = 0x0800;

// Entri siap tulis: header lokal + data (sudah dikompresi bila perlu).
function buildEntry(name, data, { store = false, date = new Date() } = {}) {
  if (!Buffer.isBuffer(data)) data = Buffer.from(data);
  const nameBuf = Buffer.from(name, 'utf8');
  const crc = crc32(data);
  const method = store ? 0 : 8;
  const payload = store ? data : zlib.deflateRawSync(data, { level: 6 });
  const { dosTime, dosDate } = dosDateTime(date);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(SIG_LOCAL, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(FLAG_UTF8, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(dosTime, 10);
  local.writeUInt16LE(dosDate, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(payload.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(0, 28);

  return {
    nameBuf,
    method,
    dosTime,
    dosDate,
    crc,
    compSize: payload.length,
    uncompSize: data.length,
    localHeader: Buffer.concat([local, nameBuf]),
    payload,
  };
}

function buildCentral(entry, offset) {
  const nameLen = entry.nameBuf.length;
  const buf = Buffer.alloc(46);
  buf.writeUInt32LE(SIG_CENTRAL, 0);
  buf.writeUInt16LE(20, 4); // version made by
  buf.writeUInt16LE(20, 6); // version needed
  buf.writeUInt16LE(FLAG_UTF8, 8);
  buf.writeUInt16LE(entry.method, 10);
  buf.writeUInt16LE(entry.dosTime, 12);
  buf.writeUInt16LE(entry.dosDate, 14);
  buf.writeUInt32LE(entry.crc, 16);
  buf.writeUInt32LE(entry.compSize, 20);
  buf.writeUInt32LE(entry.uncompSize, 24);
  buf.writeUInt16LE(nameLen, 28);
  buf.writeUInt16LE(0, 30); // extra
  buf.writeUInt16LE(0, 32); // comment
  buf.writeUInt16LE(0, 34); // disk start
  buf.writeUInt16LE(0, 36); // internal attrs
  buf.writeUInt32LE(0, 38); // external attrs
  buf.writeUInt32LE(offset, 42);
  return Buffer.concat([buf, entry.nameBuf]);
}

// ZIP di memori — untuk berkas kecil (xlsx).
export function buildZipBuffer(entries, options = {}) {
  const date = options.date || new Date();
  const parts = [];
  const centralParts = [];
  let offset = 0;
  for (const item of entries) {
    const entry = buildEntry(item.name, item.data, { store: item.store, date });
    parts.push(entry.localHeader, entry.payload);
    centralParts.push(buildCentral(entry, offset));
    offset += entry.localHeader.length + entry.payload.length;
  }
  const central = Buffer.concat(centralParts);
  const count = entries.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...parts, central, eocd]);
}

// Penulis ZIP streaming ke response HTTP; menunggu 'drain' supaya RAM tidak
// menumpuk saat satu ST berisi puluhan foto.
export class ZipStreamWriter {
  constructor(stream, options = {}) {
    if (!stream) throw new Error('ZipStreamWriter butuh stream');
    this.stream = stream;
    this.date = options.date || new Date();
    this.offset = 0;
    this.centralParts = [];
    this.count = 0;
    this.closed = false;
  }

  async write(buf) {
    if (!this.stream.write(buf)) {
      await new Promise((resolve, reject) => {
        const onDrain = () => { cleanup(); resolve(); };
        const onError = (err) => { cleanup(); reject(err); };
        const onClose = () => { cleanup(); reject(new Error('Koneksi ditutup saat mengirim ZIP')); };
        const cleanup = () => {
          this.stream.off('drain', onDrain);
          this.stream.off('error', onError);
          this.stream.off('close', onClose);
        };
        this.stream.once('drain', onDrain);
        this.stream.once('error', onError);
        this.stream.once('close', onClose);
      });
    }
  }

  async addBuffer(name, data, { store = false, date } = {}) {
    if (this.closed) throw new Error('ZIP sudah ditutup');
    const entry = buildEntry(name, data, { store, date: date || this.date });
    this.centralParts.push(buildCentral(entry, this.offset));
    this.offset += entry.localHeader.length + entry.payload.length;
    this.count += 1;
    await this.write(entry.localHeader);
    await this.write(entry.payload);
  }

  async end() {
    if (this.closed) return;
    const central = Buffer.concat(this.centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(SIG_EOCD, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(this.count, 8);
    eocd.writeUInt16LE(this.count, 10);
    eocd.writeUInt32LE(central.length, 12);
    eocd.writeUInt32LE(this.offset, 16);
    eocd.writeUInt16LE(0, 20);
    await this.write(central);
    await this.write(eocd);
    this.closed = true;
  }
}
