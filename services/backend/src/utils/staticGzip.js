const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Serve built JS/CSS gzip-compressed from an in-memory cache.
// Without this the ~620 kB Teacher bundle travelled uncompressed on
// every first load (very slow over a tunnel / weak lab Wi-Fi); gzip
// cuts it to roughly a quarter. Hashed asset names make caching safe.
const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const cache = new Map();

function gzipStatic(rootDir, urlPrefix = '') {
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (!/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return next();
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
      entry = { mtimeMs: stat.mtimeMs, size: stat.size, body: zlib.gzipSync(fs.readFileSync(filePath), { level: 9 }) };
      cache.set(filePath, entry);
    }
    res.setHeader('Content-Type', TYPES[ext]);
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Content-Length', entry.body.length);
    if (/assets[/\\][^/\\]+-[A-Za-z0-9_-]{6,}\.(js|css)$/.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
    if (req.method === 'HEAD') return res.end();
    return res.end(entry.body);
  };
}

module.exports = { gzipStatic };
