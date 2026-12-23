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
  const [page, setPage] = useState(1);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<Student | null>(null);

  const loadStudents = () => {
    setLoading(true);
    const params: any = {};
    if (search) params.search = search;
    if (classFilter) params.classId = classFilter;
    api.get('/students', { params })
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
  const pageStudents = students.slice((page - 1) * 50, page * 50);

  const openAdd = () => {
    setEditingId(null); setForm(emptyForm); setFormError(''); setModalOpen(true);
  };
  const openEdit = (s: Student) => {
    setEditingId(s.id);
    setForm({ admission_number: s.admission_number, surname: s.surname, first_name: s.first_name, other_name: s.other_name || '', class_id: s.class_id ? String(s.class_id) : '' });
    setFormError(''); setModalOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault(); setSaving(true); setFormError('');
    try {
      const payload = { ...form, class_id: form.class_id || null };
      if (editingId) { await api.put(`/students/${editingId}`, payload); showToast('Student updated.'); }
      else { await api.post('/students', payload); showToast('Student added.'); }
      setModalOpen(false); loadStudents();
    } catch (err) { setFormError(apiErrorMessage(err)); }
    finally { setSaving(false); }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.delete(`/students/${deleteTarget.id}`);
      showToast('Student removed.');
      setDeleteTarget(null); loadStudents();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  return (
    <div className="page-section max-w-5xl">
      <div className="page-header flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Students</h1>
          <p className="page-subtitle">{students.length} registered</p>
        </div>
        <div className="flex gap-2">
          <button className="btn-secondary" onClick={() => navigate('/admin/students/import')}>
            Import
          </button>
          <button className="btn-primary" onClick={openAdd}>Add student</button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Search name or registration no." value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        <select className="input w-40" value={classFilter} onChange={(e) => { setClassFilter(e.target.value); setPage(1); }}>
          <option value="">All sections</option>
          {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>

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
              <tr><td colSpan={4} className="py-10 text-center text-gray-400 text-sm">Loading…</td></tr>
            ) : pageStudents.length === 0 ? (
              <tr><td colSpan={4} className="py-12 text-center text-gray-400 text-sm">No students found.</td></tr>
            ) : pageStudents.map((s) => (
              <tr key={s.id}>
                <td className="font-mono text-gray-700 text-xs">{s.admission_number}</td>
                <td className="font-medium text-gray-900">{s.surname} {s.first_name}{s.other_name ? ` ${s.other_name}` : ''}</td>
                <td className="text-gray-500">{s.class_name || <span className="text-gray-300">—</span>}</td>
                <td className="text-right">
                  <div className="flex justify-end gap-1">
                    <button className="btn-ghost btn-sm" onClick={async () => {
                      try { await api.post(`/students/${s.id}/force-logout`); showToast(`${s.admission_number} signed out. They can sign in again.`); }
                      catch (err) { showToast(apiErrorMessage(err), 'error'); }
                    }}>Force Logout</button>
                    <button className="btn-ghost btn-sm" onClick={() => openEdit(s)}>Edit</button>
                    <button className="btn-ghost btn-sm text-red-600 hover:text-red-700 hover:bg-red-50" onClick={() => setDeleteTarget(s)}>Delete</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {students.length > 50 && (
        <div className="flex items-center justify-between text-sm text-gray-500">
          <span>Showing {pageStudents.length} of {students.length} · Page {page} of {Math.ceil(students.length / 50)}</span>
          <div className="flex gap-2">
            <button className="btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <button className="btn-secondary btn-sm" disabled={page >= Math.ceil(students.length / 50)} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        </div>
      )}

      {/* Add / Edit modal */}
      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editingId ? 'Edit student' : 'Add student'}>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="field">
            <label className="label">Registration number</label>
            <input className="input" value={form.admission_number} onChange={(e) => setForm({ ...form, admission_number: e.target.value })} required />
          </div>
          <div className="form-row">
            <div className="field">
              <label className="label">Surname</label>
              <input className="input" value={form.surname} onChange={(e) => setForm({ ...form, surname: e.target.value })} required />
            </div>
            <div className="field">
              <label className="label">First name</label>
              <input className="input" value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} required />
            </div>
          </div>
          <div className="field">
            <label className="label">Other name <span className="text-gray-400 font-normal">(optional)</span></label>
            <input className="input" value={form.other_name} onChange={(e) => setForm({ ...form, other_name: e.target.value })} />
          </div>
          <div className="field">
            <label className="label">Section</label>
            <select className="input" value={form.class_id} onChange={(e) => setForm({ ...form, class_id: e.target.value })}>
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
        open={!!deleteTarget}
        title="Remove student"
        message={`Remove ${deleteTarget?.surname} ${deleteTarget?.first_name}? Their exam history will also be deleted.`}
        confirmLabel="Remove"
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
