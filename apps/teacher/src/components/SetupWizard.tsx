import { useState } from 'react';
import { Link } from 'react-router-dom';
import api, { apiErrorMessage } from '../api/client';
import { useToast } from '../context/ToastContext';
import { useAdminAuth } from '../context/AdminAuthContext';

// First-run guided setup: college profile -> section -> subject/faculty ->
// first exam. Shown on the dashboard while setup is incomplete; skippable
// (remembered per browser) and every step uses existing APIs.
const STEPS = ['College', 'Section', 'Subject & Faculty', 'First Exam'];

export default function SetupWizard() {
  const { showToast } = useToast();
  const { admin, updateAdmin } = useAdminAuth();
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [college, setCollege] = useState(['My College', 'My School'].includes(admin?.school_name || '') ? '' : admin?.school_name || '');
  const [section, setSection] = useState('III CSE-A');
  const [subject, setSubject] = useState('Data Structures');
  const [facultyName, setFacultyName] = useState('');
  const [facultyUser, setFacultyUser] = useState('');
  const [tempPassword, setTempPassword] = useState('');
  const [dismissed, setDismissed] = useState(localStorage.getItem('cbt_setup_dismissed') === '1');

  if (dismissed) return null;
  const skip = () => { localStorage.setItem('cbt_setup_dismissed', '1'); setDismissed(true); };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); setStep((s) => Math.min(s + 1, STEPS.length - 1)); }
    catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setBusy(false); }
  };

  return (
    <div className="card p-6 border-2 border-brand-100">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold text-slate-900">Set up Proctify</h2>
          <p className="text-sm text-slate-500 mt-1">Four quick steps to your first exam. You can skip and do this later in Settings.</p>
        </div>
        <button className="btn-ghost text-xs" onClick={skip}>Skip setup</button>
      </div>
      <ol className="flex flex-wrap gap-2 mt-4">
        {STEPS.map((label, i) => (
          <li key={label} className={`badge ${i < step ? 'bg-emerald-50 text-emerald-700' : i === step ? 'bg-brand-50 text-brand-700' : 'bg-slate-100 text-slate-500'}`}>
            {i < step ? '✓ ' : `${i + 1}. `}{label}
          </li>
        ))}
      </ol>

      <div className="mt-5 space-y-3 max-w-lg">
        {step === 0 && (<>
          <label className="block text-sm">College / institution name
            <input className="input mt-1" value={college} onChange={(e) => setCollege(e.target.value)} placeholder="e.g. MVGR College of Engineering" /></label>
          <button className="btn-primary" disabled={busy || !college.trim()} onClick={() => run(async () => {
            await api.put('/admin/profile', { school_name: college.trim() });
            updateAdmin({ school_name: college.trim() });
            showToast('College profile saved.');
          })}>Save & Continue</button>
        </>)}
        {step === 1 && (<>
          <label className="block text-sm">First section (branch + year + section)
            <input className="input mt-1" value={section} onChange={(e) => setSection(e.target.value)} /></label>
          <p className="text-xs text-slate-400">BTech defaults (I–IV CSE/ECE/EEE…) are already created; add yours if different. Existing names are fine.</p>
          <button className="btn-primary" disabled={busy || !section.trim()} onClick={() => run(async () => {
            try { await api.post('/meta/classes', { name: section.trim() }); } catch { /* already exists */ }
            showToast(`Section ${section.trim()} ready.`);
          })}>Save & Continue</button>
        </>)}
        {step === 2 && (<>
          <label className="block text-sm">Subject
            <input className="input mt-1" value={subject} onChange={(e) => setSubject(e.target.value)} /></label>
          <label className="block text-sm">Faculty full name (optional)
            <input className="input mt-1" value={facultyName} onChange={(e) => setFacultyName(e.target.value)} placeholder="e.g. Ravi Kumar" /></label>
          <label className="block text-sm">Faculty username (optional)
            <input className="input mt-1" value={facultyUser} onChange={(e) => setFacultyUser(e.target.value)} placeholder="e.g. dsa.ravi" /></label>
          {tempPassword && <p className="text-sm text-emerald-700">Faculty temporary password: <b>{tempPassword}</b> — share it once; assign the subject in Settings → Faculty &amp; Subjects.</p>}
          <button className="btn-primary" disabled={busy || !subject.trim()} onClick={() => run(async () => {
            try { await api.post('/meta/subjects', { name: subject.trim() }); } catch { /* exists */ }
            if (facultyName.trim() && facultyUser.trim()) {
              const res = await api.post('/staff', { username: facultyUser.trim(), full_name: facultyName.trim(), role: 'teacher' });
              if (res.data.temporaryPassword) setTempPassword(res.data.temporaryPassword);
            }
            showToast('Subject ready.');
          })}>Save & Continue</button>
        </>)}
        {step === 3 && (<>
          <p className="text-sm text-slate-600">Now import students, add questions, then create your first exam. Publishing it opens kiosk mode on student systems automatically.</p>
          <div className="flex flex-wrap gap-2">
            <Link to="/admin/students/import" className="btn-secondary">Import students</Link>
            <Link to="/admin/questions" className="btn-secondary">Add questions</Link>
            <Link to="/admin/exams" className="btn-primary">Create first exam</Link>
            <button className="btn-ghost" onClick={skip}>Finish setup</button>
          </div>
        </>)}
      </div>
    </div>
  );
}
