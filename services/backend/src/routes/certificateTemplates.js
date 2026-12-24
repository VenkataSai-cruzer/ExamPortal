const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const db = require('../db/db');
const { requireAdmin, requireFacultyScope } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { validateTemplatePlaceholders, ALLOWED_PLACEHOLDERS } = require('../utils/certificatePdf');

const router = express.Router();
router.use(requireAdmin);

const ASSET_DIR = path.join(process.env.CBT_DATA_DIR || path.join(__dirname, '..', '..', 'data'), 'cert-assets');
if (!fs.existsSync(ASSET_DIR)) fs.mkdirSync(ASSET_DIR, { recursive: true });

const upload = multer({ storage: multer.diskStorage({
  destination: (req, file, cb) => cb(null, ASSET_DIR),
  filename: (req, file, cb) => cb(null, `${Date.now()}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`),
}), limits: { fileSize: 5 * 1024 * 1024 } });

const ALLOWED_ASSET_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'font/ttf', 'font/otf', 'application/x-font-ttf', 'application/x-font-otf']);

function validateAsset(file) {
  if (!file) return 'No file uploaded.';
  if (!ALLOWED_ASSET_TYPES.has(file.mimetype)) return `Unsupported asset type: ${file.mimetype}`;
  return null;
}

// List templates
router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM certificate_templates ORDER BY is_active DESC, created_at DESC').all();
  res.json({ templates: rows });
});

// Get one
router.get('/:id', (req, res) => {
  const t = db.prepare('SELECT * FROM certificate_templates WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Template not found.' });
  res.json({ template: t });
});

