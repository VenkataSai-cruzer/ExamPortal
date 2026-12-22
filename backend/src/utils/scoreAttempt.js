const { pointsFor } = require('./adaptive');

// Single scoring routine shared by submit-time finalization and post-exam
// regrades, so both always agree. Inputs are already snapshot-resolved:
//   answers      — attempt_answers rows
//   questionAt    — (questionId) -> { correct_option, difficulty } | null
//   marksByQuestion — questionId -> marks (snapshot marks when present)
//   examCfg      — { adaptive, negative_marking, pass_mark_percent }
// Legacy attempts pass live-table lookups instead of snapshot sources.
function scoreAttempt({ answers, questionAt, marksByQuestion, examCfg }) {
  let correct = 0, wrong = 0, skipped = 0, score = 0, totalMarks = 0;
  for (const ans of answers) {
    const q = questionAt(ans.question_id);
    const qMarks = examCfg.adaptive
      ? pointsFor(q ? q.difficulty : 'medium')
      : (marksByQuestion[ans.question_id] || 1);
    totalMarks += qMarks;
    if (!ans.selected_option) { skipped++; continue; }
    if (q && q.correct_option === ans.selected_option) { correct++; score += qMarks; }
    else {
      wrong++;
      if (examCfg.negative_marking) score -= qMarks;
    }
  }
  const total = answers.length;
  const percentage = totalMarks > 0 ? Math.round((score / totalMarks) * 10000) / 100 : 0;
  const passed = percentage >= examCfg.pass_mark_percent ? 1 : 0;
  return { total, correct, wrong, skipped, score, totalMarks, percentage, passed };
}

module.exports = { scoreAttempt };
