import { useEffect, useState, FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import api, { apiErrorMessage } from '../../api/client';
import { Student, ClassItem } from '../../types';
import Modal from '../../components/Modal';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useToast } from '../../context/ToastContext';

const emptyForm = { admission_number: '', surname: '', first_name: '', other_name: '', class_id: '' };

export default function Students() {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [students, setStudents] = useState<Student[]>([]);
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<Student | null>(null);
  const [resetTarget, setResetTarget] = useState<Student | null>(null);

  const loadStudents = () => {
    setLoading(true);
    const params: any = {};
    if (search) params.search = search;
    if (classFilter) params.classId = classFilter;
    api
      .get('/students', { params })
      .then((res) => setStudents(res.data.students))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    api.get('/meta/classes').then((res) => setClasses(res.data.classes));
  }, []);

  useEffect(() => {
    const t = setTimeout(loadStudents, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, classFilter]);

  const openAdd = () => {
    setEditingId(null);
    setForm(emptyForm);
    setError('');
    setModalOpen(true);
  };

  const openEdit = (s: Student) => {
    setEditingId(s.id);
    setForm({
      admission_number: s.admission_number,
      surname: s.surname,
      first_name: s.first_name,
      other_name: s.other_name || '',
      class_id: s.class_id ? String(s.class_id) : '',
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
        await api.put(`/students/${editingId}`, payload);
        showToast('Student updated successfully.');
      } else {
        const res = await api.post('/students', payload);
        if (res.data?.temporaryPassword) {
          showToast(`Student added. Temporary password: ${res.data.temporaryPassword}`);
        } else {
          showToast('Student added successfully.');
        }
      }
      setModalOpen(false);
      loadStudents();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.delete(`/students/${deleteTarget.id}`);
      showToast('Student deleted.');
      setDeleteTarget(null);
      loadStudents();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  const handleResetPassword = async () => {
    if (!resetTarget) return;
    try {
      const res = await api.post(`/students/${resetTarget.id}/reset-password`, {});
      if (res.data?.temporaryPassword) {
        showToast(`Password reset. Temporary password: ${res.data.temporaryPassword}`);
      } else {
        showToast('Password reset successfully.');
      }
      setResetTarget(null);
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="page-header flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Students</h1>
          <p className="page-subtitle">{students.length} student{students.length !== 1 ? 's' : ''} registered</p>
        </div>
        <div className="flex gap-2">
          <button className="btn-secondary" onClick={() => navigate('/admin/students/import')}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M7 10l5 5 5-5M12 15V3" /></svg>
            Import
          </button>
          <button className="btn-primary" onClick={openAdd}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 5v14M5 12h14" /></svg>
            Add Student
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <input className="input max-w-xs" placeholder="Search by name or admission no." value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="input max-w-[160px]" value={classFilter} onChange={(e) => setClassFilter(e.target.value)}>
          <option value="">All classes</option>
          {classes.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
      </div>

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-50 text-slate-500 text-left border-b border-slate-200">
                <th className="px-4 py-3 font-medium">Admission No.</th>
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">Class</th>
                <th className="px-4 py-3 font-medium"></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-400">Loading…</td></tr>
              ) : students.length === 0 ? (
                <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-400">No students found. Add one above or import a class list.</td></tr>
              ) : (
                students.map((s) => (
                  <tr key={s.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono text-slate-700">{s.admission_number}</td>
                    <td className="px-4 py-3 text-slate-800">{s.surname} {s.first_name} {s.other_name || ''}</td>
                    <td className="px-4 py-3 text-slate-500">{s.class_name || '—'}</td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex justify-end gap-1">
                        <button className="btn-ghost !px-2 !py-1.5 text-xs" onClick={() => setResetTarget(s)}>Reset Password</button>
                        <button className="btn-ghost !px-2 !py-1.5 text-xs" onClick={() => openEdit(s)}>Edit</button>
                        <button className="btn-ghost !px-2 !py-1.5 text-xs text-red-600" onClick={() => setDeleteTarget(s)}>Delete</button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add/Edit modal */}
      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editingId ? 'Edit Student' : 'Add Student'}>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="label">Admission Number</label>
            <input className="input" value={form.admission_number} onChange={(e) => setForm({ ...form, admission_number: e.target.value })} required />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Surname</label>
              <input className="input" value={form.surname} onChange={(e) => setForm({ ...form, surname: e.target.value })} required />
            </div>
            <div>
              <label className="label">First Name</label>
              <input className="input" value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} required />
            </div>
          </div>
          <div>
            <label className="label">Other Name (optional)</label>
            <input className="input" value={form.other_name} onChange={(e) => setForm({ ...form, other_name: e.target.value })} />
          </div>
          <div>
            <label className="label">Class</label>
            <select className="input" value={form.class_id} onChange={(e) => setForm({ ...form, class_id: e.target.value })}>
              <option value="">— None —</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
          {!editingId && (
            <p className="text-xs text-slate-500 bg-slate-50 rounded-lg px-3 py-2">
              A secure temporary password will be generated and shown once after creation.
            </p>
          )}
          {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</div>}
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" className="btn-ghost" onClick={() => setModalOpen(false)}>Cancel</button>
            <button className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Delete Student"
        message={`Are you sure you want to delete ${deleteTarget?.surname} ${deleteTarget?.first_name}? This also removes their exam history.`}
        confirmLabel="Delete"
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmDialog
        open={!!resetTarget}
        title="Reset Password"
        message={`Reset ${resetTarget?.surname}'s password to a new secure temporary password? They will be logged out of any active session.`}
        confirmLabel="Reset"
        danger={false}
        onConfirm={handleResetPassword}
        onCancel={() => setResetTarget(null)}
      />
    </div>
  );
}
