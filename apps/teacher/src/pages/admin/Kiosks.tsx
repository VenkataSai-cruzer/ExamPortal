import { useEffect, useState, FormEvent } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import Modal from '../../components/Modal';
import { ErrorState, SkeletonRows } from '../../components/ui';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useToast } from '../../context/ToastContext';
import { formatDbDateTime } from '../../utils/dateTime';

interface Device {
  id: number;
  device_id: string;
  hostname: string | null;
  device_label: string | null;
  ip_address: string | null;
  app_version: string | null;
  update_status?: string | null;
  protocol_version?: number | null;
  legacy_copy?: number | null;
  compatibility?: { status: string; allowed: boolean; message: string } | null;
  is_active: number;
  approved: number;
  registration_status: string;
  system_number: string | null;
  lab_row: number | null;
  lab_seat: number | null;
  last_heartbeat: string | null;
  online: boolean;
  health_flagged?: boolean;
  flag_reasons?: string[];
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
  const [loadError, setLoadError] = useState('');
  const [deviceSearch, setDeviceSearch] = useState('');
  const [devicePage, setDevicePage] = useState(1);
  const [busyId, setBusyId] = useState('');
  const [editDevice, setEditDevice] = useState<Device | null>(null);
  const [editForm, setEditForm] = useState({ device_label: '', system_number: '', lab_row: '', lab_seat: '' });
  const [editError, setEditError] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [confirmAction, setConfirmAction] = useState<{ title: string; message: string; label: string; run: () => Promise<void> } | null>(null);

  const loadDevices = () => api.get('/admin/kiosks/devices').then((r) => setDevices(r.data.devices));
  const loadReleases = () => api.get('/admin/kiosks/releases').then((r) => setReleases(r.data.releases));
  const loadDeployments = () => api.get('/admin/kiosks/deployments').then((r) => setDeployments(r.data.deployments));

