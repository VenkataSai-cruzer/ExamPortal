import { useEffect, useState, FormEvent } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import Modal from '../../components/Modal';
import { useToast } from '../../context/ToastContext';

interface Device {
  id: number;
  device_id: string;
  hostname: string | null;
  device_label: string | null;
  ip_address: string | null;
  app_version: string | null;
  is_active: number;
  approved: number;
  registration_status: string;
  last_heartbeat: string | null;
  online: boolean;
}

interface Release {
  id: number;
  version: string;
  filename: string;
  checksum: string;
  size_bytes: number | null;
  is_approved: number;
  notes: string | null;
  uploaded_at: string;
}

interface Deployment {
  id: number;
  version: string;
  status: string;
  backup_ref: string | null;
  started_at: string;
  finished_at: string | null;
  performer_name: string | null;
  error_message: string | null;
}

export default function Kiosks() {
  const { showToast } = useToast();
  const [tab, setTab] = useState<'devices' | 'releases' | 'deployments'>('devices');
  const [devices, setDevices] = useState<Device[]>([]);
  const [releases, setReleases] = useState<Release[]>([]);
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  const [loading, setLoading] = useState(true);

  const loadDevices = () => api.get('/admin/kiosks/devices').then((r) => setDevices(r.data.devices));
  const loadReleases = () => api.get('/admin/kiosks/releases').then((r) => setReleases(r.data.releases));
  const loadDeployments = () => api.get('/admin/kiosks/deployments').then((r) => setDeployments(r.data.deployments));

  const loadAll = () => {
    setLoading(true);
    Promise.all([loadDevices(), loadReleases(), loadDeployments()]).finally(() => setLoading(false));
  };

  useEffect(() => { loadAll(); const t = setInterval(loadDevices, 10000); return () => clearInterval(t); }, []);

  // Device actions
  const toggleActive = async (d: Device) => {
    try {
      await api.patch(`/admin/kiosks/devices/${d.id}`, { is_active: !d.is_active });
      showToast(d.is_active ? 'Device deactivated.' : 'Device activated.');
      loadDevices();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };
  const approveDevice = async (d: Device) => {
    try {
      await api.patch(`/admin/kiosks/devices/${d.id}`, { approved: true, is_active: true });
      showToast('Device approved.');
      loadDevices();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };
  const setLabel = async (d: Device) => {
    const label = prompt('Device label:', d.device_label || d.hostname || '');
    if (label === null) return;
    try {
      await api.patch(`/admin/kiosks/devices/${d.id}`, { device_label: label });
      showToast('Label updated.');
      loadDevices();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };
  const deleteDevice = async (d: Device) => {
    if (!confirm(`Delete device ${d.device_id}?`)) return;
    try {
      await api.delete(`/admin/kiosks/devices/${d.id}`);
      showToast('Device deleted.');
      loadDevices();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  // Release upload
  const [releaseModal, setReleaseModal] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [relForm, setRelForm] = useState({ version: '', notes: '' });
  const [relFile, setRelFile] = useState<File | null>(null);
  const uploadRelease = async (e: FormEvent) => {
    e.preventDefault();
    if (!relFile) { showToast('Select an installer file.', 'error'); return; }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('installer', relFile);
      fd.append('version', relForm.version);
      fd.append('notes', relForm.notes);
      await api.post('/admin/kiosks/releases', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      showToast('Release uploaded.');
      setReleaseModal(false);
      setRelForm({ version: '', notes: '' });
      setRelFile(null);
      loadReleases();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setUploading(false); }
  };
  const approveRelease = async (r: Release, approved: boolean) => {
    try {
      await api.patch(`/admin/kiosks/releases/${r.id}`, { is_approved: approved });
      showToast(approved ? 'Release approved for distribution.' : 'Release unapproved.');
      loadReleases();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };
  const deleteRelease = async (r: Release) => {
    if (!confirm(`Delete release ${r.version}?`)) return;
    try {
      await api.delete(`/admin/kiosks/releases/${r.id}`);
      showToast('Release deleted.');
      loadReleases();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  // Deployment
  const [deployModal, setDeployModal] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [depForm, setDepForm] = useState({ version: '', release_notes: '' });
  const [depFile, setDepFile] = useState<File | null>(null);
  const createDeployment = async (e: FormEvent) => {
    e.preventDefault();
    setDeploying(true);
    try {
      const fd = new FormData();
      fd.append('version', depForm.version);
      fd.append('release_notes', depForm.release_notes);
      if (depFile) fd.append('package', depFile);
      await api.post('/admin/kiosks/deployments', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      showToast('Deployment recorded and DB backed up.');
      setDeployModal(false);
      setDepForm({ version: '', release_notes: '' });
      setDepFile(null);
      loadDeployments();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setDeploying(false); }
  };
  const markDeployment = async (d: Deployment, status: string) => {
    try {
      await api.patch(`/admin/kiosks/deployments/${d.id}`, { status, health_result: status === 'healthy' ? 'ok' : undefined });
      showToast('Deployment updated.');
      loadDeployments();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };
  const rollbackDeployment = async (d: Deployment) => {
    if (!confirm(`Request rollback for deployment ${d.version}?`)) return;
    try {
      const res = await api.post(`/admin/kiosks/deployments/${d.id}/rollback`);
      showToast(res.data.message);
      loadDeployments();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Kiosk Management</h1>
          <p className="page-subtitle">Registered student kiosk devices, approved updates, and deployment history.</p>
        </div>
        <div className="flex gap-2">
          {tab === 'releases' && <button className="btn-primary" onClick={() => setReleaseModal(true)}>Upload Release</button>}
          {tab === 'deployments' && <button className="btn-primary" onClick={() => setDeployModal(true)}>Record Deployment</button>}
        </div>
      </div>

      <div className="flex gap-2">
        {(['devices','releases','deployments'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`px-4 py-2 rounded-lg text-sm font-medium ${tab === t ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-700'}`}>
            {t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {loading ? <div className="text-slate-400">Loading…</div> : (
        <>
          {tab === 'devices' && (
            <div className="card overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="text-left p-3">Status</th>
                    <th className="text-left p-3">Device ID</th>
                    <th className="text-left p-3">Label / Hostname</th>
                    <th className="text-left p-3">IP</th>
                    <th className="text-left p-3">Version</th>
                    <th className="text-left p-3">Last Heartbeat</th>
                    <th className="text-left p-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {devices.length === 0 && <tr><td colSpan={7} className="p-4 text-slate-400">No devices registered.</td></tr>}
                  {devices.map((d) => (
                    <tr key={d.id} className="border-t border-slate-100">
                      <td className="p-3 space-y-1">
                        <span className={`badge ${d.online ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                          {d.online ? 'Online' : 'Offline'}
                        </span>
                        <span className={`badge ml-1 ${d.approved ? (d.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700') : 'bg-amber-50 text-amber-700'}`}>
                          {!d.is_active ? 'Inactive' : (d.approved ? 'Approved' : 'Pending')}
                        </span>
                      </td>
                      <td className="p-3 font-mono text-xs">{d.device_id.slice(0,12)}…</td>
                      <td className="p-3">{d.device_label || d.hostname || '—'}</td>
                      <td className="p-3 font-mono text-xs">{d.ip_address || '—'}</td>
                      <td className="p-3">{d.app_version || '—'}</td>
                      <td className="p-3 text-xs">{d.last_heartbeat || 'never'}</td>
                      <td className="p-3 flex gap-2">
                        {!d.approved && <button className="btn-primary text-xs" onClick={() => approveDevice(d)}>Approve</button>}
                        <button className="btn-ghost text-xs" onClick={() => setLabel(d)}>Label</button>
                        <button className="btn-ghost text-xs" onClick={() => toggleActive(d)}>{d.is_active ? 'Deactivate' : 'Activate'}</button>
                        <button className="btn-ghost text-xs text-red-600" onClick={() => deleteDevice(d)}>Delete</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'releases' && (
            <div className="card overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="text-left p-3">Version</th>
                    <th className="text-left p-3">Filename</th>
                    <th className="text-left p-3">Checksum</th>
                    <th className="text-left p-3">Approved</th>
                    <th className="text-left p-3">Uploaded</th>
                    <th className="text-left p-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {releases.length === 0 && <tr><td colSpan={6} className="p-4 text-slate-400">No releases.</td></tr>}
                  {releases.map((r) => (
                    <tr key={r.id} className="border-t border-slate-100">
                      <td className="p-3 font-medium">{r.version}</td>
                      <td className="p-3 text-xs">{r.filename}</td>
                      <td className="p-3 font-mono text-xs">{r.checksum.slice(0,12)}…</td>
                      <td className="p-3">{r.is_approved ? 'Yes' : 'No'}</td>
                      <td className="p-3 text-xs">{r.uploaded_at}</td>
                      <td className="p-3 flex gap-2">
                        <button className="btn-secondary text-xs" onClick={() => approveRelease(r, !r.is_approved)}>{r.is_approved ? 'Unapprove' : 'Approve'}</button>
                        <button className="btn-ghost text-xs text-red-600" onClick={() => deleteRelease(r)}>Delete</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'deployments' && (
            <div className="card overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="text-left p-3">Version</th>
                    <th className="text-left p-3">Status</th>
                    <th className="text-left p-3">Backup</th>
                    <th className="text-left p-3">Started</th>
                    <th className="text-left p-3">Finished</th>
                    <th className="text-left p-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {deployments.length === 0 && <tr><td colSpan={6} className="p-4 text-slate-400">No deployments.</td></tr>}
                  {deployments.map((d) => (
                    <tr key={d.id} className="border-t border-slate-100">
                      <td className="p-3 font-medium">{d.version}</td>
                      <td className="p-3">{d.status}</td>
                      <td className="p-3 text-xs">{d.backup_ref || '—'}</td>
                      <td className="p-3 text-xs">{d.started_at}</td>
                      <td className="p-3 text-xs">{d.finished_at || '—'}</td>
                      <td className="p-3 flex gap-2">
                        {d.status !== 'healthy' && <button className="btn-ghost text-xs" onClick={() => markDeployment(d, 'healthy')}>Mark Healthy</button>}
                        {d.status !== 'failed' && <button className="btn-ghost text-xs" onClick={() => markDeployment(d, 'failed')}>Mark Failed</button>}
                        <button className="btn-ghost text-xs text-red-600" onClick={() => rollbackDeployment(d)}>Rollback</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      <Modal open={releaseModal} onClose={() => setReleaseModal(false)} title="Upload Kiosk Release">
        <form onSubmit={uploadRelease} className="space-y-4">
          <div>
            <label className="label">Version</label>
            <input className="input" value={relForm.version} onChange={(e) => setRelForm({ ...relForm, version: e.target.value })} required placeholder="1.2.0" />
          </div>
          <div>
            <label className="label">Installer (.exe)</label>
            <input type="file" accept=".exe" onChange={(e) => setRelFile(e.target.files?.[0] || null)} required />
          </div>
          <div>
            <label className="label">Notes</label>
            <textarea className="input" value={relForm.notes} onChange={(e) => setRelForm({ ...relForm, notes: e.target.value })} />
          </div>
          <div className="flex justify-end gap-3">
            <button type="button" className="btn-ghost" onClick={() => setReleaseModal(false)}>Cancel</button>
            <button className="btn-primary" disabled={uploading}>{uploading ? 'Uploading…' : 'Upload'}</button>
          </div>
        </form>
      </Modal>

      <Modal open={deployModal} onClose={() => setDeployModal(false)} title="Record Deployment">
        <form onSubmit={createDeployment} className="space-y-4">
          <div>
            <label className="label">Version</label>
            <input className="input" value={depForm.version} onChange={(e) => setDepForm({ ...depForm, version: e.target.value })} required />
          </div>
          <div>
            <label className="label">Release Notes</label>
            <textarea className="input" value={depForm.release_notes} onChange={(e) => setDepForm({ ...depForm, release_notes: e.target.value })} />
          </div>
          <div>
            <label className="label">Package (optional .zip)</label>
            <input type="file" accept=".zip" onChange={(e) => setDepFile(e.target.files?.[0] || null)} />
          </div>
          <div className="flex justify-end gap-3">
            <button type="button" className="btn-ghost" onClick={() => setDeployModal(false)}>Cancel</button>
            <button className="btn-primary" disabled={deploying}>{deploying ? 'Recording…' : 'Record'}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}