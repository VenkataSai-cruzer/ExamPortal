const express = require('express');
const crypto = require('crypto');
const archiver = require('archiver');
const db = require('../db/db');
const { requireAdmin, requireFacultyScope } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { buildCertificatePdf } = require('../utils/certificatePdf');
const { getPrimaryLocalIP } = require('../utils/network');
const { signCertificate } = require('../utils/certSigning');
const { requireExamAccess, subjectFilter, canAccessSubject } = require('../utils/facultyScope');
const { localDateString } = require('../utils/dateTime');
function certExamAllowed(req,res,examId){const e=db.prepare('SELECT * FROM exams WHERE id=?').get(examId);if(!e){res.status(404).json({error:'Exam not found.'});return false;}return requireExamAccess(req,res,e);}

const router = express.Router();
router.use(requireAdmin);

function getBaseUrl() {
  if (process.env.CBT_PUBLIC_URL) return String(process.env.CBT_PUBLIC_URL).replace(/\/+$/, '');
  const ip = getPrimaryLocalIP();
  const port = process.env.PORT || 3000;
  return `http://${ip}:${port}`;
}

function generateCertNumber() {
  let num;
  do {
    const rand = crypto.randomBytes(10).toString('hex').toUpperCase();
    const date = localDateString().replace(/-/g, '');
    num = `CERT-${date}-${rand}`;
  } while (db.prepare('SELECT 1 FROM certificates WHERE certificate_number = ?').get(num));
  return num;
}

function getAdmin(adminId) {
  return db.prepare('SELECT * FROM admin WHERE id = ?').get(adminId) ||
    db.prepare('SELECT * FROM admin ORDER BY id ASC LIMIT 1').get();
}

function getAttempt(attemptId) {
  return db.prepare('SELECT * FROM exam_attempts WHERE id = ?').get(attemptId);
}

function getActiveTemplate(exam) {
  // Prefer active template matching exam type; fall back to any active template.
  let t = db.prepare("SELECT * FROM certificate_templates WHERE is_active = 1 AND exam_type IS NOT NULL AND exam_type = ? LIMIT 1").get(exam && exam.subject_name);
  if (!t) t = db.prepare("SELECT * FROM certificate_templates WHERE is_active = 1 AND (exam_type IS NULL OR exam_type = '') LIMIT 1").get();
  if (!t) t = db.prepare("SELECT * FROM certificate_templates WHERE is_active = 1 LIMIT 1").get();
  return t || null;
}

