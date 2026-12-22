import { useEffect, useState, FormEvent, useRef } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import { Question, ClassItem, Subject } from '../../types';
import Modal from '../../components/Modal';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useToast } from '../../context/ToastContext';

const emptyForm = {
  subject_id: '', class_id: '', question_text: '', option_a: '', option_b: '', option_c: '', option_d: '',
  correct_option: 'A' as 'A' | 'B' | 'C' | 'D',
  difficulty: 'medium' as 'easy' | 'medium' | 'hard',
};

export default function Questions() {
  const { showToast } = useToast();
  const [questions, setQuestions] = useState<Question[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');

  const [selected, setSelected] = useState<Set<number>>(new Set());

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const [importOpen, setImportOpen] = useState(false);
  const [importResult, setImportResult] = useState<{ created: number; errors: string[] } | null>(null);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Generation state
  const [genOpen, setGenOpen] = useState(false);
  const [genMode, setGenMode] = useState<'cloze' | 'openai'>('cloze');
  const [genStatus, setGenStatus] = useState<{ openai: { available: boolean; reason: string | null }; cloze: { available: boolean; reason: string | null } } | null>(null);
  const [genText, setGenText] = useState('');
  const [genSubjectId, setGenSubjectId] = useState('');
  const [genClassId, setGenClassId] = useState('');
  const [genCount, setGenCount] = useState(5);
  const [genDifficulty, setGenDifficulty] = useState('medium');
  const [genLoading, setGenLoading] = useState(false);
  const [genQuestions, setGenQuestions] = useState<any[]>([]);
  const [genError, setGenError] = useState('');
  const [genSaving, setGenSaving] = useState(false);
  const [pdfUploading, setPdfUploading] = useState(false);
  const [pdfInfo, setPdfInfo] = useState<{ pages: number; characters: number; filename: string } | null>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);

  const [deleteTarget, setDeleteTarget] = useState<Question | null>(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);

  const loadQuestions = () => {
    setLoading(true);
    const params: any = { pageSize: 200 };
    if (search) params.search = search;
    if (subjectFilter) params.subjectId = subjectFilter;
    if (classFilter) params.classId = classFilter;
    api
      .get('/questions', { params })
      .then((res) => {
        setQuestions(res.data.questions);
        setTotal(res.data.total);
        setSelected((prev) => new Set(Array.from(prev).filter((id) => res.data.questions.some((q: Question) => q.id === id))));
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    api.get('/meta/subjects').then((res) => setSubjects(res.data.subjects));
    api.get('/meta/classes').then((res) => setClasses(res.data.classes));
  }, []);

  useEffect(() => {
    const t = setTimeout(loadQuestions, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, subjectFilter, classFilter]);

  const openAdd = () => {
    setEditingId(null);
    setForm({ ...emptyForm, subject_id: subjects[0] ? String(subjects[0].id) : '' });
    setError('');
    setModalOpen(true);
  };

  const openEdit = (q: Question) => {
    setEditingId(q.id);
    setForm({
      subject_id: String(q.subject_id),
      class_id: q.class_id ? String(q.class_id) : '',
      question_text: q.question_text,
      option_a: q.option_a,
      option_b: q.option_b,
      option_c: q.option_c,
      option_d: q.option_d,
      correct_option: q.correct_option,
      difficulty: q.difficulty || 'medium',
    });
    setError('');
    setModalOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const payload = { ...form, class_id: form.class_id || null };
      if (editingId) {
        await api.put(`/questions/${editingId}`, payload);
        showToast('Question updated.');
      } else {
        await api.post('/questions', payload);
        showToast('Question added.');
      }
      setModalOpen(false);
      loadQuestions();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.delete(`/questions/${deleteTarget.id}`);
      showToast('Question deleted.');
      setDeleteTarget(null);
      loadQuestions();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  const handleBulkDelete = async () => {
    try {
      await api.post('/questions/bulk-delete', { ids: Array.from(selected) });
      showToast(`${selected.size} question(s) deleted.`);
      setSelected(new Set());
      setBulkDeleteOpen(false);
      loadQuestions();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  const openGenerate = () => {
    setGenOpen(true);
    setGenQuestions([]);
    setGenError('');
    setGenText('');
    setPdfInfo(null);
    setGenSubjectId(subjects[0] ? String(subjects[0].id) : '');
    setGenClassId('');
    setGenCount(5);
    setGenDifficulty('medium');
    // Fetch generation status
    api.get('/generate/status').then((res) => setGenStatus(res.data)).catch(() => setGenStatus(null));
  };

  const handlePdfUpload = async () => {
    const file = pdfInputRef.current?.files?.[0];
    if (!file) return;
    setPdfUploading(true);
    setGenError('');
    setPdfInfo(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await api.post('/generate/pdf', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
      setGenText(res.data.text || '');
      setPdfInfo({ pages: res.data.pages, characters: res.data.characters, filename: res.data.filename });
      showToast(`Extracted ${res.data.characters} characters from ${res.data.pages} page(s).`);
    } catch (err) {
      setGenError(apiErrorMessage(err));
    } finally {
      setPdfUploading(false);
      if (pdfInputRef.current) pdfInputRef.current.value = '';
    }
  };

  const handleGenerate = async () => {
    setGenLoading(true);
    setGenError('');
    setGenQuestions([]);
    try {
      const endpoint = genMode === 'openai' ? '/generate/openai' : '/generate/cloze';
      const res = await api.post(endpoint, {
        text: genText,
        subject_id: genSubjectId,
        class_id: genClassId || null,
        count: genCount,
        difficulty: genDifficulty,
      });
      setGenQuestions(res.data.questions || []);
    } catch (err) {
      setGenError(apiErrorMessage(err));
    } finally {
      setGenLoading(false);
    }
  };

  const handleSaveGenerated = async () => {
    if (genQuestions.length === 0) return;
    setGenSaving(true);
    try {
      const res = await api.post('/generate/save', {
        questions: genQuestions,
        subject_id: genSubjectId,
        class_id: genClassId || null,
      });
      showToast(res.data.message || 'Questions saved.');
      setGenOpen(false);
      loadQuestions();
    } catch (err) {
      setGenError(apiErrorMessage(err));
    } finally {
      setGenSaving(false);
    }
  };

  const updateGenQuestion = (idx: number, field: string, value: string) => {
    setGenQuestions((prev) => prev.map((q, i) => (i === idx ? { ...q, [field]: value } : q)));
  };

  const removeGenQuestion = (idx: number) => {
    setGenQuestions((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleImport = async () => {
    const file = fileInputRef.current?.files?.[0];
    if (!file) return;
    setImporting(true);
    setImportResult(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await api.post('/questions/import', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
      setImportResult(res.data);
      loadQuestions();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally {
      setImporting(false);
    }
  };

  const toggleSelect = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const allSelected = questions.length > 0 && selected.size === questions.length;
  const someSelected = selected.size > 0 && !allSelected;

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(questions.map((q) => q.id)));
    }
  };

  return (
    <div className="page-section">
      <div className="page-header flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Question Bank</h1>
          <p className="page-subtitle">{total} question{total !== 1 ? 's' : ''} in the bank</p>
        </div>
        <div className="flex gap-2">
          {selected.size > 0 && (
            <button className="btn-danger" onClick={() => setBulkDeleteOpen(true)}>
              Delete {selected.size} Selected
            </button>
          )}
          <button className="btn-secondary" onClick={() => { setImportOpen(true); setImportResult(null); }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M7 10l5 5 5-5M12 15V3" /></svg>
            Import
          </button>
          <button className="btn-secondary" onClick={openGenerate}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 2a10 10 0 1 0 10 10" /><path d="M12 6v6l4 2" /><path d="M22 2l-4 4 4 4" /></svg>
            Generate
          </button>
          <button className="btn-primary" onClick={openAdd}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            Add Question
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <input className="input max-w-xs" placeholder="Search questions…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="input max-w-[180px]" value={subjectFilter} onChange={(e) => setSubjectFilter(e.target.value)}>
          <option value="">All subjects</option>
          {subjects.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
        </select>
        <select className="input max-w-[140px]" value={classFilter} onChange={(e) => setClassFilter(e.target.value)}>
          <option value="">All classes</option>
          {classes.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
        </select>
      </div>

      <div className="table-container">
        <table className="table">
          <thead>
            <tr>
                <th className="w-8">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    ref={(el) => { if (el) el.indeterminate = someSelected; }}
                    onChange={toggleSelectAll}
                    className="rounded border-slate-300"
                    aria-label="Select all questions"
                  />
                </th>
                <th>Question</th>
                <th>Subject</th>
                <th>Class</th>
                <th>Difficulty</th>
                <th></th>
            </tr>
          </thead>
          <tbody>
              {loading ? (
                <tr><td colSpan={6} className="py-10 text-center text-slate-400">Loading…</td></tr>
              ) : questions.length === 0 ? (
                <tr><td colSpan={6} className="py-10 text-center text-slate-400">No questions found.</td></tr>
              ) : (
                questions.map((q) => (
                  <tr key={q.id} className={selected.has(q.id) ? 'bg-brand-50/50' : undefined}>
                    <td>
                      <input type="checkbox" checked={selected.has(q.id)} onChange={() => toggleSelect(q.id)} className="rounded border-slate-300" />
                    </td>
                    <td className="max-w-md truncate">{q.question_text}</td>
                    <td className="text-slate-500">{q.subject_name}</td>
                    <td className="text-slate-500">{q.class_name || 'Any'}</td>
                    <td>
                      <span className={q.difficulty === 'easy' ? 'badge-success' : q.difficulty === 'hard' ? 'badge-purple' : 'badge-warning'}>
                        {q.difficulty}
                      </span>
                    </td>
                    <td className="text-right">
                      <div className="flex justify-end gap-1">
                        <button className="btn-ghost btn-sm" onClick={() => openEdit(q)}>Edit</button>
                        <button className="btn-ghost btn-sm text-danger-700" onClick={() => setDeleteTarget(q)}>Delete</button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
          </tbody>
        </table>
      </div>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editingId ? 'Edit Question' : 'Add Question'} size="lg">
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="form-row">
            <div>
              <label className="label">Subject</label>
              <select className="input" value={form.subject_id} onChange={(e) => setForm({ ...form, subject_id: e.target.value })} required>
                <option value="">Select subject</option>
                {subjects.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
              </select>
            </div>
            <div>
              <label className="label">Class (optional)</label>
              <select className="input" value={form.class_id} onChange={(e) => setForm({ ...form, class_id: e.target.value })}>
                <option value="">Any class</option>
                {classes.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
              </select>
            </div>
          </div>
          <div>
            <label className="label">Question Text</label>
            <textarea className="input" rows={2} value={form.question_text} onChange={(e) => setForm({ ...form, question_text: e.target.value })} required />
          </div>
          <div className="form-row">
            {(['a', 'b', 'c', 'd'] as const).map((opt) => (
              <div key={opt}>
                <label className="label">Option {opt.toUpperCase()}</label>
                <input
                  className="input"
                  value={(form as any)[`option_${opt}`]}
                  onChange={(e) => setForm({ ...form, [`option_${opt}`]: e.target.value })}
                  required
                />
              </div>
            ))}
          </div>
          <div className="form-row">
            <div>
              <label className="label">Correct Answer</label>
              <select className="input" value={form.correct_option} onChange={(e) => setForm({ ...form, correct_option: e.target.value as any })}>
                <option value="A">A</option><option value="B">B</option><option value="C">C</option><option value="D">D</option>
              </select>
            </div>
            <div>
              <label className="label">Difficulty</label>
              <select className="input" value={form.difficulty} onChange={(e) => setForm({ ...form, difficulty: e.target.value as 'easy' | 'medium' | 'hard' })}>
                <option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option>
              </select>
            </div>
          </div>
          {error && <div className="text-sm text-danger-700 bg-danger-50 border border-danger-500/30 rounded-lg px-3 py-2">{error}</div>}
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" className="btn-ghost" onClick={() => setModalOpen(false)}>Cancel</button>
            <button className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Modal>

      <Modal open={importOpen} onClose={() => setImportOpen(false)} title="Import Questions">
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            Upload an Excel (.xlsx) or CSV file with columns: <code className="bg-slate-100 px-1 rounded">subject</code>,{' '}
            <code className="bg-slate-100 px-1 rounded">question_text</code>, <code className="bg-slate-100 px-1 rounded">option_a</code> –{' '}
            <code className="bg-slate-100 px-1 rounded">option_d</code>, <code className="bg-slate-100 px-1 rounded">correct_answer</code> (A–D), and{' '}
            <code className="bg-slate-100 px-1 rounded">class</code> (optional).
          </p>
          <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" className="input" />
          {importResult && (
            <div className="text-sm bg-success-50 border border-success-500/30 text-success-700 rounded-lg px-3 py-2">
              Imported {importResult.created} question(s).
              {importResult.errors.length > 0 && (
                <div className="mt-1 text-warning-700">{importResult.errors.length} row(s) skipped: {importResult.errors.slice(0, 3).join('; ')}</div>
              )}
            </div>
          )}
          <div className="flex justify-end gap-3">
            <button className="btn-ghost" onClick={() => setImportOpen(false)}>Close</button>
            <button className="btn-primary" onClick={handleImport} disabled={importing}>{importing ? 'Importing…' : 'Import'}</button>
          </div>
        </div>
      </Modal>

      <Modal open={genOpen} onClose={() => setGenOpen(false)} title="Generate Questions" size="xl">
        <div className="space-y-4">
          {/* Mode selector */}
          <div>
            <label className="label">Generation Mode</label>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                className={`border rounded-lg p-3 text-left transition-colors ${genMode === 'openai' ? 'border-brand-500 bg-brand-50' : 'border-slate-200 hover:border-slate-300'}`}
                onClick={() => setGenMode('openai')}
                disabled={genStatus ? !genStatus.openai.available : false}
              >
                <div className="font-medium text-sm">OpenAI MCQ Generation</div>
                <div className="text-xs text-slate-500 mt-1">Online — requires OpenAI API key</div>
                {genStatus && !genStatus.openai.available && (
                  <div className="text-xs text-warning-700 mt-1">{genStatus.openai.reason}</div>
                )}
              </button>
              <button
                type="button"
                className={`border rounded-lg p-3 text-left transition-colors ${genMode === 'cloze' ? 'border-brand-500 bg-brand-50' : 'border-slate-200 hover:border-slate-300'}`}
                onClick={() => setGenMode('cloze')}
              >
                <div className="font-medium text-sm">Offline Cloze Generation</div>
                <div className="text-xs text-slate-500 mt-1">Built-in — no API key or internet needed</div>
              </button>
            </div>
            {genMode === 'openai' && genStatus && !genStatus.openai.available && (
              <div className="text-sm text-warning-700 bg-warning-50 border border-warning-500/30 rounded-lg px-3 py-2 mt-2">
                OpenAI generation is unavailable because no valid OpenAI API key is configured. Switch to Offline Cloze Generation to generate questions without an API key.
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Subject</label>
              <select className="input" value={genSubjectId} onChange={(e) => setGenSubjectId(e.target.value)} required>
                <option value="">Select subject</option>
                {subjects.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
              </select>
            </div>
            <div>
              <label className="label">Class (optional)</label>
              <select className="input" value={genClassId} onChange={(e) => setGenClassId(e.target.value)}>
                <option value="">Any class</option>
                {classes.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
              </select>
            </div>
          </div>

          <div>
            <label className="label">Upload PDF (optional — extracts text locally)</label>
            <div className="flex items-center gap-2">
              <input ref={pdfInputRef} type="file" accept=".pdf" className="input text-sm flex-1" />
              <button className="btn-secondary text-sm shrink-0" onClick={handlePdfUpload} disabled={pdfUploading}>
                {pdfUploading ? 'Extracting…' : 'Extract Text'}
              </button>
            </div>
            {pdfInfo && (
              <div className="text-xs text-success-700 bg-success-50 border border-success-500/30 rounded-lg px-3 py-2 mt-2">
                Extracted {pdfInfo.characters} characters from {pdfInfo.pages} page(s) of "{pdfInfo.filename}". Review and edit the text below before generating.
              </div>
            )}
          </div>

          <div>
            <label className="label">{genMode === 'openai' ? 'Topic or Text' : 'Passage Text'}</label>
            <textarea
              className="input"
              rows={4}
              value={genText}
              onChange={(e) => setGenText(e.target.value)}
              placeholder={genMode === 'openai' ? 'Enter a topic or passage for MCQ generation...' : 'Paste a passage of text to generate fill-in-the-blank questions...'}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Number of Questions</label>
              <input type="number" className="input" min={1} max={20} value={genCount} onChange={(e) => setGenCount(Number(e.target.value))} />
            </div>
            <div>
              <label className="label">Difficulty</label>
              <select className="input" value={genDifficulty} onChange={(e) => setGenDifficulty(e.target.value)}>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
            </div>
          </div>

          {genError && <div className="text-sm text-danger-700 bg-danger-50 border border-danger-500/30 rounded-lg px-3 py-2">{genError}</div>}

          <div className="flex justify-end gap-3">
            <button type="button" className="btn-ghost" onClick={() => setGenOpen(false)}>Close</button>
            <button
              className="btn-primary"
              onClick={handleGenerate}
              disabled={genLoading || !genText.trim() || !genSubjectId || (genMode === 'openai' && (!genStatus || !genStatus.openai.available))}
            >
              {genLoading ? 'Generating…' : 'Generate'}
            </button>
          </div>

          {/* Review generated questions */}
          {genQuestions.length > 0 && (
            <div className="space-y-3 mt-4 border-t pt-4">
              <div className="flex items-center justify-between">
                <h3 className="font-medium text-sm">Generated Questions ({genQuestions.length}) — Review & Edit</h3>
                <button className="btn-primary btn-sm" onClick={handleSaveGenerated} disabled={genSaving}>
                  {genSaving ? 'Saving…' : 'Save All to Question Bank'}
                </button>
              </div>
              {genQuestions.map((q, idx) => (
                <div key={idx} className="border border-slate-200 rounded-lg p-3 space-y-2 bg-slate-50">
                  <div className="flex justify-between items-start">
                    <span className="text-xs text-slate-400 font-mono">Q{idx + 1} ({q._source === 'cloze' ? 'Cloze' : 'OpenAI'})</span>
                    <button className="text-xs text-danger-700 hover:underline" onClick={() => removeGenQuestion(idx)}>Remove</button>
                  </div>
                  <textarea
                    className="input text-sm"
                    rows={2}
                    value={q.question_text}
                    onChange={(e) => updateGenQuestion(idx, 'question_text', e.target.value)}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    {(['a', 'b', 'c', 'd'] as const).map((opt) => (
                      <input
                        key={opt}
                        className="input text-sm"
                        value={q[`option_${opt}`]}
                        onChange={(e) => updateGenQuestion(idx, `option_${opt}`, e.target.value)}
                      />
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="text-xs text-slate-500">Correct:</label>
                    <select
                      className="input text-sm w-20"
                      value={q.correct_option}
                      onChange={(e) => updateGenQuestion(idx, 'correct_option', e.target.value)}
                    >
                      <option value="A">A</option><option value="B">B</option><option value="C">C</option><option value="D">D</option>
                    </select>
                    {q._explanation && (
                      <span className="text-xs text-slate-400 italic truncate">{q._explanation}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Delete Question"
        message="Are you sure you want to delete this question? It will be removed from any exams using it."
        confirmLabel="Delete"
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
      <ConfirmDialog
        open={bulkDeleteOpen}
        title="Delete Selected Questions"
        message={`Are you sure you want to delete ${selected.size} question(s)?`}
        confirmLabel="Delete All"
        onConfirm={handleBulkDelete}
        onCancel={() => setBulkDeleteOpen(false)}
      />
    </div>
  );
}