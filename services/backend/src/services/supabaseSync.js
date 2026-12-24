// Lab side of the Faculty Portal (Supabase) hybrid.
//
// Faculty prepare anywhere in the Faculty Portal (Google sign-in), publish
// a signed proctify-sync-v1 exam package to Supabase `packages`, and this
// lab server pulls the latest published package, imports it through
// hybridSync (class tally + auto-seating on this lab's own systems +
// readiness), runs the exam fully offline in the lab kiosk, then pushes
// the signed results package back to Supabase `results`. There is no
// online student mode: students never touch Supabase or the portal.
//
// Configuration (services/backend/.env on the lab server ONLY — the
// service key / pairing token must never reach a browser, the website,
// the portal, logs, or any API response):
//   CBT_SUPABASE_URL=https://<project-ref>.supabase.co
//   Preferred, least privilege (scoped to one faculty, revocable):
//     CBT_LAB_PAIRING_TOKEN=<token created in the Faculty Portal>
//     CBT_SUPABASE_ANON_KEY=<anon public key, only routes the RPC call>
//   Or, full-access fallback (bypasses RLS — treat like a root password,
//   do not share one key across colleges/labs):
//     CBT_SUPABASE_SERVICE_KEY=<service_role key>
//     CBT_SUPABASE_FACULTY_ID=<optional: only pull this faculty's packages>
//   CBT_LAB_NAME=<optional label recorded on pull/push, e.g. "Lab 2">
//   CBT_SYNC_PACKAGE_KEY=<legacy fallback only: paired labs retrieve
//     their package key automatically from the pairing (lab_get_package_key
//     RPC) and cache it in memory; set this only for a pairing created
//     before the portal stored a key, or for service-key labs>
//
// When both credential kinds are set the pairing token wins: it can only
// list/pull that faculty's published packages and push results for them
// (see the lab_* RPCs in supabase/migrations), while the service key can
// read/write every faculty's rows.
const crypto = require('crypto');
const svc = require('./hybridSync');

function config() {
  return {
    url: (process.env.CBT_SUPABASE_URL || '').trim().replace(/\/+$/, ''),
    serviceKey: (process.env.CBT_SUPABASE_SERVICE_KEY || '').trim(),
    pairingToken: (process.env.CBT_LAB_PAIRING_TOKEN || '').trim(),
    anonKey: (process.env.CBT_SUPABASE_ANON_KEY || '').trim(),
    facultyId: (process.env.CBT_SUPABASE_FACULTY_ID || '').trim(),
    labName: (process.env.CBT_LAB_NAME || '').trim() || null,
  };
}
function mode(c = config()) {
  if (!c.url) return null;
  if (c.pairingToken && c.anonKey) return 'pairing_token';
  if (c.serviceKey) return 'service_key';
  return null;
}
// Booleans only — never return a secret value, prefix, or length.
function status() {
  const c = config();
  const m = mode(c);
  return {
    configured: !!m,
    mode: m,
    url_configured: !!c.url,
    service_key_configured: !!c.serviceKey,
    pairing_token_configured: !!c.pairingToken,
    anon_key_configured: !!c.anonKey,
    faculty_id_configured: !!c.facultyId,
    lab_name: c.labName,
    // Paired labs get the package key automatically from the pairing,
    // so it is never a missing .env var for them; env is legacy fallback.
    package_key_auto: m === 'pairing_token',
    package_key_configured: m === 'pairing_token'
      || !!process.env.CBT_SYNC_PACKAGE_KEY || svc.hasCachedPackageKey(),
    // Names only (never values) so the UI can say exactly what is missing.
    missing: [
      ...(!c.url ? ['CBT_SUPABASE_URL'] : []),
      ...(!c.pairingToken && !c.serviceKey ? ['CBT_LAB_PAIRING_TOKEN'] : []),
      ...(c.pairingToken && !c.anonKey ? ['CBT_SUPABASE_ANON_KEY'] : []),
      ...(!process.env.CBT_SYNC_PACKAGE_KEY && m !== 'pairing_token'
        ? ['CBT_SYNC_PACKAGE_KEY'] : []),
    ],
    online_student_mode: false,
    setup: 'Set CBT_SUPABASE_URL plus either CBT_LAB_PAIRING_TOKEN + '
      + 'CBT_SUPABASE_ANON_KEY (preferred) or CBT_SUPABASE_SERVICE_KEY in '
      + 'services/backend/.env, restart Proctify. See docs/FACULTY-PORTAL.md.',
  };
}
function notConfigured() {
  return Object.assign(new Error('Faculty Portal sync is not configured on this lab server. '
    + 'Set CBT_SUPABASE_URL plus CBT_LAB_PAIRING_TOKEN + CBT_SUPABASE_ANON_KEY '
    + '(preferred) or CBT_SUPABASE_SERVICE_KEY in services/backend/.env and restart. '
    + 'See docs/FACULTY-PORTAL.md.'), { status: 400 });
}
// Strip anything that looks like one of our secrets out of upstream text
// before it can reach a response or log line.
function redact(text, c = config()) {
  let out = String(text || '');
  for (const secret of [c.serviceKey, c.pairingToken, c.anonKey,
    (process.env.CBT_SYNC_PACKAGE_KEY || '').trim()]) {
    if (secret) out = out.split(secret).join('[redacted]');
  }
  return out.slice(0, 300);
}

