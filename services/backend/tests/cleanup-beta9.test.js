const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('password Show/Hide is visible on login and settings', () => {
  assert.match(read('apps/teacher/src/pages/AdminLogin.tsx'), /showPassword \? 'Hide' : 'Show'/);
  const settings = read('apps/teacher/src/pages/admin/Settings.tsx');
  assert.strictEqual((settings.match(/<PasswordField/g) || []).length, 4);
  assert.match(read('apps/teacher/src/components/PasswordField.tsx'), /min-h-\[40px\]/);
});

test('student cannot close kiosk while waiting or on error, only after submit', () => {
  const src = read('apps/teacher/src/pages/student/ExamTaking.tsx');
  const waiting = src.slice(src.indexOf('if (waitingForRelease)'), src.indexOf('if (resultHidden)'));
  assert.doesNotMatch(waiting, /Done — close kiosk/);
  assert.match(src.slice(src.indexOf('if (resultHidden)')), /Done — close kiosk/);
});

test('descriptive Save marks lives in review modal, not regrade modal', () => {
  const src = read('apps/teacher/src/pages/admin/Results.tsx');
  const regrade = src.slice(src.indexOf('Correct Answer Key'), src.indexOf('Reset result'));
  assert.doesNotMatch(regrade, /Save marks/);
  assert.match(src.slice(src.indexOf('Attempt review')), /Save marks/);
});

test('installed version is honest, never hardcoded 1.0.0', () => {
  const src = read('services/backend/src/routes/releases.js');
  assert.doesNotMatch(src, /\|\| '1\.0\.0'/);
  assert.match(src, /require\('\.\.\/\.\.\/package\.json'\)\.version/);
});
