const express = require('express');
const multer = require('multer');
const db = require('../db/db');
const { requireAdmin } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLog');
const { sanitizeText } = require('../utils/sanitize');
const { generateClozeQuestions } = require('../utils/clozeGenerator');

const router = express.Router();
router.use(requireAdmin);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// Check if OpenAI is configured
function isOpenAIConfigured() {
  const key = process.env.OPENAI_API_KEY;
  return !!(key && key.trim().length > 10);
}

// GET /api/generate/status - check available modes
router.get('/status', (req, res) => {
  res.json({
    openai: {
      available: isOpenAIConfigured(),
      reason: isOpenAIConfigured() ? null : 'No valid OpenAI API key configured (OPENAI_API_KEY env var missing or empty).',
    },
    cloze: {
      available: true,
      reason: null,
    },
  });
});

// POST /api/generate/cloze - offline Cloze generation
router.post('/cloze', (req, res) => {
  const { text, subject_id, class_id, count = 5, difficulty = 'medium' } = req.body;
  if (!text || !text.trim()) return res.status(400).json({ error: 'Text passage is required.' });
  if (!subject_id) return res.status(400).json({ error: 'subject_id is required.' });

  try {
    const generated = generateClozeQuestions(text.trim(), { count: Math.min(Number(count) || 5, 20), difficulty });
    if (generated.length === 0) {
      return res.status(400).json({ error: 'Could not generate questions from the provided text. Try a longer passage with more content words.' });
    }
    // Return generated questions for review (not saved yet)
    res.json({ questions: generated, mode: 'cloze', count: generated.length });
  } catch (err) {
    console.error('Cloze generation error:', err);
    res.status(500).json({ error: 'Failed to generate Cloze questions.' });
  }
});

// POST /api/generate/openai - OpenAI MCQ generation (online)
router.post('/openai', async (req, res) => {
  if (!isOpenAIConfigured()) {
    return res.status(400).json({ error: 'OpenAI is not configured. Set OPENAI_API_KEY in .env to use this feature.' });
  }

  const { text, subject_id, class_id, count = 5, difficulty = 'medium' } = req.body;
  if (!text || !text.trim()) return res.status(400).json({ error: 'Text or topic is required.' });
  if (!subject_id) return res.status(400).json({ error: 'subject_id is required.' });

  try {
    const OpenAI = require('openai');
    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

    const prompt = `Generate ${Math.min(Number(count) || 5, 20)} multiple-choice questions based on the following text/topic. Each question must have exactly 4 options (A, B, C, D) with one correct answer and a brief explanation.

Difficulty: ${difficulty}

Text/Topic:
${text.trim()}

Respond ONLY with a valid JSON array of objects in this format:
[
  {
    "question_text": "...",
    "option_a": "...",
    "option_b": "...",
    "option_c": "...",
    "option_d": "...",
    "correct_option": "A",
    "explanation": "..."
  }
]`;

    const completion = await client.chat.completions.create({
      model: process.env.OPENAI_MODEL || 'gpt-3.5-turbo',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.7,
    });

    const content = completion.choices[0]?.message?.content || '[]';
    // Extract JSON array from response
    const jsonMatch = content.match(/\[[\s\S]*\]/);
    if (!jsonMatch) {
      return res.status(500).json({ error: 'Failed to parse OpenAI response.' });
    }
    const parsed = JSON.parse(jsonMatch[0]);

    const questions = parsed.map((q) => ({
      question_text: sanitizeText(q.question_text || ''),
      option_a: sanitizeText(q.option_a || ''),
      option_b: sanitizeText(q.option_b || ''),
      option_c: sanitizeText(q.option_c || ''),
      option_d: sanitizeText(q.option_d || ''),
      correct_option: String(q.correct_option || 'A').toUpperCase(),
      difficulty,
      _source: 'openai',
      _explanation: q.explanation || '',
    }));

    res.json({ questions, mode: 'openai', count: questions.length });
  } catch (err) {
    console.error('OpenAI generation error:', err);
    res.status(500).json({ error: 'Failed to generate questions via OpenAI: ' + (err.message || 'Unknown error') });
  }
});

// POST /api/generate/pdf - extract text from an uploaded PDF (offline, local)
router.post('/pdf', (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'PDF file size must not exceed 10 MB.' });
      }
      return res.status(400).json({ error: 'File upload error: ' + err.message });
    }
    next();
  });
}, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No PDF file uploaded.' });

  const filename = (req.file.originalname || '').toLowerCase();
  if (!filename.endsWith('.pdf')) {
    return res.status(400).json({ error: 'Only PDF files are allowed.' });
  }

  if (req.file.size > 10 * 1024 * 1024) {
    return res.status(400).json({ error: 'PDF file size must not exceed 10 MB.' });
  }

  // Validate PDF magic bytes
  const buf = req.file.buffer;
  if (buf.length < 5 || buf.toString('ascii', 0, 5) !== '%PDF-') {
    return res.status(400).json({ error: 'Invalid PDF file. The file does not appear to be a valid PDF.' });
  }

  try {
    const { PDFParse } = require('pdf-parse');
    const parser = new PDFParse({ data: buf });
    const result = await parser.getText();
    await parser.destroy();

    const text = (result.text || '').trim();
    // Remove page markers like "-- 1 of 3 --"
    const cleaned = text.replace(/-- \d+ of \d+ --/g, '').trim();

    if (cleaned.length < 20) {
      return res.status(400).json({
        error: 'No readable text found in this PDF. It may be a scanned/image-only document. Text-based PDFs are required for extraction.',
        extractedText: cleaned,
        pages: result.total || 0,
      });
    }

    logActivity('admin', 'PDF_TEXT_EXTRACTED', `${filename} (${result.total || 0} pages, ${cleaned.length} chars)`, req.ip);
    res.json({
      text: cleaned,
      pages: result.total || 0,
      characters: cleaned.length,
      filename: req.file.originalname,
    });
  } catch (err) {
    console.error('PDF extraction error:', err);
    res.status(500).json({ error: 'Failed to extract text from PDF. The file may be corrupted or password-protected.' });
  }
});

// POST /api/generate/save - save generated questions to question bank
router.post('/save', (req, res) => {
  const { questions, subject_id, class_id } = req.body;
  if (!Array.isArray(questions) || questions.length === 0) {
    return res.status(400).json({ error: 'questions array is required.' });
  }
  if (!subject_id) return res.status(400).json({ error: 'subject_id is required.' });

  const insertStmt = db.prepare(
    `INSERT INTO questions (subject_id, class_id, question_text, option_a, option_b, option_c, option_d, correct_option, difficulty)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  let saved = 0;
  const tx = db.transaction(() => {
    for (const q of questions) {
      if (!q.question_text || !q.option_a || !q.option_b || !q.option_c || !q.option_d || !q.correct_option) continue;
      insertStmt.run(
        subject_id,
        class_id || null,
        sanitizeText(q.question_text).trim(),
        sanitizeText(q.option_a).trim(),
        sanitizeText(q.option_b).trim(),
        sanitizeText(q.option_c).trim(),
        sanitizeText(q.option_d).trim(),
        String(q.correct_option).toUpperCase(),
        q.difficulty || 'medium'
      );
      saved++;
    }
  });
  tx();

  logActivity('admin', 'QUESTIONS_GENERATED_SAVED', `count=${saved}`, req.ip);
  res.json({ message: `${saved} question(s) saved to question bank.`, saved });
});

module.exports = router;
