const fs = require('fs');
const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const { formatLocalDate } = require('./dateTime');

const ALLOWED_PLACEHOLDERS = new Set([
  'recipient_name', 'course_title', 'subject_name', 'exam_name', 'issue_date',
  'certificate_id', 'institution_name', 'grade', 'marks', 'admission_number',
]);

function validateTemplatePlaceholders(text) {
  if (!text) return [];
  const found = [];
  const re = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (!ALLOWED_PLACEHOLDERS.has(m[1])) found.push(m[1]);
  }
  return found;
}

function substitute(text, vars) {
  if (!text) return text;
  return text.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key) => {
    if (Object.prototype.hasOwnProperty.call(vars, key)) return String(vars[key] ?? '');
    return match;
  });
}

function logoBuffer(logo) {
  if (!logo) return null;
  try {
    if (String(logo).startsWith('data:')) {
      const parts = String(logo).split(',');
      if (parts.length < 2) return null;
      return Buffer.from(parts[1], 'base64');
    }
    if (fs.existsSync(logo)) {
      return fs.readFileSync(logo);
    }
  } catch (err) {
    console.error('Logo load failed:', err.message);
  }
  return null;
}

async function buildCertificatePdf({ cert, student, exam, admin, verifyUrl, template }) {
  const tpl = template || {};
  const docOpts = { size: 'A4', margin: 50 };
  const doc = new PDFDocument(docOpts);
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));

  const finished = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const schoolName = (admin && admin.school_name) || 'CBT Examination System';
  const issuerName = cert.issuer_name || (admin && admin.full_name) || 'Administrator';
  const issuerDesignation = cert.issuer_designation || (admin && admin.role) || 'Administrator';
  const logoSrc = tpl.logo_override || (admin && admin.school_logo);
  const logo = logoBuffer(logoSrc);

  // Font handling
  let fontName = 'Helvetica';
  const ff = tpl.font_family || 'Helvetica';
  if (ff && /\.(ttf|otf)$/i.test(ff) && fs.existsSync(ff)) {
    try {
      doc.registerFont('CustomFont', ff);
      fontName = 'CustomFont';
    } catch (e) {
      console.error('Font register failed:', e.message);
    }
  } else if (['Helvetica', 'Times-Roman', 'Courier', 'Times-Bold', 'Helvetica-Bold'].includes(ff)) {
    fontName = ff;
  }

  const accent = tpl.accent_color || '#1e3a8a';
  const fullName = [student.surname, student.first_name, student.other_name].filter(Boolean).join(' ');
  // issued_at is UTC in the DB; the printed issue date is local.
  const issueDate = formatLocalDate(cert.issued_at);
  const grade = cert.passed ? 'PASS' : 'FAIL';
  const marks = `${cert.score} / ${cert.total_questions}`;

  const vars = {
    recipient_name: fullName,
    course_title: exam.title,
    subject_name: exam.subject_name || '-',
    exam_name: exam.title,
    issue_date: issueDate,
    certificate_id: cert.certificate_number,
    institution_name: schoolName,
    grade,
    marks,
    admission_number: student.admission_number,
  };

  const titleText = substitute(tpl.title_text || 'CERTIFICATE OF ACHIEVEMENT', vars);
  const bodyTemplate = tpl.body_template || 'This is to certify that {{recipient_name}} has successfully passed {{exam_name}} ({{subject_name}}) with {{marks}} marks. Issued on {{issue_date}}.';
  const bodyText = substitute(bodyTemplate, vars);
  const footerText = substitute(tpl.footer_text || 'This certificate is digitally verifiable on the local network. No internet access is required.', vars);

  // Background image
  const bgBuf = logoBuffer(tpl.background_image);
  if (bgBuf) {
    try {
      doc.image(bgBuf, 0, 0, { width: doc.page.width, height: doc.page.height });
    } catch (e) {
      console.error('Background render failed:', e.message);
    }
  }

  // Header
  if (logo) {
    try {
      doc.image(logo, (doc.page.width - 80) / 2, 40, { width: 80 });
      doc.moveDown(4);
    } catch (err) {
      console.error('Logo render failed:', err.message);
    }
  }

  doc.font(fontName).fontSize(12).fillColor(accent).text(schoolName, { align: 'center' });
  doc.moveDown(0.3);
  doc.font(fontName).fontSize(20).fillColor('#0f172a').text(titleText, { align: 'center' });
  doc.moveDown(0.2);
  doc.font(fontName).fontSize(10).fillColor('#475569').text('This is to certify that', { align: 'center' });
  doc.moveDown(0.8);

  // Student name
  doc.font(fontName).fontSize(18).fillColor('#0f172a').text(fullName, { align: 'center' });
  doc.font(fontName).fontSize(10).fillColor('#475569').text(`Admission / Registration No.: ${student.admission_number}`, { align: 'center' });
  doc.moveDown(0.8);

  // Body
  doc.font(fontName).fontSize(11).fillColor('#1e293b').text(bodyText, { align: 'center' });
  doc.moveDown(1);

  // Details table
  const details = [
    ['Examination', exam.title],
    ['Subject', exam.subject_name || '-'],
    ['Examination Date', exam.scheduled_date],
    ['Score', marks],
    ['Percentage', `${cert.percentage}%`],
    ['Result', grade],
    ['Certificate No.', cert.certificate_number],
    ['Issue Date', issueDate],
  ];
  if (cert.signing_key_id) {
    details.push(['Digital Signature', `Ed25519 · key ${cert.signing_key_id}`]);
  }
  const labelX = 80;
  const valueX = 230;
  let y = doc.y;
  details.forEach(([label, value]) => {
    doc.font(fontName).fontSize(10).fillColor('#475569').text(label, labelX, y, { width: 140 });
    doc.font(fontName).fontSize(10).fillColor('#0f172a').text(String(value), valueX, y, { width: 300 });
    y += 18;
  });
  doc.y = y + 6;

  // Seal image
  const sealBuf = logoBuffer(tpl.seal_image);
  if (sealBuf) {
    try {
      doc.image(sealBuf, doc.page.width - 200, doc.y - 40, { width: 60 });
    } catch (e) {
      console.error('Seal render failed:', e.message);
    }
  }

  // Revoked watermark
  if (cert.status === 'revoked') {
    doc.save();
    doc.rotate(-30, { origin: [doc.page.width / 2, doc.page.height / 2] });
    doc.fontSize(60).fillColor('red').opacity(0.15).text('REVOKED', doc.page.width / 2 - 120, doc.page.height / 2, { align: 'center' });
    doc.restore();
    doc.opacity(1);
  }

  // QR code
  try {
    const qrBuffer = await QRCode.toBuffer(verifyUrl, { width: 110, margin: 1 });
    const qrX = doc.page.width - 160;
    const qrY = doc.page.height - 200;
    doc.image(qrBuffer, qrX, qrY, { width: 110 });
    doc.font(fontName).fontSize(8).fillColor('#475569').text('Scan to verify', qrX, qrY + 112, { width: 110, align: 'center' });
  } catch (err) {
    console.error('QR render failed:', err.message);
  }

  // Signature
  const sigImg = logoBuffer(tpl.signature_image);
  const sigY = doc.page.height - 160;
  if (sigImg) {
    try {
      doc.image(sigImg, 80, sigY - 40, { width: 120 });
    } catch (e) {
      console.error('Signature render failed:', e.message);
    }
  }
  doc.font(fontName).fontSize(10).fillColor('#0f172a').text('______________________________', 80, sigY);
  doc.font(fontName).fontSize(10).fillColor('#0f172a').text(issuerName, 80, sigY + 16);
  doc.font(fontName).fontSize(9).fillColor('#475569').text(issuerDesignation, 80, sigY + 30);

  doc.font(fontName).fontSize(8).fillColor('#94a3b8').text(
    footerText,
    50,
    doc.page.height - 40,
    { align: 'center', width: doc.page.width - 100 }
  );

  doc.end();
  return finished;
}

module.exports = { buildCertificatePdf, logoBuffer, validateTemplatePlaceholders, ALLOWED_PLACEHOLDERS, substitute };
