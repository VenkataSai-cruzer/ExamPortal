#!/usr/bin/env node
// Generate the faculty Google Sheets template workbook (.xlsx) for the
// Apps Script hybrid. Faculty upload it to their own Drive, open with
// Google Sheets, paste apps-script/Code.gs, deploy. Canonical class /
// subject codes are dropdowns from registry tabs — selected, never
// free-typed — so lab tally never breaks on spelling.
// Usage: node scripts/generate-apps-script-template.js [output.xlsx]
const path = require('path');
const ExcelJS = require(path.join(__dirname, '..', 'services', 'backend', 'node_modules', 'exceljs'));

const HEADERS = {
  Registry_Classes: ['canonical_code', 'canonical_name', 'aliases'],
  Registry_Subjects: ['canonical_code', 'canonical_name', 'aliases'],
  Students: ['registration_number', 'name', 'class_code', 'class_name'],
  Questions: ['subject_code', 'subject_name', 'class_code', 'class_name',
    'question_text', 'option_a', 'option_b', 'option_c', 'option_d',
    'correct_answer', 'difficulty', 'marks'],
  Exam_Draft: ['title', 'subject_code', 'class_code', 'duration_minutes',
    'questions_per_student', 'question_delivery', 'seating_mode',
    'pass_mark_percent', 'instructions'],
  Results: ['registration_number', 'name', 'class_code', 'subject_code',
    'exam_title', 'score', 'total', 'percentage', 'passed', 'submitted_at'],
};
const SEED = {
  Registry_Classes: [
    ['III-CSE-A', 'III CSE-A', '3 CSE A'],
    ['III-CSE-B', 'III CSE-B', '3 CSE B'],
    ['II-CSE-A', 'II CSE-A', '2 CSE A'],
  ],
  Registry_Subjects: [
    ['DATA-STRUCTURES', 'Data Structures', 'DSA'],
    ['DBMS', 'Database Management Systems', 'DBMS'],
    ['OPERATING-SYSTEMS', 'Operating Systems', 'OS'],
  ],
  Students: [['TEST001', 'Test Student', 'III-CSE-A', 'III CSE-A']],
  Questions: [['DATA-STRUCTURES', 'Data Structures', 'III-CSE-A', 'III CSE-A',
    'Which data structure uses LIFO?', 'Queue', 'Stack', 'Tree', 'Graph', 'B', 'easy', 1]],
  Exam_Draft: [['Data Structures — III CSE-A', 'DATA-STRUCTURES', 'III-CSE-A',
    60, 20, 'same', 'normal', 40, 'Read each question carefully.']],
};

async function generate(output) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Proctify';
  for (const [name, headers] of Object.entries(HEADERS)) {
    const ws = wb.addWorksheet(name);
    ws.addRow(headers);
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.columns = headers.map((h) => ({ width: Math.max(14, h.length + 2) }));
    for (const row of SEED[name] || []) ws.addRow(row);
  }
  const dropdown = (sheet, col, formula, rows = 2000) => {
    for (let r = 2; r <= rows; r++) {
      wb.getWorksheet(sheet).getCell(`${col}${r}`).dataValidation = {
        type: 'list', allowBlank: true, formulae: [formula],
        showErrorMessage: true,
        errorTitle: 'Select a canonical code',
        error: 'Choose from the registry dropdown so lab tally matches exactly.',
      };
    }
  };
  dropdown('Students', 'C', 'Registry_Classes!$A$2:$A$200');
  dropdown('Questions', 'A', 'Registry_Subjects!$A$2:$A$200', 5000);
  dropdown('Questions', 'C', 'Registry_Classes!$A$2:$A$200', 5000);
  dropdown('Questions', 'J', '"A,B,C,D"', 5000);
  dropdown('Questions', 'K', '"easy,medium,hard"', 5000);
  dropdown('Exam_Draft', 'B', 'Registry_Subjects!$A$2:$A$200', 50);
  dropdown('Exam_Draft', 'C', 'Registry_Classes!$A$2:$A$200', 50);
  dropdown('Exam_Draft', 'F', '"same,random"', 50);
  dropdown('Exam_Draft', 'G', '"normal,toast"', 50);
  const instructions = wb.addWorksheet('Instructions', { state: 'visible' });
  instructions.columns = [{ width: 110 }];
  [
    'PROCTIFY — FACULTY TEMPLATE (Google Apps Script hybrid)',
    '1. Upload this file to YOUR Google Drive, open with Google Sheets.',
    '2. Extensions > Apps Script, paste apps-script/Code.gs, set Script Properties',
    '   PROCTIFY_PAIRING_KEY and PROCTIFY_PACKAGE_KEY (see docs/APPS-SCRIPT-DRIVE-HYBRID.md).',
    '3. Fill Students / Questions / one Exam_Draft row. Always select class/subject',
    '   codes from dropdowns — never type variants.',
    '4. Proctify menu > Validate draft > Publish package to Drive.',
    '5. Lab server pulls the package, auto-seats, runs exam offline in lab kiosk.',
    '6. Results return to the Results tab + your Drive. No online student mode.',
  ].forEach((line) => instructions.addRow([line]));
  await wb.xlsx.writeFile(output);
  return output;
}
if (require.main === module) {
  const output = process.argv[2]
    || path.join(__dirname, '..', 'apps', 'apps-script', 'Proctify-Faculty-Template.xlsx');
  generate(output).then((f) => console.log(`Template written: ${f}`))
    .catch((e) => { console.error(e); process.exit(1); });
}
module.exports = { generate, HEADERS };
