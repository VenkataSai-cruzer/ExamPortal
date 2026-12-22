import { useEffect, useState } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import { Subject, ClassItem, AcademicSession } from '../../types';

interface SelectedQuestion { id: number; marks: number; }
interface QuestionRow {
  id: number; question_text: string;
  option_a: string; option_b: string; option_c: string; option_d: string;
  correct_option: string; difficulty: string;
  subject_id: number; subject_name?: string; class_id?: number | null; class_name?: string | null;
}
interface NewQuestion {
  subject_id: string; question_text: string;
  option_a: string; option_b: string; option_c: string; option_d: string;
  correct_option: string; difficulty: string;
}
interface WizardProps {
  open: boolean;
  onClose: () => void;
  onCreated: (id: number, published: boolean) => void;
  showToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
  onSetupSeating?: (examId: number) => void;
}

const emptyNewQuestion: NewQuestion = {
  subject_id: '', question_text: '', option_a: '', option_b: '', option_c: '', option_d: '',
  correct_option: 'A', difficulty: 'medium',
};

export default function ExamCreationWizard({ open, onClose, onCreated, showToast, onSetupSeating }: WizardProps) {
  const [step, setStep] = useState(1);
  const [title, setTitle] = useState('');
  const [subject_id, setSubject_id] = useState('');
  const [class_id, setClass_id] = useState('');
  const [session_id, setSession_id] = useState('');
  const [description, setDescription] = useState('');
  const [duration_minutes, setDuration_minutes] = useState(60);
  const [pass_mark_percent, setPass_mark_percent] = useState(50);
  const [negative_marking, setNegative_marking] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [scheduled_date, setScheduled_date] = useState('');
  const [scheduled_time, setScheduled_time] = useState('');
  const [shuffle_questions, setShuffle_questions] = useState(true);
  const [shuffle_options, setShuffle_options] = useState(true);
  const [adaptive, setAdaptive] = useState(false);
  const [is_practice, setIs_practice] = useState(false);

  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [sessions, setSessions] = useState<AcademicSession[]>([]);
  const [allQuestions, setAllQuestions] = useState<QuestionRow[]>([]);
  const [selected, setSelected] = useState<SelectedQuestion[]>([]);
  const [newQuestion, setNewQuestion] = useState<NewQuestion>(emptyNewQuestion);
  const [showNewQuestion, setShowNewQuestion] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [createdExamId, setCreatedExamId] = useState<number | null>(null);
  const [importingQuestions, setImportingQuestions] = useState(false);

  async function importQuestionsCSV(file: File) {
    setImportingQuestions(true);
    setError('');
    try {
      const form = new FormData();
      form.append('file', file);
      // Build query params for subject and class context
      const params = new URLSearchParams();
      if (subject_id) params.set('subjectId', subject_id);
      if (class_id) params.set('classId', class_id);
      const res = await api.post(`/questions/import?${params}`, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      const { created, errors } = res.data;
      showToast(`${created} question${created !== 1 ? 's' : ''} imported.`);
      if (errors?.length) showToast(`${errors.length} row(s) skipped — check format.`, 'error');
      // Reload questions
      const qRes = await api.get('/questions?pageSize=200');
      setAllQuestions(qRes.data.questions || []);
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setImportingQuestions(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setTitle(''); setSubject_id(''); setClass_id(''); setSession_id(''); setDescription('');
    setDuration_minutes(60); setPass_mark_percent(50); setNegative_marking(false);
    setInstructions(''); setScheduled_date(''); setScheduled_time('');
    setShuffle_questions(true); setShuffle_options(true);
    setSelected([]); setAllQuestions([]); setShowNewQuestion(false); setError('');
    setCreatedExamId(null);
    loadMeta();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function loadMeta() {
    try {
      const [subjRes, classRes, sessRes, qRes] = await Promise.all([
        api.get('/meta/subjects'),
        api.get('/meta/classes'),
        api.get('/meta/sessions'),
        api.get('/questions?pageSize=200'),
      ]);
      setSubjects(subjRes.data.subjects || []);
      setClasses(classRes.data.classes || []);
      setSessions(sessRes.data.sessions || []);
      setAllQuestions(qRes.data.questions || []);
    } catch (e) { /* handled on use */ }
  }

  const availableQuestions = allQuestions.filter((q) => {
    if (subject_id && q.subject_id !== Number(subject_id)) return false;
    if (class_id && q.class_id && Number(q.class_id) !== Number(class_id)) return false;
    return true;
  });

  const totalMarks = selected.reduce((sum, s) => sum + (Number(s.marks) || 0), 0);

  function toggleQuestion(q: QuestionRow) {
    setSelected((prev) => {
      if (prev.some((s) => s.id === q.id)) return prev.filter((s) => s.id !== q.id);
      return [...prev, { id: q.id, marks: 1 }];
    });
  }

  function setMark(qid: number, marks: number) {
    setSelected((prev) => prev.map((s) => (s.id === qid ? { ...s, marks } : s)));
  }

  function removeQuestion(qid: number) {
    setSelected((prev) => prev.filter((s) => s.id !== qid));
  }

  function validateStep(): string {
    if (step === 1) {
      if (!title.trim()) return 'Examination name is required.';
      if (!subject_id) return 'Subject is required.';
    }
    if (step === 2) {
      if (!scheduled_date) return 'Scheduling date is required.';
      if (!scheduled_time) return 'Scheduling time is required.';
      if (!Number(duration_minutes) || Number(duration_minutes) < 1) return 'Duration must be at least 1 minute.';
      if (Number(pass_mark_percent) < 0 || Number(pass_mark_percent) > 100) return 'Passing marks must be between 0 and 100.';
    }
    if (step === 3) {
      if (selected.length < 1) return 'Select at least one question.';
      for (const s of selected) {
        if (!Number.isInteger(Number(s.marks)) || Number(s.marks) < 0) return 'Each question mark must be a non-negative integer.';
      }
    }
    return '';
  }

  async function createQuestion() {
    const b = newQuestion;
    if (!b.question_text.trim() || !b.subject_id) {
      setError('Question text and subject are required.');
      return;
    }
    if (!b.option_a.trim() || !b.option_b.trim() || !b.option_c.trim() || !b.option_d.trim()) {
      setError('All four options are required.');
      return;
    }
    setError('');
    try {
      const res = await api.post('/questions', {
        subject_id: Number(b.subject_id),
        question_text: b.question_text,
        option_a: b.option_a, option_b: b.option_b, option_c: b.option_c, option_d: b.option_d,
        correct_option: b.correct_option, difficulty: b.difficulty,
      });
      const createdId = Number(res.data.id);
      if (!Number.isInteger(createdId) || createdId < 1) {
        throw new Error('Question was created but no valid ID was returned.');
      }
      setShowNewQuestion(false);
      setNewQuestion(emptyNewQuestion);
      setAllQuestions((prev) => [...prev, {
        id: createdId, question_text: b.question_text,
        option_a: b.option_a, option_b: b.option_b, option_c: b.option_c, option_d: b.option_d,
        correct_option: b.correct_option, difficulty: b.difficulty,
        subject_id: Number(b.subject_id), subject_name: '', class_id: null, class_name: null,
      }]);
      showToast('Question created.');
    } catch (e) {
      setError(apiErrorMessage(e));
    }
  }

  async function handleSubmit() {
    const v = validateStep();
    if (v) { setError(v); return; }
    setSaving(true);
    setError('');
    try {
      const payload: Record<string, unknown> = {
        title: title.trim(),
        subject_id: Number(subject_id),
        class_id: class_id ? Number(class_id) : null,
        session_id: session_id ? Number(session_id) : null,
        scheduled_date,
        scheduled_time,
        duration_minutes: Number(duration_minutes),
        num_questions: selected.length,
        pass_mark_percent: Number(pass_mark_percent),
        shuffle_questions,
        shuffle_options,
        adaptive,
        is_practice,
        instructions,
        description,
        negative_marking: negative_marking ? 1 : 0,
        question_ids: selected.map((s) => s.id),
        question_marks: selected.reduce<Record<string, number>>((acc, s) => { acc[String(s.id)] = s.marks; return acc; }, {}),
      };
      const res = await api.post('/exams', payload);
      const id = res.data.id;
      setCreatedExamId(id);
      // The exam is saved as a draft here; publishing is a separate explicit action.
      onCreated(id, false);
      showToast('Exam saved as draft. Set up seating or publish when ready.');
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  return (
    <div className="card p-6 space-y-5 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Create Exam - Wizard</h2>
          <p className="text-sm text-slate-500">Basic details -&gt; configuration -&gt; questions -&gt; review.</p>
        </div>
        <button className="btn-ghost text-xs" onClick={onClose}>Close</button>
      </div>

      <ol className="flex flex-wrap gap-2">
        {['Basic details', 'Configuration', 'Questions', 'Review'].map((label, i) => (
          <li key={label} className={`badge ${i + 1 === step ? 'bg-brand-100 text-brand-700' : 'bg-slate-100 text-slate-500'}`}>
            {i + 1}. {label}
          </li>
        ))}
      </ol>

      {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</div>}

      {/* STEP 1: basic details */}
      {step === 1 && (
        <div className="space-y-4">
          <div>
            <label className="label">Examination name</label>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. DSA Mid-1 — III CSE" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Subject</label>
              <select className="input" value={subject_id} onChange={(e) => setSubject_id(e.target.value)}>
                <option value="">Select subject</option>
                {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Class/course (optional)</label>
              <select className="input" value={class_id} onChange={(e) => setClass_id(e.target.value)}>
                <option value="">All classes</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {(c.student_count || c.question_count)
                      ? ` — ${c.student_count ?? 0} students, ${c.question_count ?? 0} questions`
                      : ''}
                  </option>
                ))}
              </select>
              {class_id && (() => {
                const cls = classes.find(c => c.id === Number(class_id));
                return cls ? (
                  <p className="text-xs text-slate-500 mt-1">
                    {cls.student_count ?? 0} students · {cls.question_count ?? 0} questions in question bank
                  </p>
                ) : null;
              })()}
            </div>
          </div>
          <div>
            <label className="label">Academic session (optional)</label>
            <select className="input" value={session_id} onChange={(e) => setSession_id(e.target.value)}>
              <option value="">None</option>
              {sessions.map((s) => <option key={s.id} value={s.id}>{s.name}{s.term ? ` - ${s.term}` : ''}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Description</label>
            <textarea className="input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Short description of the examination" />
          </div>
          <div className="flex justify-between gap-3">
            <button className="btn-ghost" onClick={onClose}>Cancel</button>
            <button className="btn-primary" onClick={() => { const v = validateStep(); if (v) { setError(v); return; } setStep(2); }}>Next: Configuration</button>
          </div>
        </div>
      )}

      {/* STEP 2: configuration */}
      {step === 2 && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Date</label>
              <input type="date" className="input" value={scheduled_date} onChange={(e) => setScheduled_date(e.target.value)} />
            </div>
            <div>
              <label className="label">Time</label>
              <input type="time" className="input" value={scheduled_time} onChange={(e) => setScheduled_time(e.target.value)} />
            </div>
            <div>
              <label className="label">Duration (minutes)</label>
              <input type="number" min={1} className="input" value={duration_minutes} onChange={(e) => setDuration_minutes(Number(e.target.value))} />
            </div>
            <div>
              <label className="label">Passing marks (%)</label>
              <input type="number" min={0} max={100} className="input" value={pass_mark_percent} onChange={(e) => setPass_mark_percent(Number(e.target.value))} />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={negative_marking} onChange={(e) => setNegative_marking(e.target.checked)} className="rounded border-slate-300" />
            Enable negative marking
          </label>
          <div>
            <label className="label">Examination instructions</label>
            <textarea className="input" rows={3} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Rules the students must follow" />
          </div>
          <div className="flex gap-6">
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={shuffle_questions} onChange={(e) => setShuffle_questions(e.target.checked)} className="rounded border-slate-300" />
              Shuffle question order
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={shuffle_options} onChange={(e) => setShuffle_options(e.target.checked)} className="rounded border-slate-300" />
              Shuffle answer options
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={adaptive} onChange={(e) => setAdaptive(e.target.checked)} className="rounded border-slate-300" />
              Adaptive difficulty (starts easy, steps up/down; hard = 3 pts)
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={is_practice} onChange={(e) => setIs_practice(e.target.checked)} className="rounded border-slate-300" />
              Practice / dry-run exam (no certificates)
            </label>
          </div>
          <div className="flex justify-between gap-3">
            <button className="btn-ghost" onClick={() => setStep(1)}>Back</button>
            <button className="btn-primary" onClick={() => { const v = validateStep(); if (v) { setError(v); return; } setStep(3); }}>Next: Questions</button>
          </div>
        </div>
      )}

      {/* STEP 3: questions */}
      {step === 3 && (
        <div className="space-y-4">
          <div>
            <label className="label">Add existing questions from the question bank ({availableQuestions.length} available)</label>
            <div className="max-h-72 overflow-auto border border-slate-200 rounded-lg">
              {availableQuestions.length === 0 && <div className="p-3 text-sm text-slate-400">No questions match this subject/class.</div>}
              {availableQuestions.map((q) => (
                <label key={q.id} className="flex items-center gap-3 px-3 py-2 border-b border-slate-100 last:border-0 hover:bg-slate-50">
                  <input type="checkbox" checked={selected.some((s) => s.id === q.id)} onChange={() => toggleQuestion(q)} className="rounded border-slate-300" />
                  <span className="text-sm text-slate-800">{q.question_text}</span>
                  <span className="text-xs text-slate-400">({q.subject_name || ''}{q.class_name ? ` - ${q.class_name}` : ''})</span>
                </label>
              ))}
            </div>
          </div>
          <div>
            <div className="flex gap-2 items-center">
              <button className="btn-ghost text-xs" onClick={() => setShowNewQuestion((v) => !v)}>+ New question</button>
              <label className="btn-ghost text-xs cursor-pointer">
                {importingQuestions ? 'Importing…' : '↑ Import from CSV'}
                <input
                  type="file" accept=".csv" className="hidden"
                  disabled={importingQuestions}
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) importQuestionsCSV(f); e.target.value = ''; }}
                />
              </label>
              <span className="text-xs text-slate-400">CSV columns: subject, question_text, option_a–d, correct_answer (A/B/C/D), difficulty</span>
            </div>
          </div>

          {showNewQuestion && (
            <div className="card p-4 space-y-3 bg-slate-50">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Subject</label>
                  <select className="input" value={newQuestion.subject_id} onChange={(e) => setNewQuestion({ ...newQuestion, subject_id: e.target.value })}>
                    <option value="">Select subject</option>
                    {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="label">Difficulty</label>
                  <select className="input" value={newQuestion.difficulty} onChange={(e) => setNewQuestion({ ...newQuestion, difficulty: e.target.value })}>
                    <option value="easy">easy</option>
                    <option value="medium">medium</option>
                    <option value="hard">hard</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="label">Question text</label>
                <input className="input" value={newQuestion.question_text} onChange={(e) => setNewQuestion({ ...newQuestion, question_text: e.target.value })} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                {(['option_a', 'option_b', 'option_c', 'option_d'] as const).map((opt) => (
                  <div key={opt}>
                    <label className="label">{opt.toUpperCase()}</label>
                    <input className="input" value={newQuestion[opt]} onChange={(e) => setNewQuestion({ ...newQuestion, [opt]: e.target.value })} />
                  </div>
                ))}
              </div>
              <div>
                <label className="label">Correct option</label>
                <select className="input" value={newQuestion.correct_option} onChange={(e) => setNewQuestion({ ...newQuestion, correct_option: e.target.value })}>
                  <option value="A">A</option><option value="B">B</option><option value="C">C</option><option value="D">D</option>
                </select>
              </div>
              <div className="flex gap-2">
                <button className="btn-primary text-xs" onClick={createQuestion}>Create Question</button>
                <button className="btn-ghost text-xs" onClick={() => setShowNewQuestion(false)}>Cancel</button>
              </div>
            </div>
          )}
          {selected.length > 0 && (
            <div className="space-y-2">
              <label className="label">Selected questions and marks ({selected.length} selected, total marks {totalMarks})</label>
              {selected.map((s) => {
                const q = allQuestions.find((x) => x.id === s.id);
                return (
                  <div key={s.id} className="flex items-center gap-3 border border-slate-200 rounded-lg px-3 py-2">
                    <span className="text-sm text-slate-800 flex-1">{q ? q.question_text : `#${s.id}`}</span>
                    <label className="flex items-center gap-1 text-sm text-slate-600">
                      Mark
                      <input type="number" min={0} className="input w-20" value={s.marks} onChange={(e) => setMark(s.id, Number(e.target.value))} />
                    </label>
                    <button className="btn-ghost text-xs text-red-600" onClick={() => removeQuestion(s.id)}>Remove</button>
                  </div>
                );
              })}
            </div>
          )}
          <div className="flex justify-between gap-3">
            <button className="btn-ghost" onClick={() => setStep(2)}>Back</button>
            <button className="btn-primary" onClick={() => { const v = validateStep(); if (v) { setError(v); return; } setStep(4); }}>Next: Review</button>
          </div>
        </div>
      )}

      {/* STEP 4: review */}
      {step === 4 && (
        <div className="space-y-4">
          <div>
            <label className="label">Basic details</label>
            <p className="text-sm text-slate-700">Name: {title} - Subject: {subjects.find((s) => s.id === Number(subject_id))?.name || subject_id} - Class: {class_id ? classes.find((c) => c.id === Number(class_id))?.name : 'All classes'} - Session: {session_id ? sessions.find((s) => s.id === Number(session_id))?.name : 'None'}</p>
            <p className="text-sm text-slate-700 mt-1">Description: {description || ' - '}</p>
          </div>
          <div>
            <label className="label">Configuration</label>
            <p className="text-sm text-slate-700">Duration: {duration_minutes} min - Passing marks: {pass_mark_percent}% - Negative marking: {negative_marking ? 'yes' : 'no'} - Schedule: {scheduled_date} {scheduled_time}</p>
            <p className="text-sm text-slate-700 mt-1">Instructions: {instructions || ' - '}</p>
          </div>
          <div>
            <label className="label">Questions ({selected.length}) and marks (total {totalMarks})</label>
            <ul className="text-sm text-slate-700 space-y-1">
              {selected.map((s) => (
                <li key={s.id}>Q#{s.id} - mark {s.marks}</li>
              ))}
            </ul>
          </div>
          <div className="flex justify-between gap-3">
            <button className="btn-ghost" onClick={() => setStep(3)}>Back</button>
            {createdExamId ? (
              <div className="flex gap-3">
                <button className="btn-ghost" onClick={onClose}>Close</button>
                {onSetupSeating && (
                  <button className="btn-primary" onClick={() => { onSetupSeating(createdExamId); onClose(); }}>
                    Set up seating →
                  </button>
                )}
              </div>
            ) : (
              <button className="btn-primary" disabled={saving} onClick={handleSubmit}>
                {saving ? 'Saving…' : 'Save as draft'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
