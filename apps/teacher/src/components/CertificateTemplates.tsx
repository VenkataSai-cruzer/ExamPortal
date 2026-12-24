import { useEffect, useState } from 'react';
import api, { apiErrorMessage } from '../api/client';
import { useToast } from '../context/ToastContext';
import Modal from './Modal';
import ConfirmDialog from './ConfirmDialog';

interface Template {
  id: number; name: string; description: string | null; exam_type: string | null;
  title_text: string; body_template: string; footer_text: string;
  font_family: string; accent_color: string; is_active: number;
}
type FormState = Omit<Template, 'id' | 'is_active'>;
const EMPTY: FormState = {
  name: '', description: '', exam_type: '', title_text: 'CERTIFICATE OF ACHIEVEMENT',
  body_template: 'This is to certify that {{recipient_name}} has successfully passed {{exam_name}} ({{subject_name}}) with {{marks}} marks. Issued on {{issue_date}}.',
  footer_text: 'This certificate is digitally verifiable on the local network.',
  font_family: 'Helvetica', accent_color: '#173f6f',
};

export default function CertificateTemplates() {
  const { showToast } = useToast();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [editing, setEditing] = useState<Template | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [deleteTarget, setDeleteTarget] = useState<Template | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = () => {
    setLoading(true);
    return api.get('/certificate-templates')
      .then((res) => { setTemplates(res.data.templates); setLoadFailed(false); })
      .catch((err) => { setLoadFailed(true); showToast(apiErrorMessage(err), 'error'); })
      .finally(() => setLoading(false));
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const openCreate = () => { setForm(EMPTY); setCreating(true); };
  const openEdit = (t: Template) => {
    setForm({ name: t.name, description: t.description || '', exam_type: t.exam_type || '',
      title_text: t.title_text, body_template: t.body_template, footer_text: t.footer_text,
      font_family: t.font_family, accent_color: t.accent_color });
    setEditing(t);
  };
  const save = async () => {
    try {
      if (editing) await api.put(`/certificate-templates/${editing.id}`, form);
      else await api.post('/certificate-templates', form);
      showToast(editing ? 'Template updated.' : 'Template created.');
      setEditing(null); setCreating(false); load();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };
  const activate = async (t: Template) => {
    try { await api.post(`/certificate-templates/${t.id}/activate`); showToast(`"${t.name}" is now active.`); load(); }
    catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };
  const preview = async (t: Template) => {
    try {
      const res = await api.post(`/certificate-templates/${t.id}/preview`, {}, { responseType: 'blob' });
      window.open(URL.createObjectURL(res.data), '_blank');
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };
  const remove = async () => {
    if (!deleteTarget) return;
    try { await api.delete(`/certificate-templates/${deleteTarget.id}`); showToast('Template deleted.'); setDeleteTarget(null); load(); }
    catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };
  const field = (label: string, key: keyof FormState, area = false) => (
    <label className="block text-sm">{label}
      {area
        ? <textarea className="input mt-1" rows={3} value={form[key] || ''} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
        : <input className="input mt-1" value={form[key] || ''} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />}
    </label>
  );

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
        <div>
          <h2 className="font-semibold text-slate-900">Certificate Templates</h2>
          <p className="text-xs text-slate-500">Design used when certificates are generated. Placeholders: {'{{recipient_name}} {{exam_name}} {{subject_name}} {{marks}} {{issue_date}}'}</p>
        </div>
        <button className="btn-primary text-xs" onClick={openCreate}>New Template</button>
      </div>
      <div className="divide-y divide-slate-100">
        {loading && templates.length === 0 && <p className="px-5 py-6 text-sm text-slate-400">Loading templates…</p>}
        {!loading && loadFailed && templates.length === 0 && (
          <p className="px-5 py-6 text-sm text-slate-400">Could not load templates. <button className="btn-ghost btn-sm" onClick={load}>Try again</button></p>
        )}
        {!loading && !loadFailed && templates.length === 0 && <p className="px-5 py-6 text-sm text-slate-400">No templates yet — the built-in design is used.</p>}
        {templates.map((t) => (
          <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
            <div>
              <span className="font-medium text-slate-800">{t.name}</span>
              {t.is_active ? <span className="badge bg-emerald-50 text-emerald-700 ml-2">Active</span> : null}
              {t.exam_type && <span className="text-xs text-slate-400 ml-2">{t.exam_type}</span>}
              {t.description && <div className="text-xs text-slate-500">{t.description}</div>}
            </div>
            <div className="flex gap-1">
              <button className="btn-ghost !px-2 !py-1.5 text-xs" onClick={() => preview(t)}>Preview</button>
              {!t.is_active && <button className="btn-ghost !px-2 !py-1.5 text-xs" onClick={() => activate(t)}>Activate</button>}
              <button className="btn-ghost !px-2 !py-1.5 text-xs" onClick={() => openEdit(t)}>Edit</button>
              <button className="btn-ghost !px-2 !py-1.5 text-xs text-red-600" onClick={() => setDeleteTarget(t)}>Delete</button>
            </div>
          </div>
        ))}
      </div>

      <Modal open={creating || !!editing} onClose={() => { setCreating(false); setEditing(null); }}
        title={editing ? 'Edit Template' : 'New Certificate Template'} size="lg">
        <div className="space-y-4">
          {field('Name', 'name')}
          {field('Description', 'description')}
          {field('Exam type (optional)', 'exam_type')}
          {field('Title text', 'title_text')}
          {field('Body template', 'body_template', true)}
          {field('Footer text', 'footer_text', true)}
          <div className="grid grid-cols-2 gap-3">
            {field('Font family', 'font_family')}
            <label className="block text-sm">Accent colour
              <input type="color" className="input mt-1 h-10" value={form.accent_color}
                onChange={(e) => setForm({ ...form, accent_color: e.target.value })} />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => { setCreating(false); setEditing(null); }}>Cancel</button>
            <button className="btn-primary" disabled={!form.name.trim()} onClick={save}>Save Template</button>
          </div>
        </div>
      </Modal>
      <ConfirmDialog open={!!deleteTarget} title="Delete Template"
        message={`Delete template "${deleteTarget?.name}"? Templates used by issued certificates cannot be deleted.`}
        confirmLabel="Delete" onConfirm={remove} onCancel={() => setDeleteTarget(null)} />
    </div>
  );
}
