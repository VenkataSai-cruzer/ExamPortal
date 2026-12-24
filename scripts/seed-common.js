// Shared helpers for seed scripts: admin login via API.
// Password resolution: ADMIN_PASS env > CBT_ADMIN_PASSWORD env >
// backend/.env CBT_ADMIN_PASSWORD > 'admin123' (fresh-install default).
const fs = require('fs');
const path = require('path');

function adminPassword() {
  if (process.env.ADMIN_PASS) return process.env.ADMIN_PASS;
  if (process.env.CBT_ADMIN_PASSWORD) return process.env.CBT_ADMIN_PASSWORD;
  try {
    const env = fs.readFileSync(path.join(__dirname, '..', 'services', 'backend', '.env'), 'utf8');
    for (const line of env.split(/\r?\n/)) {
      const m = line.match(/^CBT_ADMIN_PASSWORD=(.*)$/);
      if (m) return m[1].trim().replace(/^["']|["']$/g, '');
    }
  } catch { /* no backend/.env yet */ }
  return 'admin123';
}

function makeApi(base) {
  return async function api(method, p, body, token) {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${data.error || ''}`);
    return data;
  };
}

async function login(api) {
  const username = process.env.ADMIN_USER || 'admin';
  const { token } = await api('POST', '/api/auth/admin/login', { username, password: adminPassword() });
  return token;
}

async function ensureClass(api, token, name) {
  const { classes } = await api('GET', '/api/meta/classes', null, token);
  const found = classes.find((c) => c.name === name);
  if (found) return found;
  const created = await api('POST', '/api/meta/classes', { name }, token);
  return { id: created.id, name };
}

async function ensureSubject(api, token, name) {
  const { subjects } = await api('GET', '/api/meta/subjects', null, token);
  const found = subjects.find((s) => s.name === name);
  if (found) return found;
  const created = await api('POST', '/api/meta/subjects', { name }, token);
  return { id: created.id, name };
}

// Idempotent: reuse existing questions with same text+subject+class.
async function ensureQuestions(api, token, subjectId, classId, questions) {
  const { questions: existing } = await api('GET',
    `/api/questions?subjectId=${subjectId}&classId=${classId}&pageSize=200`, null, token);
  const byText = new Map(existing.map((q) => [q.question_text.trim(), q.id]));
  const ids = []; let created = 0;
  for (const [difficulty, text, options, correct] of questions) {
    if (byText.has(text.trim())) { ids.push(byText.get(text.trim())); continue; }
    const q = await api('POST', '/api/questions', {
      subject_id: subjectId, class_id: classId, question_text: text,
      option_a: options[0], option_b: options[1], option_c: options[2], option_d: options[3],
      correct_option: correct, difficulty,
    }, token);
    ids.push(q.id); created++;
  }
  return { ids, created, reused: ids.length - created };
}

module.exports = { adminPassword, makeApi, login, ensureClass, ensureSubject, ensureQuestions };
