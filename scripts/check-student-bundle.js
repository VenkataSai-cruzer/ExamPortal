// Fails if the student bundle accidentally contains the admin app.
// Regression guard: build:student once shipped the admin bundle on a
// fresh clone because VITE_STUDENT_ONLY had no committed .env.student.
const fs = require('fs');
const path = require('path');

const assetsDir = path.join(__dirname, '..', 'apps', 'teacher', 'dist-student', 'assets');
if (!fs.existsSync(assetsDir)) {
  console.error('dist-student not found. Run: cd apps/teacher && npm run build:student');
  process.exit(1);
}
const js = fs.readdirSync(assetsDir)
  .filter((f) => f.endsWith('.js'))
  .map((f) => fs.readFileSync(path.join(assetsDir, f), 'utf8'))
  .join('\n');

const mustContain = ['student/login'];
const mustNotContain = ['Admin Login', 'System Updates'];
let failed = false;
for (const s of mustContain) {
  if (!js.includes(s)) { console.error(`Student bundle is missing "${s}"`); failed = true; }
}
for (const s of mustNotContain) {
  if (js.includes(s)) { console.error(`Student bundle must not contain admin UI: "${s}"`); failed = true; }
}
if (failed) process.exit(1);
console.log('Student bundle check passed.');
