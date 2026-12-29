const { test } = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..', '..', '..');
test('env loads from backend folder regardless of cwd', () => {
  const s = fs.readFileSync(path.join(root,'services/backend/src/server.js'),'utf8');
  assert.match(s, /dotenv'\)\.config\(\{ path: require\('path'\)\.join\(__dirname, '\.\.', '\.env'\) \}\)/);
});
test('status requires pairing code, no env vars', () => {
  const keep={...process.env}; delete process.env.CBT_SUPABASE_URL; delete process.env.CBT_LAB_PAIRING_TOKEN; delete process.env.CBT_SUPABASE_SERVICE_KEY; delete process.env.CBT_SYNC_PACKAGE_KEY;
  delete require.cache[require.resolve('../src/services/supabaseSync')];
  const st=require('../src/services/supabaseSync').status();
  assert.deepEqual(st.missing,[]); assert.equal(st.pairing_code_required,true);
  Object.assign(process.env,keep);
});
test('stale cert deep-link cannot pin empty exam', () => {
  const s=fs.readFileSync(path.join(root,'apps/teacher/src/pages/admin/Certificates.tsx'),'utf8');
  assert.match(s,/setExamId\(list\.some\(\(e\) => String\(e\.id\) === deepLinkId\.current\) \? deepLinkId\.current : fallback\)/);
});
