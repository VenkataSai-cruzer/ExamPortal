const express = require('express');
const db = require('../db/db');
const { createRateLimiter } = require('../middleware/rateLimit');
const { verifyCertificateSignature, getPublicKeyInfo } = require('../utils/certSigning');

const router = express.Router();

const verifyLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 60, keyFn: (req) => `verify:${req.ip}` });

// Publish the signing public key so signatures can be verified offline.
router.get('/public-key', verifyLimiter, (req, res) => {
  res.json(getPublicKeyInfo());
});

router.get('/:certNumber', verifyLimiter, (req, res) => {
  const cert = db.prepare(
    `SELECT c.*, st.surname, st.first_name, st.other_name, st.admission_number,
            e.title as exam_title, e.scheduled_date, s.name as subject_name
     FROM certificates c
     JOIN students st ON st.id = c.student_id
     JOIN exams e ON e.id = c.exam_id
     LEFT JOIN subjects s ON s.id = e.subject_id
     WHERE c.certificate_number = ?`
  ).get(req.params.certNumber);

  if (!cert) return res.status(404).json({ valid: false, error: 'Certificate not found.' });

  let reissuedFromNumber = null;
  if (cert.reissued_from) {
    const prev = db.prepare('SELECT certificate_number FROM certificates WHERE id = ?').get(cert.reissued_from);
    reissuedFromNumber = prev ? prev.certificate_number : null;
  }
  // Check if this cert has been reissued (newer cert points to it)
  const reissuedTo = db.prepare('SELECT certificate_number FROM certificates WHERE reissued_from = ? LIMIT 1').get(cert.id);

  // Signature check: null for legacy certificates issued before signing.
  let signatureValid = null;
  if (cert.signature && cert.signed_payload) {
    signatureValid = verifyCertificateSignature(cert.signed_payload, cert.signature);
    // If the QR code carried a signature, it must match the stored one.
    if (req.query.s && req.query.s !== cert.signature) signatureValid = false;
  }

  res.json({
    valid: cert.status === 'issued' && signatureValid !== false,
    signature_valid: signatureValid,
    signing_key_id: cert.signing_key_id || null,
    status: cert.status,
    certificate_number: cert.certificate_number,
    student_name: [cert.surname, cert.first_name, cert.other_name].filter(Boolean).join(' '),
    admission_number: cert.admission_number,
    exam_title: cert.exam_title,
    subject_name: cert.subject_name,
    exam_date: cert.scheduled_date,
    score: cert.score,
    total_questions: cert.total_questions,
    percentage: cert.percentage,
    result: cert.passed ? 'PASS' : 'FAIL',
    issued_at: cert.issued_at,
    issuer_name: cert.issuer_name,
    issuer_designation: cert.issuer_designation,
    revoked_at: cert.revoked_at,
    revoke_reason: cert.revoke_reason,
    reissued_from: reissuedFromNumber,
    reissued_to: reissuedTo ? reissuedTo.certificate_number : null,
  });
});

module.exports = router;