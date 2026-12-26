const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', '..', '..', p), 'utf8');

const examTaking = () => read('apps/teacher/src/pages/student/ExamTaking.tsx');

test('pending autosave retries regardless of isOnline', () => {
  const t = examTaking();
  // The retry loop must not be gated on the browser online flag: on a
  // lab LAN it can report offline while the teacher PC is reachable,
  // and a failed save sets isOnline=false, stranding pending answers.
  assert.doesNotMatch(t, /if \(!session \|\| !isOnline \|\| paused\) return;/);
  assert.match(t, /if \(!session \|\| paused \|\| result \|\| resultHidden\) return;/);
  assert.match(t, /const interval = setInterval\(flushPending, 5000\);/);
});

test('stale=true autosave response is success, not a retry loop', () => {
  const t = examTaking();
  assert.match(t, /saveRes\.data\.saved === false && saveRes\.data\.stale !== true/);
  assert.doesNotMatch(t, /throw new Error\('stale'\)/);
});

test('terminal 400/403 autosave stops retrying and stays visible', () => {
  const t = examTaking();
  assert.match(t, /err\?\.response\?\.status === 400 \|\| err\?\.response\?\.status === 403/);
  assert.match(t, /setSaveBlocked\(err\.response\.data\?\.error/);
  assert.match(t, /setSaveStatus\('blocked'\)/);
  assert.match(t, /An answer could not be saved:/);
  assert.match(t, /It will not keep retrying/);
});

test('adaptive finalize clears the pending entry for the locked question', () => {
  const t = examTaking();
  const adaptive = t.slice(t.indexOf('const finalizeAdaptive'), t.indexOf('const handleSubmit ='));
  assert.match(adaptive, /delete pending\[q\.id\];/);
  assert.match(adaptive, /writePending\(pending\);/);
});

test('heartbeat attemptStatus for a finished attempt ends the exam screen', () => {
  const t = examTaking();
  assert.match(t, /res\.data\.attemptStatus/);
  assert.match(t, /attemptStatus !== 'in_progress'/);
  assert.match(t, /examEndedRef\.current = true;/);
  assert.match(t, /Your exam has ended\. Submitting your saved answers/);
});

test('StudentLogin clears the assignment token only on 403', () => {
  const t = read('apps/teacher/src/pages/StudentLogin.tsx');
  assert.match(t, /if \(err\?\.response\?\.status === 403\) \{\s*try \{ localStorage\.removeItem\('cbt_assignment_token'\); \} catch \{\}\s*\}/);
  // Exactly one clear site, and it is the 403-gated one above.
  assert.strictEqual((t.match(/removeItem\('cbt_assignment_token'\)/g) || []).length, 1);
});
