const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-cert-'));
const PORT = 3106;
const BASE = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, CBT_DATA_DIR: DATA, PORT: String(PORT), CBT_ADMIN_PASSWORD: 'TestPassword123', JWT_SECRET: 'x'.repeat(40), CBT_CERT_STORAGE_DIR: path.join(DATA, 'certs') };
const errFd = fs.openSync('/tmp/cert_srv.err','w');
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
  const adminLogin = await api('POST', `${BASE}/api/auth/admin/login`, { username: 'admin', password: 'TestPassword123' });
  const HA = { Authorization: `Bearer ${adminLogin.data.token}` };
  record('Admin login', adminLogin.status === 200, `status=${adminLogin.status}`);

  // Create subject + class
  const subj = await api('POST', `${BASE}/api/meta/subjects`, { name: 'Math' }, HA);
  const subjectId = subj.data.id;
  let classes = (await api('GET', `${BASE}/api/meta/classes`)).data.classes;
  let classId;
  if (!classes || classes.length === 0) { const c = await api('POST', `${BASE}/api/meta/classes`, { name: 'JSS1' }, HA); classId = c.data.id; }
  else classId = classes[0].id;

  // Create question
  await api('POST', `${BASE}/api/questions`, { subject_id: subjectId, class_id: classId, question_text: 'Q1?', option_a: 'A', option_b: 'B', option_c: 'C', option_d: 'D', correct_option: 'A', difficulty: 'easy' }, HA);
  const qs = await api('GET', `${BASE}/api/questions?subjectId=${subjectId}`, null, HA);
  const qids = qs.data.questions.slice(0, 1).map((q) => q.id);

  // Create student
  await api('POST', `${BASE}/api/students`, { admission_number: 'STU300', surname: 'S', first_name: 'Student3', class_id: classId }, HA);
  const students = await api('GET', `${BASE}/api/students?search=STU300`, null, HA);
  const studentId = students.data.students[0].id;
  const resetRes = await api('POST', `${BASE}/api/students/${studentId}/reset-password`, {}, HA);
  const tempPw = resetRes.data.temporaryPassword;

  // Create + publish + release exam
  const today = new Date().toISOString().slice(0, 10);
  const examRes = await api('POST', `${BASE}/api/exams`, { title: 'Cert Exam', subject_id: subjectId, class_id: classId, scheduled_date: today, scheduled_time: '10:00', duration_minutes: 10, num_questions: 1, question_ids: qids }, HA);
  const examId = examRes.data.id;
  await api('POST', `${BASE}/api/exams/${examId}/publish`, null, HA);
  await api('POST', `${BASE}/api/exams/${examId}/release`, null, HA);

  // Device
  const deviceId = 'certdev-' + Date.now();
  const reg = await api('POST', `${BASE}/api/kiosk/register`, { device_id: deviceId, hostname: 'laptop', device_label: 'laptop', app_version: '1.0', os_info: 'win' });
  const kiosks = await api('GET', `${BASE}/api/admin/kiosks/devices`, null, HA);
  const devRow = kiosks.data.devices.find((d) => d.device_id === deviceId);
  await api('PATCH', `${BASE}/api/admin/kiosks/devices/${devRow.id}`, { approved: 1, is_active: 1 }, HA);
  const HD = { Authorization: `Bearer ${reg.data.device_token}` };
  await api('POST', `${BASE}/api/kiosk/heartbeat`, { app_version: '1.0' }, HD);
  await sleep(100);

  // Seating
  const planRes = await api('POST', `${BASE}/api/admin/seating/plans`, { exam_id: examId, mode: 'normal', student_ids: [studentId], device_ids: [deviceId], assignments: [{ studentId, deviceId }] }, HA);
  const planId = planRes.data.planId;
  await api('POST', `${BASE}/api/admin/seating/plans/${planId}/lock`, null, HA);
  const startRes = await api('POST', `${BASE}/api/admin/kiosks/start`, { examId, planId }, HA);
  const assignmentToken = startRes.data.results[0].assignmentToken;

  // Student takes exam
  const studentLogin = await api('POST', `${BASE}/api/auth/student/login`, { admissionNumber: 'STU300', password: tempPw, assignmentToken });
  const HS = { Authorization: `Bearer ${studentLogin.data.token}` };
  const startAttempt = await api('POST', `${BASE}/api/exam-session/${examId}/start`, null, HS);
  const attemptId = startAttempt.data.attemptId || startAttempt.data.attempt.id;
  await api('POST', `${BASE}/api/exam-session/attempt/${attemptId}/answer`, { questionId: qids[0], selectedOption: 'A' }, HS);
  const submit = await api('POST', `${BASE}/api/exam-session/attempt/${attemptId}/submit`, null, HS);
  record('Exam submitted (passed)', submit.status === 200, `status=${submit.status}`);

  // Template: create
  const tplRes = await api('POST', `${BASE}/api/certificate-templates`, { name: 'Default', body_template: 'Cert for {{recipient_name}} exam {{exam_name}} marks {{marks}} id {{certificate_id}}' }, HA);
  const tplId = tplRes.data.id;
  record('Template created', tplRes.status === 201, `status=${tplRes.status} id=${tplId}`);

  // Validate placeholder rejection
  const badTpl = await api('POST', `${BASE}/api/certificate-templates`, { name: 'Bad', body_template: 'Hello {{foo_bar}}' }, HA);
  record('Unknown placeholder rejected', badTpl.status === 400, `status=${badTpl.status}`);

  // Preview
  const preview = await fetch(`${BASE}/api/certificate-templates/${tplId}/preview`, { method: 'POST', headers: HA });
  record('Template preview', preview.status === 200, `status=${preview.status}`);

  // Activate
  const act = await api('POST', `${BASE}/api/certificate-templates/${tplId}/activate`, null, HA);
  record('Template activated', act.status === 200, `status=${act.status}`);

  // Generate certificate
  const gen = await api('POST', `${BASE}/api/certificates/generate`, { examId }, HA);
  record('Certificate generated', gen.data.generated && gen.data.generated.length === 1, `generated=${gen.data.generated && gen.data.generated.length}`);
  const certId = gen.data.generated[0].certificate_id;
  const certNumber = gen.data.generated[0].certificate_number;

  // Duplicate prevention
  const gen2 = await api('POST', `${BASE}/api/certificates/generate`, { examId }, HA);
  record('Duplicate generation skipped', gen2.data.skipped && gen2.data.skipped.length === 1, `skipped=${gen2.data.skipped && gen2.data.skipped.length}`);

  // Download single
  const dl = await fetch(`${BASE}/api/certificates/${certId}/download`, { headers: HA });
  record('Download single PDF', dl.status === 200 && dl.headers.get('content-type') === 'application/pdf', `status=${dl.status}`);
  const buf = Buffer.from(await dl.arrayBuffer());
  // verify PDF has content and QR (just size check)
  record('PDF non-empty', buf.length > 1000, `size=${buf.length}`);
  // stored file exists
  const storedPath = path.join(DATA, 'certs', `${certNumber}.pdf`);
  record('PDF stored on disk', fs.existsSync(storedPath), storedPath);

  // Verify endpoint (LAN)
  const verify = await api('GET', `${BASE}/api/verify/${certNumber}`);
  record('Verify certificate', verify.status === 200 && verify.data.valid === true, `valid=${verify.data.valid} status=${verify.data.status}`);

  // Revoke
  const rev = await api('POST', `${BASE}/api/certificates/${certId}/revoke`, { reason: 'test' }, HA);
  record('Revoke certificate', rev.status === 200, `status=${rev.status}`);
  const verifyRevoked = await api('GET', `${BASE}/api/verify/${certNumber}`);
  record('Revoked shows invalid', verifyRevoked.data.valid === false && verifyRevoked.data.status === 'revoked', `valid=${verifyRevoked.data.valid}`);

  // Reissue
  const reissue = await api('POST', `${BASE}/api/certificates/${certId}/reissue`, {}, HA);
  record('Reissue certificate', reissue.status === 200, `status=${reissue.status}`);
  const newCertNumber = reissue.data.certificate_number;
  record('Reissue new ID', newCertNumber !== certNumber, `old=${certNumber} new=${newCertNumber}`);
  const verifyOld = await api('GET', `${BASE}/api/verify/${certNumber}`);
  record('Old cert shows reissued_to', !!verifyOld.data.reissued_to, `reissued_to=${verifyOld.data.reissued_to}`);
  const verifyNew = await api('GET', `${BASE}/api/verify/${newCertNumber}`);
  record('New cert shows reissued_from', verifyNew.data.reissued_from === certNumber, `reissued_from=${verifyNew.data.reissued_from}`);

  // Bulk download ZIP
  const zipRes = await fetch(`${BASE}/api/certificates/exam/${examId}/download-all`, { headers: HA });
  record('Bulk ZIP download', zipRes.status === 200, `status=${zipRes.status}`);

  console.log('\n===== SUMMARY =====');
  const passed = results.filter((r) => r.pass).length;
  console.log(`Passed: ${passed}/${results.length}`);
  for (const r of results) if (!r.pass) console.log(`  FAIL: ${r.name} - ${r.detail}`);
  fs.writeFileSync(path.join(process.cwd(), 'tests/manual/cert-results.json'), JSON.stringify(results, null, 2));

  proc.kill();
  process.exit(results.every((r) => r.pass) ? 0 : 1);
})().catch((e) => { console.error('ERROR', e.stack || e.message); proc.kill(); process.exit(1); });
