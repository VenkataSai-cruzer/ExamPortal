import { useEffect, useState } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import { SkeletonRows } from '../../components/ui';
import { useToast } from '../../context/ToastContext';

export default function SystemUpdates() {
  const { showToast } = useToast();
  const [releases, setReleases] = useState<any[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [jobs, setJobs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [updater, setUpdater] = useState<any>(null);
  const [about, setAbout] = useState<any>(null);

  const load = () => {
    setLoading(true);
    Promise.all([
      api.get('/admin/releases').then((r) => setReleases(r.data.releases)),
      api.get('/admin/releases/history').then((r) => setHistory(r.data.history)),
      api.get('/admin/releases/device-jobs').then((r) => setJobs(r.data.jobs)),
      api.get('/admin/releases/updater-status').then((r) => setUpdater(r.data)).catch(() => setUpdater(null)),
    ]).finally(() => setLoading(false));
  };

  useEffect(() => { load(); api.get('/health').then((r) => setAbout(r.data)).catch(() => {});
    const t = setInterval(() => api.get('/admin/releases/updater-status').then((r) => setUpdater(r.data)).catch(() => {}), 5000);
    return () => clearInterval(t); }, []);
  const updaterCommand = async (action: string) => {
    try { const r = await api.post('/admin/releases/updater-command', { action }); showToast(r.data.message); }
    catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };
  const updateAllStudents = async () => {
    try { const r = await api.post('/admin/releases/student-update', {}); showToast(r.data.message); }
    catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  const downloadDiagnostics = async () => {
    try {
      const res = await api.get('/admin/diagnostics', { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `proctify-diagnostics-${about?.version || 'unknown'}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Diagnostics downloaded. Attach it when asking for support.');
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  const approve = async (id: string) => {
    try { await api.post(`/admin/releases/${id}/approve`); showToast('Approved.'); load(); }
    catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  const install = async (id: string) => {
    try { const res = await api.post(`/admin/releases/${id}/install`); showToast(res.data.message); load(); }
    catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  if (loading) return <SkeletonRows rows={5} />;

  return (
    <div className="page-section">
      <div className="page-header flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="page-title">System Updates</h1>
          <p className="page-subtitle">Updates install automatically when idle. Check manually only if needed.</p>
        </div>
        <div className="flex gap-2">
          <button className="btn-secondary" onClick={() => updaterCommand('check')}>Check for update</button>
          <button className="btn-primary" disabled={!updater?.updateReady} onClick={() => updaterCommand('restart')}>Restart &amp; install</button>
          <button className="btn-secondary" onClick={updateAllStudents}>Update all student PCs</button>
        </div>
      </div>

      <div className="card p-4 mb-4">
        <h2 className="font-semibold pb-2">About Proctify</h2>
        <p className="text-sm text-gray-600">
          Version {about?.version || '—'}{about?.version?.includes('-') ? ' (beta channel)' : ''} · Server {about?.status || '—'} · Database {about?.db || '—'}
        </p>
        <div className="flex flex-wrap gap-2 pt-3">
          <button className="btn-secondary" onClick={downloadDiagnostics}>Download diagnostics</button>
          <a className="btn-secondary" href="https://proctify.pages.dev/changelog" target="_blank" rel="noreferrer">What's new</a>
          <a className="btn-secondary" href="https://proctify.pages.dev/support" target="_blank" rel="noreferrer">Support</a>
        </div>
        <p className="text-xs text-gray-400 pt-2">Diagnostics stay on this computer until you share the file. No passwords or student answers are included.</p>
      </div>

      <div className="card p-2">
        <h2 className="font-semibold px-2 pt-2 pb-2">Teacher auto-update</h2>
        {updater ? (
          <div className="px-2 pb-2 text-sm space-y-1">
            <div>{updater.available ? <>Installed <strong>v{updater.version}</strong> · channel {updater.channel}{updater.allowPrerelease ? ' (beta)' : ''}</> : 'Not reported yet'}</div>
            <div className="text-gray-600">{updater.status}</div>
            {updater.lastError && <div className="text-red-700">{updater.lastError}</div>}
            {updater.updatedAt && <div className="text-xs text-gray-500">Last updater event: {new Date(updater.updatedAt).toLocaleString()}</div>}
            <div className="text-xs text-gray-500">Checks 10 seconds after launch, then every 15 minutes. Download is automatic; Restart & install applies it inside the app, and is blocked while an exam is live in the lab. Student PCs show their update status in Laboratory. Linux .deb updates manually — data is kept.</div>
          </div>
        ) : <div className="text-gray-400 text-sm px-2 pb-2">Loading…</div>}
      </div>

      <div className="card p-2">
        <h2 className="font-semibold px-2 pt-2 pb-2">Available updates</h2>
        {releases.length === 0 && <div className="text-gray-400 text-sm px-2 py-2">You are up to date.</div>}
        <ul className="border-t border-gray-100 divide-y divide-gray-100">
          {releases.map((r) => (
            <li key={r.release_id} className="px-2 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-medium">{r.version} <span className="text-xs text-gray-500">({r.release_id})</span></div>
                <div className="text-xs text-gray-500 mt-1">{r.status} · {r.created_at}</div>
                {r.release_notes && <div className="text-xs text-gray-600 mt-1">{r.release_notes}</div>}
              </div>
              <div className="flex gap-2 shrink-0">
                <button className="btn-ghost btn-sm" onClick={() => approve(r.release_id)}>Approve</button>
                <button className="btn-primary btn-sm" onClick={() => install(r.release_id)}>Install</button>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="card p-2">
        <h2 className="font-semibold px-2 pt-2 pb-2">Advanced — update history</h2>
        {history.length === 0 && <div className="text-gray-400 text-sm px-2 py-2">No history.</div>}
        <ul className="border-t border-gray-100 divide-y divide-gray-100 text-sm">
          {history.map((h) => (
            <li key={h.id} className="flex justify-between gap-3 px-2 py-2.5">
              <span>{h.version} — {h.status}</span>
              <span className="text-xs text-gray-500 shrink-0">{h.started_at}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="card p-2">
        <h2 className="font-semibold px-2 pt-2 pb-2">Advanced — lab PC updates</h2>
        {jobs.length === 0 && <div className="text-gray-400 text-sm px-2 py-2">No jobs.</div>}
        <ul className="border-t border-gray-100 divide-y divide-gray-100 text-sm">
          {jobs.map((j) => (
            <li key={j.id} className="flex justify-between gap-3 px-2 py-2.5">
              <span>{j.device_id.slice(0,12)}… — {j.component} → {j.target_version}</span>
              <span className="text-xs text-gray-500 shrink-0">{j.status}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
