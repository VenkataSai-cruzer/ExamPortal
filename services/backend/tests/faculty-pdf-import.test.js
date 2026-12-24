const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, '../../..', p), 'utf8');

// Faculty Portal must really accept PDF (dashboard promises CSV/Excel/PDF),
// with editable preview before save — same as CSV/Excel and the lab backend.
test('faculty import: PDF students/questions with preview, scanned refused', () => {
  const lib = read('apps/faculty-portal/src/lib/imports.ts');
  const panel = read('apps/faculty-portal/src/components/ImportPanel.tsx');
  const app = read('apps/faculty-portal/src/App.tsx');
  const pkg = JSON.parse(read('apps/faculty-portal/package.json'));

  assert.ok(pkg.dependencies['pdfjs-dist'], 'pdfjs-dist dependency present');
  assert.match(lib, /export function parsePdfLines/);
  assert.match(lib, /await import\('pdfjs-dist'\)/, 'pdf.js lazy-loaded only for PDF');
  assert.match(lib, /\\.pdf\$\/\.test\(name\)/, 'parseImportFile handles .pdf');
  assert.match(lib, /scanned or '\s*\n?\s*\+ 'image-only|scanned or /);
  assert.match(lib, /OCR is not supported/);
  // Student layout: Class heading + REG Name; question layout: MCQ + Answer.
  assert.match(lib, /class_code: cls \? slugCode\(cls\)/);
  assert.match(lib, /subject_code: subject \? slugCode\(subject\)/);
  assert.match(panel, /accept="[^"]*\.pdf"/, 'file picker accepts PDF');
  assert.match(panel, /Choose CSV \/ Excel \/ PDF file/);
  assert.match(app, /Upload CSV, Excel or PDF, review the preview, then save/);
  assert.match(app, /Import CSV \/ Excel \/ PDF/);
});
