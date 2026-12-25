const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Serve built JS/CSS compressed from an in-memory cache: Brotli when
// the browser offers it (built into Node's zlib, no dependency),
// gzip otherwise. Without this the ~620 kB Teacher bundle travelled
// uncompressed on every first load (very slow over a tunnel / weak
// lab Wi-Fi); compression cuts it to roughly a quarter or less.
// Hashed asset names make caching safe.
const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const cache = new Map();

function gzipStatic(rootDir, urlPrefix = '') {
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const accept = req.headers['accept-encoding'] || '';
    const encoding = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
    if (!encoding) return next();
    let rel = decodeURIComponent(req.path);
    if (urlPrefix) {
      if (!rel.startsWith(urlPrefix)) return next();
      rel = rel.slice(urlPrefix.length);
    }
    const ext = path.extname(rel);
    if (!TYPES[ext]) return next();
    const filePath = path.join(rootDir, rel);
    if (!filePath.startsWith(path.resolve(rootDir) + path.sep)) return next();
    let stat;
    try { stat = fs.statSync(filePath); } catch { return next(); }
    if (!stat.isFile() || stat.size < 1024) return next();
    let entry = cache.get(filePath);
    if (!entry || entry.mtimeMs !== stat.mtimeMs || entry.size !== stat.size) {
      const raw = fs.readFileSync(filePath);
      entry = {
        mtimeMs: stat.mtimeMs, size: stat.size,
        gzip: zlib.gzipSync(raw, { level: 9 }),
        // Quality 9: near-max ratio without the slow q11 encode; the
        // result is cached, so encode cost is paid once per build.
        br: zlib.brotliCompressSync(raw, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 },
        }),
      };
      cache.set(filePath, entry);
    }
    const body = entry[encoding];
    res.setHeader('Content-Type', TYPES[ext]);
    res.setHeader('Content-Encoding', encoding);
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Content-Length', body.length);
    if (/assets[/\\][^/\\]+-[A-Za-z0-9_-]{6,}\.(js|css)$/.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
    if (req.method === 'HEAD') return res.end();
    return res.end(body);
  };
}

module.exports = { gzipStatic };
