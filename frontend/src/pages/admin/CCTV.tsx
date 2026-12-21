import { useEffect, useState, FormEvent } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import Modal from '../../components/Modal';
import { useToast } from '../../context/ToastContext';

interface Camera {
  id: number;
  name: string;
  hall: string | null;
  protocol: 'mjpeg' | 'snapshot' | 'hls' | 'webrtc' | 'rtsp' | 'onvif';
  host: string;
  port: number | null;
  path: string | null;
  username: string | null;
  has_password: boolean;
  bridge_url: string | null;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

const emptyForm = {
  name: '', hall: '', protocol: 'mjpeg', host: '', port: '', path: '', username: '', password: '', bridge_url: '', enabled: true,
};

export default function CCTV() {
  const { showToast } = useToast();
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [testingId, setTestingId] = useState<number | null>(null);
  const [testResult, setTestResult] = useState<Record<number, string>>({});
  const [aiEvents, setAiEvents] = useState<any[]>([]);
  const [frigateConfigured, setFrigateConfigured] = useState(false);

  useEffect(() => {
    const loadEvents = () => {
      api.get('/cctv/events?limit=30')
        .then((res) => { setAiEvents(res.data.events || []); setFrigateConfigured(!!res.data.frigateConfigured); })
        .catch(() => {});
    };
    loadEvents();
    const t = setInterval(loadEvents, 5000);
    return () => clearInterval(t);
  }, []);

  const load = () => {
    setLoading(true);
    api.get('/cctv').then((res) => setCameras(res.data.cameras)).finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, []);

  const openAdd = () => {
    setEditingId(null);
    setForm(emptyForm);
    setError('');
    setModalOpen(true);
  };

  const openEdit = (c: Camera) => {
    setEditingId(c.id);
    setForm({
      name: c.name,
      hall: c.hall || '',
      protocol: c.protocol,
      host: c.host,
      port: c.port ? String(c.port) : '',
      path: c.path || '',
      username: c.username || '',
      password: '',
      bridge_url: c.bridge_url || '',
      enabled: c.enabled,
    });
    setError('');
    setModalOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const payload: any = {
        name: form.name,
        hall: form.hall || null,
        protocol: form.protocol,
        host: form.host,
        port: form.port ? Number(form.port) : null,
        path: form.path || null,
        username: form.username || null,
        bridge_url: form.bridge_url || null,
        enabled: form.enabled,
      };
      if (form.password) payload.password = form.password;
      if (editingId) {
        await api.put(`/cctv/${editingId}`, payload);
        showToast('Camera updated.');
      } else {
        await api.post('/cctv', payload);
        showToast('Camera added.');
      }
      setModalOpen(false);
      load();
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (c: Camera) => {
    if (!confirm(`Delete camera "${c.name}"?`)) return;
    try {
      await api.delete(`/cctv/${c.id}`);
      showToast('Camera deleted.');
      if (selectedId === c.id) setSelectedId(null);
      load();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  const handleTest = async (c: Camera) => {
    setTestingId(c.id);
    try {
      const res = await api.post(`/cctv/${c.id}/test`);
      setTestResult((prev) => ({ ...prev, [c.id]: res.data.ok ? 'Online' : (res.data.message || res.data.status || 'Offline') }));
    } catch (err) {
      setTestResult((prev) => ({ ...prev, [c.id]: 'Error' }));
    } finally {
      setTestingId(null);
    }
  };

  const toggleEnabled = async (c: Camera) => {
    try {
      await api.put(`/cctv/${c.id}`, { enabled: !c.enabled });
      load();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  const selected = cameras.find((c) => c.id === selectedId) || null;

  const halls = Array.from(new Set(cameras.map((c) => c.hall || 'Unassigned')));

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">CCTV Monitoring</h1>
          <p className="page-subtitle">Staff-only examination hall camera feeds (LAN).</p>
        </div>
        <button className="btn-primary" onClick={openAdd}>Add Camera</button>
      </div>

      <div className="card p-4">
        <div className="flex items-center justify-between mb-2">
          <div className="font-semibold text-slate-900">AI Detection Alerts</div>
          <span className={`badge ${frigateConfigured ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
            {frigateConfigured ? 'Frigate connected' : 'Frigate not configured'}
          </span>
        </div>
        {!frigateConfigured && (
          <p className="text-xs text-slate-500 mb-2">
            Run the Frigate sidecar (deployment/cctv) and set CBT_FRIGATE_URL to detect people and cell phones on the lab cameras.
          </p>
        )}
        {aiEvents.length === 0 ? (
          <div className="text-sm text-slate-400">No detections yet.</div>
        ) : (
          <ul className="divide-y divide-slate-100 max-h-56 overflow-auto">
            {aiEvents.map((ev) => (
              <li key={ev.id} className="py-2 flex items-center justify-between text-sm">
                <span className={ev.label === 'cell phone' ? 'text-red-600 font-medium' : 'text-slate-700'}>
                  {ev.label === 'cell phone' ? '📱 Cell phone' : ev.label} · {ev.camera || 'camera'}
                  {ev.score != null ? ` · ${Math.round(ev.score * 100)}%` : ''}
                </span>
                <span className="text-xs text-slate-400">{new Date(ev.created_at.replace(' ', 'T') + 'Z').toLocaleTimeString()}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="grid lg:grid-cols-[320px_1fr] gap-5">
        <div className="card p-4 space-y-3 max-h-[70vh] overflow-auto">
          {loading ? (
            <div className="text-slate-400 text-sm">Loading…</div>
          ) : cameras.length === 0 ? (
            <div className="text-slate-400 text-sm">No cameras configured. Add one to begin.</div>
          ) : (
            halls.map((hall) => (
              <div key={hall} className="space-y-2">
                <div className="text-xs font-semibold text-slate-500 uppercase tracking-wide">{hall}</div>
                {cameras.filter((c) => (c.hall || 'Unassigned') === hall).map((c) => (
                  <div
                    key={c.id}
                    className={`p-3 rounded-lg border cursor-pointer transition-colors ${selectedId === c.id ? 'border-brand-500 bg-brand-50' : 'border-slate-200 hover:bg-slate-50'}`}
                    onClick={() => setSelectedId(c.id)}
                  >
                    <div className="flex items-center justify-between">
                      <div className="font-medium text-slate-800 text-sm truncate">{c.name}</div>
                      <span className={`badge ${c.enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                        {c.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 mt-1">{c.protocol.toUpperCase()} · {c.host}</div>
                    {testResult[c.id] && (
                      <div className="text-xs mt-1 text-slate-500">Test: {testResult[c.id]}</div>
                    )}
                    <div className="flex gap-2 mt-2">
                      <button className="btn-ghost text-xs !px-2 !py-1" onClick={(e) => { e.stopPropagation(); handleTest(c); }} disabled={testingId === c.id}>
                        {testingId === c.id ? 'Testing…' : 'Test'}
                      </button>
                      <button className="btn-ghost text-xs !px-2 !py-1" onClick={(e) => { e.stopPropagation(); toggleEnabled(c); }}>
                        {c.enabled ? 'Disable' : 'Enable'}
                      </button>
                      <button className="btn-ghost text-xs !px-2 !py-1" onClick={(e) => { e.stopPropagation(); openEdit(c); }}>Edit</button>
                      <button className="btn-ghost text-xs !px-2 !py-1 text-red-600" onClick={(e) => { e.stopPropagation(); handleDelete(c); }}>Delete</button>
                    </div>
                  </div>
                ))}
              </div>
            ))
          )}
        </div>

        <div className="card p-5 min-h-[400px] flex flex-col">
          {!selected ? (
            <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">Select a camera to view its feed.</div>
          ) : !selected.enabled ? (
            <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">Camera is disabled.</div>
          ) : selected.protocol === 'mjpeg' || selected.protocol === 'snapshot' ? (
            <>
              <div className="flex items-center justify-between mb-3">
                <div>
                  <div className="font-semibold text-slate-900">{selected.name}</div>
                  <div className="text-xs text-slate-500">{selected.hall || 'Unassigned'} · {selected.host}</div>
                </div>
                <button className="btn-ghost text-xs" onClick={() => setSelectedId(selected.id)}>Refresh</button>
              </div>
              <div className="flex-1 bg-slate-900 rounded-lg overflow-hidden flex items-center justify-center">
                <img
                  key={selectedId}
                  src={`/api/cctv/${selected.id}/stream`}
                  alt={selected.name}
                  className="max-w-full max-h-full"
                  onError={(e) => { (e.target as HTMLImageElement).alt = 'Feed unavailable'; }}
                />
              </div>
              <p className="text-xs text-slate-400 mt-2">Feed proxied through the server. Credentials are not exposed to the browser.</p>
            </>
          ) : selected.bridge_url ? (
            <>
              <div className="flex items-center justify-between mb-3">
                <div>
                  <div className="font-semibold text-slate-900">{selected.name}</div>
                  <div className="text-xs text-slate-500">{selected.hall || 'Unassigned'} · {selected.protocol.toUpperCase()}</div>
                </div>
              </div>
              <div className="flex-1 bg-slate-900 rounded-lg overflow-hidden flex items-center justify-center">
                <video src={selected.bridge_url} autoPlay muted playsInline controls className="max-w-full max-h-full" />
              </div>
              <p className="text-xs text-slate-400 mt-2">Using configured LAN bridge URL ({selected.protocol}).</p>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-slate-400 text-sm text-center px-6">
              {selected.protocol.toUpperCase()} cameras require a browser-compatible bridge (e.g., MediaMTX) on the LAN. Configure a Bridge URL for this camera, or switch to MJPEG/snapshot.
            </div>
          )}
        </div>
      </div>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editingId ? 'Edit Camera' : 'Add Camera'} size="lg">
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Camera Name</label>
              <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
            </div>
            <div>
              <label className="label">Examination Hall</label>
              <input className="input" value={form.hall} onChange={(e) => setForm({ ...form, hall: e.target.value })} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Protocol</label>
              <select className="input" value={form.protocol} onChange={(e) => setForm({ ...form, protocol: e.target.value as any })}>
                <option value="mjpeg">MJPEG (HTTP)</option>
                <option value="snapshot">Snapshot (JPEG)</option>
                <option value="hls">HLS (bridge)</option>
                <option value="webrtc">WebRTC (bridge)</option>
                <option value="rtsp">RTSP (requires bridge)</option>
                <option value="onvif">ONVIF (requires bridge)</option>
              </select>
            </div>
            <div>
              <label className="label">Host (LAN IP/hostname)</label>
              <input className="input" value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} required placeholder="192.168.1.50" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Port (optional)</label>
              <input type="number" className="input" value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value })} />
            </div>
            <div>
              <label className="label">Path (optional)</label>
              <input className="input" value={form.path} onChange={(e) => setForm({ ...form, path: e.target.value })} placeholder="/video.mjpg" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Username (optional)</label>
              <input className="input" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
            </div>
            <div>
              <label className="label">Password (optional)</label>
              <input type="password" className="input" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder={editingId ? 'Leave blank to keep' : ''} />
            </div>
          </div>
          <div>
            <label className="label">Bridge URL (for HLS/WebRTC/RTSP)</label>
            <input className="input" value={form.bridge_url} onChange={(e) => setForm({ ...form, bridge_url: e.target.value })} placeholder="http://192.168.1.10:8888/cam1/index.m3u8" />
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} className="rounded border-slate-300" />
            Enabled
          </label>
          <p className="text-xs text-slate-500 bg-slate-50 rounded-lg px-3 py-2">
            Only private LAN addresses are allowed. Credentials are stored server-side and never returned to the browser.
          </p>
          {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</div>}
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" className="btn-ghost" onClick={() => setModalOpen(false)}>Cancel</button>
            <button className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save Camera'}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}