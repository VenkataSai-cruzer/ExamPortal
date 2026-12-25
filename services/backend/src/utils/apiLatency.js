'use strict';
// In-memory API latency ring buffer for /api/health: the lab-scale
// equivalent of p95 monitoring, with no telemetry service to install
// or run. Keeps the last N /api durations; health reports count +
// p95 so a slow lab PC is visible in one request. Resets on restart
// (fine: it answers "is it slow right now", history lives in the
// activity log and the lab simulation script).
const MAX_SAMPLES = 500;
const samples = [];

function record(durationMs) {
  if (!Number.isFinite(durationMs) || durationMs < 0) return;
  samples.push(durationMs);
  if (samples.length > MAX_SAMPLES) samples.splice(0, samples.length - MAX_SAMPLES);
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, idx)] * 10) / 10;
}

function snapshot() {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    samples: sorted.length,
    p50_ms: percentile(sorted, 50),
    p95_ms: percentile(sorted, 95),
    max_ms: sorted.length ? Math.round(sorted[sorted.length - 1] * 10) / 10 : null,
  };
}

function apiLatencyMiddleware(req, res, next) {
  if (!req.path.startsWith('/api/') || req.path === '/api/health') return next();
  const start = process.hrtime.bigint();
  res.on('finish', () => record(Number(process.hrtime.bigint() - start) / 1e6));
  next();
}

function reset() { samples.length = 0; }

module.exports = { apiLatencyMiddleware, snapshot, record, reset, MAX_SAMPLES };