async function request(path, { method = 'GET', body, headers = {} } = {}, fetchImpl = fetch) {
  const c = config();
  const m = mode(c);
  if (!m) throw notConfigured();
  const apiKey = m === 'pairing_token' ? c.anonKey : c.serviceKey;
  let res;
  try {
    res = await fetchImpl(`${c.url}/rest/v1/${path}`, {
      method,
      headers: {
        apikey: apiKey,
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw Object.assign(new Error(`Cannot reach Supabase: ${redact(e.message, c)}. `
      + 'Check lab internet and CBT_SUPABASE_URL.'), { status: 502 });
  }
  const text = await res.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { /* handled below */ } }
  if (!res.ok) {
    const detail = redact(data?.message || data?.hint || '', c);
    const hint = res.status === 401 || res.status === 403
      ? ' Check the lab pairing token / service key in services/backend/.env '
        + '(a revoked or expired pairing token must be recreated in the Faculty Portal).'
      : '';
    throw Object.assign(new Error(`Supabase request failed (${res.status})`
      + `${detail ? `: ${detail}` : ''}.${hint}`),
    { status: res.status === 401 || res.status === 403 ? 401 : 502 });
  }
  return data;
}
const rpc = (fn, args, fetchImpl) => request(`rpc/${fn}`, { method: 'POST', body: args }, fetchImpl);

// Auto package key: a paired lab retrieves its key from the pairing
// (lab_get_package_key returns it only for a valid token) and caches it
// in memory (hybridSync) before pull / results push / import verify, so
// nobody hand-types CBT_SYNC_PACKAGE_KEY on the lab PC. The cache is
// keyed by a hash of URL+token, so a rotated pairing refetches instead
// of reusing the old faculty's key. Legacy fallback: a pairing with no
// stored key yet (RPC returns null), a not-yet-migrated Supabase (RPC
// missing), or service-key/unpaired mode all fall back to
// CBT_SYNC_PACKAGE_KEY when set. Returns the source used, never the key.
let packageKeyCacheFor = null;
let packageKeyInFlight = null;
function clearPackageKeyCache() {
  packageKeyCacheFor = null;
  packageKeyInFlight = null;
  svc.setCachedPackageKey(null);
}
async function ensurePackageKey(fetchImpl) {
  const c = config();
  if (mode(c) !== 'pairing_token') {
    // Service-key / unpaired: env (or lab-local) key only. Drop any
    // pairing key cached earlier in this process so it cannot leak
    // into another faculty's verify/sign.
    if (svc.hasCachedPackageKey()) clearPackageKeyCache();
    return process.env.CBT_SYNC_PACKAGE_KEY ? 'env' : 'legacy';
  }
  const fingerprint = crypto.createHash('sha256')
    .update(`${c.url}\n${c.pairingToken}`).digest('hex');
  if (packageKeyCacheFor === fingerprint && svc.hasCachedPackageKey()) return 'pairing_cache';
  if (packageKeyInFlight?.fingerprint === fingerprint) return packageKeyInFlight.promise;
  // Pairing rotated: never verify/sign with the previous pairing's key
  // while the new one is being fetched.
  if (svc.hasCachedPackageKey()) clearPackageKeyCache();
  const promise = (async () => {
    let key;
    try {
      key = await rpc('lab_get_package_key', { p_token: c.pairingToken }, fetchImpl);
    } catch (e) {
      clearPackageKeyCache();
      if (process.env.CBT_SYNC_PACKAGE_KEY) return 'env_fallback';
      throw Object.assign(new Error('Could not retrieve this lab\'s package key '
        + `from its Faculty Portal pairing: ${e.message} `
        + 'Check the pairing is still valid, or set CBT_SYNC_PACKAGE_KEY in '
        + 'services/backend/.env as a legacy fallback and restart Proctify.'),
      { status: e.status || 502 });
    }
    if (!key) {
      // Legacy pairing with no stored key: env fallback, and do not
      // cache the miss — once the portal stores a key for this pairing
      // the next pull/push/import picks it up without a restart.
      clearPackageKeyCache();
      if (process.env.CBT_SYNC_PACKAGE_KEY) return 'env_fallback';
      throw Object.assign(new Error('This lab pairing has no package key yet. '
        + 'Recreate the lab pairing in the Faculty Portal (new pairings carry '
        + 'their package key automatically) and update CBT_LAB_PAIRING_TOKEN in '
        + 'services/backend/.env, or set CBT_SYNC_PACKAGE_KEY there as a legacy '
        + 'fallback, then restart Proctify.'), { status: 400 });
    }
    try {
      svc.setCachedPackageKey(key);
    } catch {
      clearPackageKeyCache();
      throw Object.assign(new Error('The package key stored for this lab pairing '
        + 'is not a valid 32-byte key (64 hex or base64). Recreate the lab '
        + 'pairing in the Faculty Portal and update CBT_LAB_PAIRING_TOKEN in '
        + 'services/backend/.env, then restart Proctify.'), { status: 502 });
    }
    packageKeyCacheFor = fingerprint;
    return 'pairing';
  })();
  packageKeyInFlight = { fingerprint, promise };
  try {
    return await promise;
  } finally {
    if (packageKeyInFlight?.promise === promise) packageKeyInFlight = null;
  }
}

// Local link between a lab exam and the Supabase rows it came from, so a
// results push lands on the same faculty/exam even in service-key mode,
// plus a content hash so re-pushing unchanged results is a no-op instead
// of a duplicate row (buildResultsPackage mints a new package_id each
// time, so package_id alone cannot dedupe a retry).
function ensureTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS supabase_sync_links(
    local_exam_id INTEGER PRIMARY KEY,
    remote_package_row_id TEXT,
    remote_package_id TEXT,
    remote_exam_id TEXT,
    faculty_id TEXT,
    pulled_at TEXT NOT NULL DEFAULT(datetime('now')));
  CREATE TABLE IF NOT EXISTS supabase_results_pushes(
    local_exam_id INTEGER PRIMARY KEY,
    content_hash TEXT NOT NULL,
    remote_package_id TEXT,
    pushed_at TEXT NOT NULL DEFAULT(datetime('now')));`);
}
function recordLink(db, localExamId, row) {
  ensureTables(db);
  db.prepare(`INSERT INTO supabase_sync_links
      (local_exam_id,remote_package_row_id,remote_package_id,remote_exam_id,faculty_id)
    VALUES(?,?,?,?,?)
    ON CONFLICT(local_exam_id) DO UPDATE SET
      remote_package_row_id=excluded.remote_package_row_id,
      remote_package_id=excluded.remote_package_id,
      remote_exam_id=excluded.remote_exam_id,
      faculty_id=excluded.faculty_id,
      pulled_at=datetime('now')`)
    .run(localExamId, row.id || null, row.package_id || null,
      row.exam_draft_id || row.exam_id || null, row.faculty_id || null);
}
function getLink(db, localExamId) {
  ensureTables(db);
  return db.prepare('SELECT * FROM supabase_sync_links WHERE local_exam_id=?')
    .get(localExamId) || null;
}

const PACKAGE_META = 'id,faculty_id,package_id,kind,exam_draft_id,title,class_code,'
  + 'subject_code,checksum,summary,status,seating_mode,published_at,pulled_at,'
  + 'pull_count,last_pulled_by_lab,created_at';

function dedupePackages(rows) {
  const seen = new Set(); const out = [];
  for (const row of rows || []) {
    const key = row.exam_draft_id || row.exam_id || `${row.title || ''}|${row.class_code || ''}|${row.subject_code || ''}`;
    if (seen.has(key)) continue;
    seen.add(key); out.push(row);
  }
  return out;
}
async function listPackages(fetchImpl) {
  const c = config();
  if (mode(c) === 'pairing_token') {
    return dedupePackages(await rpc('lab_list_packages', { p_token: c.pairingToken }, fetchImpl));
  }
  const params = new URLSearchParams({
    select: PACKAGE_META, status: 'eq.published', kind: 'eq.exam',
    order: 'published_at.desc.nullslast,created_at.desc', limit: '50',
  });
  if (c.facultyId) params.set('faculty_id', `eq.${c.facultyId}`);
  return dedupePackages(await request(`packages?${params}`, {}, fetchImpl));
}

async function fetchPackageRow(packageId, fetchImpl) {
  const c = config();
  if (mode(c) === 'pairing_token') {
    const row = await rpc('lab_pull_package',
      { p_token: c.pairingToken, p_package_id: packageId || null }, fetchImpl);
    return row || null;
  }
  const params = new URLSearchParams({
    select: `${PACKAGE_META},package`, kind: 'eq.exam',
    order: 'published_at.desc.nullslast,created_at.desc', limit: '1',
  });
  // Latest = newest published. An explicit package_id may be re-pulled
  // (e.g. the exam moved to another lab), so only drafts/archived are out.
  if (packageId) {
    params.set('package_id', `eq.${packageId}`);
    params.set('status', 'in.(published,pulled)');
  } else {
    params.set('status', 'eq.published');
  }
  if (c.facultyId) params.set('faculty_id', `eq.${c.facultyId}`);
  const rows = await request(`packages?${params}`, {}, fetchImpl);
  return Array.isArray(rows) ? (rows[0] || null) : null;
}

// Best effort: the import already succeeded, so a failed "pulled" marker
// must not fail the pull. Status stays 'published' on purpose — the same
// lab-agnostic package may still be pulled by another lab.
async function markPulled(row, fetchImpl) {
  const c = config();
  try {
    if (mode(c) === 'pairing_token') {
      await rpc('lab_mark_package_pulled', {
        p_token: c.pairingToken, p_package_id: row.package_id, p_lab_name: c.labName,
      }, fetchImpl);
    } else {
      await request(`packages?id=eq.${encodeURIComponent(row.id)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: {
          pulled_at: new Date().toISOString(),
          pull_count: (Number(row.pull_count) || 0) + 1,
          last_pulled_by_lab: c.labName,
        },
      }, fetchImpl);
    }
    return null;
  } catch (e) {
    return `Package imported, but marking it pulled in Supabase failed: ${e.message}`;
  }
}

