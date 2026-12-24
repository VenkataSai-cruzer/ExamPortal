const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('faculty portal Labs tab creates/revokes pairing, token shown once, hash only stored', () => {
  const app = read('apps/faculty-portal/src/App.tsx');
  const lib = read('apps/faculty-portal/src/lib/labPairing.ts');
  assert.match(app, /LabsSection/);
  assert.match(app, /Create pairing code/);
  assert.match(app, /shown only once/);
  assert.match(app, /Copy setup block/);
  assert.match(lib, /token_hash: await sha256Hex\(token\)/);
  assert.doesNotMatch(lib, /token:\s*token|raw_token/);
  assert.match(lib, /revoked_at/);
  assert.match(lib, /CBT_LAB_PAIRING_TOKEN=/);
});

test('lab guidance is 3 steps, no SQL for pairing', () => {
  const sync = read('apps/teacher/src/pages/admin/Sync.tsx');
  const docs = read('docs/FACULTY-PORTAL.md');
  assert.match(sync, /Faculty Portal → <strong>Labs<\/strong>/);
  assert.match(sync, /No SQL and no Supabase dashboard needed/);
  assert.doesNotMatch(sync, /CBT_SUPABASE_SERVICE_KEY/);
  assert.doesNotMatch(docs, /insert into public\.lab_pairings/);
});
