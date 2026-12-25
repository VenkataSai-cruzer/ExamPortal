import { useEffect, useRef, useState } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import { Subject, ClassItem } from '../../types';
import ConfirmDialog from '../../components/ConfirmDialog';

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
  const [subject_name, setSubject_name] = useState('');
  const [question_delivery, setQuestion_delivery] = useState<'same' | 'random'>('same');
  const [questions_per_student, setQuestions_per_student] = useState(20);
  const [class_id, setClass_id] = useState('');
  const [description, setDescription] = useState('');
  const [duration_minutes, setDuration_minutes] = useState(60);
  const [pass_mark_percent, setPass_mark_percent] = useState(40);
  const [negative_marking, setNegative_marking] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [autoPickCount, setAutoPickCount] = useState(20);
  const [shuffle_questions, setShuffle_questions] = useState(true);
  const [shuffle_options, setShuffle_options] = useState(true);
  const [adaptive, setAdaptive] = useState(false);
  const [is_practice, setIs_practice] = useState(false);

  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [allQuestions, setAllQuestions] = useState<QuestionRow[]>([]);
  const [selected, setSelected] = useState<SelectedQuestion[]>([]);
  const [newQuestion, setNewQuestion] = useState<NewQuestion>(emptyNewQuestion);
  const [showNewQuestion, setShowNewQuestion] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [createdExamId, setCreatedExamId] = useState<number | null>(null);
  const [importingQuestions, setImportingQuestions] = useState(false);
  const [questionSearch, setQuestionSearch] = useState('');
  const [questionTotal, setQuestionTotal] = useState(0);
  const [metaLoading, setMetaLoading] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  // Last auto-suggested title, so changing subject/class refreshes an
  // auto title but never overwrites one the teacher typed.
  const autoTitleRef = useRef('');
  const [creatingQuestion, setCreatingQuestion] = useState(false);
  const [quality, setQuality] = useState<{ warnings: string[]; difficulty_counts: { easy: number; medium: number; hard: number }; duplicate_count: number } | null>(null);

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
      const { created, createdIds, subjects: importedSubjects, errors } = res.data;
      // Reload questions and auto-select everything just imported, even if
      // the file's subject(s) differ from the subject typed in step 1.
      const qRes = await api.get('/questions?pageSize=1000');
      const questions = qRes.data.questions || [];
      setAllQuestions(questions); setQuestionTotal(qRes.data.total || questions.length);
      const ids: number[] = Array.isArray(createdIds) ? createdIds : [];
      if (ids.length) {
        setSelected((prev) => {
          const have = new Set(prev.map((x) => x.id));
          return [...prev, ...ids.filter((id) => !have.has(id)).map((id) => ({ id, marks: 1 }))];
        });
        setQuestionSearch('');
        if (Array.isArray(importedSubjects) && importedSubjects.length === 1) {
          setSubject_name(importedSubjects[0]);
        }
      }
      showToast(`${created} question${created !== 1 ? 's' : ''} imported and selected${importedSubjects?.length ? ` (${importedSubjects.join(', ')})` : ''}.`);
      if (errors?.length) showToast(`${errors.length} row(s) skipped — check format.`, 'error');
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setImportingQuestions(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setTitle(''); autoTitleRef.current = ''; setDescription('');
    // Remember last subject/class so repeat exams are one click.
    setSubject_id(localStorage.getItem('proctify-last-subject') || ''); setSubject_name(localStorage.getItem('proctify-last-subject-name') || '');
    setQuestion_delivery('same'); setQuestions_per_student(20);
    setClass_id(localStorage.getItem('proctify-last-class') || '');
    setDuration_minutes(60); setPass_mark_percent(40); setNegative_marking(false);
    setInstructions(''); setShowAdvanced(false); setAutoPickCount(20);
    setShuffle_questions(true); setShuffle_options(true);
    setSelected([]); setAllQuestions([]); setShowNewQuestion(false); setError('');
    setCreatedExamId(null);
    loadMeta();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function loadMeta() {
    setMetaLoading(true);
    try {
      const [subjRes, classRes, qRes] = await Promise.all([
        api.get('/meta/subjects'),
        api.get('/meta/classes'),
        api.get('/questions?pageSize=1000'),
      ]);
      setSubjects(subjRes.data.subjects || []);
      const lastSubject = (subjRes.data.subjects || []).find((x: Subject) => String(x.id) === localStorage.getItem('proctify-last-subject')); if (lastSubject) { setSubject_id(String(lastSubject.id)); setSubject_name(lastSubject.name); }
      setClasses(classRes.data.classes || []);
      suggestTitle(localStorage.getItem('proctify-last-subject') || '',
        localStorage.getItem('proctify-last-class') || '',
        subjRes.data.subjects || [], classRes.data.classes || []);
      setAllQuestions(qRes.data.questions || []);
      setQuestionTotal(qRes.data.total || (qRes.data.questions || []).length);
    } catch (e) {
      setError(`Could not load classes, subjects and questions: ${apiErrorMessage(e)} Close and reopen Create Exam to retry.`);
    } finally { setMetaLoading(false); }
  }

  // Non-blocking duplicate / difficulty-balance warnings for the
  // selected set, refreshed as faculty tick questions. Saving is
  // never blocked by these — they are a heads-up only.
  useEffect(() => {
    if (!open || step !== 2 || selected.length === 0) { setQuality(null); return; }
    const t = setTimeout(() => {
      api.post('/questions/quality-check', { question_ids: selected.map((x) => x.id), adaptive })
        .then((res) => setQuality(res.data))
        .catch(() => setQuality(null));
    }, 400);
    return () => clearTimeout(t);
  }, [open, step, selected, adaptive]);

  const availableQuestions = allQuestions.filter((q) => {
    const matched = subjects.find((x) => x.name.toLowerCase() === subject_name.trim().toLowerCase());
    if (matched && q.subject_id !== matched.id) return false;
    if (!matched && subject_name.trim()) return false;
    if (class_id && q.class_id && Number(q.class_id) !== Number(class_id)) return false;
    if (questionSearch && !q.question_text.toLowerCase().includes(questionSearch.toLowerCase())) return false;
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

  function suggestTitle(subjId: string, clsId: string, subjList = subjects, clsList = classes) {
    // Canonical subject by id — subject_name state is still the previous
    // subject during onChange, which used to bake the old name in.
    const subj = subjList.find((x) => x.id === Number(subjId))?.name;
    const cls = clsList.find((x) => x.id === Number(clsId))?.name;
    const next = subj ? [subj, cls].filter(Boolean).join(' — ') : '';
    setTitle((prev) => {
      if (prev.trim() && prev !== autoTitleRef.current) return prev; // teacher-typed
      autoTitleRef.current = next;
      return next;
    });
  }

  function validateStep(): string {
    if (step === 1) {
      if (!class_id) return 'Choose the class/section first (students are already set up per class).';
      if (!subject_id) return 'Choose a canonical subject (add it once in Settings if missing).';
    }
    if (step === 1) {
      if (question_delivery === 'random' && questions_per_student < 1) return 'Questions per student must be at least 1.';
      if (!Number(duration_minutes) || Number(duration_minutes) < 1) return 'Duration must be at least 1 minute.';
      if (Number(pass_mark_percent) < 0 || Number(pass_mark_percent) > 100) return 'Passing marks must be between 0 and 100.';
    }
    if (step === 2) {
      if (selected.length < 1) return 'Select at least one question.';
      if (adaptive && selected.some((s) => (allQuestions.find((q) => q.id === s.id) as any)?.question_type === 'descriptive')) {
        return 'Adaptive difficulty works with MCQ questions only. Remove descriptive questions or turn Adaptive off.';
      }
      if (question_delivery === 'random') {
        if (questions_per_student < 1) return 'Questions per student must be at least 1.';
        if (questions_per_student > selected.length) return `Questions per student (${questions_per_student}) cannot exceed selected pool (${selected.length}).`;
        if (new Set(selected.map((x) => x.marks)).size > 1) return 'Random delivery needs equal marks for every pool question (same total for all students).';
        if (adaptive) return 'Random delivery cannot combine with Adaptive difficulty.';
      }
      for (const s of selected) {
        if (!Number.isInteger(Number(s.marks)) || Number(s.marks) < 0) return 'Each question mark must be a non-negative integer.';
      }
    }
    return '';
  }

  async function createQuestion() {
    const b = newQuestion;
    if (!b.question_text.trim() || (!b.subject_id && !subject_name.trim())) {
      setError('Question text and subject are required.');
      return;
    }
    if (!b.option_a.trim() || !b.option_b.trim() || !b.option_c.trim() || !b.option_d.trim()) {
      setError('All four options are required.');
      return;
    }
    const opts = [b.option_a, b.option_b, b.option_c, b.option_d].map((o) => o.trim().toLowerCase());
    if (new Set(opts).size !== 4) {
      setError('Options A–D must all be different.');
      return;
    }
    if (creatingQuestion) return;
    setCreatingQuestion(true);
    setError('');
    try {
      let sid = Number(b.subject_id);
      if (!sid && subject_name.trim()) {
        const matched = subjects.find((x) => x.name.toLowerCase() === subject_name.trim().toLowerCase());
        if (matched) sid = matched.id;
        else {
          const created = await api.post('/meta/subjects', { name: subject_name.trim() });
          sid = Number(created.data.id);
          setSubjects((prev) => [...prev, { id: sid, name: subject_name.trim() } as Subject]);
          setSubject_id(String(sid));
        }
      }
      if (!sid) { setError('Type the subject name first.'); return; }
      const res = await api.post('/questions', {
        subject_id: sid,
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
        subject_id: sid, subject_name: subject_name.trim(), class_id: null, class_name: null,
      }]);
      setSelected((prev) => (prev.some((s) => s.id === createdId) ? prev : [...prev, { id: createdId, marks: 1 }]));
      showToast('Question created and selected for this exam.');
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally { setCreatingQuestion(false); }
  }

  async function handleSubmit() {
    const v = validateStep();
    if (v) { setError(v); return; }
    setSaving(true);
    setError('');
    try {
      const payload: Record<string, unknown> = {
        title: title.trim() || [subject_name.trim(), classes.find((c) => c.id === Number(class_id))?.name].filter(Boolean).join(' — '),
        subject_id: subjects.find((x) => x.name.toLowerCase() === subject_name.trim().toLowerCase())?.id || undefined,
        subject_name: subject_name.trim(),
        question_delivery,
        class_id: class_id ? Number(class_id) : null,
        duration_minutes: Number(duration_minutes),
        num_questions: question_delivery === 'random' ? Number(questions_per_student) : selected.length,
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
      localStorage.setItem('proctify-last-subject', subject_id);
      localStorage.setItem('proctify-last-subject-name', subject_name.trim());
      localStorage.setItem('proctify-last-class', class_id);
      const res = await api.post('/exams', payload);
      const id = res.data.id;
      if (Array.isArray(res.data.quality_warnings) && res.data.quality_warnings.length) {
        showToast(`Saved with ${res.data.quality_warnings.length} question-quality warning(s) — review duplicates/difficulty when you can.`, 'info');
      }
      setCreatedExamId(id);
      // The exam is saved as a draft here; publishing is a separate explicit action.
      onCreated(id, false);
      showToast('Exam saved as draft. Next: Start Kiosk — seating is automatic.');
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  const isDirty = !createdExamId && (!!title.trim() || !!subject_name.trim() || selected.length > 0 || !!instructions.trim() || !!description.trim());
  const requestClose = () => { if (isDirty) setDiscardOpen(true); else onClose(); };

  return (
    <div className="card p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-gray-900">Create Exam</h2>
          <p className="text-sm text-gray-500">Details → Questions → Save draft. Date/time are recorded automatically when you Start Exam.</p>
        </div>
        <button className="btn-ghost btn-sm" onClick={requestClose}>Close</button>
      </div>

      <div className="sticky top-[var(--admin-page-header-h,0px)] z-10 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-gray-50 border border-gray-200 px-3 py-2 text-xs text-gray-600">
        <span><strong className="text-gray-900">{title || 'Untitled exam'}</strong></span>
        <span>{subject_name.trim() || 'No subject'}</span>
        <span>{question_delivery === 'random' ? `Random ${questions_per_student} of ${selected.length} pool` : 'Same questions for all'}</span>
        <span>{classes.find((c) => c.id === Number(class_id))?.name || 'All sections'}</span>
        <span>{duration_minutes} min · pass {pass_mark_percent}%</span>
        <span>{selected.length} questions · {totalMarks} marks</span>
      </div>
      <ol className="flex flex-wrap gap-2">
        {['Details', 'Questions'].map((label, i) => (
          <li key={label} className={i + 1 === step ? 'badge-primary' : 'badge-neutral'}>
            {i + 1}. {label}
          </li>
        ))}
      </ol>

      {error && <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200/30 rounded-lg px-3 py-2">{error}</div>}

      {/* STEP 1: basic details */}
      {step === 1 && (
        <div className="space-y-3">
          <div>
            <label className="label">Examination name (optional — auto from subject + class)</label>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. DSA Mid-1 — III CSE" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Step 1 · Class / Section</label>
              <select className="input" value={class_id} onChange={(e) => { setClass_id(e.target.value); suggestTitle(subject_id, e.target.value); }}>
                <option value="">Choose class</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}{c.canonical_code || c.code ? ` · ${c.canonical_code || c.code}` : ''} — {c.student_count ?? 0} students</option>
                ))}
              </select>
              <p className="text-xs text-gray-500 mt-1">Students list is already set up per class (one-time setup).</p>
            </div>
            <div>
              <label className="label">Step 2 · Subject</label>
              <select className="input" value={subject_id} onChange={(e) => { const m = subjects.find((x) => String(x.id) === e.target.value); setSubject_id(e.target.value); setSubject_name(m?.name || ''); suggestTitle(e.target.value, class_id); }}>
                <option value="">Choose subject</option>
                {subjects.map((x) => <option key={x.id} value={x.id}>{x.name}{x.canonical_code || x.code ? ` · ${x.canonical_code || x.code}` : ''}</option>)}
              </select>
              <p className="text-xs text-gray-500 mt-1">Same canonical name/code in every lab and package — no spelling sync issues. Add a new subject once in Settings → Sections &amp; Subjects.</p>
            </div>
          </div>
          <div>
            <label className="label">Step 3 · Questions per student</label>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 text-sm text-gray-700"><input type="radio" checked={question_delivery === 'same'} onChange={() => setQuestion_delivery('same')} /> Same questions for all students</label>
              <label className="flex items-center gap-2 text-sm text-gray-700"><input type="radio" checked={question_delivery === 'random'} onChange={() => { setQuestion_delivery('random'); setAdaptive(false); }} /> Random questions per student</label>
            </div>
            {question_delivery === 'random' && (
              <div className="mt-2 flex items-center gap-2 text-sm text-gray-600">
                <span>Each student gets</span>
                <input type="number" min={1} className="input w-20" value={questions_per_student} onChange={(e) => setQuestions_per_student(Number(e.target.value))} />
                <span>random questions from the selected pool (next step). Equal marks per question.</span>
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">Duration (minutes)</label><input type="number" min={1} className="input" value={duration_minutes} onChange={(e) => setDuration_minutes(Number(e.target.value))} /></div>
            <div><label className="label">Passing marks (%)</label><input type="number" min={0} max={100} className="input" value={pass_mark_percent} onChange={(e) => setPass_mark_percent(Number(e.target.value))} /></div>
          </div>
          <button type="button" className="btn-ghost btn-sm" onClick={() => setShowAdvanced((v) => !v)}>{showAdvanced ? 'Hide advanced settings' : 'Advanced settings'}</button>
          {showAdvanced && (
            <div className="space-y-3 rounded-lg border border-gray-200 p-3">
              <div><label className="label">Description (optional)</label><textarea className="input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></div>
              <div><label className="label">Instructions (optional)</label><textarea className="input" rows={2} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Rules students must follow" /></div>
              <div className="flex flex-wrap gap-6">
                <label className="flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={negative_marking} onChange={(e) => setNegative_marking(e.target.checked)} /> Negative marking</label>
                <label className="flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={shuffle_questions} onChange={(e) => setShuffle_questions(e.target.checked)} /> Shuffle questions</label>
                <label className="flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={shuffle_options} onChange={(e) => setShuffle_options(e.target.checked)} /> Shuffle options</label>
                <label className="flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={adaptive} disabled={question_delivery === 'random'} onChange={(e) => setAdaptive(e.target.checked)} /> Adaptive difficulty{question_delivery === 'random' ? ' (not with Random)' : ''}</label>
                <label className="flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={is_practice} onChange={(e) => setIs_practice(e.target.checked)} /> Practice exam (no certificates)</label>
              </div>
            </div>
          )}
          <div className="sticky bottom-0 z-10 flex justify-end gap-3 bg-white border-t border-gray-100 py-2">
            <button className="btn-primary" onClick={() => { const v = validateStep(); if (v) { setError(v); return; } setStep(2); }}>Next: Questions</button>
          </div>
        </div>
      )}

      {/* STEP 2: questions */}
      {step === 2 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <div><label className="label">Auto-pick questions</label><input type="number" min={1} className="input w-24" value={autoPickCount} onChange={(e) => setAutoPickCount(Number(e.target.value))} /></div>
            <button type="button" className="btn-secondary btn-sm" disabled={metaLoading || availableQuestions.length === 0} onClick={() => setSelected(availableQuestions.slice(0, Math.max(1, autoPickCount)).map((x) => ({ id: x.id, marks: 1 })))}>Auto-pick {Math.min(autoPickCount, availableQuestions.length)} of {availableQuestions.length}</button>
            <span className="text-xs text-gray-400">or tick questions manually below{selected.length > 0 ? ' — auto-pick replaces your current selection' : ''}</span>
          </div>
          {questionTotal > allQuestions.length && <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">Showing first {allQuestions.length} of {questionTotal} questions. Filter by subject/section to narrow the list.</p>}
          <div className="flex gap-2">
            <input className="input" placeholder="Search questions…" aria-label="Search questions" value={questionSearch} onChange={(e) => setQuestionSearch(e.target.value)} />
            {questionSearch && <button type="button" className="btn-ghost btn-sm shrink-0" onClick={() => setQuestionSearch('')}>Clear</button>}
          </div>
          <div>
            <label className="label">{question_delivery === 'random' ? `Question pool (${availableQuestions.length} available, select at least ${questions_per_student})` : `Questions (${availableQuestions.length} available)`}</label>
            <div className="max-h-56 overflow-auto border border-gray-200 rounded-lg">
              {metaLoading && <div className="p-3 text-sm text-gray-400">Loading questions…</div>}
              {!metaLoading && availableQuestions.length === 0 && <div className="p-3 text-sm text-gray-400">{questionSearch ? 'No questions match your search. Clear the search to see all.' : 'No questions for this subject/section yet — add one with “New question” or import a CSV below.'}</div>}
              {availableQuestions.map((q) => (
                <label key={q.id} className="flex items-center gap-3 px-3 py-2 border-b border-gray-100 last:border-0 hover:bg-gray-50">
                  <input type="checkbox" checked={selected.some((s) => s.id === q.id)} onChange={() => toggleQuestion(q)} className="rounded border-gray-300" />
                  <span className="text-sm text-gray-800">{q.question_text}</span>
                  {(q as any).question_type === 'descriptive' && <span className="badge badge-warning">Descriptive</span>}
                  <span className="text-xs text-gray-400">({q.subject_name || ''}{q.class_name ? ` - ${q.class_name}` : ''})</span>
                </label>
              ))}
            </div>
          </div>
          <div>
            <div className="flex gap-2 items-center">
              <button className="btn-ghost btn-sm" onClick={() => { setNewQuestion((q) => ({ ...q, subject_id: q.subject_id || subject_id })); setShowNewQuestion((v) => !v); }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                New question
              </button>
              <label className="btn-ghost btn-sm cursor-pointer">
                {importingQuestions ? 'Importing…' : (
                  <>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M7 10l5 5 5-5M12 15V3" /></svg>
                    Import from CSV
                  </>
                )}
                <input
                  type="file" accept=".csv" className="hidden"
                  disabled={importingQuestions}
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) importQuestionsCSV(f); e.target.value = ''; }}
                />
              </label>
              <span className="text-xs text-gray-400">CSV columns: subject, question_text, option_a–d, correct_answer (A/B/C/D), difficulty</span>
            </div>
          </div>

          {showNewQuestion && (
            <div className="rounded-lg border border-gray-200 p-3 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Subject (defaults to typed subject)</label>
                  <select className="input" value={newQuestion.subject_id} onChange={(e) => setNewQuestion({ ...newQuestion, subject_id: e.target.value })}>
                    <option value="">Select subject</option>
                    {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="label">Difficulty</label>
                  <select className="input" value={newQuestion.difficulty} onChange={(e) => setNewQuestion({ ...newQuestion, difficulty: e.target.value })}>
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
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
                    <label className="label">Option {opt.slice(-1).toUpperCase()}</label>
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
                <button className="btn-primary btn-sm" onClick={createQuestion} disabled={creatingQuestion}>{creatingQuestion ? 'Creating…' : 'Create & select question'}</button>
                <button className="btn-ghost btn-sm" onClick={() => setShowNewQuestion(false)}>Cancel</button>
              </div>
            </div>
          )}
          {quality && selected.length > 0 && (
            <div className={quality.warnings.length ? 'rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-900' : 'rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-sm text-emerald-900'} role="status">
              <div className="font-medium">
                Question check: {quality.difficulty_counts.easy} easy · {quality.difficulty_counts.medium} medium · {quality.difficulty_counts.hard} hard
                {quality.duplicate_count ? ` · ${quality.duplicate_count} near-duplicate pair(s)` : ' · no near-duplicates'}
              </div>
              {quality.warnings.map((w) => <div key={w} className="mt-1">{w}</div>)}
              {quality.warnings.length > 0 && <div className="mt-1 text-xs">Warnings only — you can still save this exam.</div>}
            </div>
          )}
          {selected.length > 0 && (
            <div className="space-y-2">
              <label className="label">Selected questions and marks ({selected.length} selected, total marks {totalMarks})</label>
              <div className="max-h-44 overflow-auto border border-gray-100 rounded-lg px-2">
              {selected.map((s) => {
                const q = allQuestions.find((x) => x.id === s.id);
                return (
                  <div key={s.id} className="flex items-center gap-3 border-b border-gray-100 px-2 py-2.5 last:border-0">
                    <span className="text-sm text-gray-800 flex-1">
                      {q ? q.question_text : `#${s.id}`}
                      {(q as any)?.question_type === 'descriptive' && <span className="badge badge-warning ml-2">Descriptive · manual marking</span>}
                    </span>
                    <label className="flex items-center gap-1 text-sm text-gray-600">
                      Mark
                      <input type="number" min={0} className="input w-20" value={s.marks} onChange={(e) => setMark(s.id, Number(e.target.value))} />
                    </label>
                    <button className="btn-ghost btn-sm text-red-700" onClick={() => removeQuestion(s.id)}>Remove</button>
                  </div>
                );
              })}
              </div>
            </div>
          )}
          {error && <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200/30 rounded-lg px-3 py-2">{error}</div>}
          <div className="sticky bottom-0 z-10 flex justify-between gap-3 bg-white border-t border-gray-100 py-2">
            <button className="btn-ghost" onClick={() => setStep(1)} disabled={!!createdExamId} title={createdExamId ? 'Exam already saved as draft' : undefined}>Back</button>
            {createdExamId ? (
              <div className="flex gap-3">
                <button className="btn-ghost" onClick={onClose}>Done</button>
                {onSetupSeating && <button className="btn-primary" onClick={() => { onSetupSeating(createdExamId); onClose(); }}>Advanced: seating (optional)</button>}
              </div>
            ) : (
              <button className="btn-primary" disabled={saving} onClick={handleSubmit}>{saving ? 'Saving…' : question_delivery === 'random' ? `Save draft (pool ${selected.length}, ${questions_per_student} per student)` : `Save draft (${selected.length} questions, ${totalMarks} marks)`}</button>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={discardOpen}
        title="Discard this exam draft?"
        message="You have unsaved exam details or selected questions. Closing now will lose them — the exam has not been saved yet."
        confirmLabel="Discard"
        onConfirm={() => { setDiscardOpen(false); onClose(); }}
        onCancel={() => setDiscardOpen(false)}
      />
    </div>
  );
}
