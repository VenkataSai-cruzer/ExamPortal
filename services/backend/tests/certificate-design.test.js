const test = require('node:test');
const assert = require('node:assert');
const { buildCertificatePdf } = require('../src/utils/certificatePdf');

async function pdfText(buf) {
  const { PDFParse } = require('pdf-parse');
  const parser = new PDFParse({ data: buf });
  try {
    return await parser.getText();
  } finally {
    await parser.destroy().catch(() => {});
  }
}

const base = {
  cert: { certificate_number: 'CERT-1', issued_at: new Date().toISOString(), score: 184, total_questions: 200, percentage: 92, passed: 1, status: 'issued', issuer_name: 'Dr. K. Rao', issuer_designation: 'Principal', class_rank: 1 },
  student: { surname: 'Ananya', first_name: 'Sharma', admission_number: '2026CS042', class_name: 'III Year' },
  exam: { title: 'DBMS Mid Semester Examination', subject_name: 'Computer Science' },
  admin: { school_name: 'Sri Sai Institute of Technology' },
  verifyUrl: 'https://example.test/verify/CERT-1',
  template: null,
};

test('uploaded institutional certificate design renders one page with its fields', async () => {
  const buf = await buildCertificatePdf(base);
  assert.ok(buf.length > 3000);
  assert.strictEqual(buf.slice(0, 4).toString(), '%PDF');
  const { text, total } = await pdfText(buf);
  assert.strictEqual(total, 1, 'certificate is exactly one page');
  for (const expected of [
    'SRI SAI INSTITUTE OF TECHNOLOGY',
    'Certificate of Achievement',
    'Ananya Sharma',
    'Registered No: 2026CS042',
    'DBMS Mid Semester Examination',
    '184 / 200',
    '92%',
    'A+',
    '#1',
    'Class Teacher',
    'Principal',
    'Certificate ID: CERT-1',
    'Scan to verify',
  ]) {
    assert.ok(text.replace(/\s+/g, '').includes(expected.replace(/\s+/g, '')), `certificate contains "${expected}"`);
  }
});

test('long names and titles still render on one page', async () => {
  const buf = await buildCertificatePdf({
    ...base,
    cert: { ...base.cert, issuer_name: 'Dr. Very Long Issuer Name Here', class_rank: null },
    student: { surname: 'Chintapalli', first_name: 'Venkata Sai Durga Prasad Sharma', other_name: 'Extra Longname', admission_number: '23331A0534', class_name: 'III CSE-A' },
    exam: { title: 'Advanced Data Structures and Algorithms Mid Semester Examination - December 2026', subject_name: 'Data Structures' },
    admin: { school_name: 'MVGR College of Engineering (Autonomous), Vizianagaram' },
  });
  const { text, total } = await pdfText(buf);
  assert.strictEqual(total, 1);
  assert.ok(text.replace(/\s+/g, ' ').includes('Chintapalli Venkata Sai Durga Prasad Sharma Extra Longname'));
});

test('teacher-edited body template is honoured', async () => {
  const buf = await buildCertificatePdf({
    ...base,
    template: { body_template: 'Awarded to {{recipient_name}} for outstanding work in {{subject_name}}.' },
  });
  const { text, total } = await pdfText(buf);
  assert.strictEqual(total, 1);
  assert.ok(text.includes('Awarded to Ananya Sharma for outstanding work in Computer Science.'));
});