// Create
router.post('/', requireFacultyScope, (req, res) => {
  const { name, description, exam_type, title_text, body_template, footer_text, font_family, accent_color, background_image, signature_image, seal_image, logo_override } = req.body || {};
  if (!name) return res.status(400).json({ error: 'name is required.' });

  const invalid = [
    ...validateTemplatePlaceholders(title_text || ''),
    ...validateTemplatePlaceholders(body_template || ''),
    ...validateTemplatePlaceholders(footer_text || ''),
  ];
  if (invalid.length) return res.status(400).json({ error: `Unknown placeholders: ${[...new Set(invalid)].join(', ')}` });

  const result = db.prepare(
    `INSERT INTO certificate_templates (name, description, exam_type, title_text, body_template, footer_text, font_family, accent_color, background_image, signature_image, seal_image, logo_override, created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    name, description || null, exam_type || null,
    title_text || 'CERTIFICATE OF ACHIEVEMENT',
    body_template || 'This is to certify that {{recipient_name}} has successfully passed {{exam_name}} ({{subject_name}}) with {{marks}} marks. Issued on {{issue_date}}.',
    footer_text || 'This certificate is digitally verifiable on the local network. No internet access is required.',
    font_family || 'Helvetica', accent_color || '#1e3a8a',
    background_image || null, signature_image || null, seal_image || null, logo_override || null,
    req.admin.id
  );
  logActivity(req.admin.username || 'admin', 'CERT_TEMPLATE_CREATED', `id=${result.lastInsertRowid} name=${name}`, req.ip);
  res.status(201).json({ id: result.lastInsertRowid });
});

// Update
router.put('/:id', requireFacultyScope, (req, res) => {
  const t = db.prepare('SELECT * FROM certificate_templates WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Template not found.' });
  const fields = ['name', 'description', 'exam_type', 'title_text', 'body_template', 'footer_text', 'font_family', 'accent_color', 'background_image', 'signature_image', 'seal_image', 'logo_override', 'is_active'];
  const updates = {};
  for (const f of fields) {
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, f)) updates[f] = req.body[f];
  }
  // validate placeholders
  const invalid = [
    ...validateTemplatePlaceholders(updates.title_text !== undefined ? updates.title_text : t.title_text),
    ...validateTemplatePlaceholders(updates.body_template !== undefined ? updates.body_template : t.body_template),
    ...validateTemplatePlaceholders(updates.footer_text !== undefined ? updates.footer_text : t.footer_text),
  ];
  if (invalid.length) return res.status(400).json({ error: `Unknown placeholders: ${[...new Set(invalid)].join(', ')}` });

  const sets = Object.keys(updates).map((k) => `${k} = ?`).join(', ');
  if (sets) {
    db.prepare(`UPDATE certificate_templates SET ${sets}, updated_at = datetime('now') WHERE id = ?`).run(...Object.values(updates), req.params.id);
  }
  logActivity(req.admin.username || 'admin', 'CERT_TEMPLATE_UPDATED', `id=${req.params.id}`, req.ip);
  res.json({ message: 'Template updated.' });
});

// Activate (deactivate others of same exam_type)
router.post('/:id/activate', requireFacultyScope, (req, res) => {
  const t = db.prepare('SELECT * FROM certificate_templates WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Template not found.' });
  db.prepare('UPDATE certificate_templates SET is_active = 0 WHERE exam_type IS ?').run(t.exam_type);
  db.prepare('UPDATE certificate_templates SET is_active = 1, updated_at = datetime(\'now\') WHERE id = ?').run(req.params.id);
  logActivity(req.admin.username || 'admin', 'CERT_TEMPLATE_ACTIVATED', `id=${req.params.id}`, req.ip);
  res.json({ message: 'Template activated.' });
});

// Delete
router.delete('/:id', requireFacultyScope, (req, res) => {
  const t = db.prepare('SELECT * FROM certificate_templates WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Template not found.' });
  // don't delete if used
  const used = db.prepare('SELECT 1 FROM certificates WHERE template_id = ? LIMIT 1').get(req.params.id);
  if (used) return res.status(400).json({ error: 'Template is in use by issued certificates and cannot be deleted.' });
  db.prepare('DELETE FROM certificate_templates WHERE id = ?').run(req.params.id);
  logActivity(req.admin.username || 'admin', 'CERT_TEMPLATE_DELETED', `id=${req.params.id}`, req.ip);
  res.json({ message: 'Template deleted.' });
});

// Upload asset
router.post('/assets', requireFacultyScope, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  const err = validateAsset(req.file);
  if (err) {
    try { fs.unlinkSync(req.file.path); } catch (e) {}
    return res.status(400).json({ error: err });
  }
  const rel = req.file.path;
  logActivity(req.admin.username || 'admin', 'CERT_ASSET_UPLOADED', req.file.filename, req.ip);
  res.status(201).json({ path: rel, filename: req.file.filename, mimetype: req.file.mimetype, size: req.file.size });
});

// Preview: render a sample PDF with the template
router.post('/:id/preview', requireFacultyScope, async (req, res) => {
  const t = db.prepare('SELECT * FROM certificate_templates WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Template not found.' });
  const { buildCertificatePdf } = require('../utils/certificatePdf');
  const sampleCert = {
    certificate_number: 'CERT-PREVIEW-0001',
    issued_at: new Date().toISOString(),
    score: 8, total_questions: 10, percentage: 80, passed: 1, status: 'issued',
    issuer_name: 'Preview Issuer', issuer_designation: 'Administrator',
  };
  const sampleStudent = { surname: 'Sample', first_name: 'Student', other_name: null, admission_number: 'ADM001' };
  const sampleExam = { title: 'Sample Examination', subject_name: 'Data Structures', scheduled_date: new Date().toISOString().slice(0, 10) };
  const admin = db.prepare('SELECT * FROM admin ORDER BY id ASC LIMIT 1').get();
  const verifyUrl = `${req.protocol}://${req.get('host')}/verify/CERT-PREVIEW-0001`;
  try {
    const buf = await buildCertificatePdf({ cert: sampleCert, student: sampleStudent, exam: sampleExam, admin, verifyUrl, template: t });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="preview.pdf"');
    res.send(buf);
  } catch (err) {
    console.error('Preview failed:', err);
    res.status(500).json({ error: 'Preview failed.' });
  }
});

module.exports = router;