// Pull one published package (latest when packageId omitted) and import
// it into this lab: class tally, auto-seating on this lab's systems,
// readiness/pre-exam preview. Exam then runs fully offline.
async function pullAndImport(db, packageId, fetchImpl) {
  if (!mode()) throw notConfigured();
  // Retrieve/cache the pairing package key before pulling, so the
  // import verify/decrypt below uses it (env only as legacy fallback).
  await ensurePackageKey(fetchImpl);
  const row = await fetchPackageRow(packageId, fetchImpl);
  if (!row) {
    throw Object.assign(new Error(packageId
      ? `No published package ${packageId} found in Supabase for this lab.`
      : 'No published package found in Supabase. Publish one from the Faculty Portal first.'),
    { status: 404 });
  }
  const pkg = typeof row.package === 'string' ? JSON.parse(row.package) : row.package;
  if (!pkg || pkg.format !== 'proctify-sync-v1' || pkg.kind !== 'exam') {
    throw Object.assign(new Error('Supabase package row does not contain a '
      + 'proctify-sync-v1 exam package. Re-publish it from the Faculty Portal.'),
    { status: 502 });
  }
  const result = svc.importExamPackage(db, pkg);
  recordLink(db, result.exam_id, row);
  const warning = await markPulled(row, fetchImpl);
  return {
    package_id: pkg.package_id,
    remote_package_row_id: row.id || null,
    faculty_id: row.faculty_id || null,
    title: row.title || pkg.exam?.title || null,
    ...(warning ? { warning } : {}),
    ...result,
  };
}

