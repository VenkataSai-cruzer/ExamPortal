import { EmptyState, SkeletonRows } from '../../components/ui';
import { useEffect, useState, FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api, { apiErrorMessage } from '../../api/client';
import { Exam, Subject, ClassItem } from '../../types';
import Modal from '../../components/Modal';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useToast } from '../../context/ToastContext';
import ExamCreationWizard from './ExamCreationWizard';

const emptyForm = {
  title: '', subject_id: '', class_id: '', scheduled_date: '', scheduled_time: '',
  duration_minutes: 60, num_questions: 20, pass_mark_percent: 50,
  shuffle_questions: true, shuffle_options: true, instructions: '',
  results_visibility: 'manual',
};

export default function Exams() {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [exams, setExams] = useState<Exam[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<Exam | null>(null);
  const [publishTarget, setPublishTarget] = useState<Exam | null>(null);
  const [preflight, setPreflight] = useState<any>(null);
  const [releaseTarget, setReleaseTarget] = useState<Exam | null>(null);
  const [resultsPublishTarget, setResultsPublishTarget] = useState<Exam | null>(null);

  const loadExams = () => {
    setLoading(true);
    api.get('/exams').then((res) => setExams(res.data.exams)).finally(() => setLoading(false));
  };

  useEffect(() => {
    if (publishTarget && !publishTarget.is_published) {
      setPreflight(null);
      api.get(`/exams/${publishTarget.id}/preflight`).then((res) => setPreflight(res.data)).catch(() => setPreflight(null));
    }
  }, [publishTarget]);

  useEffect(() => {
    loadExams();
    api.get('/meta/subjects').then((res) => setSubjects(res.data.subjects));
    api.get('/meta/classes').then((res) => setClasses(res.data.classes));
  }, []);

  const openAdd = () => {
    // Integrated exam creation wizard (basic details -> configuration -> questions -> review).
    setWizardOpen(true);
  };

  const openEdit = (exam: Exam) => {
    if (exam.is_published) {
      showToast('Unpublish this exam before editing it.', 'error');
      return;
    }
    setEditingId(exam.id);
    setForm({
      title: exam.title,
      subject_id: String(exam.subject_id),
      class_id: exam.class_id ? String(exam.class_id) : '',
      scheduled_date: exam.scheduled_date,
      scheduled_time: exam.scheduled_time,
      duration_minutes: exam.duration_minutes,
      num_questions: exam.num_questions,
      pass_mark_percent: exam.pass_mark_percent,
      shuffle_questions: exam.shuffle_questions,
      shuffle_options: exam.shuffle_options,
      instructions: exam.instructions || '',
      results_visibility: exam.results_visibility || 'manual',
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
        await api.put(`/exams/${editingId}`, payload);
        showToast('Exam updated.');
      } else {
        await api.post('/exams', payload);
        showToast('Exam created. Publish it when ready for students.');
      }
      setModalOpen(false);
      loadExams();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.delete(`/exams/${deleteTarget.id}`);
      showToast('Exam deleted.');
      setDeleteTarget(null);
      loadExams();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  const toggleResultsPublish = async (exam: Exam) => {
    try {
      if (exam.results_published) {
        await api.post(`/exams/${exam.id}/unpublish-results`);
        showToast('Results hidden from students.');
      } else {
        await api.post(`/exams/${exam.id}/publish-results`);
        showToast('Results published! Students can now view them.');
      }
      loadExams();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally {
      setResultsPublishTarget(null);
    }
  };

  const togglePublish = async (exam: Exam) => {
    try {
      if (exam.is_published) {
        await api.post(`/exams/${exam.id}/unpublish`);
        showToast('Exam hidden from students.');
      } else {
        const res = await api.post(`/exams/${exam.id}/publish`);
        showToast(res.data.message || 'Exam published. Kiosk mode opened on student systems.');
      }
      loadExams();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally {
      setPublishTarget(null);
    }
  };

  const handleRelease = async () => {
    if (!releaseTarget) return;
    try {
      await api.post(`/exams/${releaseTarget.id}/release`);
      showToast('Exam started! Students can now begin.');
      setReleaseTarget(null);
      loadExams();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  return (
    <div className="page-section">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Exams</h1>
          <p className="page-subtitle">Create, schedule, and publish examinations.</p>
        </div>
        <button className="btn-primary" onClick={openAdd}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          Create Exam
        </button>
      </div>

      <div className="grid gap-3">
        {loading ? (
          <SkeletonRows rows={3} />
        ) : exams.length === 0 ? (
          <EmptyState title="No exams yet" description="Create your first exam and publish it — kiosk mode opens on all student systems automatically." />
        ) : (
          exams.map((exam) => (
            <div key={exam.id} className="card p-2">
              <div className="flex flex-wrap items-center gap-3 justify-between p-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="font-semibold text-slate-900">{exam.title}</h3>
                  <span className={exam.is_published ? 'badge-success' : 'badge-neutral'}>
                    {exam.is_published ? 'Published' : 'Hidden'}
                  </span>
                  <span className={exam.results_published || exam.results_visibility === 'immediate' ? 'badge-primary' : 'badge-neutral'}>
                    Results: {exam.results_visibility === 'manual' ? (exam.results_published ? 'Published' : 'Hidden') : 'Immediate'}
                  </span>
                </div>
                <div className="text-sm text-slate-500 mt-1 flex flex-wrap gap-x-3 gap-y-1">
                  <span>{exam.subject_name}{exam.class_name ? ` · ${exam.class_name}` : ''}</span>
                  <span>{exam.scheduled_date} at {exam.scheduled_time}</span>
                  <span>{exam.duration_minutes} min</span>
                  <span>{exam.num_questions} questions ({exam.pool_size} in pool)</span>
                  <span>Pass mark {exam.pass_mark_percent}%</span>
                  <span>{exam.attempt_count} attempt{exam.attempt_count !== 1 ? 's' : ''}</span>
                </div>
              </div>
              <div className="flex flex-wrap gap-2 shrink-0">
                <Link to={`/admin/results?examId=${exam.id}`} className="btn-ghost btn-sm">Results</Link>
                <Link to={`/admin/seating?examId=${exam.id}`} className="btn-ghost btn-sm">Seating</Link>
                <button className="btn-ghost btn-sm" onClick={() => openEdit(exam)}>Edit</button>
                {exam.results_visibility === 'manual' && (
                  <button className="btn-ghost btn-sm" onClick={() => setResultsPublishTarget(exam)}>
                    {exam.results_published ? 'Hide Results' : 'Publish Results'}
                  </button>
                )}
                <button
                  className={exam.is_published ? 'btn-warning btn-sm' : 'btn-primary btn-sm'}
                  onClick={() => setPublishTarget(exam)}
                >
                  {exam.is_published ? 'Unpublish' : 'Publish'}
                </button>
                {exam.is_published && !exam.is_released && (
                  <button
                    className="btn-primary btn-sm"
                    onClick={() => setReleaseTarget(exam)}
                  >
                    Start Exam
                  </button>
                )}
                {exam.is_published && exam.is_released && (
                  <span className="badge-success">Released</span>
                )}
                <button className="btn-ghost btn-sm text-danger-700" onClick={() => setDeleteTarget(exam)}>Delete</button>
              </div>
              </div>
            </div>
          ))
        )}
      </div>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editingId ? 'Edit Exam' : 'Create Exam'} size="lg">
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="label">Exam Title</label>
            <input className="input" placeholder="e.g. DBMS Mid-1 — III CSE" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required />
          </div>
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
                <option value="">All classes</option>
                {classes.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
              </select>
            </div>
          </div>
          <div className="form-row">
            <div>
              <label className="label">Date</label>
              <input type="date" className="input" value={form.scheduled_date} onChange={(e) => setForm({ ...form, scheduled_date: e.target.value })} required />
            </div>
            <div>
              <label className="label">Time</label>
              <input type="time" className="input" value={form.scheduled_time} onChange={(e) => setForm({ ...form, scheduled_time: e.target.value })} required />
            </div>
          </div>
          <div className="form-row-3">
            <div>
              <label className="label">Duration (min)</label>
              <input type="number" min={1} className="input" value={form.duration_minutes} onChange={(e) => setForm({ ...form, duration_minutes: Number(e.target.value) })} required />
            </div>
            <div>
              <label className="label"># Questions</label>
              <input type="number" min={1} className="input" value={form.num_questions} onChange={(e) => setForm({ ...form, num_questions: Number(e.target.value) })} required />
            </div>
            <div>
              <label className="label">Pass Mark (%)</label>
              <input type="number" min={0} max={100} className="input" value={form.pass_mark_percent} onChange={(e) => setForm({ ...form, pass_mark_percent: Number(e.target.value) })} required />
            </div>
          </div>
          <div className="flex gap-6">
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={form.shuffle_questions} onChange={(e) => setForm({ ...form, shuffle_questions: e.target.checked })} className="rounded border-slate-300" />
              Shuffle question order
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={form.shuffle_options} onChange={(e) => setForm({ ...form, shuffle_options: e.target.checked })} className="rounded border-slate-300" />
              Shuffle answer options
            </label>
          </div>
          <div>
            <label className="label">Instructions (shown before the exam starts)</label>
            <textarea className="input" rows={3} value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} />
          </div>
          <div>
            <label className="label">Result Visibility</label>
            <select className="input" value={form.results_visibility} onChange={(e) => setForm({ ...form, results_visibility: e.target.value })}>
              <option value="immediate">Show results immediately after submission</option>
              <option value="manual">Publish results manually by staff</option>
            </select>
          </div>
          <p className="text-xs text-slate-500 rounded-lg px-3 py-2 border border-slate-200">
            The question pool is automatically built from all questions matching this subject (and class, if set). Make sure the question bank has at least as many questions as your question count before publishing.
          </p>
          {error && <div className="text-sm text-danger-700 bg-danger-50 border border-danger-500/30 rounded-lg px-3 py-2">{error}</div>}
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" className="btn-ghost" onClick={() => setModalOpen(false)}>Cancel</button>
            <button className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save Exam'}</button>
          </div>
        </form>
      </Modal>

      <ExamCreationWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onCreated={() => loadExams()}
        showToast={showToast}
        onSetupSeating={(examId) => navigate(`/admin/seating?examId=${examId}`)}
      />

      <ConfirmDialog
        open={!!deleteTarget}
        title="Delete Exam"
        message={`Delete "${deleteTarget?.title}"? All associated results will also be removed.`}
        confirmLabel="Delete"
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmDialog
        open={!!resultsPublishTarget}
        title={resultsPublishTarget?.results_published ? 'Hide Results' : 'Publish Results'}
        message={
          resultsPublishTarget?.results_published
            ? `Hide results for "${resultsPublishTarget?.title}" from students?`
            : `Publish results for "${resultsPublishTarget?.title}"? Students will then see their scores.`
        }
        confirmLabel={resultsPublishTarget?.results_published ? 'Hide' : 'Publish'}
        danger={!!resultsPublishTarget?.results_published}
        onConfirm={() => resultsPublishTarget && toggleResultsPublish(resultsPublishTarget)}
        onCancel={() => setResultsPublishTarget(null)}
      />

      <ConfirmDialog
        open={!!releaseTarget}
        title="Start Exam"
        message={`Start "${releaseTarget?.title}"? All connected students will be notified and can begin the exam.`}
        confirmLabel="Start Exam"
        onConfirm={handleRelease}
        onCancel={() => setReleaseTarget(null)}
      />

      {/* Publish checklist dialog */}
      {publishTarget && !publishTarget.is_published && (
        <div className="modal-overlay animate-modal-backdrop">
          <div className="bg-white rounded-3xl shadow-card-xl w-full max-w-md animate-modal-content" role="dialog" aria-modal="true" aria-label="Publish Exam">
            <div className="px-4 py-3 border-b border-slate-100">
              <h3 className="text-base font-semibold text-slate-900">Publish "{publishTarget.title}"</h3>
              <p className="text-sm text-slate-500 mt-1">Kiosk mode will open on all student PCs as soon as you confirm.</p>
            </div>
            <div className="px-3 py-3 space-y-1.5">
              {!preflight ? (
                <div className="flex items-center gap-2 text-slate-500 text-sm py-4 justify-center">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.2-8.56" /></svg>
                  Checking readiness…
                </div>
              ) : (() => {
                const checks = [
                  { label: `Question pool: ${preflight.questions} available, ${preflight.questionsNeeded} needed`, ok: preflight.questions >= preflight.questionsNeeded },
                  { label: `Students: ${preflight.students} in this class`, ok: preflight.students > 0 },
                  { label: `Seating: ${preflight.seating}`, ok: true },
                  { label: `Kiosks approved: ${preflight.pcsApproved} device(s)`, ok: preflight.pcsApproved > 0 },
                  { label: `Online now: ${preflight.pcsOnline} kiosk(s) will open immediately`, ok: preflight.pcsOnline > 0, warn: preflight.pcsOnline === 0 },
                ];
                return checks.map((c) => (
                  <div key={c.label} className={`flex items-start gap-2.5 rounded-lg px-3 py-2 text-sm ${c.ok ? 'bg-success-50 text-success-700' : c.warn ? 'bg-warning-50 text-warning-700' : 'bg-danger-50 text-danger-700'}`}>
                    {c.ok
                      ? <svg className="shrink-0 mt-0.5" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
                      : c.warn
                        ? <svg className="shrink-0 mt-0.5" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 9v4M12 17h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /></svg>
                        : <svg className="shrink-0 mt-0.5" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
                    }
                    {c.label}
                  </div>
                ));
              })()}
            </div>
            <div className="px-4 py-3 border-t border-slate-100 flex justify-end gap-3">
              <button className="btn-ghost" onClick={() => setPublishTarget(null)}>Cancel</button>
              <button
                className="btn-primary"
                disabled={!!preflight && preflight.questions < preflight.questionsNeeded}
                onClick={() => publishTarget && togglePublish(publishTarget)}
              >
                Publish &amp; open kiosks
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!publishTarget && !!publishTarget.is_published}
        title="Unpublish Exam"
        message={`Unpublish "${publishTarget?.title}"? Kiosk mode will close on all student systems.`}
        confirmLabel="Unpublish & close kiosks"
        danger
        onConfirm={() => publishTarget && togglePublish(publishTarget)}
        onCancel={() => setPublishTarget(null)}
      />
    </div>
  );
}
