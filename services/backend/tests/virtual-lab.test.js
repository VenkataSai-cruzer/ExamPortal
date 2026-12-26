// VIRTUAL LAB: one whole lab day, simulated exactly, no laptops.
//
// Real Teacher backend + 3 real kiosk agents (own identity, hostname
// and fake kiosk window per PC) over real HTTP/Socket.IO. This is the
// automated stand-in for the two-laptop manual test: every flow that
// broke on real laptops (PC on before Teacher, Start Kiosk not
// opening, second Start, Stop, reboot, Update-all, Teacher restart)
// must pass here before a release is called working.
//
// Not proven here (still needs real hardware): Electron rendering /
// fullscreen lockdown, Windows installer + UAC, UDP discovery on a
// real switch, CCTV, lab-scale load. See docs/VIRTUAL-LAB.md.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { VirtualLab, sleep, pidAlive } = require('./helpers/virtualLab');

const lab = new VirtualLab({ pcCount: 3 });
const step = (name) => console.log(`  VLAB ✓ ${name}`);
let examId;
const students = []; // { admission, tempPassword, pc, token, attemptId }

before(async () => { await lab.init(); });
after(async () => { await lab.shutdown(); });

test('virtual lab: full lab day on 3 simulated PCs', { timeout: 300000 }, async () => {
  const { base } = lab;

  // 1. Student PCs switched on BEFORE the Teacher (the beta.12/13
  //    connect failure): agents must find Teacher when it appears,
  //    with nobody opening anything on the student PCs.
  lab.startAllPcs();
  await sleep(3000);
  await lab.startTeacher();
  await lab.waitAllOnline(90000);
  let devices = await lab.devices();
  assert.strictEqual(devices.length, 3, 'exactly 3 PCs registered, no duplicates');
  assert.ok(devices.every((d) => !d.approved), 'new PCs wait for approval');
  step('student PCs on first -> Teacher on -> all 3 online by themselves, pending approval');

  // 2. One-time lab setup: approve + layout PC-001..003.
  for (const pc of lab.pcs) {
    const d = lab.deviceFor(pc, devices);
    pc.deviceId = d.device_id;
    await axios.patch(`${base}/api/admin/kiosks/devices/${d.id}`, {
      approved: true, is_active: true,
      system_number: `PC-00${pc.index}`, lab_row: 1, lab_seat: pc.index,
    }, { headers: lab.admin });
  }
  await lab.waitAllOnline();
  step('approved with layout PC-001..PC-003, still online');

  // 3. Class, students, questions, exam (offline local route).
  const classId = (await axios.post(`${base}/api/meta/classes`,
    { name: 'III CSE-A (Virtual Lab)' }, { headers: lab.admin })).data.id;
  const subjectId = (await axios.post(`${base}/api/meta/subjects`,
    { name: 'Operating Systems (Virtual Lab)' }, { headers: lab.admin })).data.id;
  for (let i = 1; i <= 3; i++) {
    const admission = `VLAB00${i}`;
    await axios.post(`${base}/api/students`, {
      admission_number: admission, surname: 'Virtual', first_name: `Student${i}`, class_id: classId,
    }, { headers: lab.admin });
    const list = (await axios.get(`${base}/api/students`, { headers: lab.admin })).data.students;
    const row = list.find((s) => s.admission_number === admission);
    const tempPassword = (await axios.post(
      `${base}/api/students/${row.id}/reset-password`, {}, { headers: lab.admin })).data.temporaryPassword;
    students.push({ admission, tempPassword });
  }
  const questionIds = [];
  for (let i = 0; i < 4; i++) {
    const q = await axios.post(`${base}/api/questions`, {
      subject_id: subjectId, question_text: `Virtual lab question ${i + 1}`,
      option_a: 'Right', option_b: 'Wrong', option_c: 'Wrong', option_d: 'Wrong',
      correct_option: 'A',
    }, { headers: lab.admin });
    questionIds.push(q.data.id);
  }
  examId = (await axios.post(`${base}/api/exams`, {
    title: 'Virtual Lab Exam', subject_id: subjectId, class_id: classId,
    scheduled_date: '2026-12-31', scheduled_time: '09:00', duration_minutes: 30,
    num_questions: 4, question_ids: questionIds,
  }, { headers: lab.admin })).data.id;
  step('class, 3 students, 4 questions, exam created');

  // 4. Start Kiosk: every window opens exactly once, with a token.
  //    (Socket + heartbeat both deliver; dedupe must prevent doubles.)
  const start1 = await axios.post(`${base}/api/exams/${examId}/start-kiosk`, {}, { headers: lab.admin });
  assert.strictEqual(start1.data.kioskLaunch.launched, 3);
  await lab.waitFor(() => lab.pcs.every((pc) => lab.windowOpen(pc)), 30000,
    'all kiosk windows open after Start Kiosk');
  await sleep(4000); // let any duplicate delivery land
  for (const pc of lab.pcs) {
    const opens = lab.kioskEvents(pc).filter((e) => e.event === 'open');
    assert.strictEqual(opens.length, 1, `${pc.hostname} window opened exactly once`);
    assert.ok(opens[0].hasAssignmentToken, `${pc.hostname} launched with assignment token`);
    assert.strictEqual(opens[0].serverUrl, base, `${pc.hostname} launched with Teacher URL`);
  }
  step('Start Kiosk opened all 3 windows exactly once, with tokens');

  // 5. Students log in on their seated PC; lobby presence confirms.
  const plans = (await axios.get(`${base}/api/admin/seating/plans`,
    { headers: lab.admin, params: { examId } })).data.plans;
  const assignments = (await axios.get(
    `${base}/api/admin/seating/plans/${plans[0].id}`, { headers: lab.admin })).data.assignments;
  assert.strictEqual(assignments.length, 3, 'all 3 students seated');
  for (const pc of lab.pcs) {
    const seat = assignments.find((a) => a.device_id === pc.deviceId);
    assert.ok(seat, `${pc.hostname} has a seated student`);
    const student = students.find((s) => s.admission === seat.admission_number);
    student.pc = pc;
    const opens = lab.kioskEvents(pc).filter((e) => e.event === 'open');
    const assignmentToken = opens[opens.length - 1].assignmentToken;
    const first = await axios.post(`${base}/api/auth/student/login`, {
      admissionNumber: student.admission, password: student.tempPassword, assignmentToken,
    });
    await axios.post(`${base}/api/auth/student/change-password`,
      { currentPassword: student.tempPassword, newPassword: 'student-pass-123' },
      { headers: { Authorization: `Bearer ${first.data.token}` } });
    const login = await axios.post(`${base}/api/auth/student/login`, {
      admissionNumber: student.admission, password: 'student-pass-123', assignmentToken,
    });
    student.token = login.data.token;
    const available = (await axios.get(`${base}/api/exam-session/available`,
      { headers: { Authorization: `Bearer ${student.token}` } })).data;
    assert.strictEqual(available.exams.length, 1, 'lobby shows only the assigned exam');
    assert.strictEqual(available.exams[0].identity_status, 'confirmed',
      `${student.admission} present in lobby on ${pc.hostname}`);
  }
  step('students logged in on seated PCs; lobby presence confirmed for all 3');

  // 6. Stop Kiosk from lobby: windows close, agents stay online.
  await axios.post(`${base}/api/exams/${examId}/stop-kiosk`, {}, { headers: lab.admin });
  await lab.waitFor(() => lab.pcs.every((pc) => !lab.windowOpen(pc)), 30000,
    'all windows closed after Stop Kiosk');
  await lab.waitAllOnline();
  step('Stop Kiosk closed all windows; agents still online in background');

  // 7. Second Start Kiosk (the white-screen / no-reopen regression):
  //    windows must open again on every PC.
  await axios.post(`${base}/api/exams/${examId}/start-kiosk`, {}, { headers: lab.admin });
  await lab.waitFor(() => lab.pcs.every((pc) => lab.windowOpen(pc)), 30000,
    'all windows reopened on second Start Kiosk');
  step('second Start Kiosk reopened all windows');

  // 8. PC-002 reboots in the lobby: agent returns by itself with the
  //    same identity, Teacher Start Kiosk reopens its window, and no
  //    PC ends up with two windows.
  const pc2 = lab.pcs[1];
  await lab.rebootPc(pc2);
  await lab.waitAllOnline(60000);
  devices = await lab.devices();
  assert.strictEqual(devices.length, 3, 'reboot created no duplicate PC');
  assert.strictEqual(lab.deviceFor(pc2, devices).device_id, pc2.deviceId,
    'PC-002 kept its identity after reboot');
  assert.ok(!lab.windowOpen(pc2), 'PC-002 window closed by reboot');
  await axios.post(`${base}/api/exams/${examId}/start-kiosk`, {}, { headers: lab.admin });
  await lab.waitFor(() => lab.pcs.every((pc) => lab.windowOpen(pc)), 30000,
    'all windows open after PC-002 reboot + Start Kiosk');
  for (const pc of lab.pcs) {
    const alive = lab.kioskEvents(pc).filter((e) => e.event === 'open' && pidAlive(e.pid));
    assert.strictEqual(alive.length, 1, `${pc.hostname} has exactly one live window`);
  }
  step('PC-002 rebooted -> back online itself, same identity, window reopened, one window per PC');

  // 9. Start Exam (readiness gate passes: all present), answer, submit.
  //    Windows were closed/reopened since first login, so each student
  //    logs in again in the reopened kiosk (new device session) —
  //    exactly what a real student does; the old token must not work.
  for (const student of students) {
    const opens = lab.kioskEvents(student.pc).filter((e) => e.event === 'open');
    const login = await axios.post(`${base}/api/auth/student/login`, {
      admissionNumber: student.admission, password: 'student-pass-123',
      assignmentToken: opens[opens.length - 1].assignmentToken,
    });
    student.token = login.data.token;
  }
  const startExam = await axios.post(`${base}/api/exams/${examId}/start-exam`, {}, { headers: lab.admin });
  assert.strictEqual(startExam.data.flow_state, 'live');
  for (const student of students) {
    const headers = { Authorization: `Bearer ${student.token}` };
    const started = await axios.post(`${base}/api/exam-session/${examId}/start`, {}, { headers });
    student.attemptId = started.data.attemptId;
    assert.strictEqual(started.data.questions.length, 4);
    assert.ok(!JSON.stringify(started.data).includes('correct_option'),
      'answer key must not reach student PC');
    for (const q of started.data.questions) {
      await axios.post(`${base}/api/exam-session/attempt/${student.attemptId}/answer`, {
        questionId: q.id, selectedOption: 'A', clientUpdatedAt: Date.now(),
      }, { headers });
    }
  }
  await axios.post(`${base}/api/exam-session/attempt/${students[0].attemptId}/heartbeat`,
    { tabSwitch: true }, { headers: { Authorization: `Bearer ${students[0].token}` } });
  const live = (await axios.get(`${base}/api/admin/live/exams/${examId}`,
    { headers: lab.admin })).data;
  assert.strictEqual(live.summary.in_progress, 3, 'Live Monitor sees 3 in progress');
  assert.ok(live.events.some((e) => e.type === 'tab_switch'), 'tab switch flagged');
  for (const student of students) {
    await axios.post(`${base}/api/exam-session/attempt/${student.attemptId}/submit`, {},
      { headers: { Authorization: `Bearer ${student.token}` } });
  }
  step('exam live on 3 PCs, answers autosaved, tab-switch flagged, all submitted');

  // 10. End Exam: windows close, results + certificates correct.
  await axios.post(`${base}/api/exams/${examId}/end-exam`, {}, { headers: lab.admin });
  await lab.waitFor(() => lab.pcs.every((pc) => !lab.windowOpen(pc)), 30000,
    'all windows closed after End Exam');
  await lab.waitAllOnline();
  const results = (await axios.get(`${base}/api/results/exam/${examId}`,
    { headers: lab.admin })).data;
  const rows = results.results || results.attempts || [];
  assert.strictEqual(rows.length, 3, '3 result rows');
  assert.ok(rows.every((r) => Number(r.score) === 4), 'every student scored 4/4');
  const certs = (await axios.get(`${base}/api/certificates`,
    { headers: lab.admin, params: { examId } })).data.certificates;
  assert.strictEqual(certs.length, 3, '3 certificates auto-generated');
  step('End Exam closed kiosks; results 4/4 x3; certificates generated');

  // 11. Update all student PCs from Teacher: every PC receives the
  //     command and reports its update status back to Laboratory.
  const update = await axios.post(`${base}/api/admin/releases/student-update`, {},
    { headers: lab.admin });
  assert.strictEqual(update.data.count, 3);
  await lab.waitFor(() => lab.pcs.every((pc) =>
    lab.kioskEvents(pc).some((e) => e.event === 'check-update')), 30000,
    'update-check reached all PCs');
  await lab.waitFor(async () => {
    const devs = await lab.devices();
    return lab.pcs.every((pc) => lab.deviceFor(pc, devs).update_status === 'Up to date');
  }, 30000, 'update status reported back to Laboratory');
  step('Update-all reached all 3 PCs; status reported back per PC');

  // 12. Teacher restart: PCs reconnect by themselves, approval and
  //     system numbers preserved, no duplicates.
  await lab.stopTeacher();
  await sleep(2000);
  await lab.startTeacher();
  await lab.waitAllOnline(90000);
  devices = await lab.devices();
  assert.strictEqual(devices.length, 3, 'Teacher restart created no duplicates');
  for (const pc of lab.pcs) {
    const d = lab.deviceFor(pc, devices);
    assert.strictEqual(d.device_id, pc.deviceId, `${pc.hostname} identity preserved`);
    assert.ok(d.approved, `${pc.hostname} still approved`);
    assert.strictEqual(d.system_number, `PC-00${pc.index}`);
  }
  step('Teacher restarted -> all PCs reconnected themselves, identity/approval preserved');

  console.log('  VLAB ✓ VIRTUAL LAB FULL DAY PASSED');
});
