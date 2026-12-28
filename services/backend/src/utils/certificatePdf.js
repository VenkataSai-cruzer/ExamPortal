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
  const docOpts = { size: 'A4', layout: 'landscape', margin: 36 };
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
  const bodyTemplate = tpl.body_template || 'This is to certify that {{recipient_name}} has successfully passed {{exam_name}} with {{marks}} marks. Issued on {{issue_date}}.';
  const bodyText = substitute(bodyTemplate, vars);
  const footerText = substitute(tpl.footer_text || 'This certificate is digitally verifiable on the local network. No internet access is required.', vars);

  // Uploaded institutional design: cream, navy + gold, serif.
  // A template accent colour recolours the navy elements.
  const NAVY = /^#[0-9a-f]{6}$/i.test(tpl.accent_color || '') ? tpl.accent_color : '#1b2a4a';
  const GOLD = '#b8912f';
  const CREAM = '#faf6ec';
  const W = doc.page.width;
  const H = doc.page.height;
  const cx = W / 2;
  const serif = 'Times-Roman';
  const serifB = 'Times-Bold';
  const sans = 'Helvetica';
  const sansB = 'Helvetica-Bold';

  doc.rect(0, 0, W, H).fill(CREAM);
  const bgBuf = logoBuffer(tpl.background_image);
  if (bgBuf) { try { doc.image(bgBuf, 0, 0, { width: W, height: H }); } catch (e) {} }
  // side navy bars + double border
  doc.rect(0, 0, 10, H).fill(NAVY);
  doc.rect(W - 10, 0, 10, H).fill(NAVY);
  doc.lineWidth(2).strokeColor(NAVY).rect(24, 24, W - 48, H - 48).stroke();
  doc.lineWidth(0.8).strokeColor(GOLD).rect(31, 31, W - 62, H - 62).stroke();
  const diamond = (x, y, r, color) => {
    doc.save().moveTo(x, y - r).lineTo(x + r, y).lineTo(x, y + r).lineTo(x - r, y).closePath().fill(color).restore();
  };
  [[31,31],[W-31,31],[31,H-31],[W-31,H-31]].forEach(([x,y]) => diamond(x, y, 6, GOLD));

  // Single centred line that shrinks to fit: long institution, student
  // or exam names must never wrap onto the lines below them.
  const center = (text, y, font, size, color, opts = {}) => {
    const maxW = W - 120;
    let s = size;
    doc.font(font);
    while (s > 9) {
      doc.fontSize(s);
      const w = doc.widthOfString(String(text)) + (opts.characterSpacing || 0) * Math.max(0, String(text).length - 1);
      if (w <= maxW) break;
      s -= 0.5;
    }
    doc.font(font).fontSize(s).fillColor(color)
      .text(text, 60, y, { width: maxW, align: 'center', lineBreak: false, ...opts });
  };
  const displayFont = fontName !== 'Helvetica' ? fontName : serifB;
  const rule = (y, half, color = GOLD) => {
    doc.lineWidth(1).strokeColor(color).moveTo(cx - half, y).lineTo(cx - 10, y).stroke();
    doc.lineWidth(1).strokeColor(color).moveTo(cx + 10, y).lineTo(cx + half, y).stroke();
    diamond(cx, y, 5, GOLD);
  };

  if (logo) { try { doc.image(logo, cx - 26, 42, { width: 52 }); } catch (e) {} }
  center(schoolName.toUpperCase(), logo ? 100 : 58, sansB, 15, NAVY, { characterSpacing: 2.5 });
  center(tpl.tagline || 'Excellence in Education', (logo ? 100 : 58) + 22, 'Times-Italic', 10.5, '#6b7280');
  rule((logo ? 100 : 58) + 46, 190);

  const titleY = logo ? 168 : 126;
  center(titleText === 'CERTIFICATE OF ACHIEVEMENT' ? 'Certificate of Achievement' : titleText, titleY, displayFont, 34, NAVY);
  center('This is to certify that', titleY + 48, 'Times-Italic', 12, '#6b7280');
  center(fullName, titleY + 68, displayFont, 30, '#24406e');
  rule(titleY + 112, 150);

  const meta = [
    `Registered No: ${student.admission_number}`,
    student.class_name ? `Class: ${student.class_name}` : null,
    exam.subject_name ? exam.subject_name : null,
  ].filter(Boolean).join('   |   ');
  center(meta, titleY + 124, sans, 10, '#6b7280');
  // A teacher-edited body template replaces the fixed completion lines;
  // the shipped defaults keep the design's own wording.
  const DEFAULT_BODIES = new Set([
    'This is to certify that {{recipient_name}} has successfully passed {{exam_name}} with {{marks}} marks. Issued on {{issue_date}}.',
    'This is to certify that {{recipient_name}} has successfully passed {{exam_name}} ({{subject_name}}) with {{marks}} marks. Issued on {{issue_date}}.',
  ]);
  if (tpl.body_template && !DEFAULT_BODIES.has(tpl.body_template.trim())) {
    doc.font(serif).fontSize(12).fillColor('#374151')
      .text(bodyText, 100, titleY + 146, { width: W - 200, align: 'center', height: 44, ellipsis: true });
  } else {
    center('has successfully completed the examination', titleY + 148, serif, 12, '#374151');
    center(exam.title, titleY + 168, displayFont, 16, NAVY);
  }

  // Score boxes
  const pct = Number(cert.percentage) || 0;
  const letter = pct >= 90 ? 'A+' : pct >= 80 ? 'A' : pct >= 70 ? 'B' : pct >= 60 ? 'C' : pct >= 50 ? 'D' : pct >= 40 ? 'E' : 'F';
  const boxes = [
    ['SCORE', marks],
    ['PERCENTAGE', `${pct}%`],
    ['GRADE', letter],
    ['CLASS RANK', cert.class_rank ? `#${cert.class_rank}` : '—'],
  ];
  const boxW = 132, boxH = 52, gap = 16;
  const totalW = boxes.length * boxW + (boxes.length - 1) * gap;
  let bx = cx - totalW / 2;
  const by = titleY + 200;
  boxes.forEach(([label, value]) => {
    doc.rect(bx, by, boxW, boxH).fill('#ffffff');
    doc.lineWidth(0.8).strokeColor(GOLD).rect(bx, by, boxW, boxH).stroke();
    doc.rect(bx, by, boxW, 4).fill(NAVY);
    doc.font(sans).fontSize(8).fillColor('#6b7280').text(label, bx, by + 12, { width: boxW, align: 'center', characterSpacing: 1 });
    doc.font(sansB).fontSize(16).fillColor(NAVY).text(String(value), bx, by + 26, { width: boxW, align: 'center' });
    bx += boxW + gap;
  });

  // Signatures + seal
  const sigY = H - 118;
  const sealBuf = logoBuffer(tpl.seal_image);
  if (sealBuf) {
    try { doc.image(sealBuf, cx - 32, sigY - 34, { width: 64 }); } catch (e) {}
  } else {
    // gold rosette seal with star and navy ribbons
    doc.save();
    doc.moveTo(cx - 18, sigY + 8).lineTo(cx - 30, sigY + 46).lineTo(cx - 12, sigY + 38).lineTo(cx - 4, sigY + 48).lineTo(cx - 2, sigY + 10).closePath().fill(NAVY);
    doc.moveTo(cx + 18, sigY + 8).lineTo(cx + 30, sigY + 46).lineTo(cx + 12, sigY + 38).lineTo(cx + 4, sigY + 48).lineTo(cx + 2, sigY + 10).closePath().fill(NAVY);
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      doc.circle(cx + Math.cos(a) * 26, sigY - 14 + Math.sin(a) * 26, 7).fill('#d4af37');
    }
    doc.circle(cx, sigY - 14, 27).fill('#e8c766');
    doc.circle(cx, sigY - 14, 21).fill('#f3dd9a');
    doc.lineWidth(1).strokeColor(GOLD).circle(cx, sigY - 14, 21).stroke();
    // star
    doc.save().translate(cx, sigY - 14);
    let star = doc.moveTo(0, -13);
    for (let i = 1; i < 10; i++) {
      const r = i % 2 ? 5.5 : 13;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      star = star.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    star.closePath().fill(NAVY);
    doc.restore().restore();
  }

  const sigImg = logoBuffer(tpl.signature_image);
  if (sigImg) { try { doc.image(sigImg, W - 300, sigY - 42, { width: 120 }); } catch (e) {} }
  const sigLine = (x, name, role) => {
    if (name) {
      let s = 13;
      doc.font('Times-Italic');
      while (s > 8 && doc.fontSize(s).widthOfString(name) > 190) s -= 0.5;
      doc.font('Times-Italic').fontSize(s).fillColor('#24406e')
        .text(name, x, sigY - 22, { width: 190, align: 'center', lineBreak: false });
    }
    doc.lineWidth(1).strokeColor(NAVY).moveTo(x, sigY).lineTo(x + 190, sigY).stroke();
    doc.font(sans).fontSize(9.5).fillColor('#6b7280').text(role, x, sigY + 7, { width: 190, align: 'center' });
  };
  sigLine(90, '', 'Class Teacher');
  sigLine(W - 310, issuerName, issuerDesignation === 'Administrator' ? 'Principal' : issuerDesignation);

  // Footer: date/id left, generated center, QR right
  doc.font(sans).fontSize(8.5).fillColor('#6b7280')
    .text(`Date of issue: ${issueDate}`, 48, H - 62)
    .text(`Certificate ID: ${cert.certificate_number}`, 48, H - 50);
  center(footerText && tpl.footer_text ? footerText : 'Generated by Proctify system', H - 56, sans, 8.5, '#6b7280');
  try {
    const qrBuffer = await QRCode.toBuffer(verifyUrl, { width: 110, margin: 1 });
    doc.image(qrBuffer, W - 118, H - 132, { width: 66 });
    doc.font(sans).fontSize(7.5).fillColor('#6b7280').text('Scan to verify', W - 118, H - 62, { width: 66, align: 'center' });
  } catch (err) { console.error('QR render failed:', err.message); }

  if (cert.status === 'revoked') {
    doc.save();
    doc.rotate(-30, { origin: [cx, H / 2] });
    doc.font(sansB).fontSize(60).fillColor('red').opacity(0.15)
      .text('REVOKED', cx - 150, H / 2 - 30, { width: 300, align: 'center' });
    doc.restore(); doc.opacity(1);
  }

  doc.end();
  return finished;
}

module.exports = { buildCertificatePdf, logoBuffer, validateTemplatePlaceholders, ALLOWED_PLACEHOLDERS, substitute };
