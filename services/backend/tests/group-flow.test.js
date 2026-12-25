const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, '../../..', p), 'utf8');

test('Teacher: questions subject-first, students class-first, import target first', () => {
  const q = read('apps/teacher/src/pages/admin/Questions.tsx');
  const s = read('apps/teacher/src/pages/admin/Students.tsx');
  const imp = read('apps/teacher/src/components/ImportPreview.tsx');
  assert.match(q, /Step 1 · Choose subject for this import/);
  assert.match(q, /aria-label="Subject"/);
  assert.match(q, /subjectTouched/); // defaults to first subject, All is a choice
  assert.match(s, /Step 1 · Choose class \/ section for this import/);
  assert.match(s, /aria-label="Class"/);
  assert.match(s, /classTouched/);
  assert.match(imp, /targetName/);
  assert.match(imp, /Step 2 · Import/);
});

test('Teacher exam Class→Subject→count; seating Advanced only', () => {
  const w = read('apps/teacher/src/pages/admin/ExamCreationWizard.tsx');
  assert.ok(w.indexOf('Step 1 · Class') < w.indexOf('Step 2 · Subject'));
  assert.ok(w.indexOf('Step 2 · Subject') < w.indexOf('Step 3 · Questions per student'));
  assert.match(w, /Advanced: seating \(optional\)/);
  assert.doesNotMatch(w, /Set up seating/);
  const exams = read('apps/teacher/src/pages/admin/Exams.tsx');
  assert.match(exams, /Advanced · Seating/);
  assert.doesNotMatch(exams, /Next: Seating Plans/);
});

test('Faculty: same subject/class-first flow and exam order', () => {
  const app = read('apps/faculty-portal/src/App.tsx');
  const panel = read('apps/faculty-portal/src/components/ImportPanel.tsx');
  assert.match(app, /Step 1 · Choose class for this import/);
  assert.match(app, /Step 1 · Choose subject for this import/);
  assert.match(app, /aria-label="Class"/);
  assert.match(app, /aria-label="Subject"/);
  assert.ok(app.indexOf('Step 1 · Class *') < app.indexOf('Step 2 · Subject *'));
  assert.ok(app.indexOf('Step 2 · Subject *') < app.indexOf('Step 3 · Questions per student'));
  assert.match(panel, /targetCode/);
  assert.match(panel, /Step 2 ·/);
});
