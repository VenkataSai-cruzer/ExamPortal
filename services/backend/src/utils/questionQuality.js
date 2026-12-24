// Non-blocking question-quality checks for faculty: near-duplicate
// question text and skewed difficulty mix. Pure functions (no DB) so
// they are unit-testable and reusable from exams/questions routes.
// Warnings never block saving — faculty may deliberately set an easy
// revision test or repeat a concept with different numbers.

const STOPWORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'of', 'to',
  'in', 'on', 'for', 'and', 'or', 'with', 'by', 'at', 'from', 'as', 'it',
  'its', 'this', 'that', 'which', 'what', 'following', 'given', 'below',
]);

function normalizeQuestionText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/^\s*(?:q(?:uestion)?\.?\s*)?\d+\s*[.)\]:-]\s*/, '') // leading "Q1." numbering
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenSet(text) {
  const tokens = normalizeQuestionText(text).split(' ')
    .filter((t) => t && !STOPWORDS.has(t));
  return new Set(tokens);
}

// Similarity in [0,1]: exact normalized match = 1, otherwise the max of
// Jaccard and containment (one question's words almost all inside the
// other — catches "same question + extra clause"). Very short questions
// need an exact match, or "What is TCP?" vs "What is UDP?" would flag.
function questionSimilarity(aText, bText) {
  const aNorm = normalizeQuestionText(aText);
  const bNorm = normalizeQuestionText(bText);
  if (!aNorm || !bNorm) return 0;
  if (aNorm === bNorm) return 1;
  const a = tokenSet(aText);
  const b = tokenSet(bText);
  if (a.size < 4 || b.size < 4) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared += 1;
  if (!shared) return 0;
  const jaccard = shared / (a.size + b.size - shared);
  const containment = shared / Math.min(a.size, b.size);
  return Math.max(jaccard, containment >= 0.9 ? containment : 0);
}

const DUPLICATE_THRESHOLD = 0.8;

// questions: [{ id, question_text, difficulty }]
// Returns duplicate pairs (capped for display) + total pair count.
function findDuplicates(questions, { threshold = DUPLICATE_THRESHOLD, maxPairs = 50 } = {}) {
  const list = Array.isArray(questions) ? questions : [];
  const pairs = [];
  let duplicateCount = 0;
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const similarity = questionSimilarity(list[i].question_text, list[j].question_text);
      if (similarity >= threshold) {
        duplicateCount += 1;
        if (pairs.length < maxPairs) {
          pairs.push({
            question_ids: [list[i].id, list[j].id],
            similarity: Math.round(similarity * 100) / 100,
            exact: similarity === 1,
            preview: String(list[i].question_text || '').slice(0, 120),
          });
        }
      }
    }
  }
  return { pairs, duplicateCount };
}

// Near-duplicates of one (new/edited) question against an existing bank.
function duplicatesOf(candidate, bank, { threshold = DUPLICATE_THRESHOLD } = {}) {
  return (Array.isArray(bank) ? bank : [])
    .filter((q) => q.id !== candidate.id)
    .map((q) => ({ question_id: q.id, similarity: questionSimilarity(candidate.question_text, q.question_text), preview: String(q.question_text || '').slice(0, 120) }))
    .filter((d) => d.similarity >= threshold)
    .map((d) => ({ ...d, similarity: Math.round(d.similarity * 100) / 100, exact: d.similarity === 1 }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 10);
}

function difficultyCounts(questions) {
  const counts = { easy: 0, medium: 0, hard: 0 };
  for (const q of Array.isArray(questions) ? questions : []) {
    const d = ['easy', 'medium', 'hard'].includes(q.difficulty) ? q.difficulty : 'medium';
    counts[d] += 1;
  }
  return counts;
}

function difficultyWarnings(questions, { adaptive = false } = {}) {
  const counts = difficultyCounts(questions);
  const total = counts.easy + counts.medium + counts.hard;
  const warnings = [];
  if (total < 5) return { counts, total, warnings };
  const pct = (n) => Math.round((n / total) * 100);
  if (adaptive) {
    for (const level of ['easy', 'medium', 'hard']) {
      if (!counts[level]) {
        warnings.push(`Adaptive exam has no ${level} questions — students cannot step ${level === 'easy' ? 'down to' : level === 'hard' ? 'up to' : 'through'} that level. Add some ${level} questions.`);
      }
    }
  } else if (!counts.hard) {
    warnings.push(`No hard questions in this set (${counts.easy} easy, ${counts.medium} medium). Consider adding a few hard questions to separate top students.`);
  }
  for (const level of ['easy', 'medium', 'hard']) {
    if (pct(counts[level]) > 70) {
      warnings.push(`Difficulty is skewed: ${counts[level]} of ${total} questions (${pct(counts[level])}%) are ${level}. Consider balancing easy/medium/hard.`);
    }
  }
  return { counts, total, warnings };
}

// Full analysis for a selected set / bank slice.
function analyzeQuestions(questions, { adaptive = false } = {}) {
  const { pairs, duplicateCount } = findDuplicates(questions);
  const diff = difficultyWarnings(questions, { adaptive });
  const warnings = [];
  if (duplicateCount) {
    warnings.push(`${duplicateCount} near-duplicate question pair${duplicateCount === 1 ? '' : 's'} in this set — students may see the same question twice. Review the flagged pairs.`);
  }
  warnings.push(...diff.warnings);
  return {
    total: diff.total,
    difficulty_counts: diff.counts,
    duplicate_count: duplicateCount,
    duplicates: pairs,
    warnings,
  };
}

module.exports = {
  normalizeQuestionText, questionSimilarity, findDuplicates, duplicatesOf,
  difficultyCounts, difficultyWarnings, analyzeQuestions, DUPLICATE_THRESHOLD,
};