async function issueForAttempt(attempt, exam, admin, opts) {
  const student = db.prepare('SELECT st.*, c.name as class_name FROM students st LEFT JOIN classes c ON c.id = st.class_id WHERE st.id = ?').get(attempt.student_id);
  if (!student) return { ok: false, reason: 'Student not found' };
  if (attempt.status !== 'submitted' && attempt.status !== 'auto_submitted') {
    return { ok: false, reason: 'Attempt not submitted' };
  }
  // Descriptive answers must be marked first: the current score is
  // provisional and a signed certificate must carry the final one.
  if (attempt.marking_status === 'pending') {
    return { ok: false, pendingMarking: true, reason: 'Manual marking pending — mark descriptive answers in Results first' };
  }
  if (!attempt.passed) return { ok: false, reason: 'Student did not pass' };
  if (exam.is_practice) return { ok: false, reason: 'Practice exam — certificates are not issued' };

  const existing = db.prepare("SELECT * FROM certificates WHERE attempt_id = ? AND status = 'issued'").get(attempt.id);
  if (existing && !opts.regenerate) {
    return { ok: true, skipped: true, certId: existing.id, certNumber: existing.certificate_number, reason: 'Already issued' };
  }
  if (existing && opts.regenerate) {
    db.prepare("UPDATE certificates SET status = 'revoked', revoked_at = datetime('now'), revoke_reason = 'reissued' WHERE id = ?").run(existing.id);
  }

  const template = opts.template || getActiveTemplate(exam);
  const templateId = template ? template.id : null;
  const certNumber = generateCertNumber();
  const issuerName = opts.issuerName || admin.full_name;
  const issuerDesignation = opts.issuerDesignation || admin.role || 'Administrator';
  // Sign the certificate's key fields so later edits break verification.
  const signed = signCertificate({
    certificate_number: certNumber,
    admission_number: student.admission_number,
    student_name: [student.surname, student.first_name, student.other_name].filter(Boolean).join(' '),
    exam_id: exam.id,
    exam_title: exam.title,
    score: attempt.score,
    total_questions: attempt.total_questions,
    percentage: attempt.percentage,
    passed: attempt.passed ? 1 : 0,
    issuer_name: issuerName,
  });
  const verifyUrl = `${getBaseUrl()}/verify/${certNumber}?s=${signed.signature}`;

  const insert = db.prepare(
    `INSERT INTO certificates (certificate_number, attempt_id, exam_id, student_id, score, total_questions, percentage, passed, issued_by, issuer_name, issuer_designation, qr_payload, status, reissued_from, template_id, signature, signed_payload, signing_key_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'issued', ?, ?, ?, ?, ?)`
  ).run(
    certNumber,
    attempt.id,
    exam.id,
    student.id,
    attempt.score,
    attempt.total_questions,
    attempt.percentage,
    attempt.passed ? 1 : 0,
    admin.id,
    issuerName,
    issuerDesignation,
    verifyUrl,
    opts.reissuedFrom || null,
    templateId,
    signed.signature,
    signed.payload,
    signed.keyId
  );

  return { ok: true, certId: insert.lastInsertRowid, certNumber, templateId };
}


function classRank(certRow) {
  try {
    const r = db.prepare(`SELECT COUNT(*) + 1 AS rank FROM exam_attempts
      WHERE exam_id = ? AND status IN ('submitted','auto_submitted') AND percentage > ?`)
      .get(certRow.exam_id, certRow.percentage);
    return r ? r.rank : null;
  } catch (e) { return null; }
}

async function storeCertificatePdf(result, attempt, exam) {
  const certRow = db.prepare('SELECT * FROM certificates WHERE id = ?').get(result.certId);
  const tpl = result.templateId ? db.prepare('SELECT * FROM certificate_templates WHERE id = ?').get(result.templateId) : null;
  const studentRow = db.prepare('SELECT st.*, c.name as class_name FROM students st LEFT JOIN classes c ON c.id = st.class_id WHERE st.id = ?').get(attempt.student_id);
  const examRow = db.prepare('SELECT e.*, s.name as subject_name FROM exams e LEFT JOIN subjects s ON s.id = e.subject_id WHERE e.id = ?').get(exam.id);
  const adminRow = getAdmin(certRow.issued_by);
  const buf = await buildCertificatePdf({ cert: { ...certRow, class_rank: classRank(certRow) }, student: studentRow, exam: examRow, admin: adminRow, verifyUrl: certRow.qr_payload, template: tpl });
  const fp = require('../utils/certStorage').save(certRow.certificate_number, buf);
  db.prepare('UPDATE certificates SET file_path = ? WHERE id = ?').run(fp, certRow.id);
}

