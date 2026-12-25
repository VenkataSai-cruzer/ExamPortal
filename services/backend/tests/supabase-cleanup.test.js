const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const migrationsDir = path.join(__dirname, '../../../supabase/migrations');
const cleanupName = '20261223500000_remove_old_online_system.sql';
const portalName = '20261224000000_faculty_portal.sql';
const cleanup = fs.readFileSync(path.join(migrationsDir, cleanupName), 'utf8');
// Strip SQL comments so assertions check actual statements, not prose:
// the migration comment mentions the blocked DELETE phrase by name.
const lower = cleanup.replace(/--.*$/gm, '').toLowerCase();

test('cleanup migration sorts before the Faculty Portal migration', () => {
  assert.ok(cleanupName < portalName,
    'db push must remove old tables before the portal recreates them');
  const files = fs.readdirSync(migrationsDir).sort();
  assert.ok(files.indexOf(cleanupName) < files.indexOf(portalName));
});

test('drops only old online student/SEB objects', () => {
  for (const table of ['sections', 'exam_questions', 'join_links',
    'attempts', 'answers', 'exam_events', 'certificates']) {
    assert.match(lower, new RegExp(`drop table if exists public\\.${table}\\s+cascade`));
  }
  assert.match(lower, /drop view if exists public\.faculty_storage_usage/);
  assert.match(lower, /drop function if exists public\.handle_new_faculty\(\)/);
  // Direct DELETE from storage.buckets is blocked by Supabase RLS; the
  // migration must not attempt it and instead notes Dashboard deletion.
  assert.doesNotMatch(lower, /^\s*delete\s+from\s+storage\.buckets/m);
  assert.match(cleanup, /Delete the faculty-files bucket via Dashboard/);
  for (const policy of ['faculty read own files', 'faculty upload own files',
    'faculty delete own files']) {
    assert.match(cleanup,
      new RegExp(`drop policy if exists "${policy}"\\s+on storage\\.objects`));
  }
});

test('never touches Auth users or portal tables', () => {
  assert.doesNotMatch(lower, /drop table[^;]*auth\.users/);
  assert.doesNotMatch(lower, /delete from auth\.users/);
  for (const table of ['classes', 'packages', 'results', 'lab_pairings']) {
    assert.doesNotMatch(lower, new RegExp(`drop table if exists public\\.${table}`));
  }
  // Shared-name tables are dropped only when the portal is absent and the
  // old schema marker column is present.
  assert.match(lower, /to_regclass\('public\.packages'\) is null/);
  assert.match(lower, /column_name = 'storage_quota_bytes'/);
});

test('guard aborts before any drop when old data remains', () => {
  const guardAt = lower.indexOf('raise exception');
  const firstDropAt = lower.indexOf('drop policy');
  assert.ok(guardAt > -1 && firstDropAt > guardAt,
    'row-count guard must run before the first destructive statement');
  assert.match(cleanup, /Old online data still present/);
  assert.match(cleanup, /Nothing was dropped/);
});
