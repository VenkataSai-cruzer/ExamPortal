// In-memory fixed-window limiters for one lab server process.
// Buckets are pruned when they expire: keys can be attacker-chosen
// (admission numbers, IPs), so an unpruned Map grows without bound
// over a long exam season.
const MAX_BUCKETS = 10000;
function prune(buckets, now) {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [key, bucket] of buckets) {
    if (now > bucket.resetAt) buckets.delete(key);
  }
  // Still full of live buckets: drop the oldest-inserted rather than
  // growing forever. A dropped bucket only resets that key's window.
  while (buckets.size >= MAX_BUCKETS) {
    buckets.delete(buckets.keys().next().value);
  }
}
function bucketFor(buckets, key, windowMs, now) {
  let bucket = buckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    prune(buckets, now);
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }
  return bucket;
}
function tooMany(res, bucket, now) {
  res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
  return res.status(429).json({ error: 'Too many attempts. Please try again later.' });
}

function createRateLimiter({ windowMs, max, keyFn }) {
  const buckets = new Map();
  return function rateLimiter(req, res, next) {
    const key = keyFn ? keyFn(req) : (req.ip || req.socket?.remoteAddress || 'unknown');
    const now = Date.now();
    const bucket = bucketFor(buckets, key, windowMs, now);
    bucket.count += 1;
    if (bucket.count > max) return tooMany(res, bucket, now);
    next();
  };
}

// Login limiter: only FAILED attempts count. The plain limiter also
// counted successes, so a whole lab behind one IP (or the Muse tunnel)
// could lock faculty out after 10 good logins in 15 minutes, while an
// attacker got the same budget either way.
function createFailureRateLimiter({ windowMs, max, keyFn, failureStatuses = [401, 403] }) {
  const buckets = new Map();
  const failures = new Set(failureStatuses);
  return function failureRateLimiter(req, res, next) {
    const key = keyFn ? keyFn(req) : (req.ip || req.socket?.remoteAddress || 'unknown');
    const now = Date.now();
    const bucket = bucketFor(buckets, key, windowMs, now);
    if (bucket.count >= max) return tooMany(res, bucket, now);
    res.on('finish', () => {
      if (failures.has(res.statusCode)) bucket.count += 1;
    });
    next();
  };
}

module.exports = { createRateLimiter, createFailureRateLimiter };