// Generate certificates for every eligible submitted attempt in an exam
// (or only opts.attemptIds / opts.studentIds when given).
// Eligibility (issueForAttempt): submitted/auto_submitted + passed +
// non-practice. Idempotent unless regenerate is explicitly requested:
// an already-issued certificate is skipped, never duplicated. Used by
// End Exam (automatic) and the manual Certificates page action.
async function generateCertificatesForExam(examId, adminId, opts = {}) {
  const exam = db.prepare('SELECT e.*, s.name as subject_name FROM exams e LEFT JOIN subjects s ON s.id = e.subject_id WHERE e.id = ?').get(examId);
  if (!exam) return { generated: [], skipped: [], failed: [{ student: null, reason: 'Exam not found' }] };
  if (exam.is_practice) return { generated: [], skipped: [], failed: [], practice: true };
  const admin = getAdmin(adminId);
  let attempts;
  if (Array.isArray(opts.attemptIds) && opts.attemptIds.length > 0) {
    const placeholders = opts.attemptIds.map(() => '?').join(',');
    attempts = db.prepare(`SELECT * FROM exam_attempts WHERE exam_id = ? AND id IN (${placeholders})`).all(examId, ...opts.attemptIds);
  } else if (Array.isArray(opts.studentIds) && opts.studentIds.length > 0) {
    const placeholders = opts.studentIds.map(() => '?').join(',');
    attempts = db.prepare(`SELECT * FROM exam_attempts WHERE exam_id = ? AND student_id IN (${placeholders})`).all(examId, ...opts.studentIds);
  } else {
    attempts = db.prepare(`SELECT * FROM exam_attempts WHERE exam_id = ? AND status IN ('submitted','auto_submitted')`).all(examId);
  }
  const generated = []; const skipped = []; const failed = []; let pendingMarking = 0;
  for (const attempt of attempts) {
    const student = db.prepare('SELECT admission_number, surname, first_name FROM students WHERE id = ?').get(attempt.student_id);
    const label = student ? `${student.surname} ${student.first_name} (${student.admission_number})` : `student ${attempt.student_id}`;
    try {
      const result = await issueForAttempt(attempt, exam, admin, {
        regenerate: !!opts.regenerate, issuerName: opts.issuerName, issuerDesignation: opts.issuerDesignation,
      });
      if (!result.ok) {
        if (result.pendingMarking) pendingMarking++;
        failed.push({ student: label, reason: result.reason });
      }
      else if (result.skipped) skipped.push({ student: label, certificate_number: result.certNumber, reason: result.reason });
      else {
        try { await storeCertificatePdf(result, attempt, exam); } catch (e) { console.error('PDF store failed:', e.message); }
        generated.push({ student: label, certificate_number: result.certNumber, certificate_id: result.certId });
      }
    } catch (err) { failed.push({ student: label, reason: err.message }); }
  }
  return { generated, skipped, failed, pendingMarking };
}

// List certificates
router.get('/', (req, res) => {
  const { examId, studentId, status } = req.query;
  let query = `
    SELECT c.*, st.admission_number, st.surname, st.first_name, st.other_name, e.title as exam_title, e.scheduled_date
    FROM certificates c
    JOIN students st ON st.id = c.student_id
    JOIN exams e ON e.id = c.exam_id
    WHERE 1=1`;
  const params = [];
  if (examId) { query += ' AND c.exam_id = ?'; params.push(examId); }
  if (studentId) { query += ' AND c.student_id = ?'; params.push(studentId); }
  if (status) { query += ' AND c.status = ?'; params.push(status); }
  const f = subjectFilter(req.admin, 'e.subject_id');
  query += f.clause; params.push(...f.params);
  query += ' ORDER BY c.issued_at DESC';
  const rows = db.prepare(query).all(...params);
  res.json({ certificates: rows });
});

