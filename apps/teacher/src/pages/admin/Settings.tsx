import { useEffect, useRef, useState, FormEvent } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import { useAdminAuth } from '../../context/AdminAuthContext';
import { useToast } from '../../context/ToastContext';
import Modal from '../../components/Modal';
import ConfirmDialog from '../../components/ConfirmDialog';
import PasswordField from '../../components/PasswordField';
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

      <div className="page-tabs flex flex-wrap gap-1 border-b border-gray-200 overflow-x-auto" role="tablist" aria-label="Settings sections">
        {([
          ['profile', 'Profile & Security'],
          ['faculty', 'Faculty & Subjects'],
          ['academic', 'Sections & Subjects'],
          ['backup', 'Backup & Restore'],
          ['activity', 'Advanced: Activity'],
        ] as [Tab, string][]).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors duration-150 ease-out ${
              tab === key ? 'border-brand-700 text-brand-700' : 'border-transparent text-gray-500 hover:text-gray-800'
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
  const [loadError, setLoadError] = useState('');
  const [staffLoaded, setStaffLoaded] = useState(false);
  const [creating, setCreating] = useState(false);
  const [toggling, setToggling] = useState('');
  const [unrestrictTarget, setUnrestrictTarget] = useState<{ member: any; subjectId: number } | null>(null);

  const load = () => {
    api.get('/staff').then((res) => { setStaff(res.data.staff); setLoadError(''); setStaffLoaded(true); })
      .catch((err) => setLoadError(apiErrorMessage(err)));
    api.get('/meta/subjects').then((res) => setSubjects(res.data.subjects))
      .catch((err) => showToast(apiErrorMessage(err), 'error'));
  };
  useEffect(load, []);

  const createTeacher = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || /\s/.test(username.trim())) {
      showToast('Username is required and cannot contain spaces (e.g. dsa.ravi).', 'error');
      return;
    }
    if (creating) return;
    setCreating(true);
    try {
      const res = await api.post('/staff', { username: username.trim(), full_name: fullName.trim(), role: 'teacher' });
      setCreated(`Teacher created. Temporary password: ${res.data.temporaryPassword || '(set by you)'}`);
      setUsername(''); setFullName('');
      load();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setCreating(false); }
  };

  const toggleSubject = async (member: any, subjectId: number) => {
    const current: number[] = member.subject_ids || [];
    const next = current.includes(subjectId)
      ? current.filter((id) => id !== subjectId)
      : [...current, subjectId];
    if (toggling) return;
    setToggling(`${member.id}-${subjectId}`);
    try {
      await api.put(`/staff/${member.id}/subjects`, { subjectIds: next });
      showToast(next.length ? 'Subjects updated for ' + member.username : member.username + ' is now unrestricted.');
      load();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setToggling(''); }
  };

  return (
    <div className="space-y-5">
      {loadError && (
        <div className="card p-3 flex flex-wrap items-center justify-between gap-3 text-sm text-red-700 bg-red-50 border-red-200/30" role="alert">
          <span>Could not load faculty: {loadError}</span>
          <button className="btn-secondary btn-sm" onClick={load}>Try again</button>
        </div>
      )}
      <form onSubmit={createTeacher} className="card p-2 space-y-3">
        <h2 className="font-semibold text-gray-900">Add Faculty</h2>
        <p className="text-sm text-gray-500">
          Each faculty member gets their own login. Assign subjects below and they will
          see and manage only their subjects' questions, exams, live sessions and results.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="block text-sm">Faculty username
            <input className="input mt-1" placeholder="e.g. dsa.ravi" value={username}
              onChange={(e) => setUsername(e.target.value)} required /></label>
          <label className="block text-sm">Faculty full name
            <input className="input mt-1" placeholder="e.g. Ravi Kumar" value={fullName}
              onChange={(e) => setFullName(e.target.value)} /></label>
          <button className="btn-primary" type="submit" disabled={creating || !username.trim()}>{creating ? 'Creating…' : 'Create faculty'}</button>
        </div>
        {created && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-emerald-700 bg-emerald-50 rounded-lg px-3 py-2" role="status">
            <span>{created} Share it once — it will not be shown again after you dismiss this.</span>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setCreated('')}>Dismiss</button>
          </div>
        )}
      </form>

      <div className="card p-2 space-y-3">
        <h2 className="font-semibold text-gray-900">Faculty &amp; Assigned Subjects</h2>
        {!staffLoaded && !loadError && <p className="text-sm text-gray-400" role="status">Loading faculty…</p>}
        {staffLoaded && !loadError && staff.length === 0 && <p className="text-sm text-gray-400">No faculty accounts yet. Add the first teacher above.</p>}
        {staff.map((member) => (
          <div key={member.id} className="border-b border-gray-100 px-2 py-3 last:border-0">
            <div className="flex items-center gap-2">
              <span className="font-medium text-gray-900">{member.full_name || member.username}</span>
              <span className="text-xs text-gray-400">@{member.username}</span>
              <span className="badge-primary">{member.role === 'admin' ? 'Administrator' : member.role}</span>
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
                      disabled={!!toggling}
                      onChange={() => {
                        const current: number[] = member.subject_ids || [];
                        // Removing the last subject makes the teacher unrestricted — confirm first.
                        if (current.length === 1 && current.includes(sub.id)) setUnrestrictTarget({ member, subjectId: sub.id });
                        else toggleSubject(member, sub.id);
                      }} />
                    {sub.name}
                  </label>
                ))}
                {subjects.length === 0 && <span className="text-sm text-gray-400">Add subjects in Sections &amp; Subjects first.</span>}
              </div>
            )}
          </div>
        ))}
      </div>
      <ConfirmDialog
        open={!!unrestrictTarget}
        title="Remove last subject?"
        message={`${unrestrictTarget?.member.username} will have no subjects assigned, which means unrestricted access to all subjects' questions, exams and results. Continue?`}
        confirmLabel="Make unrestricted"
        onConfirm={async () => { const t = unrestrictTarget; setUnrestrictTarget(null); if (t) await toggleSubject(t.member, t.subjectId); }}
        onCancel={() => setUnrestrictTarget(null)}
      />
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
  const [confirmPassword, setConfirmPassword] = useState('');
  const [logoUploading, setLogoUploading] = useState(false);
  const [pwError, setPwError] = useState('');
  const [pwSaving, setPwSaving] = useState(false);
  useEffect(() => { api.get('/auth/admin/me').then((res) => { if (res.data.admin?.school_logo) updateAdmin({ school_logo: res.data.admin.school_logo }); }).catch(() => {}); }, []);

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!schoolName.trim()) { showToast('College / institution name cannot be blank.', 'error'); return; }
    setSaving(true);
    try {
      await api.put('/admin/profile', { full_name: fullName.trim(), school_name: schoolName.trim() });
      updateAdmin({ full_name: fullName.trim(), school_name: schoolName.trim() });
      showToast('Profile updated.');
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const uploadLogo = async () => {
    const file = logoInputRef.current?.files?.[0];
    if (!file || logoUploading) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) {
      showToast('Logo must be a PNG or JPG image.', 'error');
      if (logoInputRef.current) logoInputRef.current.value = '';
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      showToast('Logo is too large — use an image under 2 MB.', 'error');
      if (logoInputRef.current) logoInputRef.current.value = '';
      return;
    }
    setLogoUploading(true);
    const formData = new FormData();
    formData.append('logo', file);
    try {
      const res = await api.post('/admin/logo', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
      updateAdmin({ school_logo: res.data.school_logo });
      showToast('Logo updated.');
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally {
      setLogoUploading(false);
      if (logoInputRef.current) logoInputRef.current.value = '';
    }
  };

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) { setPwError('New password must be at least 8 characters.'); return; }
    if (newPassword !== confirmPassword) { setPwError('New password and confirmation do not match.'); return; }
    if (newPassword === currentPassword) { setPwError('New password must be different from the current password.'); return; }
    setPwError('');
    setPwSaving(true);
    try {
      await api.post('/auth/admin/change-password', { currentPassword, newPassword });
      showToast('Password changed successfully.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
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
            {admin?.school_logo ? <img src={admin.school_logo} alt="College logo" className="w-full h-full object-cover" /> : <span className="text-gray-400 text-xs">Logo</span>}
          </div>
          <div>
            <input ref={logoInputRef} type="file" accept="image/png,image/jpeg" className="text-xs" onChange={uploadLogo} disabled={logoUploading} aria-label="Upload college logo" />
            <p className="text-xs text-gray-400 mt-1">{logoUploading ? 'Uploading logo…' : 'PNG or JPG under 2 MB, shown on printed reports. Uploads immediately.'}</p>
          </div>
        </div>
        <div>
          <label className="label" htmlFor="profile-admin-name">Administrator Name</label>
          <input id="profile-admin-name" className="input" value={fullName} onChange={(e) => setFullName(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="profile-college">College / Institution Name</label>
          <input id="profile-college" className="input" value={schoolName} onChange={(e) => setSchoolName(e.target.value)} />
        </div>
        <button className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save Profile'}</button>
      </form>

      <form onSubmit={changePassword} className="card p-2 space-y-3">
        <h2 className="font-semibold text-gray-900">Change Password</h2>
        <div>
          <label className="label" htmlFor="profile-current-password">Current Password</label>
          <PasswordField id="profile-current-password" value={currentPassword} onChange={setCurrentPassword} required autoComplete="current-password" />
        </div>
        <div>
          <label className="label" htmlFor="profile-new-password">New Password</label>
          <PasswordField id="profile-new-password" value={newPassword} onChange={setNewPassword} minLength={8} required autoComplete="new-password" />
          <p className="text-xs text-gray-400 mt-1">At least 8 characters.</p>
        </div>
        <div>
          <label className="label" htmlFor="profile-confirm-password">Confirm New Password</label>
          <PasswordField id="profile-confirm-password" value={confirmPassword} onChange={setConfirmPassword} minLength={8} required autoComplete="new-password" />
          {confirmPassword && newPassword !== confirmPassword && <p className="text-xs text-red-600 mt-1">Passwords do not match.</p>}
        </div>
        {pwError && <div className="text-sm text-red-700 bg-red-50 border border-red-200/30 rounded-lg px-3 py-2">{pwError}</div>}
        <button className="btn-secondary" disabled={pwSaving}>{pwSaving ? 'Updating…' : 'Update Password'}</button>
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
    api.get('/auth/admin/totp/status').then((res) => setEnabled(!!res.data.enabled))
      .catch((err) => showToast(apiErrorMessage(err), 'error'));
  };
  useEffect(load, []);

  const setup = async () => {
    setBusy(true);
    try {
      const res = await api.post('/auth/admin/totp/setup', {});
      setSecret(res.data.secret);
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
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
      showToast(apiErrorMessage(err), 'error');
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
      showToast(apiErrorMessage(err), 'error');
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
      {enabled === null && <p className="text-sm text-gray-400">Checking two-factor status…</p>}
      {enabled === false && !secret && (
        <button className="btn-secondary" disabled={busy} onClick={setup}>{busy ? 'Preparing…' : 'Set up 2FA'}</button>
      )}
      {enabled === false && secret && (
        <div className="space-y-3">
          <div>
            <label className="label">Secret key (add to your authenticator app)</label>
            <div className="font-mono text-sm bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 break-all">{secret}</div>
          </div>
          <div>
            <label className="label" htmlFor="totp-code">Enter the 6-digit code to confirm</label>
            <input id="totp-code" className="input tracking-widest text-center" inputMode="numeric" value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
          </div>
          <button className="btn-primary" disabled={busy || code.length !== 6} onClick={enable}>Enable 2FA</button>
        </div>
      )}
      {enabled && (
        <div className="space-y-3">
          <div>
            <label className="label" htmlFor="totp-disable-password">Confirm password to disable</label>
            <PasswordField id="totp-disable-password" value={password} onChange={setPassword} autoComplete="current-password" />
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
  const [loadError, setLoadError] = useState('');
  const [academicLoaded, setAcademicLoaded] = useState(false);
  const [addingSubject, setAddingSubject] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<{ kind: 'class' | 'subject'; id: number; name: string; detail?: string } | null>(null);
  const [removing, setRemoving] = useState(false);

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
    Promise.all([
      api.get('/meta/classes').then((res) => setClasses(res.data.classes)),
      api.get('/meta/subjects').then((res) => setSubjects(res.data.subjects)),
    ]).then(() => { setLoadError(''); setAcademicLoaded(true); }).catch((err) => setLoadError(apiErrorMessage(err)));
  };
  useEffect(load, []);

  const addSubject = async () => {
    const name = newSubject.trim();
    if (!name || addingSubject) return;
    if (subjects.some((x) => x.name.toLowerCase() === name.toLowerCase())) {
      showToast(`Subject “${name}” already exists.`, 'error');
      return;
    }
    setAddingSubject(true);
    try {
      await api.post('/meta/subjects', { name });
      showToast(`Subject “${name}” added.`);
      setNewSubject('');
      load();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally { setAddingSubject(false); }
  };
  const removeTargetNow = async () => {
    if (!removeTarget || removing) return;
    setRemoving(true);
    try {
      await api.delete(removeTarget.kind === 'class' ? `/meta/classes/${removeTarget.id}` : `/meta/subjects/${removeTarget.id}`);
      showToast(`${removeTarget.kind === 'class' ? 'Section' : 'Subject'} “${removeTarget.name}” removed.`);
      setRemoveTarget(null);
      load();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally { setRemoving(false); }
  };

  const openSetup = () => {
    setSetupName(''); setSetupFile(null); setSetupStep('name');
    setSetupClassId(null); setSetupResult(null); setSetupError('');
    setSetupOpen(true);
  };

  const createClassAndNext = async () => {
    if (!setupName.trim()) { setSetupError('Section name is required.'); return; }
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
      {loadError && (
        <div className="card p-3 flex flex-wrap items-center justify-between gap-3 text-sm text-red-700 bg-red-50 border-red-200/30" role="alert">
          <span>Could not load sections/subjects: {loadError}</span>
          <button className="btn-secondary btn-sm" onClick={load}>Try again</button>
        </div>
      )}

      {/* Combined setup wizard: one flow creates the class and imports its students */}
      <Modal open={setupOpen} onClose={() => setSetupOpen(false)} title="New Section + Import Students" size="sm">
            <div className="space-y-5">

            {/* Step indicators */}
            <ol className="flex gap-3 text-xs">
              {(['name', 'import', 'done'] as const).map((s, i) => (
                <li key={s} className={`flex items-center gap-1 ${setupStep === s ? 'text-brand-700 font-semibold' : setupStep > s ? 'text-emerald-700' : 'text-gray-400'}`}>
                  <span className={`w-5 h-5 rounded-full flex items-center justify-center text-xs font-bold ${setupStep === s ? 'bg-brand-700 text-white' : setupStep > s ? 'bg-success-600 text-white' : 'bg-gray-200 text-gray-600'}`}>{i + 1}</span>
                  {s === 'name' ? 'Section name' : s === 'import' ? 'Import CSV' : 'Done'}
                </li>
              ))}
            </ol>

            {setupError && <div className="text-sm text-red-700 bg-red-50 border border-red-200/30 rounded-lg px-3 py-2">{setupError}</div>}

            {/* Step 1: class name */}
            {setupStep === 'name' && (
              <div className="space-y-4">
                <div>
                  <label className="label" htmlFor="setup-section-name">Section name</label>
                  <input id="setup-section-name" className="input" placeholder="e.g. III CSE-B" value={setupName}
                    onChange={(e) => setSetupName(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && createClassAndNext()}
                    autoFocus />
                  <p className="text-xs text-gray-400 mt-1">This creates the section. Next you'll upload the student list.</p>
                </div>
                <div className="flex justify-end gap-3">
                  <button className="btn-ghost" onClick={() => setSetupOpen(false)}>Cancel</button>
                  <button className="btn-primary" disabled={setupBusy} onClick={createClassAndNext}>
                    {setupBusy ? 'Creating…' : 'Create section'}
                  </button>
                </div>
              </div>
            )}

            {/* Step 2: import CSV */}
            {setupStep === 'import' && (
              <div className="space-y-4">
                <div className="bg-emerald-50 border border-emerald-200/30 rounded-lg px-3 py-2 text-sm text-emerald-700">
                  Section <strong>{setupName}</strong> created. Now upload the student list.
                </div>
                <div>
                  <label className="label" htmlFor="setup-student-file">Student list (CSV or Excel)</label>
                  <input id="setup-student-file" type="file" accept=".csv,.xlsx,.xls" className="input"
                    onChange={(e) => setSetupFile(e.target.files?.[0] || null)} />
                  <p className="text-xs text-gray-400 mt-1">
                    Columns: <code>admission_number, surname, first_name, other_name, class</code><br />
                    The <code>class</code> column assigns the student to a section — use <strong>{setupName}</strong> to put everyone in this section.
                    <a href="/samples/students_template.csv" download className="ml-1 underline text-brand-600">Download template</a>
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
                    Section ready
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
            <h2 className="section-title">Sections</h2>
            <button className="btn-primary btn-sm" onClick={openSetup}>+ New section &amp; import students</button>
          </div>
          <p className="text-xs text-gray-400 mb-4">
            Creating a section also lets you import its student list in one flow. Manage individual students on the Students page.
          </p>
          {!academicLoaded && !loadError && <p className="text-sm text-gray-400" role="status">Loading sections…</p>}
          {academicLoaded && classes.length === 0 && !loadError && <p className="text-sm text-gray-400">No sections yet. Create one with the button above.</p>}
          <div className="flex flex-wrap gap-2">
            {classes.map((c) => (
              <span key={c.id} className="badge-neutral gap-2" title={c.aliases?.length ? `Aliases: ${c.aliases.join(', ')}` : undefined}>
                {c.name}{c.canonical_code || c.code ? <span className="text-gray-400 text-xs">{c.canonical_code || c.code}</span> : null}
                {(c.student_count || 0) > 0 && (
                  <span className="text-gray-400 text-xs">({c.student_count})</span>
                )}
                <button aria-label={`Remove section ${c.name}`} title={`Remove section ${c.name}`}
                  onClick={() => setRemoveTarget({ kind: 'class', id: c.id, name: c.name, detail: (c.student_count || 0) > 0 ? ` It currently has ${c.student_count} student(s) — they will lose this section.` : '' })}
                  className="text-gray-500 hover:text-red-700 transition-colors duration-150 ease-out">×</button>
              </span>
            ))}
          </div>
        </div>

        <div className="card p-2">
          <h2 className="font-semibold text-gray-900 mb-3">Subjects</h2>
          <div className="flex gap-2 mb-4">
            <input className="input" placeholder="e.g. Data Structures" aria-label="New subject name" value={newSubject}
              onChange={(e) => setNewSubject(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addSubject()} />
            <button className="btn-primary shrink-0" onClick={addSubject} disabled={addingSubject || !newSubject.trim()}>{addingSubject ? 'Adding…' : 'Add subject'}</button>
          </div>
          {!academicLoaded && !loadError && <p className="text-sm text-gray-400" role="status">Loading subjects…</p>}
          {academicLoaded && subjects.length === 0 && !loadError && <p className="text-sm text-gray-400">No subjects yet. Add your first subject above.</p>}
          <div className="flex flex-wrap gap-2">
            {subjects.map((s) => (
              <span key={s.id} className="badge-neutral gap-2" title={s.aliases?.length ? `Aliases: ${s.aliases.join(', ')}` : undefined}>
                {s.name}{s.canonical_code || s.code ? <span className="text-gray-400 text-xs">{s.canonical_code || s.code}</span> : null}
                <button aria-label={`Remove subject ${s.name}`} title={`Remove subject ${s.name}`}
                  onClick={() => setRemoveTarget({ kind: 'subject', id: s.id, name: s.name, detail: ' Questions and exams using it may be affected.' })}
                  className="text-gray-500 hover:text-red-700 transition-colors duration-150 ease-out">×</button>
              </span>
            ))}
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={!!removeTarget}
        title={removeTarget?.kind === 'class' ? 'Remove section?' : 'Remove subject?'}
        message={`Remove “${removeTarget?.name}”?${removeTarget?.detail || ''} This cannot be undone.`}
        confirmLabel="Remove"
        busy={removing}
        onConfirm={removeTargetNow}
        onCancel={() => setRemoveTarget(null)}
      />
    </div>
  );
}

function BackupTab() {
  const { showToast } = useToast();
  const [backups, setBackups] = useState<{ name: string; size: number; createdAt: string }[]>([]);
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreFileName, setRestoreFileName] = useState('');
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [backupsLoading, setBackupsLoading] = useState(true);
  const restoreInputRef = useRef<HTMLInputElement>(null);

  const load = () => {
    setBackupsLoading(true);
    api.get('/admin/backups').then((res) => { setBackups(res.data.backups); setLoadError(''); })
      .catch((err) => setLoadError(apiErrorMessage(err)))
      .finally(() => setBackupsLoading(false));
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
    try {
      const res = await api.get(`/admin/backups/${name}/download`, { responseType: 'blob' });
      const url = window.URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      window.URL.revokeObjectURL(url);
      showToast('Backup downloaded. Keep it somewhere safe.');
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  const restore = async () => {
    const file = restoreInputRef.current?.files?.[0];
    if (!file) { showToast('Choose a .db backup file first.', 'error'); return; }
    setRestoring(true);
    try {
      const formData = new FormData();
      formData.append('backup', file);
      const res = await api.post('/admin/restore', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
      showToast(res.data.message);
      setRestoreOpen(false);
      setRestoreFileName('');
      if (restoreInputRef.current) restoreInputRef.current.value = '';
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="space-y-5">
      {loadError && (
        <div className="card p-3 flex flex-wrap items-center justify-between gap-3 text-sm text-red-700 bg-red-50 border-red-200/30" role="alert">
          <span>Could not load backups: {loadError}</span>
          <button className="btn-secondary btn-sm" onClick={load}>Try again</button>
        </div>
      )}
      <div className="card p-2">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-semibold text-gray-900">Database Backup</h2>
            <p className="text-sm text-gray-500 mt-0.5">Save a snapshot of all students, questions, exams, and results.</p>
          </div>
          <button className="btn-primary" onClick={createBackup} disabled={creating}>{creating ? 'Creating…' : 'Create Backup'}</button>
        </div>
        <div className="mt-4 divide-y divide-gray-100">
          {backupsLoading && <p className="text-sm text-gray-400 py-3">Loading backups…</p>}
          {!backupsLoading && backups.length === 0 && !loadError && <p className="text-sm text-gray-400 py-3">No backups yet. Create one before exams and after results are published.</p>}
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
          <input ref={restoreInputRef} type="file" accept=".db" className="input" aria-label="Backup file to restore"
            onChange={(e) => setRestoreFileName(e.target.files?.[0]?.name || '')} />
          <button className="btn-secondary shrink-0" onClick={() => setRestoreOpen(true)} disabled={restoring || !restoreFileName} title={!restoreFileName ? 'Choose a .db backup file first' : undefined}>{restoring ? 'Uploading…' : 'Upload & Stage'}</button>
        </div>
        <p className="text-xs text-amber-700 mt-2">Restoring replaces current data after the server restarts. Create a fresh backup first if you may need to go back.</p>
      </div>
      <ConfirmDialog
        open={restoreOpen}
        title="Stage this restore?"
        message={`“${restoreFileName}” will replace the current database when the server restarts. Students, questions, exams and results will roll back to that backup. Continue?`}
        confirmLabel="Upload & stage restore"
        busy={restoring}
        onConfirm={restore}
        onCancel={() => setRestoreOpen(false)}
      />
    </div>
  );
}

function ActivityTab() {
  const { showToast } = useToast();
  const [log, setLog] = useState<ActivityLogEntry[]>([]);
  const [verifyResult, setVerifyResult] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [logSearch, setLogSearch] = useState('');
  const verifyChain = async () => {
    if (verifying) return;
    setVerifying(true);
    try {
      const res = await api.get('/admin/activity-log/verify');
      setVerifyResult(res.data.valid
        ? `Audit chain valid — ${res.data.checked} entries checked, no tampering detected.`
        : `Audit chain BROKEN at entry ${res.data.brokenAtId} (${res.data.checked} checked). Investigate immediately.`);
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setVerifying(false); }
  };
  const loadLog = () => {
    setLoading(true);
    api.get('/admin/activity-log').then((res) => { setLog(res.data.log); setLoadError(''); })
      .catch((err) => setLoadError(apiErrorMessage(err)))
      .finally(() => setLoading(false));
  };
  useEffect(loadLog, []);
  const visibleLog = log.filter((entry) =>
    !logSearch.trim() ||
    `${entry.actor} ${entry.action} ${entry.details || ''}`.toLowerCase().includes(logSearch.trim().toLowerCase()));

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-slate-200">
        <div>
          <h2 className="font-semibold text-slate-900">Activity log</h2>
          {verifyResult && <p className="text-xs text-slate-500 mt-1">{verifyResult}</p>}
        </div>
        <button className="btn-secondary text-xs" onClick={verifyChain} disabled={verifying}>{verifying ? 'Checking…' : 'Check log integrity'}</button>
      </div>
      <div className="flex flex-wrap items-center gap-2 px-5 py-3 border-b border-slate-100">
        <input className="input max-w-xs" placeholder="Search actor, action or details…" aria-label="Search activity log" value={logSearch} onChange={(e) => setLogSearch(e.target.value)} />
        {logSearch && (
          <>
            <span className="text-xs text-gray-400">{visibleLog.length} of {log.length} shown</span>
            <button className="btn-ghost btn-sm" onClick={() => setLogSearch('')}>Clear search</button>
          </>
        )}
        {loadError && (
          <span role="alert" className="text-sm text-red-700">Could not load activity log: {loadError}{' '}
            <button className="btn-ghost btn-sm" onClick={loadLog}>Try again</button>
          </span>
        )}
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
            {loading ? (
              <tr><td colSpan={4} className="px-4 py-6 text-center text-gray-400">Loading activity…</td></tr>
            ) : log.length === 0 ? (
              <tr><td colSpan={4} className="px-4 py-6 text-center text-gray-400">{loadError ? 'Activity log could not be loaded.' : 'No activity recorded yet.'}</td></tr>
            ) : visibleLog.length === 0 ? (
              <tr><td colSpan={4} className="px-4 py-6 text-center text-gray-400">No entries match your search.</td></tr>
            ) : (
              visibleLog.map((entry) => (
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
