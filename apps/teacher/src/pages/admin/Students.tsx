import { Fragment, useEffect, useRef, useState, FormEvent } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import { Student, ClassItem } from '../../types';
import Modal from '../../components/Modal';
import ConfirmDialog from '../../components/ConfirmDialog';
import ImportPreview from '../../components/ImportPreview';
import { useToast } from '../../context/ToastContext';
import { SkeletonTableRows } from '../../components/ui';

const emptyForm = { admission_number: '', surname: '', first_name: '', other_name: '', class_id: '' };

export default function Students() {
  const { showToast } = useToast();
  const [students, setStudents] = useState<Student[]>([]);
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState<number | null>(null);
  const [activeCount, setActiveCount] = useState<number | null>(null);
  const [inactiveCount, setInactiveCount] = useState<number | null>(null);
  const loadSeq = useRef(0);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<Student | null>(null);
  const [loadError, setLoadError] = useState('');
  const [logoutTarget, setLogoutTarget] = useState<Student | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importClassId, setImportClassId] = useState('');
  const classTouched = useRef(false);
  const pickClass = (id: string) => { classTouched.current = true; setClassFilter(id); setPage(1); };

  // Server-side pagination (50/page): counts come from the API so the
  // header stays honest without downloading every student. A sequence
  // guard drops stale responses when search/filter/page change fast.
  const loadStudents = (override?: { search: string; classFilter: string; page: number }) => {
    const seq = ++loadSeq.current;
    setLoading(true);
    const params: any = { page: override ? override.page : page, pageSize: 50 };
    const effectiveSearch = override ? override.search : search;
    const effectiveClass = override ? override.classFilter : classFilter;
    if (effectiveSearch) params.search = effectiveSearch;
    if (effectiveClass) params.classId = effectiveClass;
    api.get('/students', { params })
      .then((res) => {
        if (seq !== loadSeq.current) return;
        setStudents(res.data.students);
        setTotal(res.data.total ?? res.data.students.length);
        setActiveCount(typeof res.data.activeCount === 'number' ? res.data.activeCount : null);
        setInactiveCount(typeof res.data.inactiveCount === 'number' ? res.data.inactiveCount : null);
        if (res.data.page && res.data.page !== params.page) setPage(res.data.page);
        setLoadError('');
      })
      .catch((err) => { if (seq === loadSeq.current) setLoadError(apiErrorMessage(err)); })
      .finally(() => { if (seq === loadSeq.current) setLoading(false); });
  };

  const loadClasses = () => {
    api.get('/meta/classes').then((res) => setClasses(res.data.classes)).catch((err) => showToast(apiErrorMessage(err), 'error'));
  };

  useEffect(loadClasses, []);
  // Class-first: open on the first class, not a mixed all-classes list.
  useEffect(() => {
    if (!classTouched.current && classes.length) setClassFilter(String(classes[0].id));
  }, [classes]);

  useEffect(() => {
    const t = setTimeout(loadStudents, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, classFilter, page]);
  const maxPage = Math.max(1, Math.ceil((total ?? 0) / 50));
  const safePage = Math.min(page, maxPage);
  const pageStudents = students;
  const rangeStart = !total ? 0 : (safePage - 1) * 50 + 1;
  const rangeEnd = (safePage - 1) * 50 + pageStudents.length;

  const openAdd = () => {
    setEditingId(null); setForm(emptyForm); setFormError(''); setModalOpen(true);
  };
  const openEdit = (s: Student) => {
    setEditingId(s.id);
    setForm({ admission_number: s.admission_number, surname: s.surname, first_name: s.first_name, other_name: s.other_name || '', class_id: s.class_id ? String(s.class_id) : '' });
    setFormError(''); setModalOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.admission_number.trim() || !form.surname.trim() || !form.first_name.trim()) {
      setFormError('Registration number, surname and first name are required.');
      return;
    }
    setSaving(true); setFormError('');
    try {
      const payload = { admission_number: form.admission_number.trim(), surname: form.surname.trim(), first_name: form.first_name.trim(), other_name: form.other_name.trim(), class_id: form.class_id || null };
      if (editingId) { await api.put(`/students/${editingId}`, payload); showToast('Student updated.'); }
      else { await api.post('/students', payload); showToast('Student added.'); }
      setModalOpen(false); loadStudents();
    } catch (err) { setFormError(apiErrorMessage(err)); }
    finally { setSaving(false); }
  };

  const handleDelete = async () => {
    if (!deleteTarget || busyAction) return;
    setBusyAction(true);
    try {
      await api.delete(`/students/${deleteTarget.id}`);
      showToast('Student removed.');
      setDeleteTarget(null); loadStudents();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setBusyAction(false); }
  };

  const handleForceLogout = async () => {
    if (!logoutTarget || busyAction) return;
    setBusyAction(true);
    try {
      const res = await api.post(`/students/${logoutTarget.id}/force-logout`);
      // Honest result: offline / no session and ended kiosk assignments
      // read differently from a plain sign-out (see backend message).
      showToast(`${logoutTarget.admission_number}: ${res.data.message || 'signed out.'}`);
      setLogoutTarget(null);
      loadStudents();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setBusyAction(false); }
  };

  // After an import save: refresh the list (and classes, since a typed-new
  // class may have been created) with filters cleared so the new students show.
  const handleImportSaved = () => {
    setSearch(''); setPage(1);
    const target = importClassId || classFilter;
    classTouched.current = true; setClassFilter(target);
    loadStudents({ search: '', classFilter: target, page: 1 });
    loadClasses();
  };

  return (
    <div className="page-section max-w-6xl">
      <div className="page-header flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Students</h1>
          <p className="page-subtitle">
            {total === null
              ? (loadError ? 'Student count unavailable' : 'Loading students…')
              : (search || classFilter)
                ? `${total} matching student${total !== 1 ? 's' : ''}${activeCount !== null ? ` · ${activeCount} active` : ''}`
                : `${total} registered${activeCount !== null ? ` · ${activeCount} active` : ''}${inactiveCount ? ` · ${inactiveCount} inactive (not seated)` : ''}`}
          </p>
        </div>
        <div className="flex gap-2">
          <button className="btn-primary" aria-expanded={importOpen} onClick={() => setImportOpen((open) => !open)}>
            {importOpen ? 'Close import' : 'Import students'}
          </button>
          <button className="btn-secondary" onClick={openAdd}>Add one</button>
        </div>
      </div>

      {/* Kept mounted while closed so an in-progress preview is not lost. */}
      {importOpen && (
        <div className="card p-4 space-y-3">
          <label className="label" htmlFor="student-import-section">Step 1 · Choose section for this import</label>
          <select id="student-import-section" className="input max-w-sm" value={importClassId || (classFilter !== 'none' ? classFilter : '')}
            onChange={(e) => setImportClassId(e.target.value)}>
            <option value="">Select section first…</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          {classes.length === 0 && <p className="text-sm text-gray-500">Add a section in Settings first, then import its students.</p>}
          {(importClassId || (classFilter && classFilter !== 'none')) && (
            <ImportPreview kind="students" classNames={classes.map((c) => c.name)}
              targetName={classes.find((c) => String(c.id) === (importClassId || classFilter))?.name || ''}
              onSaved={handleImportSaved} />
          )}
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Search name or registration no." aria-label="Search students" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        <div className="flex flex-wrap gap-1" role="group" aria-label="Section">
          <button type="button" aria-pressed={classFilter === ''} onClick={() => pickClass('')}
            className={classFilter === '' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}>All sections</button>
          {classes.map((c) => (
            <button key={c.id} type="button" aria-pressed={classFilter === String(c.id)}
              onClick={() => pickClass(String(c.id))}
              className={classFilter === String(c.id) ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}>
              {c.name}{typeof c.student_count === 'number' ? ` (${c.student_count})` : ''}
            </button>
          ))}
          <button type="button" aria-pressed={classFilter === 'none'} onClick={() => pickClass('none')}
            className={classFilter === 'none' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}>No section</button>
        </div>
        {classes.length === 0 && (
          <span className="text-xs text-gray-400 self-center">No sections yet — import a class list or add students without a section.</span>
        )}
        {(search || classFilter) && (
          <button className="btn-ghost btn-sm" onClick={() => { setSearch(''); pickClass(''); setPage(1); }}>Clear filters</button>
        )}
      </div>
      {loadError && (
        <div className="card p-3 flex flex-wrap items-center justify-between gap-3 text-sm text-red-700 bg-red-50 border-red-200/30" role="alert">
          <span>Could not load students: {loadError}</span>
          <button className="btn-secondary btn-sm" onClick={() => loadStudents()}>Try again</button>
        </div>
      )}

      {/* Table */}
      <div className="table-container">
        <table className="table">
          <thead>
            <tr>
              <th>Registration no.</th>
              <th>Name</th>
              <th>Section</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <SkeletonTableRows rows={6} cols={4} />
            ) : pageStudents.length === 0 ? (
              <tr><td colSpan={4} className="py-12 text-center text-gray-400 text-sm">{loadError ? 'Students could not be loaded.' : classFilter === 'none' && !search ? 'Every student has a section. Clear filters to see all students.' : classFilter && !search ? 'This section has no students yet. Clear filters to see all students, or import this section.' : (search || classFilter) ? 'No students match your filters. Clear filters to see all students.' : 'No students yet. Add a student or import your class list.'}</td></tr>
            ) : [...pageStudents].sort((a, b) => classFilter ? 0 : (a.class_name || '').localeCompare(b.class_name || '')).map((s, si, arr) => (
              <Fragment key={s.id}>
              {!classFilter && (si === 0 || arr[si - 1].class_name !== s.class_name) && (
                <tr className="bg-gray-50"><td colSpan={4} className="font-semibold text-gray-700">{s.class_name || 'No section'}</td></tr>
              )}
              <tr>
                <td className="font-mono text-gray-700 text-xs">{s.admission_number}</td>
                <td className="font-medium text-gray-900">
                  {s.surname} {s.first_name}{s.other_name ? ` ${s.other_name}` : ''}
                  {s.active === false && <span className="badge badge-neutral ml-2" title="Inactive students are excluded from seating and Dashboard counts">Inactive</span>}
                </td>
                <td className="text-gray-500">{s.class_name || <span className="text-gray-300">—</span>}</td>
                <td className="text-right">
                  <div className="flex justify-end gap-1">
                    {s.has_session && <button className="btn-ghost btn-sm" title="End this student's active session / kiosk assignment" onClick={() => setLogoutTarget(s)}>Force logout</button>}
                    <button className="btn-ghost btn-sm" onClick={() => openEdit(s)}>Edit</button>
                    <button className="btn-ghost btn-sm text-red-600 hover:text-red-700 hover:bg-red-50" onClick={() => setDeleteTarget(s)}>Delete</button>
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
          <span>Showing {rangeStart}–{rangeEnd} of {total} · Page {safePage} of {maxPage}</span>
          <div className="flex gap-2">
            <button className="btn-secondary btn-sm" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>Previous</button>
            <button className="btn-secondary btn-sm" disabled={safePage >= maxPage} onClick={() => setPage(safePage + 1)}>Next</button>
          </div>
        </div>
      )}

      {/* Add / Edit modal */}
      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editingId ? 'Edit student' : 'Add student'}>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="field">
            <label className="label" htmlFor="student-reg">Registration number</label>
            <input id="student-reg" className="input" value={form.admission_number} onChange={(e) => setForm({ ...form, admission_number: e.target.value })} required />
          </div>
          <div className="form-row">
            <div className="field">
              <label className="label" htmlFor="student-surname">Surname</label>
              <input id="student-surname" className="input" value={form.surname} onChange={(e) => setForm({ ...form, surname: e.target.value })} required />
            </div>
            <div className="field">
              <label className="label" htmlFor="student-first">First name</label>
              <input id="student-first" className="input" value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} required />
            </div>
          </div>
          <div className="field">
            <label className="label" htmlFor="student-other">Other name <span className="text-gray-400 font-normal">(optional)</span></label>
            <input id="student-other" className="input" value={form.other_name} onChange={(e) => setForm({ ...form, other_name: e.target.value })} />
          </div>
          <div className="field">
            <label className="label" htmlFor="student-section">Section</label>
            <select id="student-section" className="input" value={form.class_id} onChange={(e) => setForm({ ...form, class_id: e.target.value })}>
              <option value="">— None —</option>
              {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          {formError && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{formError}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" className="btn-ghost" onClick={() => setModalOpen(false)}>Cancel</button>
            <button className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={!!logoutTarget}
        title="Force logout"
        message={`Sign out ${logoutTarget?.surname} ${logoutTarget?.first_name} (${logoutTarget?.admission_number}) everywhere? If they are on a kiosk, that assignment ends too (even if the PC is offline, it cannot resume) — restart the kiosk or reassign a system to let them back in. Their answers are preserved, but this does not submit or pause their exam and the timer keeps running.`}
        confirmLabel="Force logout"
        busy={busyAction}
        onConfirm={handleForceLogout}
        onCancel={() => setLogoutTarget(null)}
      />

      <ConfirmDialog
        open={!!deleteTarget}
        title="Remove student"
        message={`Remove ${deleteTarget?.surname} ${deleteTarget?.first_name}? Their exam history will also be deleted.`}
        confirmLabel="Remove" busy={busyAction}
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