// Generate (single bulk) certificates for an exam — manual secondary
// action; End Exam already auto-generates, so this fills any missing
// certificates (or regenerates when explicitly requested).
router.post('/generate', async (req, res) => {
  const { examId, studentIds, regenerate, issuerName, issuerDesignation } = req.body;
  const exam = db.prepare('SELECT e.*, s.name as subject_name FROM exams e LEFT JOIN subjects s ON s.id = e.subject_id WHERE e.id = ?').get(examId);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });
  if (!requireExamAccess(req, res, exam)) return;
  if (exam.flow_state !== 'ended') { const pending0 = db.prepare(`SELECT COUNT(*) AS c FROM exam_attempts WHERE exam_id = ? AND status IN ('submitted','auto_submitted') AND marking_status = 'pending'`).get(examId).c; return res.status(409).json({error: pending0 ? 'Manual marking is pending — mark descriptive answers in Results before generating certificates.' : 'End the exam before generating certificates.', pendingMarking: pending0}); }
  if (exam.is_practice) return res.status(409).json({error:'Practice exams do not get certificates.'});
  if (!Array.isArray(studentIds) || studentIds.length === 0) {
    const counts = db.prepare(`SELECT
      SUM(CASE WHEN status IN ('submitted','auto_submitted') THEN 1 ELSE 0 END) AS submitted,
      SUM(CASE WHEN status IN ('submitted','auto_submitted') AND marking_status = 'pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status IN ('submitted','auto_submitted') AND passed = 1
        AND COALESCE(marking_status, '') <> 'pending' THEN 1 ELSE 0 END) AS eligible,
      SUM(CASE WHEN status IN ('submitted','auto_submitted') AND passed = 1
        AND COALESCE(marking_status, '') <> 'pending'
        AND NOT EXISTS (SELECT 1 FROM certificates cert
          WHERE cert.attempt_id = exam_attempts.id AND cert.status = 'issued')
        THEN 1 ELSE 0 END) AS missing
      FROM exam_attempts WHERE exam_id = ?`).get(examId);
    if (!counts.submitted) return res.status(409).json({error:'No submitted attempts yet — no student is eligible for a certificate.'});
    if (!counts.eligible) return res.status(409).json({error: counts.pending
      ? 'Manual marking is pending — mark descriptive answers in Results before generating certificates.'
      : 'No passed students yet — no student is eligible for a certificate.'});
    if (!regenerate && !counts.missing) return res.status(409).json({error:'All eligible students already have certificates. Tick “Regenerate existing” only if they must be reissued.'});
  }
  const { generated, skipped, failed, pendingMarking } = await generateCertificatesForExam(examId, req.admin.id, {
    studentIds, regenerate, issuerName, issuerDesignation,
  });
  logActivity(req.admin.username || 'admin', 'CERTIFICATES_GENERATED', `exam=${examId} generated=${generated.length} skipped=${skipped.length} failed=${failed.length} pendingMarking=${pendingMarking || 0}`, req.ip);
  res.json({ generated, skipped, failed, pendingMarking: pendingMarking || 0 });
});

