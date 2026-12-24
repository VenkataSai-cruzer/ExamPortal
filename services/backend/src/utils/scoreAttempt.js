const { pointsFor } = require('./adaptive');

// Single scoring routine shared by submit-time finalization, manual
// marking and post-exam regrades, so all three always agree. Inputs are
// already snapshot-resolved:
//   answers      — attempt_answers rows
//   questionAt    — (questionId) -> { correct_option, difficulty, question_type } | null
//   marksByQuestion — questionId -> marks (snapshot marks when present)
//   examCfg      — { adaptive, negative_marking, pass_mark_percent }
// Legacy attempts pass live-table lookups instead of snapshot sources.
//
// Descriptive questions are never auto-scored: they contribute their
// teacher-awarded manual_marks (0 while unmarked) to the score and their
// full marks to totalMarks. pendingMarking counts descriptive answers a
// teacher has not marked yet (manual_marks IS NULL, including blanks —
// the teacher confirms the zero). While pendingMarking > 0 the
// percentage/passed values are provisional: callers must not publish
// them as final or issue certificates.
function scoreAttempt({ answers, questionAt, marksByQuestion, examCfg }) {
  let correct = 0, wrong = 0, skipped = 0, score = 0, totalMarks = 0;
  let pendingMarking = 0, descriptiveCount = 0;
  for (const ans of answers) {
    const q = questionAt(ans.question_id);
    const isDescriptive = q && q.question_type === 'descriptive';
    const qMarks = examCfg.adaptive && !isDescriptive
      ? pointsFor(q ? q.difficulty : 'medium')
      : (marksByQuestion[ans.question_id] || 1);
    totalMarks += qMarks;
    if (isDescriptive) {
      descriptiveCount++;
      if (ans.manual_marks === null || ans.manual_marks === undefined) pendingMarking++;
      else score += Math.max(0, Math.min(Number(ans.manual_marks) || 0, qMarks));
      if (!ans.text_answer || !String(ans.text_answer).trim()) skipped++;
      continue;
    }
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
  const markingStatus = descriptiveCount === 0 ? 'not_required'
    : pendingMarking > 0 ? 'pending' : 'complete';
  return { total, correct, wrong, skipped, score, totalMarks, percentage, passed, pendingMarking, descriptiveCount, markingStatus };
}

module.exports = { scoreAttempt };
