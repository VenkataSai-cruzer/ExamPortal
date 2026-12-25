// 32-point audit fixes: Brotli static compression, Supabase timeout +
// circuit breaker, daily scheduled backup with a restore-integrity
// check. All lightweight: no new dependency, no external service.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

process.env.CBT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-audit32-'));
const Database = require('better-sqlite3');
const { gzipStatic } = require('../src/utils/staticGzip');
const supabaseSync = require('../src/services/supabaseSync');
const labReadiness = require('../src/services/labReadiness');

function fakeRes() {
  return {
    headers: {}, body: null,
    setHeader(k, v) { this.headers[k] = v; },
    end(body) { this.body = body; },
  };
}

test('static assets: Brotli preferred, gzip fallback, both round-trip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-static-'));
  fs.mkdirSync(path.join(dir, 'assets'));
  const js = 'console.log("proctify");\n'.repeat(200);
  fs.writeFileSync(path.join(dir, 'assets', 'index-abc123.js'), js);
  const mw = gzipStatic(dir);

  const brRes = fakeRes();
  mw({ method: 'GET', path: '/assets/index-abc123.js', headers: { 'accept-encoding': 'gzip, deflate, br' } },
    brRes, () => assert.fail('should serve'));
  assert.equal(brRes.headers['Content-Encoding'], 'br');
  assert.equal(zlib.brotliDecompressSync(brRes.body).toString(), js);
  assert.ok(brRes.body.length < js.length / 4);

  const gzRes = fakeRes();
  mw({ method: 'GET', path: '/assets/index-abc123.js', headers: { 'accept-encoding': 'gzip' } },
    gzRes, () => assert.fail('should serve'));
  assert.equal(gzRes.headers['Content-Encoding'], 'gzip');
  assert.equal(zlib.gunzipSync(gzRes.body).toString(), js);

  let nexted = false;
  mw({ method: 'GET', path: '/assets/index-abc123.js', headers: {} },
    fakeRes(), () => { nexted = true; });
  assert.equal(nexted, true, 'no accept-encoding falls through to express.static');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('supabase sync: requests carry a timeout; breaker opens after 3 failures, success resets', async () => {
  process.env.CBT_SUPABASE_URL = 'https://example.supabase.co';
  process.env.CBT_SUPABASE_SERVICE_KEY = 'test-service-key';
  delete process.env.CBT_LAB_PAIRING_TOKEN;
  delete process.env.CBT_SUPABASE_ANON_KEY;
  supabaseSync.resetSupabaseBreaker();
  try {
    let seenSignal = null;
    const okFetch = async (url, opts) => {
      seenSignal = opts.signal;
      return { ok: true, status: 200, text: async () => '[]' };
    };
    await supabaseSync.listPackages(okFetch);
    assert.ok(seenSignal instanceof AbortSignal, 'fetch gets an AbortSignal timeout');

    const downFetch = async () => { throw new Error('socket hang up'); };
    for (let i = 0; i < 3; i++) {
      await assert.rejects(() => supabaseSync.listPackages(downFetch), /Cannot reach Supabase/);
    }
    // Circuit open: fails fast without touching the network.
    let calls = 0;
    await assert.rejects(
      () => supabaseSync.listPackages(async () => { calls++; return { ok: true, status: 200, text: async () => '[]' }; }),
      (e) => e.status === 503 && /unreachable right now/.test(e.message));
    assert.equal(calls, 0);
  } finally {
    supabaseSync.resetSupabaseBreaker();
    delete process.env.CBT_SUPABASE_URL;
    delete process.env.CBT_SUPABASE_SERVICE_KEY;
  }
});

test('daily backup: due when none/stale, skipped when fresh, backup restores cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-daily-'));
  const db = new Database(path.join(dir, 'cbt.db'));
  db.exec('CREATE TABLE students (id INTEGER PRIMARY KEY, admission_number TEXT)');
  db.prepare('INSERT INTO students(admission_number) VALUES (?)').run('TEST001');

  assert.equal(labReadiness.dailyBackupDue(dir), true, 'no backup yet -> due');
  const made = await labReadiness.maybeDailyBackup({ db, dataDir: dir });
  assert.equal(made.ok, true);
  assert.match(made.file, /^cbt-auto-daily-.*\.db$/);

  // Restore test: the copy opens, passes integrity, holds the data.
  const restored = new Database(path.join(dir, 'backups', made.file), { readonly: true });
  assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok');
  assert.equal(restored.prepare('SELECT admission_number FROM students').get().admission_number, 'TEST001');
  restored.close();

  const fresh = await labReadiness.maybeDailyBackup({ db, dataDir: dir });
  assert.equal(fresh.skipped, true, 'fresh backup -> not due again');
  assert.equal(labReadiness.listAutoBackups(dir).length, 1);

  // 25h later it is due again; disabled env always skips.
  const later = new Date(Date.now() + 25 * 60 * 60 * 1000);
  assert.equal(labReadiness.dailyBackupDue(dir, later), true);
  const disabled = await labReadiness.maybeDailyBackup({
    db, dataDir: dir, now: later, env: { CBT_AUTO_BACKUP: '0' },
  });
  assert.equal(disabled.skipped, true);

  const timer = labReadiness.startDailyBackupScheduler({
    db, dataDir: dir, intervalMs: 60000, firstDelayMs: 60000,
  });
  clearInterval(timer);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('api latency: ring buffer reports honest p50/p95/max', () => {
  const apiLatency = require('../src/utils/apiLatency');
  apiLatency.reset();
  assert.deepEqual(apiLatency.snapshot(), { samples: 0, p50_ms: null, p95_ms: null, max_ms: null });
  for (let i = 1; i <= 100; i++) apiLatency.record(i);
  const snap = apiLatency.snapshot();
  assert.equal(snap.samples, 100);
  assert.equal(snap.p50_ms, 50);
  assert.equal(snap.p95_ms, 95);
  assert.equal(snap.max_ms, 100);
  apiLatency.reset();
});