// Reissue a certificate
router.post('/:id/reissue', async (req, res) => {
  const old = db.prepare('SELECT * FROM certificates WHERE id = ?').get(req.params.id);
  if (!old) return res.status(404).json({ error: 'Certificate not found.' });
  if (!certExamAllowed(req, res, old.exam_id)) return;

  const attempt = getAttempt(old.attempt_id);
  if (!attempt) return res.status(404).json({ error: 'Attempt not found.' });
  const exam = db.prepare('SELECT e.*, s.name as subject_name FROM exams e LEFT JOIN subjects s ON s.id = e.subject_id WHERE e.id = ?').get(old.exam_id);
  if (!exam) return res.status(404).json({ error: 'Exam not found.' });

  const admin = getAdmin(req.admin.id);
  db.prepare("UPDATE certificates SET status = 'revoked', revoked_at = datetime('now'), revoke_reason = 'reissued' WHERE id = ?").run(old.id);

  const result = await issueForAttempt(attempt, exam, admin, {
    regenerate: true,
    reissuedFrom: old.id,
    issuerName: req.body.issuerName || old.issuer_name,
    issuerDesignation: req.body.issuerDesignation || old.issuer_designation,
  });

  if (!result.ok) { db.prepare("UPDATE certificates SET status='issued', revoked_at=NULL, revoke_reason=NULL WHERE id=?").run(old.id); return res.status(400).json({ error: result.reason }); }
  // Store PDF
  try {
    const certRow = db.prepare('SELECT * FROM certificates WHERE id = ?').get(result.certId);
    const tpl = result.templateId ? db.prepare('SELECT * FROM certificate_templates WHERE id = ?').get(result.templateId) : null;
    const studentRow = db.prepare('SELECT st.*, c.name as class_name FROM students st LEFT JOIN classes c ON c.id = st.class_id WHERE st.id = ?').get(certRow.student_id);
    const examRow = db.prepare('SELECT e.*, s.name as subject_name FROM exams e LEFT JOIN subjects s ON s.id = e.subject_id WHERE e.id = ?').get(certRow.exam_id);
    const adminRow = getAdmin(certRow.issued_by);
    const { buildCertificatePdf } = require('../utils/certificatePdf');
    const { save } = require('../utils/certStorage');
    const buf = await buildCertificatePdf({ cert: { ...certRow, class_rank: classRank(certRow) }, student: studentRow, exam: examRow, admin: adminRow, verifyUrl: certRow.qr_payload, template: tpl });
    const fp = save(certRow.certificate_number, buf);
    db.prepare('UPDATE certificates SET file_path = ? WHERE id = ?').run(fp, certRow.id);
  } catch (e) { console.error('Reissue PDF store failed:', e.message); }
  logActivity(req.admin.username || 'admin', 'CERTIFICATE_REISSUED', `old=${old.certificate_number} new=${result.certNumber}`, req.ip);
  res.json({ message: 'Certificate reissued.', certificate_id: result.certId, certificate_number: result.certNumber });
});

// Revoke a certificate
router.post('/:id/revoke', requireFacultyScope, (req, res) => {
  const cert = db.prepare('SELECT * FROM certificates WHERE id = ?').get(req.params.id);
  if (!cert) return res.status(404).json({ error: 'Certificate not found.' });
  if (!certExamAllowed(req, res, cert.exam_id)) return;
  if (cert.status === 'revoked') return res.status(400).json({ error: 'Certificate is already revoked.' });
  db.prepare("UPDATE certificates SET status = 'revoked', revoked_at = datetime('now'), revoke_reason = ? WHERE id = ?").run(req.body.reason || 'Revoked by staff', req.params.id);
  logActivity(req.admin.username || 'admin', 'CERTIFICATE_REVOKED', cert.certificate_number, req.ip);
  res.json({ message: 'Certificate revoked.' });
});

