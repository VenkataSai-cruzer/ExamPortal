const { test } = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('certificates default cannot be pinned by stale URL', () => {
  const s = read('apps/teacher/src/pages/admin/Certificates.tsx');
  assert.match(s, /const \[examId, setExamId\] = useState\(''\)/);
  assert.match(s, /setExamId\(list\.some\(\(e\) => String\(e\.id\) === deepLinkId\.current\) \? deepLinkId\.current : fallback\)/);
  assert.match(s, /if \(manuallySelected\.current \|\| deepLinkId\.current\) setSearchParams/);
});

test('hybrid loading chips neutral and stale replies ignored', () => {
  const s = read('apps/teacher/src/pages/admin/Sync.tsx');
  assert.match(s, /const done = !initialLoading/);
  assert.match(s, /checking…/);
  assert.match(s, /seq !== supabaseSeq\.current/);
  assert.match(s, /readinessTarget\.current !== String\(id\)/);
  assert.match(s, /loadReadiness\(shownExamId, true\)/);
});

test('signature failure gives exact package-key guidance', () => {
  process.env.CBT_SYNC_PACKAGE_KEY = 'a'.repeat(64);
  delete require.cache[require.resolve('../src/services/hybridSync')];
  const svc = require('../src/services/hybridSync');
  const payload = { format: 'proctify-sync-v1', package_id: 'p1', kind: 'exam' };
  const checksum = svc.sha(payload);
  const wrongKey = Buffer.from('b'.repeat(64), 'hex');
  const signature = crypto.createHmac('sha256', wrongKey)
    .update(svc.canonical({ ...payload, checksum })).digest('base64url');
  assert.throws(
    () => svc.verifyPackage({ ...payload, checksum, signature_alg: 'HMAC-SHA256', signature }),
    /same package key as CBT_SYNC_PACKAGE_KEY in services\/backend\/\.env.*restart Proctify.*publish again and pull/s,
  );
  const sync = read('apps/teacher/src/pages/admin/Sync.tsx');
  assert.match(sync, /\^CBT_\[A-Z_\]\+\$/); // guidance variable name not masked
});
