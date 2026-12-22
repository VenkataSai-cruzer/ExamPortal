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

  const load = () => {
    setLoading(true);
    Promise.all([
      api.get('/admin/releases').then((r) => setReleases(r.data.releases)),
      api.get('/admin/releases/history').then((r) => setHistory(r.data.history)),
      api.get('/admin/releases/device-jobs').then((r) => setJobs(r.data.jobs)),
    ]).finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, []);

  const checkUpdates = async () => {
    try {
      const res = await api.post('/admin/releases/check');
      showToast(res.data.message);
      load();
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

  if (loading) return <div className="space-y-5"><SkeletonRows rows={5} /></div>;

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="page-title">System Updates</h1>
          <p className="page-subtitle">Centralized release management and device update status.</p>
        </div>
        <button className="btn-primary" onClick={checkUpdates}>Check for Updates</button>
      </div>

      <div className="card p-4">
        <h2 className="font-semibold mb-3">Releases</h2>
        {releases.length === 0 && <div className="text-slate-400 text-sm">No releases.</div>}
        <ul className="space-y-2">
          {releases.map((r) => (
            <li key={r.release_id} className="border border-slate-200 rounded-lg p-3 flex items-center justify-between">
              <div>
                <div className="font-medium">{r.version} <span className="text-xs text-slate-500">({r.release_id})</span></div>
                <div className="text-xs text-slate-500">{r.status} · {r.created_at}</div>
                {r.release_notes && <div className="text-xs text-slate-600 mt-1">{r.release_notes}</div>}
              </div>
              <div className="flex gap-2">
                <button className="btn-ghost btn-sm" onClick={() => approve(r.release_id)}>Approve</button>
                <button className="btn-primary btn-sm" onClick={() => install(r.release_id)}>Install</button>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="card p-4">
        <h2 className="font-semibold mb-3">Server Update History</h2>
        {history.length === 0 && <div className="text-slate-400 text-sm">No history.</div>}
        <ul className="space-y-1 text-sm">
          {history.map((h) => (
            <li key={h.id} className="flex justify-between border-b border-slate-100 py-1">
              <span>{h.version} — {h.status}</span>
              <span className="text-xs text-slate-500">{h.started_at}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="card p-4">
        <h2 className="font-semibold mb-3">Device Update Jobs</h2>
        {jobs.length === 0 && <div className="text-slate-400 text-sm">No jobs.</div>}
        <ul className="space-y-1 text-sm">
          {jobs.map((j) => (
            <li key={j.id} className="flex justify-between border-b border-slate-100 py-1">
              <span>{j.device_id.slice(0,12)}… — {j.component} → {j.target_version}</span>
              <span className="text-xs text-slate-500">{j.status}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}