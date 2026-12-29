import { Fragment, useEffect, useState, FormEvent, useRef } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import { Question, ClassItem, Subject } from '../../types';
import Modal from '../../components/Modal';
import ConfirmDialog from '../../components/ConfirmDialog';
import ImportPreview from '../../components/ImportPreview';
import { useToast } from '../../context/ToastContext';
import { SkeletonTableRows } from '../../components/ui';

const emptyForm = {
  subject_id: '', class_id: '', question_text: '', option_a: '', option_b: '', option_c: '', option_d: '',
  correct_option: 'A' as 'A' | 'B' | 'C' | 'D',
  question_type: 'mcq' as 'mcq' | 'descriptive',
  model_answer: '',
  difficulty: 'medium' as 'easy' | 'medium' | 'hard',
};

const difficultyBadge = {
  easy: 'badge-success',
  medium: 'badge-warning',
  hard: 'bg-red-50 text-red-700 ring-1 ring-red-100',
};

export default function Questions() {
  const { showToast } = useToast();
  const [questions, setQuestions] = useState<Question[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [pdfFileName, setPdfFileName] = useState('');
  const [busyAction, setBusyAction] = useState(false);

  const [search, setSearch] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  const [importOpen, setImportOpen] = useState(false);
  const [importSubjectId, setImportSubjectId] = useState('');
  const subjectTouched = useRef(false);
  const pickSubject = (id: string) => { subjectTouched.current = true; setSubjectFilter(id); setPage(1); };

  const [genOpen, setGenOpen] = useState(false);
  const [genMode, setGenMode] = useState<'cloze' | 'openai'>('cloze');
  const [genStatus, setGenStatus] = useState<{ openai: { available: boolean; reason: string | null }; cloze: { available: boolean; reason: string | null } } | null>(null);
  const [genStatusState, setGenStatusState] = useState<'checking' | 'known' | 'unknown'>('checking');
  const [genText, setGenText] = useState('');
  const [genSubjectId, setGenSubjectId] = useState('');
  const [genClassId, setGenClassId] = useState('');
  const [genCount, setGenCount] = useState(5);
  const [genDifficulty, setGenDifficulty] = useState('medium');
  const [genLoading, setGenLoading] = useState(false);
  const [genQuestions, setGenQuestions] = useState<any[]>([]);
  const [genError, setGenError] = useState('');
  const [genNotice, setGenNotice] = useState('');
  const [page, setPage] = useState(1);
  const [genSaving, setGenSaving] = useState(false);
  const [pdfUploading, setPdfUploading] = useState(false);
  const [pdfInfo, setPdfInfo] = useState<{ pages: number; characters: number; filename: string } | null>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);

  const [deleteTarget, setDeleteTarget] = useState<Question | null>(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);

  const loadQuestions = (override?: { search: string; subjectFilter: string; classFilter: string; page: number }) => {
    setLoading(true);
    const effectivePage = override ? override.page : page;
    const params: any = { page: effectivePage, pageSize: 50 };
    const effectiveSearch = override ? override.search : search;
    const effectiveSubject = override ? override.subjectFilter : subjectFilter;
    const effectiveClass = override ? override.classFilter : classFilter;
    if (effectiveSearch) params.search = effectiveSearch;
    if (effectiveSubject) params.subjectId = effectiveSubject;
    if (effectiveClass) params.classId = effectiveClass;
    api.get('/questions', { params })
      .then((res) => {
        setQuestions(res.data.questions);
        setTotal(res.data.total);
        setLoadError('');
        // Deleting the last row of a page must not strand the teacher on an empty page.
        const maxPage = Math.max(1, Math.ceil((res.data.total || 0) / 50));
        if (effectivePage > maxPage) setPage(maxPage);
        setSelected((prev) => new Set(Array.from(prev).filter((id) => res.data.questions.some((q: Question) => q.id === id))));
      })
      .catch((err) => setLoadError(apiErrorMessage(err)))
      .finally(() => setLoading(false));
  };

  const loadMeta = () => {
    api.get('/meta/subjects').then((res) => setSubjects(res.data.subjects)).catch((err) => showToast(apiErrorMessage(err), 'error'));
    api.get('/meta/classes').then((res) => setClasses(res.data.classes)).catch((err) => showToast(apiErrorMessage(err), 'error'));
  };

  useEffect(loadMeta, []);
  // Subject-first: open on the first subject, not a mixed all-subjects list.
  useEffect(() => {
    if (!subjectTouched.current && subjects.length) setSubjectFilter(String(subjects[0].id));
  }, [subjects]);

  useEffect(() => {
    const t = setTimeout(loadQuestions, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, subjectFilter, classFilter, page]);

  const openAdd = () => {
    setEditingId(null);
    setForm({ ...emptyForm, subject_id: subjects[0] ? String(subjects[0].id) : '' });
    setFormError(''); setModalOpen(true);
  };
  const openEdit = (q: Question) => {
    setEditingId(q.id);
    // Descriptive rows store empty options + a dummy key server-side;
    // never surface those as if the teacher must fill them in.
    setForm({ subject_id: String(q.subject_id), class_id: q.class_id ? String(q.class_id) : '', question_text: q.question_text, option_a: q.option_a || '', option_b: q.option_b || '', option_c: q.option_c || '', option_d: q.option_d || '', correct_option: q.correct_option || 'A', question_type: q.question_type || 'mcq', model_answer: q.model_answer || '', difficulty: q.difficulty || 'medium' });
    setFormError(''); setModalOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.question_text.trim()) { setFormError('Question text is required.'); return; }
    if (form.question_type === 'mcq') {
      const opts = [form.option_a, form.option_b, form.option_c, form.option_d].map((o) => o.trim().toLowerCase());
      if (opts.some((o) => !o)) { setFormError('All four options are required for an MCQ.'); return; }
      if (new Set(opts).size !== 4) { setFormError('Options A–D must all be different.'); return; }
    }
    setSaving(true); setFormError('');
    try {
      // Descriptive: send no options/key at all (server stores its own
      // empty placeholders) so stale MCQ text can never leak in.
      const payload = form.question_type === 'descriptive'
        ? { ...form, class_id: form.class_id || null, option_a: '', option_b: '', option_c: '', option_d: '', correct_option: 'A' as const }
        : { ...form, class_id: form.class_id || null, model_answer: '' };
      const res = editingId ? await api.put(`/questions/${editingId}`, payload) : await api.post('/questions', payload);
      showToast(editingId ? 'Question updated.' : 'Question added.');
      const dupWarnings = res.data?.duplicate_warnings || [];
      if (dupWarnings.length) showToast(`Heads-up: ${dupWarnings[0].message}`, 'info');
      setModalOpen(false); loadQuestions();
    } catch (err) { setFormError(apiErrorMessage(err)); }
    finally { setSaving(false); }
  };

  const handleDelete = async () => {
    if (!deleteTarget || busyAction) return;
    setBusyAction(true);
    try { await api.delete(`/questions/${deleteTarget.id}`); showToast('Question deleted.'); setDeleteTarget(null); loadQuestions(); }
    catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setBusyAction(false); }
  };

  const handleBulkDelete = async () => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      await api.post('/questions/bulk-delete', { ids: Array.from(selected) });
      showToast(`${selected.size} question(s) deleted.`);
      setSelected(new Set()); setBulkDeleteOpen(false); loadQuestions();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setBusyAction(false); }
  };

  const openGenerate = () => {
    setGenOpen(true); setGenQuestions([]); setGenError(''); setGenNotice(''); setGenText(''); setPdfInfo(null);
    setGenSubjectId(subjects[0] ? String(subjects[0].id) : ''); setGenClassId(''); setGenCount(5); setGenDifficulty('medium');
    setGenStatus(null); setGenStatusState('checking'); setGenMode('cloze');
    api.get('/generate/status')
      .then((res) => { setGenStatus(res.data); setGenStatusState('known'); })
      .catch(() => { setGenStatus(null); setGenStatusState('unknown'); });
  };

  const handlePdfUpload = async () => {
    const file = pdfInputRef.current?.files?.[0]; if (!file) { setGenError('Choose a PDF file first, then press Extract.'); return; }
    setPdfUploading(true); setGenError(''); setPdfInfo(null);
    try {
      const fd = new FormData(); fd.append('file', file);
      const res = await api.post('/generate/pdf', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      setGenText(res.data.text || ''); setPdfInfo({ pages: res.data.pages, characters: res.data.characters, filename: res.data.filename });
      showToast(`Extracted ${res.data.characters} characters from ${res.data.pages} page(s).`);
    } catch (err) { setGenError(apiErrorMessage(err)); }
    finally { setPdfUploading(false); if (pdfInputRef.current) pdfInputRef.current.value = ''; setPdfFileName(''); }
  };

  const handleGenerate = async () => {
    setGenLoading(true); setGenError(''); setGenNotice(''); setGenQuestions([]);
    try {
      const endpoint = genMode === 'openai' ? '/generate/openai' : '/generate/cloze';
      const res = await api.post(endpoint, { text: genText, subject_id: genSubjectId, class_id: genClassId || null, count: genCount, difficulty: genDifficulty });
      setGenQuestions(res.data.questions || []); setGenNotice(res.data.message || `Generated ${(res.data.questions||[]).length} of ${genCount} requested.`);
    } catch (err) { setGenError(apiErrorMessage(err)); }
    finally { setGenLoading(false); }
  };

  const handleSaveGenerated = async () => {
    if (genQuestions.length === 0) return;
    const incomplete = genQuestions.findIndex((q) => !q.question_text?.trim() || !q.option_a?.trim() || !q.option_b?.trim() || !q.option_c?.trim() || !q.option_d?.trim());
    if (incomplete >= 0) { setGenError(`Question ${incomplete + 1} is incomplete — fill in the question and all four options, or remove it.`); return; }
    setGenError('');
    setGenSaving(true);
    try {
      const res = await api.post('/generate/save', { questions: genQuestions, subject_id: genSubjectId, class_id: genClassId || null });
      showToast(res.data.message || 'Questions saved.'); setGenOpen(false); loadQuestions();
    } catch (err) { setGenError(apiErrorMessage(err)); }
    finally { setGenSaving(false); }
  };

  const updateGenQ = (idx: number, field: string, value: string) => setGenQuestions((p) => p.map((q, i) => i === idx ? { ...q, [field]: value } : q));
  const removeGenQ = (idx: number) => setGenQuestions((p) => p.filter((_, i) => i !== idx));

  // After an import save: refresh the list (and subjects/classes, since a
  // typed-new subject or class may have been created) with filters cleared
  // so the new questions show.
  const handleImportSaved = () => {
    setSearch(''); setClassFilter(''); setPage(1); setSelected(new Set());
    const target = importSubjectId || subjectFilter;
    subjectTouched.current = true; setSubjectFilter(target);
    loadQuestions({ search: '', subjectFilter: target, classFilter: '', page: 1 });
    loadMeta();
  };

  const toggleSelect = (id: number) => setSelected((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allSelected = questions.length > 0 && selected.size === questions.length;
  const someSelected = selected.size > 0 && !allSelected;
  const toggleSelectAll = () => setSelected(allSelected ? new Set() : new Set(questions.map((q) => q.id)));

  return (
    <div className="page-section max-w-6xl">
      <div className="page-header flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Questions</h1>
          <p className="page-subtitle">{total === null ? (loadError ? 'Question count unavailable' : 'Loading questions…') : `${total} question${total !== 1 ? 's' : ''} · showing ${questions.length}`}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {selected.size > 0 && (
            <button className="btn-danger" onClick={() => setBulkDeleteOpen(true)}>Delete {selected.size}</button>
          )}
          <button className="btn-primary" aria-expanded={importOpen} onClick={() => setImportOpen((open) => !open)}>{importOpen ? 'Close import' : 'Import questions'}</button>
          <button className="btn-secondary" onClick={openGenerate}>Generate</button>
          <button className="btn-secondary" onClick={openAdd}>Add one</button>
        </div>
      </div>

      {/* Kept mounted while closed so an in-progress preview is not lost. */}
      {importOpen && (
        <div className="card p-4 space-y-3">
          <label className="label" htmlFor="question-import-subject">Step 1 · Choose subject for this import</label>
          <select id="question-import-subject" className="input max-w-sm" value={importSubjectId || subjectFilter}
            onChange={(e) => setImportSubjectId(e.target.value)}>
            <option value="">Select subject first…</option>
            {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          {subjects.length === 0 && <p className="text-sm text-gray-500">Add a subject in Settings first, then import its questions.</p>}
          {(importSubjectId || subjectFilter) && (
            <ImportPreview
              kind="questions"
              classNames={classes.map((c) => c.name)}
              subjectNames={subjects.map((s) => s.name)}
              targetName={subjects.find((s) => String(s.id) === (importSubjectId || subjectFilter))?.name || ''}
              onSaved={handleImportSaved}
            />
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Search questions…" aria-label="Search questions" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        <div className="flex flex-wrap gap-1" role="group" aria-label="Subject">
          <button type="button" aria-pressed={subjectFilter === ''} onClick={() => pickSubject('')}
            className={subjectFilter === '' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}>All subjects</button>
          {subjects.map((s) => (
            <button key={s.id} type="button" aria-pressed={subjectFilter === String(s.id)}
              onClick={() => pickSubject(String(s.id))}
              className={subjectFilter === String(s.id) ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}>{s.name}</button>
          ))}
        </div>
        <select className="input w-36" aria-label="Filter by section" value={classFilter} onChange={(e) => { setClassFilter(e.target.value); setPage(1); }}>
          <option value="">All sections</option>
          {classes.filter((c) => c.question_count === undefined || c.question_count > 0 || String(c.id) === classFilter).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {(search || subjectFilter || classFilter) && (
          <button className="btn-ghost btn-sm" onClick={() => { setSearch(''); pickSubject(''); setClassFilter(''); setPage(1); }}>Clear filters</button>
        )}
      </div>
      {loadError && (
        <div className="card p-3 flex flex-wrap items-center justify-between gap-3 text-sm text-red-700 bg-red-50 border-red-200/30" role="alert">
          <span>Could not load questions: {loadError}</span>
          <button className="btn-secondary btn-sm" onClick={() => loadQuestions()}>Try again</button>
        </div>
      )}

      <div className="table-container">
        <table className="table">
          <thead>
            <tr>
              <th className="w-10">
                <input type="checkbox" checked={allSelected}
                  ref={(el) => { if (el) el.indeterminate = someSelected; }}
                  onChange={toggleSelectAll} aria-label="Select all questions" className="rounded border-gray-300" />
              </th>
              <th>Question</th>
              <th>Subject</th>
              <th>Section</th>
              <th>Difficulty</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <SkeletonTableRows rows={6} cols={6} />
            ) : questions.length === 0 ? (
              <tr><td colSpan={6} className="py-12 text-center text-gray-400 text-sm">{loadError ? 'Questions could not be loaded.' : (search || subjectFilter || classFilter) ? 'No questions match your filters. Clear filters to see all questions.' : 'No questions yet. Add a question or import a PDF/Excel/CSV file.'}</td></tr>
            ) : [...questions].sort((a, b) => subjectFilter ? 0 : (a.subject_name || '').localeCompare(b.subject_name || '')).map((q, qi, arr) => (
              <Fragment key={q.id}>
              {!subjectFilter && (qi === 0 || arr[qi - 1].subject_name !== q.subject_name) && (
                <tr className="bg-gray-50"><td colSpan={6} className="font-semibold text-gray-700">{q.subject_name || 'No subject'}</td></tr>
              )}
              <tr className={selected.has(q.id) ? 'bg-brand-50/40' : undefined}>
                <td><input type="checkbox" checked={selected.has(q.id)} onChange={() => toggleSelect(q.id)} aria-label={`Select question ${q.id}`} className="rounded border-gray-300" /></td>
                <td className="max-w-sm truncate text-gray-800">
                  {q.question_text}
                  {q.question_type === 'descriptive' && <span className="badge badge-warning ml-2">Descriptive · manual marking</span>}
                </td>
                <td className="text-gray-500">{q.subject_name}</td>
                <td className="text-gray-500">{q.class_name || <span className="text-gray-300">Any</span>}</td>
                <td>
                  <span className={`badge ${difficultyBadge[q.difficulty || 'medium']}`}>
                    {q.difficulty || 'medium'}
                  </span>
                </td>
                <td className="text-right">
                  <div className="flex justify-end gap-1">
                    <button className="btn-ghost btn-sm" onClick={() => openEdit(q)}>Edit</button>
                    <button className="btn-ghost btn-sm text-red-600 hover:bg-red-50" onClick={() => setDeleteTarget(q)}>Delete</button>
                  </div>
                </td>
              </tr>
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {total !== null && total > 50 && (
        <div className="flex items-center justify-between text-sm text-gray-500">
          <span>Page {page} of {Math.ceil(total / 50)}</span>
          <div className="flex gap-2">
            <button className="btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <button className="btn-secondary btn-sm" disabled={page >= Math.ceil(total / 50)} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        </div>
      )}

      {/* Add/Edit modal */}
      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editingId ? 'Edit question' : 'Add question'} size="lg">
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="form-row">
            <div className="field">
              <label className="label" htmlFor="question-subject">Subject</label>
              <select id="question-subject" className="input" value={form.subject_id} onChange={(e) => setForm({ ...form, subject_id: e.target.value })} required>
                <option value="">Select subject</option>
                {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="question-section">Section <span className="text-gray-400 font-normal">(optional)</span></label>
              <select id="question-section" className="input" value={form.class_id} onChange={(e) => setForm({ ...form, class_id: e.target.value })}>
                <option value="">Any section</option>
                {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          </div>
          <div className="field">
            <label className="label">Question type</label>
            <div className="flex gap-4 text-sm text-gray-700">
              <label className="flex items-center gap-2">
                <input type="radio" name="question_type" checked={form.question_type === 'mcq'}
                  onChange={() => setForm({ ...form, question_type: 'mcq' })} />
                MCQ (auto-marked)
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="question_type" checked={form.question_type === 'descriptive'}
                  onChange={() => setForm({ ...form, question_type: 'descriptive' })} />
                Descriptive (student writes, teacher marks)
              </label>
            </div>
          </div>
          <div className="field">
            <label className="label" htmlFor="question-text">Question text</label>
            <textarea id="question-text" className="input" rows={2} value={form.question_text} onChange={(e) => setForm({ ...form, question_text: e.target.value })} required />
          </div>
          {form.question_type === 'descriptive' ? (
            <div className="field">
              <label className="label" htmlFor="question-model-answer">Model answer / marking guide <span className="text-gray-400 font-normal">(optional, teacher only — never shown to students)</span></label>
              <textarea id="question-model-answer" className="input" rows={3} value={form.model_answer}
                onChange={(e) => setForm({ ...form, model_answer: e.target.value })}
                placeholder="Key points expected, e.g. definition (2 marks), diagram explanation (2), example (1)" />
              <p className="text-xs text-gray-400 mt-1">Set this question's marks when adding it to an exam. Results and certificates wait until you mark every descriptive answer.</p>
            </div>
          ) : (
          <>
          <div className="form-row">
            {(['a','b','c','d'] as const).map((opt) => (
              <div key={opt} className="field">
                <label className="label" htmlFor={`question-option-${opt}`}>Option {opt.toUpperCase()}</label>
                <input id={`question-option-${opt}`} className="input" value={(form as any)[`option_${opt}`]}
                  onChange={(e) => setForm({ ...form, [`option_${opt}`]: e.target.value })} required />
              </div>
            ))}
          </div>
          <div className="form-row">
            <div className="field">
              <label className="label" htmlFor="question-correct">Correct answer</label>
              <select id="question-correct" className="input" value={form.correct_option} onChange={(e) => setForm({ ...form, correct_option: e.target.value as any })}>
                <option>A</option><option>B</option><option>C</option><option>D</option>
              </select>
            </div>
          </div>
          </>)}
          <div className="form-row">
            {form.question_type === 'descriptive' && <div className="field" />}
            <div className="field">
              <label className="label" htmlFor="question-difficulty">Difficulty</label>
              <select id="question-difficulty" className="input" value={form.difficulty} onChange={(e) => setForm({ ...form, difficulty: e.target.value as any })}>
                <option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option>
              </select>
            </div>
          </div>
          {formError && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{formError}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" className="btn-ghost" onClick={() => setModalOpen(false)}>Cancel</button>
            <button className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Modal>

      {/* Generate modal */}
      <Modal open={genOpen} onClose={() => setGenOpen(false)} title="Generate questions" size="xl">
        <div className="space-y-4">
          <div className="field">
            <label className="label">Mode</label>
            <div className="grid grid-cols-2 gap-3">
              {([
                { key: 'cloze', name: 'Offline cloze', desc: 'No API key needed' },
                { key: 'openai', name: 'OpenAI MCQ', desc: 'Requires OpenAI API key' },
              ] as const).map((m) => (
                <button key={m.key} type="button"
                  onClick={() => setGenMode(m.key)}
                  disabled={m.key === 'openai' && !(genStatusState === 'known' && genStatus?.openai.available)}
                  className={`border rounded-lg p-3 text-left transition-colors text-sm ${genMode === m.key ? 'border-brand-500 bg-brand-50' : 'border-gray-200 hover:border-gray-300'}`}
                >
                  <div className="font-medium text-gray-900">{m.name}</div>
                  <div className="text-xs text-gray-500 mt-0.5">{m.desc}</div>
                  {m.key === 'openai' && genStatusState === 'checking' && (
                    <div className="text-xs text-gray-500 mt-1">Checking availability…</div>
                  )}
                  {m.key === 'openai' && genStatusState === 'unknown' && (
                    <div className="text-xs text-amber-600 mt-1">Availability could not be checked — offline cloze still works.</div>
                  )}
                  {m.key === 'openai' && genStatusState === 'known' && genStatus && !genStatus.openai.available && (
                    <div className="text-xs text-amber-600 mt-1">{genStatus.openai.reason || 'Not available on this server.'}</div>
                  )}
                </button>
              ))}
            </div>
          </div>
          <div className="form-row">
            <div className="field">
              <label className="label" htmlFor="gen-subject">Subject</label>
              <select id="gen-subject" className="input" value={genSubjectId} onChange={(e) => setGenSubjectId(e.target.value)}>
                <option value="">Select subject</option>
                {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="gen-section">Section <span className="text-gray-400 font-normal">(optional)</span></label>
              <select id="gen-section" className="input" value={genClassId} onChange={(e) => setGenClassId(e.target.value)}>
                <option value="">Any section</option>
                {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          </div>
          <div className="field">
            <label className="label" htmlFor="gen-pdf">Upload PDF <span className="text-gray-400 font-normal">(optional — extracts text locally)</span></label>
            <div className="flex gap-2">
              <input id="gen-pdf" ref={pdfInputRef} type="file" accept=".pdf" className="input text-sm flex-1" onChange={(e) => setPdfFileName(e.target.files?.[0]?.name || '')} />
              <button className="btn-secondary shrink-0" onClick={handlePdfUpload} disabled={pdfUploading || !pdfFileName} title={!pdfFileName ? 'Choose a PDF first' : undefined}>{pdfUploading ? 'Extracting…' : 'Extract'}</button>
            </div>
            {pdfInfo && <p className="text-xs text-emerald-700 mt-1">Extracted {pdfInfo.characters} characters from {pdfInfo.pages} page(s).</p>}
          </div>
          <div className="field">
            <label className="label" htmlFor="gen-text">Passage text</label>
            <textarea id="gen-text" className="input" rows={4} value={genText} onChange={(e) => setGenText(e.target.value)} placeholder="Paste text or extract from a PDF above…" />
          </div>
          <div className="form-row">
            <div className="field">
              <label className="label" htmlFor="gen-count">Number of questions</label>
              <input id="gen-count" type="number" className="input" min={1} max={100} value={genCount} onChange={(e) => setGenCount(Math.max(1, Math.min(100, Number(e.target.value) || 1)))} /><p className="text-xs text-gray-400 mt-1">1–100 per generation. Actual generated count is shown after generating.</p>
            </div>
            <div className="field">
              <label className="label" htmlFor="gen-difficulty">Difficulty</label>
              <select id="gen-difficulty" className="input" value={genDifficulty} onChange={(e) => setGenDifficulty(e.target.value)}>
                <option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option>
              </select>
            </div>
          </div>
          {genError && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{genError}</p>}
          {genNotice && <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">{genNotice}</p>}
          <div className="flex justify-end gap-2">
            <button className="btn-ghost" onClick={() => setGenOpen(false)}>Close</button>
            <button className={genQuestions.length > 0 ? 'btn-secondary' : 'btn-primary'} onClick={handleGenerate}
              disabled={genLoading || !genText.trim() || !genSubjectId || (genMode === 'openai' && (!genStatus || !genStatus.openai.available))}>
              {genLoading ? 'Generating…' : 'Generate'}
            </button>
          </div>

          {genQuestions.length > 0 && (
            <div className="border-t border-gray-100 pt-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-gray-900">Review {genQuestions.length} generated questions</span>
                <button className="btn-primary btn-sm" onClick={handleSaveGenerated} disabled={genSaving}>{genSaving ? 'Saving…' : `Save all ${genQuestions.length}`}</button>
              </div>
              {genQuestions.map((q, idx) => (
                <div key={idx} className="border border-gray-200 rounded-xl p-4 space-y-3 bg-gray-50">
                  <div className="flex justify-between items-center">
                    <span className="text-xs text-gray-400 font-mono">Q{idx + 1}</span>
                    <button className="text-xs text-red-600 hover:underline" onClick={() => removeGenQ(idx)}>Remove</button>
                  </div>
                  <textarea className="input text-sm" rows={2} aria-label={`Generated question ${idx + 1} text`} value={q.question_text} onChange={(e) => updateGenQ(idx, 'question_text', e.target.value)} />
                  <div className="grid grid-cols-2 gap-2">
                    {(['a','b','c','d'] as const).map((opt) => (
                      <input key={opt} className="input text-sm" aria-label={`Generated question ${idx + 1} option ${opt.toUpperCase()}`} value={q[`option_${opt}`]}
                        onChange={(e) => updateGenQ(idx, `option_${opt}`, e.target.value)} />
                    ))}
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="text-xs text-gray-500" htmlFor={`gen-correct-${idx}`}>Correct:</label>
                    <select id={`gen-correct-${idx}`} className="input text-sm w-20" value={q.correct_option} onChange={(e) => updateGenQ(idx, 'correct_option', e.target.value)}>
                      <option>A</option><option>B</option><option>C</option><option>D</option>
                    </select>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      <ConfirmDialog open={!!deleteTarget} title="Delete question"
        message="Delete this question? It will be removed from any exams using it."
        confirmLabel="Delete" busy={busyAction} onConfirm={handleDelete} onCancel={() => setDeleteTarget(null)} />
      <ConfirmDialog open={bulkDeleteOpen} title="Delete selected questions"
        message={`Delete ${selected.size} selected question(s)? They will be removed from any exams using them. This cannot be undone.`}
        confirmLabel="Delete all" busy={busyAction} onConfirm={handleBulkDelete} onCancel={() => setBulkDeleteOpen(false)} />
    </div>
  );
}
