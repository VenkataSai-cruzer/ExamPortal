import { useEffect, useRef, useState, FormEvent } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import { useAdminAuth } from '../../context/AdminAuthContext';
import { useToast } from '../../context/ToastContext';
import Modal from '../../components/Modal';
import { ClassItem, Subject, ActivityLogEntry } from '../../types';

type Tab = 'profile' | 'faculty' | 'academic' | 'backup' | 'activity';

export default function Settings() {
  const [tab, setTab] = useState<Tab>('profile');

  return (
    <div className="page-section">
      <div className="page-header">
        <h1 className="page-title">Settings</h1>
        <p className="page-subtitle">Manage your college profile, account, and system data.</p>
      </div>

      <div className="page-tabs flex gap-1 border-b border-gray-200 overflow-x-auto">
        {([
          ['profile', 'Profile & Security'],
          ['faculty', 'Faculty & Subjects'],
          ['academic', 'Sections & Subjects'],
          ['backup', 'Backup & Restore'],
          ['activity', 'Activity Log'],
        ] as [Tab, string][]).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors duration-150 ease-out ${
              tab === key ? 'border-brand-700 text-indigo-700' : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'profile' && <ProfileTab />}
      {tab === 'faculty' && <FacultyTab />}
      {tab === 'academic' && <AcademicTab />}
      {tab === 'backup' && <BackupTab />}
      {tab === 'activity' && <ActivityTab />}
    </div>
  );
}

function FacultyTab() {
  const { showToast } = useToast();
  const [staff, setStaff] = useState<any[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [created, setCreated] = useState('');

  const load = () => {
    api.get('/staff').then((res) => setStaff(res.data.staff)).catch(() => setStaff([]));
    api.get('/meta/subjects').then((res) => setSubjects(res.data.subjects)).catch(() => {});
  };
  useEffect(load, []);

  const createTeacher = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.post('/staff', { username, full_name: fullName, role: 'teacher' });
      setCreated(`Teacher created. Temporary password: ${res.data.temporaryPassword || '(set by you)'}`);
      setUsername(''); setFullName('');
      load();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  const toggleSubject = async (member: any, subjectId: number) => {
    const current: number[] = member.subject_ids || [];
    const next = current.includes(subjectId)
      ? current.filter((id) => id !== subjectId)
      : [...current, subjectId];
    try {
      await api.put(`/staff/${member.id}/subjects`, { subjectIds: next });
      showToast(next.length ? 'Subjects updated for ' + member.username : member.username + ' is now unrestricted.');
      load();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  return (
    <div className="space-y-5">
      <form onSubmit={createTeacher} className="card p-2 space-y-3">
        <h2 className="font-semibold text-gray-900">Add Faculty</h2>
        <p className="text-sm text-gray-500">
          Each faculty member gets their own login. Assign subjects below and they will
          see and manage only their subjects' questions, exams, live sessions and results.
        </p>
        <div className="flex flex-wrap gap-3">
          <input className="input" placeholder="Username (e.g. dsa.ravi)" value={username}
            onChange={(e) => setUsername(e.target.value)} required />
          <input className="input" placeholder="Full name" value={fullName}
            onChange={(e) => setFullName(e.target.value)} />
          <button className="btn-primary" type="submit">Create teacher</button>
        </div>
        {created && <div className="text-sm text-emerald-700 bg-emerald-50 rounded-lg px-3 py-2">{created}</div>}
      </form>

      <div className="card p-2 space-y-3">
        <h2 className="font-semibold text-gray-900">Faculty &amp; Assigned Subjects</h2>
        {staff.map((member) => (
          <div key={member.id} className="border-b border-gray-100 px-2 py-3 last:border-0">
            <div className="flex items-center gap-2">
              <span className="font-medium text-gray-900">{member.full_name || member.username}</span>
              <span className="text-xs text-gray-400">@{member.username}</span>
              <span className="badge-primary">{member.role}</span>
              {member.role !== 'admin' && !(member.subject_ids || []).length && (
                <span className="text-xs text-amber-700">no subjects assigned — unrestricted</span>
              )}
            </div>
            {member.role !== 'admin' && (
              <div className="flex flex-wrap gap-3 mt-3">
                {subjects.map((sub) => (
                  <label key={sub.id} className="flex items-center gap-1.5 text-sm text-gray-700">
                    <input type="checkbox"
                      checked={(member.subject_ids || []).includes(sub.id)}
                      onChange={() => toggleSubject(member, sub.id)} />
                    {sub.name}
                  </label>
                ))}
                {subjects.length === 0 && <span className="text-sm text-gray-400">Add subjects in Sections &amp; Subjects first.</span>}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function ProfileTab() {
  const { admin, updateAdmin } = useAdminAuth();
  const { showToast } = useToast();
  const [fullName, setFullName] = useState(admin?.full_name || '');
  const [schoolName, setSchoolName] = useState(admin?.school_name || '');
  const [saving, setSaving] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwError, setPwError] = useState('');
  const [pwSaving, setPwSaving] = useState(false);

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.put('/admin/profile', { full_name: fullName, school_name: schoolName });
      updateAdmin({ full_name: fullName, school_name: schoolName });
      showToast('Profile updated.');
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const uploadLogo = async () => {
    const file = logoInputRef.current?.files?.[0];
    if (!file) return;
    const formData = new FormData();
    formData.append('logo', file);
    try {
      const res = await api.post('/admin/logo', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
      updateAdmin({ school_logo: res.data.school_logo });
      showToast('Logo updated.');
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPwError('');
    setPwSaving(true);
    try {
      await api.post('/auth/admin/change-password', { currentPassword, newPassword });
      showToast('Password changed successfully.');
      setCurrentPassword('');
      setNewPassword('');
    } catch (err) {
      setPwError(apiErrorMessage(err));
    } finally {
      setPwSaving(false);
    }
  };

  return (
    <div className="grid lg:grid-cols-2 gap-5">
      <form onSubmit={saveProfile} className="card p-2 space-y-3">
        <h2 className="font-semibold text-gray-900">College Profile</h2>
        <div className="flex items-center gap-4">
          <div className="w-16 h-16 rounded-xl bg-gray-100 flex items-center justify-center overflow-hidden shrink-0">
            {admin?.school_logo ? <img src={admin.school_logo} className="w-full h-full object-cover" /> : <span className="text-gray-400 text-xs">Logo</span>}
          </div>
          <div>
            <input ref={logoInputRef} type="file" accept="image/*" className="text-xs" onChange={uploadLogo} />
            <p className="text-xs text-gray-400 mt-1">PNG or JPG, shown on printed reports.</p>
          </div>
        </div>
        <div>
          <label className="label">Administrator Name</label>
          <input className="input" value={fullName} onChange={(e) => setFullName(e.target.value)} />
        </div>
        <div>
          <label className="label">College / Institution Name</label>
          <input className="input" value={schoolName} onChange={(e) => setSchoolName(e.target.value)} />
        </div>
        <button className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save Profile'}</button>
      </form>

      <form onSubmit={changePassword} className="card p-2 space-y-3">
        <h2 className="font-semibold text-gray-900">Change Password</h2>
        <div>
          <label className="label">Current Password</label>
          <input type="password" className="input" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required />
        </div>
        <div>
          <label className="label">New Password</label>
          <input type="password" className="input" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} minLength={8} required />
        </div>
        {pwError && <div className="text-sm text-red-700 bg-red-50 border border-red-200/30 rounded-lg px-3 py-2">{pwError}</div>}
        <button className="btn-primary" disabled={pwSaving}>{pwSaving ? 'Updating…' : 'Update Password'}</button>
      </form>

      <TwoFactorCard />
    </div>
  );
}

function TwoFactorCard() {
  const { showToast } = useToast();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [secret, setSecret] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => {
    api.get('/auth/admin/totp/status').then((res) => setEnabled(!!res.data.enabled)).catch(() => {});
  };
  useEffect(load, []);

  const setup = async () => {
    setBusy(true);
    try {
      const res = await api.post('/auth/admin/totp/setup', {});
      setSecret(res.data.secret);
    } catch (err) {
      showToast(apiErrorMessage(err));
    } finally { setBusy(false); }
  };

  const enable = async () => {
    setBusy(true);
    try {
      await api.post('/auth/admin/totp/enable', { code });
      setEnabled(true);
      setSecret('');
      setCode('');
      showToast('Two-factor authentication enabled.');
    } catch (err) {
      showToast(apiErrorMessage(err));
    } finally { setBusy(false); }
  };

  const disable = async () => {
    setBusy(true);
    try {
      await api.post('/auth/admin/totp/disable', { password });
      setEnabled(false);
      setPassword('');
      showToast('Two-factor authentication disabled.');
    } catch (err) {
      showToast(apiErrorMessage(err));
    } finally { setBusy(false); }
  };

  return (
    <div className="card p-2 space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold text-gray-900">Two-Factor Authentication</h2>
        <span className={enabled ? 'badge-success' : 'badge-neutral'}>
          {enabled === null ? '…' : enabled ? 'Enabled' : 'Disabled'}
        </span>
      </div>
      <p className="text-sm text-gray-500">
        Require a 6-digit code from an authenticator app (Google/Microsoft Authenticator) at sign-in,
        in addition to your password.
      </p>
      {!enabled && !secret && (
        <button className="btn-primary" disabled={busy} onClick={setup}>Set up 2FA</button>
      )}
      {!enabled && secret && (
        <div className="space-y-3">
          <div>
            <label className="label">Secret key (add to your authenticator app)</label>
            <div className="font-mono text-sm bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 break-all">{secret}</div>
          </div>
          <div>
            <label className="label">Enter the 6-digit code to confirm</label>
            <input className="input tracking-widest text-center" inputMode="numeric" value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
          </div>
          <button className="btn-primary" disabled={busy || code.length !== 6} onClick={enable}>Enable 2FA</button>
        </div>
      )}
      {enabled && (
        <div className="space-y-3">
          <div>
            <label className="label">Confirm password to disable</label>
            <input type="password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <button className="btn-danger" disabled={busy || !password} onClick={disable}>Disable 2FA</button>
        </div>
      )}
    </div>
  );
}

function AcademicTab() {
  const { showToast } = useToast();
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [newSubject, setNewSubject] = useState('');

  // Combined "create class + import students" state
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupName, setSetupName] = useState('');
  const [setupFile, setSetupFile] = useState<File | null>(null);
  const [setupStep, setSetupStep] = useState<'name' | 'import' | 'done'>('name');
  const [setupClassId, setSetupClassId] = useState<number | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupResult, setSetupResult] = useState<{ created: number; updated: number } | null>(null);
  const [setupError, setSetupError] = useState('');

  const load = () => {
    api.get('/meta/classes').then((res) => setClasses(res.data.classes));
    api.get('/meta/subjects').then((res) => setSubjects(res.data.subjects));
  };
  useEffect(load, []);

  const addSubject = async () => {
    if (!newSubject.trim()) return;
    try {
      await api.post('/meta/subjects', { name: newSubject.trim() });
      setNewSubject('');
      load();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };
  const removeClass = async (id: number) => {
    await api.delete(`/meta/classes/${id}`);
    load();
  };
  const removeSubject = async (id: number) => {
    await api.delete(`/meta/subjects/${id}`);
    load();
  };

  const openSetup = () => {
    setSetupName(''); setSetupFile(null); setSetupStep('name');
    setSetupClassId(null); setSetupResult(null); setSetupError('');
    setSetupOpen(true);
  };

  const createClassAndNext = async () => {
    if (!setupName.trim()) { setSetupError('Class name is required.'); return; }
    setSetupBusy(true); setSetupError('');
    try {
      const res = await api.post('/meta/classes', { name: setupName.trim() });
      setSetupClassId(res.data.id);
      setSetupStep('import');
      load();
    } catch (err) {
      setSetupError(apiErrorMessage(err));
    } finally {
      setSetupBusy(false);
    }
  };

  const importStudents = async () => {
    if (!setupFile || !setupClassId) return;
    setSetupBusy(true); setSetupError('');
    try {
      const form = new FormData();
      form.append('file', setupFile);
      const res = await api.post('/students/import', form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setSetupResult({ created: res.data.created, updated: res.data.updated });
      setSetupStep('done');
      if (res.data.errors?.length) {
        showToast(`${res.data.errors.length} row(s) skipped — check format.`, 'error');
      }
      load();
    } catch (err) {
      setSetupError(apiErrorMessage(err));
    } finally {
      setSetupBusy(false);
    }
  };

  return (
    <div className="space-y-5">

      {/* Combined setup wizard: one flow creates the class and imports its students */}
      <Modal open={setupOpen} onClose={() => setSetupOpen(false)} title="New Class + Import Students" size="sm">
            <div className="space-y-5">

            {/* Step indicators */}
            <ol className="flex gap-3 text-xs">
              {(['name', 'import', 'done'] as const).map((s, i) => (
                <li key={s} className={`flex items-center gap-1 ${setupStep === s ? 'text-indigo-700 font-semibold' : setupStep > s ? 'text-emerald-700' : 'text-gray-400'}`}>
                  <span className={`w-5 h-5 rounded-full flex items-center justify-center text-xs font-bold ${setupStep === s ? 'bg-indigo-700 text-white' : setupStep > s ? 'bg-success-600 text-white' : 'bg-gray-200 text-gray-600'}`}>{i + 1}</span>
                  {s === 'name' ? 'Class name' : s === 'import' ? 'Import CSV' : 'Done'}
                </li>
              ))}
            </ol>

            {setupError && <div className="text-sm text-red-700 bg-red-50 border border-red-200/30 rounded-lg px-3 py-2">{setupError}</div>}

            {/* Step 1: class name */}
            {setupStep === 'name' && (
              <div className="space-y-4">
                <div>
                  <label className="label">Class / Section name</label>
                  <input className="input" placeholder="e.g. III CSE-B" value={setupName}
                    onChange={(e) => setSetupName(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && createClassAndNext()}
                    autoFocus />
                  <p className="text-xs text-gray-400 mt-1">This creates the class. Next you'll upload the student list.</p>
                </div>
                <div className="flex justify-end gap-3">
                  <button className="btn-ghost" onClick={() => setSetupOpen(false)}>Cancel</button>
                  <button className="btn-primary" disabled={setupBusy} onClick={createClassAndNext}>
                    {setupBusy ? 'Creating…' : 'Create class'}
                  </button>
                </div>
              </div>
            )}

            {/* Step 2: import CSV */}
            {setupStep === 'import' && (
              <div className="space-y-4">
                <div className="bg-emerald-50 border border-emerald-200/30 rounded-lg px-3 py-2 text-sm text-emerald-700">
                  Class <strong>{setupName}</strong> created. Now upload the student list.
                </div>
                <div>
                  <label className="label">Student list (CSV or Excel)</label>
                  <input type="file" accept=".csv,.xlsx,.xls" className="input"
                    onChange={(e) => setSetupFile(e.target.files?.[0] || null)} />
                  <p className="text-xs text-gray-400 mt-1">
                    Columns: <code>admission_number, surname, first_name, other_name, class</code><br />
                    The <code>class</code> column assigns the student to a class — use <strong>{setupName}</strong> to put everyone in this class.
                    <a href="/samples/students_template.csv" download className="ml-1 underline text-indigo-600">Download template</a>
                  </p>
                </div>
                <div className="flex justify-between gap-3">
                  <button className="btn-ghost text-sm" onClick={() => { setSetupStep('done'); setSetupResult({ created: 0, updated: 0 }); }}>
                    Skip — add students later
                  </button>
                  <button className="btn-primary" disabled={setupBusy || !setupFile} onClick={importStudents}>
                    {setupBusy ? 'Importing…' : 'Import students'}
                  </button>
                </div>
              </div>
            )}

            {/* Step 3: done */}
            {setupStep === 'done' && setupResult !== null && (
              <div className="space-y-4">
                <div className="bg-emerald-50 border border-emerald-200/30 rounded-lg px-3 py-3 space-y-1">
                  <div className="font-semibold text-emerald-700 flex items-center gap-1.5">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
                    Class ready
                  </div>
                  <div className="text-sm text-emerald-700">
                    <strong>{setupName}</strong> created
                    {setupResult.created > 0 && ` · ${setupResult.created} student${setupResult.created !== 1 ? 's' : ''} imported`}
                    {setupResult.updated > 0 && ` · ${setupResult.updated} updated`}
                    {setupResult.created === 0 && setupResult.updated === 0 && ' · no students imported'}
                  </div>
                </div>
                <p className="text-sm text-gray-600">
                  You can now create an exam for <strong>{setupName}</strong> from the Exams page, or import more students from the Students page.
                </p>
                <div className="flex justify-end">
                  <button className="btn-primary" onClick={() => setSetupOpen(false)}>Done</button>
                </div>
              </div>
            )}

            </div>
      </Modal>

      <div className="grid lg:grid-cols-2 gap-3">
        <div className="card p-2">
          <div className="flex items-center justify-between mb-3">
            <h2 className="section-title">Classes</h2>
            <button className="btn-primary btn-sm" onClick={openSetup}>+ New class &amp; import students</button>
          </div>
          <p className="text-xs text-gray-400 mb-4">
            Creating a class also lets you import its student list in one flow. Manage individual students on the Students page.
          </p>
          <div className="flex flex-wrap gap-2">
            {classes.map((c) => (
              <span key={c.id} className="badge-neutral gap-2">
                {c.name}
                {(c.student_count || 0) > 0 && (
                  <span className="text-gray-400 text-xs">({c.student_count})</span>
                )}
                <button onClick={() => removeClass(c.id)} className="text-gray-500 hover:text-red-700 transition-colors duration-150 ease-out">×</button>
              </span>
            ))}
          </div>
        </div>

        <div className="card p-2">
          <h2 className="font-semibold text-gray-900 mb-3">Subjects</h2>
          <div className="flex gap-2 mb-4">
            <input className="input" placeholder="e.g. Physics" value={newSubject}
              onChange={(e) => setNewSubject(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addSubject()} />
            <button className="btn-primary shrink-0" onClick={addSubject}>Add</button>
          </div>
          <div className="flex flex-wrap gap-2">
            {subjects.map((s) => (
              <span key={s.id} className="badge-neutral gap-2">
                {s.name}
                <button onClick={() => removeSubject(s.id)} className="text-gray-500 hover:text-red-700 transition-colors duration-150 ease-out">×</button>
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function BackupTab() {
  const { showToast } = useToast();
  const [backups, setBackups] = useState<{ name: string; size: number; createdAt: string }[]>([]);
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const restoreInputRef = useRef<HTMLInputElement>(null);

  const load = () => {
    api.get('/admin/backups').then((res) => setBackups(res.data.backups));
  };
  useEffect(load, []);

  const createBackup = async () => {
    setCreating(true);
    try {
      await api.post('/admin/backup');
      showToast('Backup created successfully.');
      load();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally {
      setCreating(false);
    }
  };

  const downloadBackup = async (name: string) => {
    const res = await api.get(`/admin/backups/${name}/download`, { responseType: 'blob' });
    const url = window.URL.createObjectURL(res.data);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    window.URL.revokeObjectURL(url);
  };

  const restore = async () => {
    const file = restoreInputRef.current?.files?.[0];
    if (!file) return;
    setRestoring(true);
    try {
      const formData = new FormData();
      formData.append('backup', file);
      const res = await api.post('/admin/restore', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
      showToast(res.data.message);
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="card p-2">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-semibold text-gray-900">Database Backup</h2>
            <p className="text-sm text-gray-500 mt-0.5">Save a snapshot of all students, questions, exams, and results.</p>
          </div>
          <button className="btn-primary" onClick={createBackup} disabled={creating}>{creating ? 'Creating…' : 'Create Backup'}</button>
        </div>
        <div className="mt-4 divide-y divide-gray-100">
          {backups.length === 0 && <p className="text-sm text-gray-400 py-3">No backups yet.</p>}
          {backups.map((b) => (
            <div key={b.name} className="flex items-center justify-between py-2.5 text-sm">
              <div>
                <div className="font-mono text-gray-700">{b.name}</div>
                <div className="text-xs text-gray-400">{(b.size / 1024).toFixed(0)} KB · {new Date(b.createdAt).toLocaleString()}</div>
              </div>
              <button className="btn-ghost btn-sm" onClick={() => downloadBackup(b.name)}>Download</button>
            </div>
          ))}
        </div>
      </div>

      <div className="card p-2">
        <h2 className="font-semibold text-gray-900">Restore from Backup</h2>
        <p className="text-sm text-gray-500 mt-0.5 mb-3">
          Upload a previously downloaded <code className="bg-gray-100 px-1 rounded">.db</code> backup file. The restore takes effect after the server is restarted.
        </p>
        <div className="flex gap-2">
          <input ref={restoreInputRef} type="file" accept=".db" className="input" />
          <button className="btn-secondary shrink-0" onClick={restore} disabled={restoring}>{restoring ? 'Uploading…' : 'Upload & Stage'}</button>
        </div>
      </div>
    </div>
  );
}

function ActivityTab() {
  const { showToast } = useToast();
  const [log, setLog] = useState<ActivityLogEntry[]>([]);
  const [verifyResult, setVerifyResult] = useState<string>('');
  const verifyChain = async () => {
    try {
      const res = await api.get('/admin/activity-log/verify');
      setVerifyResult(res.data.valid
        ? `Audit chain valid — ${res.data.checked} entries checked, no tampering detected.`
        : `Audit chain BROKEN at entry ${res.data.brokenAtId} (${res.data.checked} checked). Investigate immediately.`);
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };
  useEffect(() => {
    api.get('/admin/activity-log').then((res) => setLog(res.data.log));
  }, []);

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-slate-200">
        <div>
          <h2 className="font-semibold text-slate-900">Tamper-Evident Audit Log</h2>
          {verifyResult && <p className="text-xs text-slate-500 mt-1">{verifyResult}</p>}
        </div>
        <button className="btn-secondary text-xs" onClick={verifyChain}>Verify Audit Chain</button>
      </div>
      <div className="table-scroll border-0 rounded-none max-h-[600px]">
        <table className="table-sticky-head w-full text-sm">
          <thead className="bg-gray-50">
            <tr className="text-gray-500 text-left border-b border-gray-200">
              <th className="px-4 py-2.5 font-medium">Time</th>
              <th className="px-4 py-2.5 font-medium">Actor</th>
              <th className="px-4 py-2.5 font-medium">Action</th>
              <th className="px-4 py-2.5 font-medium">Details</th>
            </tr>
          </thead>
          <tbody>
            {log.length === 0 ? (
              <tr><td colSpan={4} className="px-4 py-6 text-center text-gray-400">No activity recorded yet.</td></tr>
            ) : (
              log.map((entry) => (
                <tr key={entry.id} className="border-t border-gray-100">
                  <td className="px-4 py-2.5 text-gray-400 text-xs whitespace-nowrap">{entry.created_at}</td>
                  <td className="px-4 py-2.5 text-gray-700 font-mono text-xs">{entry.actor}</td>
                  <td className="px-4 py-2.5 text-gray-800">{entry.action.replace(/_/g, ' ')}</td>
                  <td className="px-4 py-2.5 text-gray-500 text-xs truncate max-w-xs">{entry.details}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