// Download single certificate PDF
router.get('/:id/download', async (req, res) => {
  const cert = db.prepare(
    `SELECT c.*, st.surname, st.first_name, st.other_name, st.admission_number,
            e.title as exam_title, e.scheduled_date, e.subject_id, s.name as subject_name
     FROM certificates c
     JOIN students st ON st.id = c.student_id
     JOIN exams e ON e.id = c.exam_id
     LEFT JOIN subjects s ON s.id = e.subject_id
     WHERE c.id = ?`
  ).get(req.params.id);
  if (!cert) return res.status(404).json({ error: 'Certificate not found.' });
  if (!canAccessSubject(req.admin, cert.subject_id)) return res.status(403).json({ error: 'This exam belongs to another faculty subject.' });
  if (cert.status === 'revoked') return res.status(400).json({ error: 'Certificate is revoked and cannot be downloaded.' });

  // Regenerate so already-issued certificates pick up the current
  // design; the stored file remains the fallback if rendering fails.
  const { read } = require('../utils/certStorage');
  let pdfBuffer = null;
  if (!pdfBuffer) {
    const admin = getAdmin(cert.issued_by);
    const student = db.prepare('SELECT st.*, c.name as class_name FROM students st LEFT JOIN classes c ON c.id = st.class_id WHERE st.id = ?').get(cert.student_id);
    const exam = { title: cert.exam_title, scheduled_date: cert.scheduled_date, subject_name: cert.subject_name };
    const tpl = cert.template_id ? db.prepare('SELECT * FROM certificate_templates WHERE id = ?').get(cert.template_id) : null;
    try {
      const { buildCertificatePdf } = require('../utils/certificatePdf');
      const { save } = require('../utils/certStorage');
      pdfBuffer = await buildCertificatePdf({
        cert: { ...cert, class_rank: classRank(cert) },
        student,
        exam,
        admin,
        verifyUrl: cert.qr_payload || `${getBaseUrl()}/verify/${cert.certificate_number}`,
        template: tpl,
      });
      const fp = save(cert.certificate_number, pdfBuffer);
      db.prepare('UPDATE certificates SET file_path = ? WHERE id = ?').run(fp, cert.id);
    } catch (err) {
      console.error('Certificate PDF generation failed:', err);
      pdfBuffer = read(cert.certificate_number);
      if (!pdfBuffer) return res.status(500).json({ error: 'Failed to generate certificate PDF.' });
    }
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="certificate_${cert.certificate_number}.pdf"`);
  res.send(pdfBuffer);
});

// Bulk download all issued certificates for an exam as ZIP
router.get('/exam/:examId/download-all', async (req, res) => {
  if (!certExamAllowed(req, res, req.params.examId)) return;
  const certs = db.prepare(
    `SELECT c.*, st.surname, st.first_name, st.other_name, st.admission_number,
            e.title as exam_title, e.scheduled_date, s.name as subject_name
     FROM certificates c
     JOIN students st ON st.id = c.student_id
     JOIN exams e ON e.id = c.exam_id
     LEFT JOIN subjects s ON s.id = e.subject_id
     WHERE c.exam_id = ? AND c.status = 'issued'
     ORDER BY st.surname, st.first_name`
  ).all(req.params.examId);

  if (certs.length === 0) return res.status(404).json({ error: 'No issued certificates for this exam.' });

  const archiver = require('archiver');
  const archive = new archiver.ZipArchive({ zlib: { level: 9 } });
  archive.on('error', (e) => { console.error('ARCHIVE ERROR:', e); });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="certificates_exam_${req.params.examId}.zip"`);
  archive.pipe(res);

  const failures = [];
  const { read } = require('../utils/certStorage');
  for (const cert of certs) {
    try {
      let pdfBuffer = null;
      if (!pdfBuffer) {
        const admin = getAdmin(cert.issued_by);
        const student = db.prepare('SELECT st.*, c.name as class_name FROM students st LEFT JOIN classes c ON c.id = st.class_id WHERE st.id = ?').get(cert.student_id);
        const exam = { title: cert.exam_title, scheduled_date: cert.scheduled_date, subject_name: cert.subject_name };
        const tpl = cert.template_id ? db.prepare('SELECT * FROM certificate_templates WHERE id = ?').get(cert.template_id) : null;
        const { buildCertificatePdf } = require('../utils/certificatePdf');
        const { save } = require('../utils/certStorage');
        pdfBuffer = await buildCertificatePdf({
          cert: { ...cert, class_rank: classRank(cert) },
          student,
          exam,
          admin,
          verifyUrl: cert.qr_payload || `${getBaseUrl()}/verify/${cert.certificate_number}`,
          template: tpl,
        });
        const fp = save(cert.certificate_number, pdfBuffer);
        db.prepare('UPDATE certificates SET file_path = ? WHERE id = ?').run(fp, cert.id);
      }
      archive.append(pdfBuffer, { name: `${cert.certificate_number}.pdf` });
    } catch (err) {
      const stored = read(cert.certificate_number);
      if (stored) archive.append(stored, { name: `${cert.certificate_number}.pdf` });
      else failures.push(`${cert.certificate_number}: ${err.message}`);
    }
  }

  if (failures.length > 0) {
    archive.append(failures.join('\n'), { name: 'failures.txt' });
  }
  await archive.finalize();
});

router.generateCertificatesForExam = generateCertificatesForExam;
module.exports = router;