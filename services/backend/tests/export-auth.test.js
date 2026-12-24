const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const walk = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));

test('results PDF/Excel export uses authenticated blob download, never token in URL', () => {
  const results = read('apps/teacher/src/pages/admin/Results.tsx');
  assert.match(results, /downloadAuthenticated\(\s*`\/results\/exam\/\$\{examId\}\/export\/\$\{type\}`/);
  assert.doesNotMatch(results, /window\.open\([^)]*export/);

  const client = read('apps/teacher/src/api/client.ts');
  assert.match(client, /export async function downloadAuthenticated/);
  assert.match(client, /api\.get\(path, \{ responseType: 'blob' \}\)/);
  // Bearer header comes from the shared interceptor.
  assert.match(client, /config\.headers\.Authorization = `Bearer \$\{token\}`/);
  assert.match(client, /content-disposition/i);
  assert.match(client, /URL\.createObjectURL\(blob\)/);
});

test('no teacher source puts the admin token in a URL query string', () => {
  for (const file of walk('apps/teacher/src').filter((f) => /\.(ts|tsx)$/.test(f))) {
    const src = read(file);
    assert.doesNotMatch(src, /[?&]token=\$\{/, `${file} leaks token in URL`);
    assert.doesNotMatch(src, /window\.open\(`\/api\//, `${file} opens a protected API URL directly`);
  }
  // Reports export had the same bug and uses the same helper.
  const reports = read('apps/teacher/src/pages/admin/Reports.tsx');
  assert.match(reports, /downloadAuthenticated\(`\/reports\/export\/excel\?type=\$\{type\}`/);
});

test('faculty portal submitted time treats naive lab timestamps as UTC', () => {
  const lib = read('apps/faculty-portal/src/lib/dateTime.ts');
  assert.match(lib, /naive \? `\$\{raw\.replace\(' ', 'T'\)\}Z` : raw/);
  const app = read('apps/faculty-portal/src/App.tsx');
  assert.match(app, /formatPackageDateTime\(a\.submitted_at\)/);
  assert.doesNotMatch(app, /new Date\(a\.submitted_at\)\.toLocaleString\(\)/);
  assert.match(app, /packageTimestampToIso\(a\.submitted_at\)/);

  // Behaviour check of the same rule (IST = UTC+5:30).
  const parse = (raw) => {
    const naive = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(raw);
    return new Date(naive ? `${raw.replace(' ', 'T')}Z` : raw);
  };
  assert.equal(parse('2026-12-24 11:38:00').toISOString(), '2026-12-24T11:38:00.000Z');
  assert.equal(parse('2026-12-24T11:38:00.000Z').toISOString(), '2026-12-24T11:38:00.000Z');
});