// Portal-shaped attempt rows for the results table (the full signed
// package travels alongside in `package`).
function portalAttempts(pkg) {
  return (pkg.attempts || []).map((a) => ({
    admission_number: a.admission_number,
    name: [a.surname, a.first_name].filter(Boolean).join(' ').trim(),
    score: a.score ?? null,
    total: a.total_questions ?? null,
    percentage: a.percentage ?? null,
    passed: a.passed === null || a.passed === undefined ? null : !!a.passed,
    status: a.status,
    submitted_at: a.submitted_at || null,
  }));
}
function resultsContentHash(pkg) {
  // hmac_signature is derived from package_id/created_at, so it changes
  // on every rebuild; excluding it (like signature) is what makes an
  // unchanged re-push dedupe instead of writing a duplicate row.
  const { package_id, created_at, checksum, signature, signing_public_key,
    signing_key_id, signature_alg, hmac_signature, ...rest } = pkg;
  return crypto.createHash('sha256').update(svc.canonical(rest)).digest('hex');
}

// Push signed results back to the faculty's Supabase `results` row.
// Re-pushing unchanged results returns already_pushed instead of writing
// a duplicate; pass { force: true } to write a fresh row anyway.
async function pushResults(db, examId, fetchImpl, options = {}) {
  const c = config();
  const m = mode(c);
  if (!m) throw notConfigured();
  // Retrieve/cache the pairing package key before building results, so
  // the package is HMAC-signed with the key the portal will verify.
  await ensurePackageKey(fetchImpl);
  ensureTables(db);
  const pkg = svc.buildResultsPackage(db, examId);
  const contentHash = resultsContentHash(pkg);
  const previous = db.prepare('SELECT * FROM supabase_results_pushes WHERE local_exam_id=?')
    .get(examId);
  if (previous && previous.content_hash === contentHash && !options.force) {
    return {
      package_id: previous.remote_package_id, summary: pkg.summary,
      already_pushed: true, pushed_at: previous.pushed_at,
    };
  }
  const link = getLink(db, examId);
  const row = {
    package_id: pkg.package_id,
    exam_title: pkg.exam?.title || null,
    class_code: pkg.exam?.class_canonical_code || pkg.exam?.class_code || null,
    subject_code: pkg.exam?.subject_canonical_code || pkg.exam?.subject_code || null,
    checksum: pkg.checksum,
    summary: pkg.summary,
    attempts: portalAttempts(pkg),
    package: pkg,
    // Signed by this lab server (Ed25519); the portal re-verifies the
    // checksum/signature on the stored package before trusting rows.
    verified: 'Signed by lab server (Ed25519); portal re-verifies checksum/signature.',
    lab_name: c.labName,
  };
  let remote;
  if (m === 'pairing_token') {
    // Faculty/exam linkage is resolved server-side from the token, so a
    // lab can never write results into another faculty's account.
    remote = await rpc('lab_push_results', {
      p_token: c.pairingToken,
      p_package_id: row.package_id,
      p_checksum: row.checksum,
      p_exam_title: row.exam_title,
      p_class_code: row.class_code,
      p_subject_code: row.subject_code,
      p_summary: row.summary,
      p_attempts: row.attempts,
      p_package: row.package,
      p_verified: row.verified,
      p_lab_name: row.lab_name,
      p_exam_package_id: link?.remote_package_row_id || null,
    }, fetchImpl);
  } else {
    const facultyId = link?.faculty_id || c.facultyId;
    if (!facultyId) {
      throw Object.assign(new Error('Cannot push results: this exam was not pulled '
        + 'from Supabase, so its faculty is unknown. Pull the package first, or set '
        + 'CBT_SUPABASE_FACULTY_ID in services/backend/.env.'), { status: 400 });
    }
    const rows = await request('results?on_conflict=faculty_id,package_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: {
        ...row,
        faculty_id: facultyId,
        exam_draft_id: link?.remote_exam_id || null,
        exam_package_id: link?.remote_package_row_id || null,
      },
    }, fetchImpl);
    remote = Array.isArray(rows) ? rows[0] : rows;
  }
  db.prepare(`INSERT INTO supabase_results_pushes
      (local_exam_id,content_hash,remote_package_id)
    VALUES(?,?,?)
    ON CONFLICT(local_exam_id) DO UPDATE SET
      content_hash=excluded.content_hash,
      remote_package_id=excluded.remote_package_id,
      pushed_at=datetime('now')`)
    .run(examId, contentHash, pkg.package_id);
  return {
    package_id: pkg.package_id,
    summary: pkg.summary,
    already_pushed: false,
    remote_id: remote?.id || null,
    faculty_id: remote?.faculty_id || link?.faculty_id || c.facultyId || null,
  };
}

module.exports = {
  config, status, listPackages, pullAndImport, pushResults,
  ensureTables, getLink, portalAttempts, resultsContentHash,
  ensurePackageKey, clearPackageKeyCache, dedupePackages,
};