  const loadAll = () => {
    setLoading(true);
    Promise.all([loadDevices(), loadReleases(), loadDeployments()])
      .then(() => setLoadError(''))
      .catch((err) => setLoadError(apiErrorMessage(err)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadAll();
    const t = setInterval(() => { if(!document.hidden) loadDevices().catch(() => {}); }, 3000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Device actions
  const toggleActive = async (d: Device) => {
    if (busyId) return;
    setBusyId(`device-${d.id}`);
    try {
      await api.patch(`/admin/kiosks/devices/${d.id}`, { is_active: !d.is_active });
      showToast(d.is_active ? 'Device deactivated.' : 'Device activated.');
      loadDevices();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setBusyId(''); }
  };
  const approveDevice = async (d: Device) => {
    if (busyId) return;
    setBusyId(`device-${d.id}`);
    try {
      await api.patch(`/admin/kiosks/devices/${d.id}`, { approved: true, is_active: true });
      showToast('Device approved.');
      loadDevices();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setBusyId(''); }
  };
  const openEditDevice = (d: Device) => {
    setEditDevice(d);
    setEditForm({
      device_label: d.device_label || '',
      system_number: d.system_number || '',
      lab_row: d.lab_row ? String(d.lab_row) : '',
      lab_seat: d.lab_seat ? String(d.lab_seat) : '',
    });
    setEditError('');
  };
  const saveEditDevice = async (e: FormEvent) => {
    e.preventDefault();
    if (!editDevice || editSaving) return;
    const row = editForm.lab_row.trim();
    const seat = editForm.lab_seat.trim();
    // A PC is only ready to use with all three: system number, row and
    // seat. Saving a partial assignment would leave it looking set up
    // while seating/readiness still cannot use it, so require all three.
    if (!editForm.system_number.trim() || !row || !seat) {
      setEditError('Enter the system number, lab row and seat — all three are needed before this PC can be used for seating or an exam.');
      return;
    }
    if (!/^\d+$/.test(row) || Number(row) < 1 || !/^\d+$/.test(seat) || Number(seat) < 1) {
      setEditError('Lab row and seat must be positive whole numbers, for example row 2, seat 5.');
      return;
    }
    setEditSaving(true);
    setEditError('');
    try {
      await api.patch(`/admin/kiosks/devices/${editDevice.id}`, {
        device_label: editForm.device_label.trim(),
        system_number: editForm.system_number.trim(),
        lab_row: row ? Number(row) : null,
        lab_seat: seat ? Number(seat) : null,
      });
      showToast(editDevice.approved && editDevice.online
        ? 'System assigned. This PC is now ready to use for seating and exams.'
        : 'System assigned. Approve the PC and switch it on to make it ready to use.');
      setEditDevice(null);
      loadDevices();
    } catch (err) { setEditError(apiErrorMessage(err)); }
    finally { setEditSaving(false); }
  };
  const deleteDevice = async (d: Device) => {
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
      fd.append('version', relForm.version.trim());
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
    if (busyId) return;
    setBusyId(`release-${r.id}`);
    try {
      await api.patch(`/admin/kiosks/releases/${r.id}`, { is_approved: approved });
      showToast(approved ? 'Release approved for distribution.' : 'Release unapproved.');
      loadReleases();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
    finally { setBusyId(''); }
  };
  const deleteRelease = async (r: Release) => {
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
      fd.append('version', depForm.version.trim());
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
    try {
      const res = await api.post(`/admin/kiosks/deployments/${d.id}/rollback`);
      showToast(res.data.message);
      loadDeployments();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  // Readiness rule, same everywhere: a PC can be used only when it is
  // approved, switched on (online) AND assigned a permanent system
  // number, lab row and seat. An online PC missing any of those is
  // NOT ready and must not be counted as an available system.
  const missingAssignment = (d: Device) => !d.system_number?.trim() || !d.lab_row || !d.lab_seat;
  const isReadyPc = (d: Device) => !!d.approved && !!d.is_active && d.online && !missingAssignment(d);
  const onlineUnassigned = devices.filter((d) => d.is_active && d.online && missingAssignment(d));
  const readyCount = devices.filter(isReadyPc).length;
  const waitingApproval = devices.filter((d) => d.is_active && !d.approved).length;
  const legacyCopyCount = devices.filter((d) => d.is_active && d.legacy_copy).length;
  const pcName = (d: Device) => d.device_label || d.hostname || d.ip_address || 'Lab PC';

  const visibleDevices = devices.filter((d) =>
    !deviceSearch.trim() ||
    `${d.system_number || ''} ${d.hostname || ''} ${d.device_label || ''} ${d.ip_address || ''} ${d.device_id}`.toLowerCase().includes(deviceSearch.trim().toLowerCase()));
  // Paginate lab PCs (25/page); clamp as the 10s poll adds/removes PCs.
  const DEVICE_PAGE_SIZE = 25;
  const deviceMaxPage = Math.max(1, Math.ceil(visibleDevices.length / DEVICE_PAGE_SIZE));
  const deviceSafePage = Math.min(devicePage, deviceMaxPage);
  const pagedDevices = visibleDevices.slice((deviceSafePage - 1) * DEVICE_PAGE_SIZE, deviceSafePage * DEVICE_PAGE_SIZE);

  return (
    <div className="page-section">
      <div className="page-header flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Laboratory</h1>
          <p className="page-subtitle">One-time setup: install Student Kiosk on every lab PC, approve each PC here, set its permanent system number (PC-001) and physical row/seat. Normal seating follows this layout. <a className="text-brand-600 hover:underline" href="/admin/seating">Seating</a> · <a className="text-brand-600 hover:underline" href="/admin/cctv">CCTV</a> · <a className="text-brand-600 hover:underline" href="/admin/lab-companion">Lab Companion</a></p>
        </div>
        <div className="flex gap-2">
          {tab === 'devices' && <button className="btn-primary" onClick={async () => { try { const r = await api.post('/admin/releases/student-update', {}); showToast(r.data.message); loadAll(); } catch (err) { showToast(apiErrorMessage(err), 'error'); } }}>Update all student PCs</button>}
          {tab === 'releases' && <button className="btn-primary" onClick={() => setReleaseModal(true)}>Upload kiosk update</button>}
          {tab === 'deployments' && <button className="btn-primary" onClick={() => setDeployModal(true)}>Record update</button>}
        </div>
      </div>

      <div className="page-tabs flex gap-2 py-2 -my-2 overflow-x-auto" role="tablist" aria-label="Laboratory sections">
        {([
          ['devices', `Lab PCs (${loading || loadError ? '—' : devices.length})`],
          ['releases', `Advanced: kiosk updates (${loading || loadError ? '—' : releases.length})`],
          ['deployments', `Advanced: update history (${loading || loadError ? '—' : deployments.length})`],
        ] as const).map(([t, label]) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors duration-150 ease-out ${tab === t ? 'bg-brand-700 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'devices' && !loading && devices.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <input className="input max-w-xs" placeholder="Search system, hostname or IP…" aria-label="Search lab PCs" value={deviceSearch} onChange={(e) => { setDeviceSearch(e.target.value); setDevicePage(1); }} />
          {deviceSearch && <button className="btn-ghost btn-sm" onClick={() => { setDeviceSearch(''); setDevicePage(1); }}>Clear</button>}
          <span className="text-xs text-gray-500">
            {readyCount} ready to use
            {onlineUnassigned.length > 0 && <span className="font-semibold text-amber-700"> · {onlineUnassigned.length} online but not assigned (not counted)</span>}
            {waitingApproval > 0 && <> · {waitingApproval} waiting for approval</>}
            {legacyCopyCount > 0 && <span className="font-semibold text-amber-700"> · {legacyCopyCount} with old all-users copy to uninstall</span>}
          </span>
        </div>
      )}

      {tab === 'devices' && !loading && !loadError && onlineUnassigned.length > 0 && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-amber-900">
              {onlineUnassigned.length} lab PC{onlineUnassigned.length === 1 ? ' is' : 's are'} online but not ready to use
            </p>
            <p className="mt-0.5 text-sm text-amber-800">
              {onlineUnassigned.map(pcName).join(', ')} — missing a system number, row or seat, so {onlineUnassigned.length === 1 ? 'it is' : 'they are'} not counted for seating or exams.
              Assign each PC its permanent system number (for example PC-001), lab row and seat.
            </p>
          </div>
          <button className="btn-primary shrink-0" onClick={() => openEditDevice(onlineUnassigned[0])}>
            Assign system{onlineUnassigned.length > 1 ? ' — first PC' : ''}
          </button>
        </div>
      )}

      {loading ? <SkeletonRows rows={4} /> : loadError ? (
        <ErrorState description={loadError} onRetry={loadAll} />
      ) : (
        <>
          {tab === 'devices' && (
            <div className="table-container">
              <table className="table">
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>System</th>
                    <th>Row / Seat</th>
                    <th>Label / Hostname</th>
                    <th>IP</th>
                    <th>Version</th>
                    <th>Last Heartbeat</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {devices.length === 0 && <tr><td colSpan={8} className="py-10 text-center text-gray-400">No lab PCs registered yet. Install the Student Kiosk on each lab PC and start it — PCs appear here for approval.</td></tr>}
                  {devices.length > 0 && visibleDevices.length === 0 && <tr><td colSpan={8} className="py-10 text-center text-gray-400">No lab PCs match your search.</td></tr>}
                  {pagedDevices.map((d) => (
                    <tr key={d.id}>
                      <td className="space-y-1">
                        <span className={d.online ? 'badge-success' : 'badge-neutral'}>
                          <span className={d.online ? 'status-dot-green' : 'status-dot-grey'} aria-hidden="true" />
                          {d.online ? 'Online' : 'Offline'}
                        </span>
                        {!d.is_active ? (
                          <span className="badge-warning">Inactive</span>
                        ) : missingAssignment(d) ? (
                          <span className="badge-warning"><span className="status-dot-amber" aria-hidden="true" />Not ready — assign system</span>
                        ) : !d.approved ? (
                          <span className="badge-warning"><span className="status-dot-amber" aria-hidden="true" />Waiting for approval</span>
                        ) : d.online ? (
                          <span className="badge-success"><span className="status-dot-green" aria-hidden="true" />Ready to use</span>
                        ) : (
                          <span className="badge-neutral">Approved — switch PC on</span>
                        )}
                        {!!d.legacy_copy && <span className="badge-warning" title="An older all-users Proctify Student Kiosk is installed on this PC. Uninstall the old copy on that PC (Settings > Apps, needs admin) so only the current per-user copy runs and updates need no UAC.">Old all-users copy — uninstall</span>}
                        {d.health_flagged && <span className="badge-warning" title={(d.flag_reasons || []).join('; ')}>Needs attention</span>}
                        {(d.flag_reasons || []).map((reason) => <div key={reason} className="text-xs text-amber-700">{reason}</div>)}
                      </td>
                      <td className="font-semibold">{d.system_number || <span className="font-medium text-amber-700">Not assigned</span>}</td>
                      <td>{d.lab_row && d.lab_seat ? `Row ${d.lab_row}, Seat ${d.lab_seat}` : <span className="font-medium text-amber-700">Not assigned</span>}</td>
                      <td>{d.device_label || d.hostname || '—'}</td>
                      <td className="font-mono text-xs">{d.ip_address || '—'}</td>
                      <td>{d.app_version || '—'}
                        {d.compatibility && d.compatibility.status !== 'compatible' && (
                          <div className={d.compatibility.allowed ? 'text-xs text-amber-700' : 'text-xs font-medium text-red-700'} title={d.compatibility.message}>
                            {d.compatibility.status === 'update-needed' ? 'Update recommended' : d.compatibility.message}
                          </div>)}
                        {d.update_status && <div className="text-xs text-gray-500">{d.update_status}</div>}</td>
                      <td className="text-xs">{d.last_heartbeat ? formatDbDateTime(d.last_heartbeat) : 'never'}</td>
                      <td className="text-right">
                        <div className="flex justify-end gap-2">
                          {!d.approved && !!d.is_active && <button className="btn-secondary btn-sm" disabled={busyId === `device-${d.id}`} onClick={() => approveDevice(d)}>Approve</button>}
                          {!!d.is_active && missingAssignment(d)
                            ? <button className="btn-primary btn-sm" onClick={() => openEditDevice(d)}>Assign system</button>
                            : <button className="btn-ghost btn-sm" onClick={() => openEditDevice(d)}>Edit system</button>}
                          <button className="btn-ghost btn-sm" disabled={busyId === `device-${d.id}`} onClick={() => d.is_active
                            ? setConfirmAction({ title: 'Deactivate this PC?', message: `${d.system_number || d.hostname || d.device_id} will not be used for seating or exams until reactivated.`, label: 'Deactivate', run: () => toggleActive(d) })
                            : toggleActive(d)}>{d.is_active ? 'Deactivate' : 'Activate'}</button>
                          {!!d.is_active && d.online && <button className="btn-secondary btn-sm" onClick={async () => { try { const r = await api.post('/admin/releases/student-update', { device_id: d.device_id }); showToast(r.data.message); loadAll(); } catch (err) { showToast(apiErrorMessage(err), 'error'); } }}>Update</button>}
                          <button className="btn-ghost btn-sm text-red-700" onClick={() => setConfirmAction({ title: 'Delete this PC?', message: `Delete ${d.system_number || d.hostname || d.device_id}? It must register again before it can be used. Seating assignments for it may break.`, label: 'Delete', run: () => deleteDevice(d) })}>Delete</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'devices' && visibleDevices.length > DEVICE_PAGE_SIZE && (
            <div className="flex items-center justify-between text-sm text-gray-500">
              <span>Showing {(deviceSafePage - 1) * DEVICE_PAGE_SIZE + 1}–{(deviceSafePage - 1) * DEVICE_PAGE_SIZE + pagedDevices.length} of {visibleDevices.length} lab PCs · Page {deviceSafePage} of {deviceMaxPage}</span>
              <div className="flex gap-2">
                <button className="btn-secondary btn-sm" disabled={deviceSafePage <= 1} onClick={() => setDevicePage(deviceSafePage - 1)}>Previous</button>
                <button className="btn-secondary btn-sm" disabled={deviceSafePage >= deviceMaxPage} onClick={() => setDevicePage(deviceSafePage + 1)}>Next</button>
              </div>
            </div>
          )}

          {tab === 'releases' && (
            <div className="table-container">
              <table className="table">
                <thead>
                  <tr>
                    <th>Version</th>
                    <th>Filename</th>

                    <th>Approved</th>
                    <th>Uploaded</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {releases.length === 0 && <tr><td colSpan={5} className="py-10 text-center text-gray-400">No kiosk updates uploaded yet.</td></tr>}
                  {releases.map((r) => (
                    <tr key={r.id}>
                      <td className="font-medium">{r.version}</td>
                      <td className="text-xs">{r.filename}</td>

                      <td>
                        <span className={r.is_approved ? 'badge-success' : 'badge-neutral'}>{r.is_approved ? 'Approved' : 'Not approved'}</span>
                      </td>
                      <td className="text-xs">{formatDbDateTime(r.uploaded_at)}</td>
                      <td className="text-right">
                        <div className="flex justify-end gap-2">
                          <button className="btn-secondary btn-sm" disabled={busyId === `release-${r.id}`} onClick={() => r.is_approved
                            ? setConfirmAction({ title: 'Unapprove this release?', message: `Release ${r.version} will no longer be distributed to lab PCs.`, label: 'Unapprove', run: () => approveRelease(r, false) })
                            : approveRelease(r, true)}>{r.is_approved ? 'Unapprove' : 'Approve'}</button>
                          <button className="btn-ghost btn-sm text-red-700" onClick={() => setConfirmAction({ title: 'Delete this release?', message: `Delete release ${r.version} (${r.filename})? This cannot be undone.`, label: 'Delete', run: () => deleteRelease(r) })}>Delete</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'deployments' && (
            <div className="table-container">
              <table className="table">
                <thead>
                  <tr>
                    <th>Version</th>
                    <th>Status</th>
                    <th>Backup</th>
                    <th>Started</th>
                    <th>Finished</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {deployments.length === 0 && <tr><td colSpan={6} className="py-10 text-center text-gray-400">No deployments recorded yet.</td></tr>}
                  {deployments.map((d) => (
                    <tr key={d.id}>
                      <td className="font-medium">{d.version}</td>
                      <td>
                        <span className={d.status === 'healthy' ? 'badge-success' : d.status === 'failed' ? 'badge-danger' : 'badge-warning'}>{d.status}</span>
                      </td>
                      <td className="text-xs">{d.backup_ref || '—'}</td>
                      <td className="text-xs">{formatDbDateTime(d.started_at)}</td>
                      <td className="text-xs">{d.finished_at ? formatDbDateTime(d.finished_at) : '—'}</td>
                      <td className="text-right">
                        <div className="flex justify-end gap-2">
                          {d.status !== 'healthy' && <button className="btn-ghost btn-sm" onClick={() => markDeployment(d, 'healthy')}>Mark Healthy</button>}
                          {d.status !== 'failed' && <button className="btn-ghost btn-sm" onClick={() => markDeployment(d, 'failed')}>Mark Failed</button>}
                          <button className="btn-warning btn-sm" onClick={() => setConfirmAction({ title: 'Request rollback?', message: `Request rollback for deployment ${d.version}? Lab PCs may restart into the previous version.`, label: 'Request rollback', run: () => rollbackDeployment(d) })}>Rollback</button>
                        </div>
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
        <form onSubmit={uploadRelease} className="space-y-3">
          <div>
            <label className="label" htmlFor="kiosk-rel-version">Version</label>
            <input id="kiosk-rel-version" className="input" value={relForm.version} onChange={(e) => setRelForm({ ...relForm, version: e.target.value })} required placeholder="1.2.0" />
          </div>
          <div>
            <label className="label" htmlFor="kiosk-rel-file">Installer (.exe)</label>
            <input id="kiosk-rel-file" type="file" accept=".exe" onChange={(e) => setRelFile(e.target.files?.[0] || null)} required />
          </div>
          <div>
            <label className="label" htmlFor="kiosk-rel-notes">Notes</label>
            <textarea id="kiosk-rel-notes" className="input" value={relForm.notes} onChange={(e) => setRelForm({ ...relForm, notes: e.target.value })} />
          </div>
          <div className="flex justify-end gap-3">
            <button type="button" className="btn-ghost" onClick={() => setReleaseModal(false)}>Cancel</button>
            <button className="btn-primary" disabled={uploading}>{uploading ? 'Uploading…' : 'Upload'}</button>
          </div>
        </form>
      </Modal>

      <Modal open={deployModal} onClose={() => setDeployModal(false)} title="Record Deployment">
        <form onSubmit={createDeployment} className="space-y-3">
          <div>
            <label className="label" htmlFor="kiosk-dep-version">Version</label>
            <input id="kiosk-dep-version" className="input" value={depForm.version} onChange={(e) => setDepForm({ ...depForm, version: e.target.value })} required />
          </div>
          <div>
            <label className="label" htmlFor="kiosk-dep-notes">Release Notes</label>
            <textarea id="kiosk-dep-notes" className="input" value={depForm.release_notes} onChange={(e) => setDepForm({ ...depForm, release_notes: e.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor="kiosk-dep-file">Package (optional .zip)</label>
            <input id="kiosk-dep-file" type="file" accept=".zip" onChange={(e) => setDepFile(e.target.files?.[0] || null)} />
          </div>
          <div className="flex justify-end gap-3">
            <button type="button" className="btn-ghost" onClick={() => setDeployModal(false)}>Cancel</button>
            <button className="btn-primary" disabled={deploying}>{deploying ? 'Recording…' : 'Record'}</button>
          </div>
        </form>
      </Modal>
      <Modal open={!!editDevice} onClose={() => setEditDevice(null)} title={editDevice ? `${missingAssignment(editDevice) ? 'Assign system' : 'Edit system'} — ${pcName(editDevice)}` : ''}>
        <form onSubmit={saveEditDevice} className="space-y-3">
          {editDevice && missingAssignment(editDevice) && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              This PC is not counted for seating or exams until all three below are saved.
            </p>
          )}
          <div>
            <label className="label label-required" htmlFor="kiosk-edit-system">Permanent system number</label>
            <input id="kiosk-edit-system" className="input" placeholder="e.g. PC-001" value={editForm.system_number} onChange={(e) => setEditForm({ ...editForm, system_number: e.target.value })} />
            <p className="text-xs text-gray-400 mt-1">Shown to students and used in seating. Keep it unique per PC.</p>
          </div>
          <div>
            <label className="label" htmlFor="kiosk-edit-label">Label (optional)</label>
            <input id="kiosk-edit-label" className="input" placeholder="e.g. Near door" value={editForm.device_label} onChange={(e) => setEditForm({ ...editForm, device_label: e.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label label-required" htmlFor="kiosk-edit-row">Physical lab row</label>
              <input id="kiosk-edit-row" className="input" type="number" min={1} placeholder="e.g. 2" value={editForm.lab_row} onChange={(e) => setEditForm({ ...editForm, lab_row: e.target.value })} />
            </div>
            <div>
              <label className="label label-required" htmlFor="kiosk-edit-seat">Seat in row</label>
              <input id="kiosk-edit-seat" className="input" type="number" min={1} placeholder="e.g. 5" value={editForm.lab_seat} onChange={(e) => setEditForm({ ...editForm, lab_seat: e.target.value })} />
            </div>
          </div>
          <p className="text-xs text-gray-400">Normal seating assigns students in row → seat → system-number order.</p>
          {editError && <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200/30 rounded-lg px-3 py-2">{editError}</div>}
          <div className="flex justify-end gap-3">
            <button type="button" className="btn-ghost" onClick={() => setEditDevice(null)} disabled={editSaving}>Cancel</button>
            <button className="btn-primary" disabled={editSaving}>{editSaving ? 'Saving…' : editDevice && missingAssignment(editDevice) ? 'Assign system' : 'Save system'}</button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={!!confirmAction}
        title={confirmAction?.title || ''}
        message={confirmAction?.message || ''}
        confirmLabel={confirmAction?.label || 'Confirm'}
        onConfirm={async () => { const a = confirmAction; setConfirmAction(null); if (a) await a.run(); }}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
}
