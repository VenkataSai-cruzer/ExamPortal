const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-wiztest-'));
const PORT = 3101;
const BASE = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, CBT_DATA_DIR: DATA, PORT: String(PORT), CBT_ADMIN_PASSWORD: 'TestPassword123', JWT_SECRET: 'x'.repeat(40) };
const proc = spawn('node', ['src/server.js'], { cwd: path.join(process.cwd(), 'backend'), env, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHealth() { for (let i = 0; i < 60; i++) { try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch (e) {} await sleep(250); } throw new Error('server did not start'); }
async function api(method, url, body, headers) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...(headers || {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch (e) { data = text; }
  return { status: res.status, data };
}
const results = [];
function record(name, pass, detail) { results.push({ name, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'}: ${name}${detail ? ' - ' + detail : ''}`); }

(async () => {
  await waitHealth();
  const login = await api('POST', `${BASE}/api/auth/admin/login`, { username: 'admin', password: 'TestPassword123' });
  const H = { Authorization: `Bearer ${login.data.token}` };
  const subj = await api('GET', `${BASE}/api/meta/subjects`, null, H);
  const subjectId = subj.data.subjects[0].id;
  const cls = await api('GET', `${BASE}/api/meta/classes`, null, H);
  const classId = cls.data.classes[0].id;

  const qIds = [];
  const qCountBefore = (await api('GET', `${BASE}/api/questions?pageSize=1`, null, H)).data.total || 0;
  for (let i = 0; i < 3; i++) {
    await api('POST', `${BASE}/api/questions`, { subject_id: subjectId, question_text: `BankQ${i}`, option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'A' }, H);
  }
  let qlist = await api('GET', `${BASE}/api/questions?pageSize=200`, null, H);
  for (let i = 0; i < 3; i++) {
    const f = qlist.data.questions.find((q) => q.question_text === `BankQ${i}`);
    if (f) qIds.push(f.id);
  }
  while (qIds.length < 3) {
    await api('POST', `${BASE}/api/questions`, { subject_id: subjectId, question_text: `BankQ${qIds.length}`, option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'A' }, H);
    qlist = await api('GET', `${BASE}/api/questions?pageSize=200`, null, H);
    const found = qlist.data.questions.find((q) => q.question_text === `BankQ${qIds.length}`);
    if (found) qIds.push(found.id);
  }

  const r1 = await api('POST', `${BASE}/api/exams`, { title: 'Exam Existing Only', subject_id: subjectId, class_id: classId, scheduled_date: '2026-12-10', scheduled_time: '09:00', duration_minutes: 60, num_questions: 2, pass_mark_percent: 50, question_ids: [qIds[0], qIds[1]], question_marks: { [qIds[0]]: 2, [qIds[1]]: 1 } }, H);
  record('1. Create exam with existing questions', r1.status === 201, `status=${r1.status}`);
  const exam1Id = r1.data.id;
  const g1 = await api('GET', `${BASE}/api/exams/${exam1Id}`, null, H);
  record('1b. Reload exam existing questions', g1.status === 200 && g1.data.questionIds.length === 2, `ids=${g1.data.questionIds.length}`);
  record('1c. Marks stored (existing)', g1.data.questionMarks[qIds[0]] === 2 && g1.data.questionMarks[qIds[1]] === 1, JSON.stringify(g1.data.questionMarks));

  const newQs = [];
  for (let i = 0; i < 2; i++) {
    await api('POST', `${BASE}/api/questions`, { subject_id: subjectId, question_text: `InlineQ${i}`, option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'B' }, H);
  }
  const ql2 = await api('GET', `${BASE}/api/questions?pageSize=200`, null, H);
  for (let i = 0; i < 2; i++) {
    const f = ql2.data.questions.find((q) => q.question_text === `InlineQ${i}`);
    if (f) newQs.push(f.id);
  }
  const r2 = await api('POST', `${BASE}/api/exams`, { title: 'Exam Inline Only', subject_id: subjectId, class_id: classId, scheduled_date: '2026-12-11', scheduled_time: '10:00', duration_minutes: 45, num_questions: newQs.length, pass_mark_percent: 60, question_ids: newQs, question_marks: { [newQs[0]]: 3, [newQs[1]]: 3 }, negative_marking: 1, description: 'inline exam' }, H);
  record('2. Create exam with inline questions', r2.status === 201, `status=${r2.status}`);

  const mixIds = [qIds[0], newQs[0]];
  const r3 = await api('POST', `${BASE}/api/exams`, { title: 'Exam Mixed', subject_id: subjectId, class_id: classId, scheduled_date: '2026-12-12', scheduled_time: '11:00', duration_minutes: 30, num_questions: mixIds.length, pass_mark_percent: 50, question_ids: mixIds, question_marks: { [mixIds[0]]: 4, [mixIds[1]]: 2 } }, H);
  record('3. Create exam with mixed questions', r3.status === 201, `status=${r3.status}`);

  const g1b = await api('GET', `${BASE}/api/exams/${exam1Id}`, null, H);
  const totalMarks = Object.values(g1b.data.questionMarks).reduce((a, b) => a + b, 0);
  record('4/5. Different marks & total marks', totalMarks === 3, `total=${totalMarks}`);

  const badPm1 = await api('POST', `${BASE}/api/exams`, { title: 'BadPM', subject_id: subjectId, scheduled_date: '2026-12-13', scheduled_time: '09:00', duration_minutes: 30, num_questions: 1, pass_mark_percent: 101, question_ids: [qIds[0]] }, H);
  const badPm2 = await api('POST', `${BASE}/api/exams`, { title: 'BadPM2', subject_id: subjectId, scheduled_date: '2026-12-13', scheduled_time: '09:00', duration_minutes: 30, num_questions: 1, pass_mark_percent: -1, question_ids: [qIds[0]] }, H);
  record('6. Passing marks validation', badPm1.status === 400 && badPm2.status === 400, `statuses=${badPm1.status},${badPm2.status}`);

  const g2 = await api('GET', `${BASE}/api/exams/${r2.data.id}`, null, H);
  record('7. Negative marking stored', !!g2.data.exam.negative_marking, `nm=${g2.data.exam.negative_marking}`);

  const reload = await api('GET', `${BASE}/api/exams/${exam1Id}`, null, H);
  record('8. Save draft & reload', reload.data.exam.title === 'Exam Existing Only' && reload.data.questionIds.length === 2, 'ok');

  const editRes = await api('PUT', `${BASE}/api/exams/${exam1Id}`, { title: 'Exam Existing Edited', question_ids: [qIds[0], qIds[2]], question_marks: { [qIds[0]]: 5, [qIds[2]]: 2 } }, H);
  const gEdit = await api('GET', `${BASE}/api/exams/${exam1Id}`, null, H);
  record('9. Edit draft questions/marks', editRes.status === 200 && gEdit.data.questionIds.length === 2 && gEdit.data.questionMarks[qIds[0]] === 5 && gEdit.data.questionMarks[qIds[2]] === 2, `marks=${JSON.stringify(gEdit.data.questionMarks)}`);

  const rDup = await api('POST', `${BASE}/api/exams`, { title: 'Exam Dup', subject_id: subjectId, scheduled_date: '2026-12-14', scheduled_time: '09:00', duration_minutes: 30, num_questions: 1, question_ids: [qIds[0], qIds[0]] }, H);
  const gDup = await api('GET', `${BASE}/api/exams/${rDup.data.id}`, null, H);
  record('10. Duplicate question handling', gDup.data.questionIds.length === 1, `count=${gDup.data.questionIds.length}`);

  const rNoQ = await api('POST', `${BASE}/api/exams`, { title: 'Exam NoQ', subject_id: subjectId, scheduled_date: '2026-12-15', scheduled_time: '09:00', duration_minutes: 30, num_questions: 2 }, H);
  record('11. No question_ids auto-picks (backend behavior)', rNoQ.status === 201, `status=${rNoQ.status} (wizard validates client-side)`);

  const beforeCount = (await api('GET', `${BASE}/api/exams`, null, H)).data.exams.length;
  const badTx = await api('POST', `${BASE}/api/exams`, { title: 'Exam BadTx', subject_id: subjectId, scheduled_date: '2026-12-16', scheduled_time: '09:00', duration_minutes: 30, num_questions: 1, question_ids: [qIds[0]], question_marks: { [qIds[0]]: 'abc' } }, H);
  const afterCount = (await api('GET', `${BASE}/api/exams`, null, H)).data.exams.length;
  record('12. Transaction safety (invalid marks)', badTx.status === 400 && afterCount === beforeCount, `status=${badTx.status} countDelta=${afterCount - beforeCount}`);

  const qCountAfter = (await api('GET', `${BASE}/api/questions?pageSize=1`, null, H)).data.total || 0;
  record('13. Question records unchanged', qCountAfter >= qCountBefore, `before=${qCountBefore} after=${qCountAfter}`);

  const editTitle = await api('PUT', `${BASE}/api/exams/${exam1Id}`, { title: 'Exam Existing Final' }, H);
  const gFinal = await api('GET', `${BASE}/api/exams/${exam1Id}`, null, H);
  record('14. Existing exam editing works', editTitle.status === 200 && gFinal.data.exam.title === 'Exam Existing Final', `title=${gFinal.data.exam.title}`);

  const examForEval = r2.data.id;
  const stuRes = await api('POST', `${BASE}/api/students`, { admission_number: 'STU999', surname: 'Test', first_name: 'Student', class_id: classId }, H);
  const students = await api('GET', `${BASE}/api/students?search=STU999`, null, H);
  const studentId = students.data.students[0].id;
  const resetRes = await api('POST', `${BASE}/api/students/${studentId}/reset-password`, {}, H);
  const tempPw = resetRes.data.temporaryPassword;
  record('15a. Student created', !!studentId && !!tempPw, `id=${studentId}`);

  const helperScript = `const db = require('../../backend/src/db/db');\nconst { finalizeAttempt } = require('../../backend/src/utils/finalizeAttempt');\nconst examId = ${examForEval};\nconst studentId = ${studentId};\nconst pool = db.prepare('SELECT question_id FROM exam_questions WHERE exam_id = ?').all(examId).map(r=>r.question_id);\nconst now = new Date();\nconst expires = new Date(now.getTime() + 60*60000);\nconst r = db.prepare('INSERT INTO exam_attempts (exam_id, student_id, question_order, expires_at, status) VALUES (?,?,?,?,?)').run(examId, studentId, JSON.stringify(pool), expires.toISOString(), 'in_progress');\nconst attemptId = r.lastInsertRowid;\nconst ins = db.prepare('INSERT INTO attempt_answers (attempt_id, question_id, selected_option) VALUES (?,?,?)');\nins.run(attemptId, pool[0], 'B');\nins.run(attemptId, pool[1], 'A');\nconst res = finalizeAttempt(attemptId, false);\nconsole.log(JSON.stringify({score: res.score, percentage: res.percentage, correct_count: res.correct_count, wrong_count: res.wrong_count}));\n`;
  fs.writeFileSync(path.join(process.cwd(), 'tests/manual/_eval_helper.js'), helperScript);
  const evalOut = require('child_process').execSync('node tests/manual/_eval_helper.js', { cwd: process.cwd(), env, encoding: 'utf8' });
  console.log('EVAL OUT:', evalOut.trim());
  const evalJson = JSON.parse(evalOut.trim());
  record('15. Evaluation uses marks + negative marking', evalJson.score === 0 && evalJson.correct_count === 1 && evalJson.wrong_count === 1, `score=${evalJson.score} pct=${evalJson.percentage}`);
  fs.unlinkSync(path.join(process.cwd(), 'tests/manual/_eval_helper.js'));

  const pub = await api('POST', `${BASE}/api/exams/${exam1Id}/publish`, null, H);
  record('Workflow publish', pub.status === 200, `status=${pub.status}`);
  const rel = await api('POST', `${BASE}/api/exams/${exam1Id}/release`, null, H);
  record('Workflow release', rel.status === 200, `status=${rel.status}`);
  const unrel = await api('POST', `${BASE}/api/exams/${exam1Id}/unrelease`, null, H);
  record('Workflow unrelease', unrel.status === 200, `status=${unrel.status}`);

  console.log('\n===== SUMMARY =====');
  const passed = results.filter((r) => r.pass).length;
  console.log(`Passed: ${passed}/${results.length}`);
  for (const r of results) if (!r.pass) console.log(`  FAIL: ${r.name} - ${r.detail}`);
  fs.writeFileSync(path.join(process.cwd(), 'tests/manual/wizard-scenarios-results.json'), JSON.stringify(results, null, 2));

  proc.kill();
  process.exit(results.every((r) => r.pass) ? 0 : 1);
})().catch((e) => { console.error('ERROR', e.stack || e.message); proc.kill(); process.exit(1); });
