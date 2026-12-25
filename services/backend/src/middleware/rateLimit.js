function createRateLimiter({ windowMs, max, keyFn }) {
  const buckets = new Map();
  return function rateLimiter(req, res, next) {
    const key = keyFn ? keyFn(req) : (req.ip || req.socket?.remoteAddress || 'unknown');
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      const retryAfter = Math.ceil((bucket.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({ error: 'Too many login attempts. Please try again later.' });
    }
    next();
  };
}

// Login limiter: only FAILED attempts count. The plain limiter also
// counted successes, so a whole lab behind one IP (or the Muse tunnel)
// could lock faculty out after 10 good logins in 15 minutes, while an
// attacker got the same budget either way.
function createFailureRateLimiter({ windowMs, max, keyFn }) {
  const buckets = new Map();
  return function failureRateLimiter(req, res, next) {
    const key = keyFn ? keyFn(req) : (req.ip || req.socket?.remoteAddress || 'unknown');
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    if (bucket.count >= max) {
      res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
      return res.status(429).json({ error: 'Too many login attempts. Please try again later.' });
    }
    res.on('finish', () => {
      if (res.statusCode === 401 || res.statusCode === 403) bucket.count += 1;
    });
    next();
  };
}

module.exports = { createRateLimiter, createFailureRateLimiter };