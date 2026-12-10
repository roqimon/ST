import zlib from 'zlib';

const COMPRESSIBLE_RE = /^(text\/|application\/(json|javascript|ecmascript|xml|xhtml\+xml)|image\/svg\+xml)/i;
const MIN_COMPRESS_BYTES = 1024;

function appendVary(res, field) {
  const current = res.getHeader('Vary');
  if (!current) {
    res.setHeader('Vary', field);
    return;
  }
  const str = Array.isArray(current) ? current.join(', ') : String(current);
  if (!str.toLowerCase().includes(field.toLowerCase())) {
    res.setHeader('Vary', `${str}, ${field}`);
  }
}

/**
 * Middleware kompresi gzip tanpa dependensi eksternal untuk respons teks/JSON/JS/CSS/HTML >= 1 KB.
 */
export function httpCompression() {
  return (req, res, next) => {
    if (req.method === 'HEAD') return next();
    const accept = String(req.headers['accept-encoding'] || '');
    if (!/\bgzip\b/i.test(accept)) return next();

    appendVary(res, 'Accept-Encoding');

    const origWriteHead = res.writeHead.bind(res);
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    let decided = false;
    let compressing = false;
    let gzipStream = null;
    let pendingChunks = [];
    let pendingLength = 0;

    function shouldCompressHeaders(statusCode) {
      if (statusCode === 204 || statusCode === 304) return false;
      if (res.getHeader('Content-Encoding') || res.getHeader('Content-Range')) return false;
      const ct = String(res.getHeader('Content-Type') || '').split(';')[0].trim().toLowerCase();
      if (!ct || ct === 'text/event-stream' || !COMPRESSIBLE_RE.test(ct)) return false;
      const cl = res.getHeader('Content-Length');
      if (cl !== undefined && Number(cl) < MIN_COMPRESS_BYTES) return false;
      return true;
    }

    function startPlain() {
      decided = true;
      compressing = false;
      for (const { chunk, encoding } of pendingChunks) {
        origWrite(chunk, encoding);
      }
      pendingChunks = [];
      pendingLength = 0;
    }

    function startGzip() {
      decided = true;
      compressing = true;
      if (!res.headersSent) {
        res.removeHeader('Content-Length');
        res.setHeader('Content-Encoding', 'gzip');
      }

      gzipStream = zlib.createGzip({ level: 6 });
      gzipStream.on('data', (compressed) => origWrite(compressed));
      gzipStream.on('drain', () => res.emit('drain'));
      gzipStream.on('end', () => origEnd());
      gzipStream.on('error', () => {
        if (!res.writableEnded) origEnd();
      });
      res.on('close', () => {
        if (gzipStream && !gzipStream.destroyed) gzipStream.destroy();
      });

      for (const { chunk, encoding } of pendingChunks) {
        gzipStream.write(chunk, encoding);
      }
      pendingChunks = [];
      pendingLength = 0;
    }

    res.writeHead = (statusCode, statusMessage, headers) => {
      if (typeof statusMessage === 'object' && statusMessage !== null) {
        headers = statusMessage;
        statusMessage = undefined;
      }
      if (headers) {
        for (const [k, v] of Object.entries(headers)) {
          res.setHeader(k, v);
        }
      }
      if (!decided && !shouldCompressHeaders(statusCode)) {
        decided = true;
        compressing = false;
      } else if (!decided && shouldCompressHeaders(statusCode)) {
        const cl = res.getHeader('Content-Length');
        if (cl !== undefined && Number(cl) >= MIN_COMPRESS_BYTES) {
          res.removeHeader('Content-Length');
          res.setHeader('Content-Encoding', 'gzip');
          compressing = true;
        } else {
          // Header akan segera dikirim; hindari mismatch encoding jika panjang belum diketahui
          decided = true;
          compressing = false;
        }
      }
      return statusMessage !== undefined
        ? origWriteHead(statusCode, statusMessage)
        : origWriteHead(statusCode);
    };

    res.write = (chunk, encoding, cb) => {
      if (typeof encoding === 'function') {
        cb = encoding;
        encoding = undefined;
      }
      if (!chunk || chunk.length === 0) {
        if (cb) cb();
        return true;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);

      if (!decided) {
        if (!shouldCompressHeaders(res.statusCode)) {
          startPlain();
        } else if (compressing) {
          startGzip();
        } else {
          pendingChunks.push({ chunk: buf, encoding });
          pendingLength += buf.length;
          if (pendingLength >= MIN_COMPRESS_BYTES) {
            startGzip();
          }
          if (cb) cb();
          return true;
        }
      }

      if (compressing && gzipStream) {
        return gzipStream.write(buf, cb);
      }
      return origWrite(buf, encoding, cb);
    };

    res.end = (chunk, encoding, cb) => {
      if (typeof chunk === 'function') {
        cb = chunk;
        chunk = undefined;
        encoding = undefined;
      } else if (typeof encoding === 'function') {
        cb = encoding;
        encoding = undefined;
      }

      if (chunk && chunk.length > 0) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
        if (!decided) {
          if (!shouldCompressHeaders(res.statusCode)) {
            startPlain();
          } else if (compressing || pendingLength + buf.length >= MIN_COMPRESS_BYTES) {
            pendingChunks.push({ chunk: buf, encoding });
            startGzip();
            if (cb) gzipStream.once('end', cb);
            gzipStream.end();
            return res;
          } else {
            startPlain();
          }
        }
        if (compressing && gzipStream) {
          if (cb) gzipStream.once('end', cb);
          gzipStream.end(buf);
          return res;
        }
        return origEnd(buf, encoding, cb);
      }

      if (!decided) {
        if (compressing) {
          startGzip();
        } else {
          startPlain();
        }
      }

      if (compressing && gzipStream) {
        if (cb) gzipStream.once('end', cb);
        gzipStream.end();
        return res;
      }
      return origEnd(cb);
    };

    next();
  };
}
