import { useCallback, useEffect, useRef, useState } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import { useToast } from '../../context/ToastContext';
import { SkeletonRows } from '../../components/ui';

// Simplified CCTV: two lab cameras (or one phone at home), zone presets,
// teacher-review alerts. Detection itself runs in Frigate (deployment/cctv);
// the mock alert proves the whole pipeline without any camera.

interface CameraSlot {
  id: number; name: string; slot: number; zone_preset: string;
  stream_url: string; protocol: string; enabled: boolean;
  preview?: { available: boolean; kind: string; refreshMs: number; note: string;
    stream_url?: string; snapshot_url?: string };
}
interface Detection {
  configured: boolean; reachable: boolean; status: string; message: string;
  startCommand?: string; envHint?: string;
}
interface Settings {
  sound_enabled: boolean; popup_enabled: boolean;
  native_enabled?: boolean; native_auto_start?: boolean;
  expected_people_override: number | null; native_fps?: number;
}
interface NativeCameraHealth {
  slot: number; name: string; state: string; frames_processed: number;
  fps_actual: number; fps_target: number; person_count: number;
  phone_count: number; reconnects: number; last_error: string | null;
  lastFrameAgeSeconds: number | null; lastDetectionAgeSeconds: number | null;
  framesFlowing: boolean;
}
interface NativeStatus {
  running: boolean; stopping?: boolean; pid: number | null;
  startedAt: string | null;
  lastExit: { code: number | null; signal?: string | null; error?: string | null;
    stoppedByTeacher?: boolean; at?: string } | null;
  restartCount?: number; nextRestartAt?: string | null;
  modelExists: boolean;
  logs: string[];
  health?: { cameras: NativeCameraHealth[]; framesFlowing: boolean;
    personCount: number; lastFrameAt: string | null;
    lastDetectionAt: string | null; lastHeartbeatAt: string | null };
  setup?: { running: boolean; ok: boolean | null; error?: string | null; logs: string[];
    startedAt?: string | null; finishedAt?: string | null;
    step?: { current: number; total: number; label: string } | null };
  environment?: { ready: boolean; checking?: boolean; python: string | null; opencv: string | null;
    model_exists: boolean; error?: string };
}
interface CctvEvent {
  id: number; camera: string; label: string; alert_type: string | null;
  zone: string | null; detail: string | null; score: number | null;
  person_count: number | null; expected_people: number | null;
  acknowledged_at: string | null; created_at: string; source: string;
}

const ZONES = [
  { value: 'rows', label: 'Student rows', hint: 'Main view of seated students' },
  { value: 'door', label: 'Door / exit', hint: 'Standing / leaving proxy' },
  { value: 'teacher_desk', label: 'Teacher desk', hint: 'Movement near faculty desk' },
  { value: 'full_room', label: 'Full room', hint: 'Whole lab in one view' },
];

const ALERT_LABELS: Record<string, string> = {
  phone: 'Phone detected',
  person: 'Person detected',
  person_count_mismatch: 'Person count mismatch',
  standing_leaving: 'Standing / leaving (door zone)',
  wandering: 'Wandering (crossed zones)',
  teacher_desk: 'Teacher-desk movement',
  object: 'CCTV detection',
};

const MOCK_TYPES = [
  { type: 'phone', label: 'Mock: phone' },
  { type: 'person_count_mismatch', label: 'Mock: count mismatch' },
  { type: 'standing_leaving', label: 'Mock: standing/leaving' },
  { type: 'wandering', label: 'Mock: wandering' },
];

export default function CCTV() {
  const { showToast } = useToast();
  const [slots, setSlots] = useState<Record<number, CameraSlot | null>>({ 1: null, 2: null });
  const [settings, setSettings] = useState<Settings>({ sound_enabled: true, popup_enabled: true, expected_people_override: null });
  const [detection, setDetection] = useState<Detection | null>(null);
  const [native, setNative] = useState<NativeStatus | null>(null);
  const [testedPreview, setTestedPreview] = useState<Record<number, string>>({});
  const [expectedPeople, setExpectedPeople] = useState<number | null>(null);
  const [events, setEvents] = useState<CctvEvent[]>([]);
  const [forms, setForms] = useState<Record<number, { name: string; stream_url: string; zone_preset: string }>>({
    1: { name: 'Camera 1', stream_url: '', zone_preset: 'rows' },
    2: { name: 'Camera 2', stream_url: '', zone_preset: 'door' },
  });
  const [busy, setBusy] = useState('');
  const [testMsg, setTestMsg] = useState<Record<number, string>>({});
  const [loadError, setLoadError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [expectedInput, setExpectedInput] = useState('');
  const [showUrl, setShowUrl] = useState<Record<number, boolean>>({});
  const [expectedError, setExpectedError] = useState('');
  const [startAfterSetup, setStartAfterSetup] = useState(false);
  const setupClickedAt = useRef(0);

  const loadInFlight = useRef(false);
  const load = useCallback(async () => {
    if (loadInFlight.current) return; // 5s poll must not stack requests
    loadInFlight.current = true;
    try {
      const [setup, ev] = await Promise.all([
        api.get('/cctv/setup'),
        api.get('/cctv/events?limit=30'),
      ]);
      setSlots(setup.data.cameras);
      setSettings(setup.data.settings);
      setDetection(setup.data.detection || null);
      setNative(setup.data.native || null);
      setExpectedPeople(setup.data.expectedPeople);
      setEvents(ev.data.events || []);
      setLoadError('');
      setLoaded(true);
      setForms((prev) => {
        const next = { ...prev };
        for (const slot of [1, 2]) {
          const cam = setup.data.cameras[slot];
          if (cam && !prev[slot].stream_url) {
            next[slot] = { name: cam.name, stream_url: cam.stream_url, zone_preset: cam.zone_preset };
          }
        }
        return next;
      });
    } catch (err) {
      // Do not present defaults as real state (e.g. "Frigate not connected").
      setLoadError(apiErrorMessage(err));
    } finally { loadInFlight.current = false; }
  }, []);

  useEffect(() => {
    document.title = 'CCTV · Proctify';
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  const urlError = (slot: number): string => {
    const url = forms[slot].stream_url.trim();
    if (!url) return 'Enter the camera stream URL.';
    if (!/^(rtsp|https?):\/\/\S+$/i.test(url)) return 'URL must start with rtsp://, http:// or https:// and contain no spaces.';
    if (!forms[slot].name.trim()) return 'Give the camera a name.';
    return '';
  };

  const saveSlot = async (slot: number) => {
    const invalid = urlError(slot);
    if (invalid) { setTestMsg((m) => ({ ...m, [slot]: invalid })); return; }
    setBusy(`save${slot}`);
    try {
      const res = await api.put(`/cctv/setup/${slot}`, { ...forms[slot], name: forms[slot].name.trim(), stream_url: forms[slot].stream_url.trim() });
      showToast(res.data.message);
      setTestedPreview((m) => ({ ...m, [slot]: '' }));
      load();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally { setBusy(''); }
  };

  const testSlot = async (slot: number) => {
    const invalid = urlError(slot);
    if (invalid) { setTestMsg((m) => ({ ...m, [slot]: invalid })); return; }
    setBusy(`test${slot}`);
    setTestMsg((m) => ({ ...m, [slot]: 'Testing…' }));
    try {
      const res = await api.post('/cctv/test-url', { stream_url: forms[slot].stream_url.trim() });
      setTestMsg((m) => ({ ...m, [slot]: res.data.message || res.data.status }));
      if (res.data.previewable && res.data.preview_path) {
        try {
          const u = new URL(forms[slot].stream_url.trim());
          u.username = ''; u.password = '';
          u.pathname = res.data.preview_path; u.search = '';
          setTestedPreview((m) => ({ ...m, [slot]: u.toString() }));
        } catch { /* saved preview still works via server proxy */ }
      } else {
        setTestedPreview((m) => ({ ...m, [slot]: '' }));
      }
    } catch (err) {
      setTestMsg((m) => ({ ...m, [slot]: apiErrorMessage(err) }));
    } finally { setBusy(''); }
  };

  const saveSettings = async (patch: Partial<Settings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    try {
      const res = await api.put('/cctv/settings', patch);
      setSettings(res.data.settings);
      setExpectedPeople(res.data.expectedPeople);
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
      load();
    }
  };

  // One button: Start detection. If setup is needed it runs first
  // (automatic, no terminal/Python steps) and detection starts itself
  // when setup finishes. Stop is the only other state.
  const startDetection = async () => {
    if (!native?.environment?.ready) {
      setupClickedAt.current = Date.now();
      setStartAfterSetup(true);
      await nativeAction('setup');
    } else {
      await nativeAction('start');
    }
  };
  useEffect(() => {
    if (!startAfterSetup || !native) return;
    if (native.setup?.running) return;
    if (native.setup && native.setup.ok === false
      && native.setup.finishedAt
      && Date.parse(native.setup.finishedAt) >= setupClickedAt.current) {
      setStartAfterSetup(false); return;
    }
    if (native.environment?.ready && !native.running) {
      setStartAfterSetup(false);
      nativeAction('start');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startAfterSetup, native?.setup?.running, native?.setup?.ok, native?.environment?.ready, native?.running]);

  const nativeAction = async (action: 'start' | 'stop' | 'setup') => {
    setBusy(`native-${action}`);
    try {
      const res = await api.post(`/cctv/native/${action}`);
      showToast(res.data.message);
      load();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
      load();
    } finally { setBusy(''); }
  };

  const sendMock = async (type: string) => {
    setBusy(type);
    try {
      const res = await api.post('/cctv/mock-event', { type });
      showToast(res.data.message);
      load();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally { setBusy(''); }
  };

  const downloadFrigateConfig = async () => {
    setBusy('frigate-config');
    try {
      const res = await api.get('/cctv/frigate-config', { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url; a.download = 'config.yml'; a.click();
      URL.revokeObjectURL(url);
      showToast('Frigate config downloaded. It may contain camera passwords — do not share or commit it.');
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally { setBusy(''); }
  };

  const acknowledge = async (id: number) => {
    if (busy) return;
    setBusy(`ack-${id}`);
    try {
      await api.post(`/cctv/events/${id}/acknowledge`);
      showToast('Alert marked as reviewed.');
      load();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally { setBusy(''); }
  };

  const saveExpectedPeople = async () => {
    const raw = expectedInput.trim();
    if (raw !== '' && (!/^\d+$/.test(raw) || Number(raw) > 500)) {
      setExpectedError('Enter a whole number between 0 and 500, or leave blank for automatic.');
      return;
    }
    setExpectedError('');
    await saveSettings({ expected_people_override: raw === '' ? null : Number(raw) });
    showToast(raw === '' ? 'Expected people set to automatic (seated students).' : `Expected people set to ${raw}.`);
  };


  const hasSavedCamera = !!(slots[1] || slots[2]);
  const startBlocker = !hasSavedCamera
    ? 'Save Camera 1 (or Camera 2) below first, then press Start detection.'
    : '';

  if (!loaded) {
    return (
      <div className="page-section">
        <div className="page-header">
          <h1 className="page-title">CCTV</h1>
          <p className="page-subtitle">Loading camera and detection setup…</p>
        </div>
        {loadError ? (
          <div className="card p-3 flex flex-wrap items-center justify-between gap-3 text-sm text-red-700 bg-red-50 border-red-200/30" role="alert">
            <span>Could not load CCTV setup: {loadError}</span>
            <button className="btn-secondary btn-sm" onClick={load}>Try again</button>
          </div>
        ) : (
          <SkeletonRows rows={4} />
        )}
      </div>
    );
  }

  const framesFlowing = !!native?.health?.framesFlowing;
  const setupRunning = !!native?.setup?.running;
  const personCount = typeof native?.health?.personCount === 'number' ? native.health.personCount : null;
  const statusText = setupRunning
    ? `Setting up detection — step ${native?.setup?.step?.current ?? 1} of ${native?.setup?.step?.total ?? 4}: ${native?.setup?.step?.label ?? 'Working'}`
    : framesFlowing
      ? 'Detection ON — frames flowing'
      : native?.running
        ? 'Camera offline — retrying automatically'
        : native?.nextRestartAt
          ? 'Detection restarting…'
          : 'Detection OFF';
  const statusDetail = setupRunning
    ? 'First setup can take a few minutes.'
    : framesFlowing
      ? `${personCount === null ? 'person count not reported' : `${personCount} person(s) now`}${expectedPeople !== null ? ` · expected ${expectedPeople}` : ''}`
      : native?.running
        ? 'Check the camera is streaming on the same network.'
        : !hasSavedCamera
          ? 'Save a camera below to start.'
          : native?.setup?.ok === false && native.setup.error
            ? native.setup.error
            : !native?.running && native?.lastExit && !native.lastExit.stoppedByTeacher
              ? `Detector stopped (code ${native.lastExit.code ?? '?'}). Press Start detection.`
              : '';
  const unreviewed = events.filter((e) => !e.acknowledged_at).length;

  return (
    <div className="page-section">
      <div className="page-header flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">CCTV</h1>
          <p className="page-subtitle" role="status">
            <span className={framesFlowing ? 'text-emerald-700 font-medium' : 'font-medium'}>{statusText}</span>
            {statusDetail ? ` · ${statusDetail}` : ''}
          </p>
        </div>
        {native?.running ? (
          <button className="btn-secondary" disabled={busy === 'native-stop'}
            onClick={() => nativeAction('stop')}>
            {busy === 'native-stop' ? 'Stopping…' : 'Stop detection'}
          </button>
        ) : (
          <button className="btn-primary" disabled={busy === 'native-start' || busy === 'native-setup' || setupRunning || !!startBlocker}
            title={startBlocker || undefined}
            onClick={startDetection}>
            {setupRunning || busy === 'native-setup' ? 'Setting up…'
              : busy === 'native-start' ? 'Starting…' : 'Start detection'}
          </button>
        )}
      </div>

      {loadError && (
        <div className="card p-3 flex flex-wrap items-center justify-between gap-3 text-sm text-red-700 bg-red-50 border-red-200/30" role="alert">
          <span>Could not load CCTV: {loadError}</span>
          <button className="btn-secondary btn-sm" onClick={load}>Try again</button>
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-4">
        {[1, 2].map((slot) => {
          const health = native?.health?.cameras.find((c) => c.slot === slot);
          const savedClean = !!slots[slot]
            && forms[slot].stream_url.trim() === (slots[slot]?.stream_url || '')
            && forms[slot].name.trim() === (slots[slot]?.name || '')
            && forms[slot].zone_preset === slots[slot]?.zone_preset;
          return (
          <div key={slot} className="card p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-gray-900">{forms[slot].name || `Camera ${slot}`}</h2>
              <span className={savedClean ? 'badge-success' : 'badge-warning'}>
                {!slots[slot] ? 'Not set up' : savedClean ? 'Saved' : 'Unsaved changes'}
              </span>
            </div>
            <CameraPreview
              title={forms[slot].name || `Camera ${slot}`}
              saved={slots[slot]}
              testedUrl={testedPreview[slot] || ''}
            />
            {health && (
              <p className="text-xs text-gray-500">
                {health.framesFlowing
                  ? `${health.person_count} person(s)${health.phone_count ? ` · ${health.phone_count} phone(s)` : ''} · last frame ${health.lastFrameAgeSeconds ?? '?'}s ago`
                  : health.lastFrameAgeSeconds !== null
                    ? `No frames for ${health.lastFrameAgeSeconds}s`
                    : 'No frames yet'}
                {health.last_error ? ` · ${health.last_error}` : ''}
              </p>
            )}
            <details open={!slots[slot] || !savedClean}>
              <summary className="cursor-pointer text-sm font-medium text-gray-800">
                {slots[slot] ? 'Camera settings' : 'Add camera'}
              </summary>
              <div className="mt-3 space-y-3">
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="label">Name</label>
                    <input className="input" value={forms[slot].name}
                      onChange={(e) => setForms({ ...forms, [slot]: { ...forms[slot], name: e.target.value } })} />
                  </div>
                  <div>
                    <label className="label">Watches</label>
                    <select className="input" value={forms[slot].zone_preset}
                      onChange={(e) => setForms({ ...forms, [slot]: { ...forms[slot], zone_preset: e.target.value } })}>
                      {ZONES.map((z) => <option key={z.value} value={z.value}>{z.label}</option>)}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="label">Stream URL</label>
                  <div className="flex gap-2">
                    <input className="input min-w-0 flex-1" value={forms[slot].stream_url}
                      type={showUrl[slot] ? 'text' : 'password'}
                      autoComplete="off" spellCheck={false}
                      aria-label={`Camera ${slot} stream URL (hidden by default)`}
                      placeholder={slot === 1 ? 'rtsp://camera-ip:554/Streaming/Channels/102' : 'http://192.168.1.50:8080/video'}
                      onChange={(e) => { setForms({ ...forms, [slot]: { ...forms[slot], stream_url: e.target.value } }); setTestedPreview((m) => ({ ...m, [slot]: '' })); }} />
                    <button type="button" className="btn-secondary shrink-0"
                      aria-pressed={!!showUrl[slot]}
                      onClick={() => setShowUrl((m) => ({ ...m, [slot]: !m[slot] }))}>
                      {showUrl[slot] ? 'Hide' : 'Show'}
                    </button>
                  </div>
                </div>
                {testMsg[slot] && <p className="text-sm text-gray-600 bg-gray-50 rounded-lg px-3 py-2">{testMsg[slot]}</p>}
                <div className="flex gap-2">
                  <button className="btn-secondary" disabled={!forms[slot].stream_url.trim() || busy === `test${slot}`}
                    onClick={() => testSlot(slot)}>
                    {busy === `test${slot}` ? 'Testing…' : 'Test'}
                  </button>
                  <button className="btn-primary" disabled={!forms[slot].stream_url.trim() || busy === `save${slot}`}
                    onClick={() => saveSlot(slot)}>
                    {busy === `save${slot}` ? 'Saving…' : 'Save'}
                  </button>
                </div>
              </div>
            </details>
          </div>
          );
        })}
      </div>

      <div className="card p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold text-gray-900">Alerts{unreviewed ? ` (${unreviewed} to review)` : ''}</h2>
          <span className="text-xs text-gray-400">Teacher review only — no automatic punishment.</span>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-gray-700">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={settings.popup_enabled}
              onChange={(e) => saveSettings({ popup_enabled: e.target.checked })} />
            Pop-up in Live Monitor
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={settings.sound_enabled}
              onChange={(e) => saveSettings({ sound_enabled: e.target.checked })} />
            Sound
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={settings.native_auto_start !== false}
              onChange={(e) => saveSettings({ native_auto_start: e.target.checked })} />
            Start automatically when Teacher opens
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2">
              Expected people
              <input type="number" min={0} max={500} className="input w-24"
                value={expectedInput}
                placeholder={settings.expected_people_override !== null ? String(settings.expected_people_override) : expectedPeople !== null ? String(expectedPeople) : 'auto'}
                onChange={(e) => { setExpectedInput(e.target.value); setExpectedError(''); }}
                onKeyDown={(e) => { if (e.key === 'Enter') saveExpectedPeople(); }} />
            </label>
            <button className="btn-secondary btn-sm" onClick={saveExpectedPeople}>Save</button>
            {expectedError && <span role="alert" className="text-xs text-red-600">{expectedError}</span>}
          </div>
        </div>
        {events.length === 0 ? (
          <p className="text-sm text-gray-400">No alerts yet.</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {events.map((ev) => (
              <li key={ev.id} className="py-3 flex gap-3 items-start">
                <SnapshotThumb eventId={ev.id} />
                <div className="min-w-0 flex-1">
                  <div className={`text-sm font-medium break-words ${ev.acknowledged_at ? 'text-gray-400' : ev.source === 'mock' ? 'text-blue-800' : 'text-amber-800'}`}>
                    {ev.source === 'mock' && <span className="badge-primary mr-2">TEST</span>}
                    {ALERT_LABELS[ev.alert_type || ''] || ev.label} · {ev.camera || 'camera'}
                    {ev.score != null ? ` · ${Math.round(ev.score * 100)}%` : ''}
                  </div>
                  <div className="text-xs text-gray-500 mt-0.5 break-words">
                    {ev.detail || ''}
                    {ev.alert_type === 'person_count_mismatch'
                      ? ` Saw ${ev.person_count}, expected ${ev.expected_people}.` : ''}
                    {' '}{new Date(ev.created_at.replace(' ', 'T') + 'Z').toLocaleString()}
                  </div>
                </div>
                {!ev.acknowledged_at && (
                  <button className="btn-ghost btn-sm shrink-0" disabled={busy === `ack-${ev.id}`} onClick={() => acknowledge(ev.id)}>
                    {busy === `ack-${ev.id}` ? 'Saving…' : 'Reviewed'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <details className="card p-3">
        <summary className="font-semibold text-gray-900 cursor-pointer">Advanced</summary>
        <div className="mt-3 space-y-4 text-sm text-gray-600">
          <label className="flex items-center gap-2">
            Detection speed
            <select className="input w-44" value={settings.native_fps || 5}
              onChange={(e) => saveSettings({ native_fps: Number(e.target.value) })}>
              <option value={2}>2 fps (light CPU)</option>
              <option value={5}>5 fps (recommended)</option>
              <option value={10}>10 fps (heavy CPU)</option>
            </select>
          </label>

          <div>
            <div className="font-medium text-gray-800 mb-2">Test alerts (no camera needed)</div>
            <div className="flex flex-wrap gap-2">
              {MOCK_TYPES.map((m) => (
                <button key={m.type} className="btn-secondary btn-sm" disabled={busy === m.type}
                  onClick={() => sendMock(m.type)}>
                  {busy === m.type ? 'Sending…' : m.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="font-medium text-gray-800 mb-1">Home test with a phone camera</div>
            <p>Android “IP Webcam”: start the server in the app, paste <code>http://&lt;phone-ip&gt;:8080/video</code> as Camera 1, press Test. Phone and this PC on the same Wi-Fi, phone plugged in and placed high like a lab camera.</p>
          </div>

          {native?.setup && native.setup.logs.length > 0 && (
            <details open={native.setup.ok === false}>
              <summary className="cursor-pointer font-medium text-gray-800">
                {native.setup.ok ? 'Setup log' : 'Setup failed — log'}
              </summary>
              {native.setup.ok === false && native.setup.error && (
                <p className="mt-1 font-medium" role="alert">{native.setup.error}</p>
              )}
              <pre className="mt-1 bg-gray-900 text-gray-100 rounded-lg px-3 py-2 overflow-x-auto text-xs whitespace-pre-wrap break-all">{native.setup.logs.join('\n')}</pre>
            </details>
          )}
          {native?.logs && native.logs.length > 0 && (
            <details>
              <summary className="cursor-pointer font-medium text-gray-800">
                Detector log{native.pid ? ` (PID ${native.pid})` : ''}
              </summary>
              <pre className="mt-1 bg-gray-900 text-gray-100 rounded-lg px-3 py-2 overflow-x-auto text-xs whitespace-pre-wrap break-all">
                {native.logs.join('\n')}
              </pre>
            </details>
          )}

          <details>
            <summary className="cursor-pointer font-medium text-gray-800">Frigate / Docker detection (optional)</summary>
            <div className="mt-2 space-y-2">
              <p>{detection?.message || 'Checking Frigate…'}</p>
              {!detection?.reachable && (
                <>
                  <code className="block bg-gray-900 text-gray-100 rounded-lg px-3 py-2 overflow-x-auto">
                    {detection?.startCommand || 'cd deployment/cctv && docker compose up -d'}
                  </code>
                  <p>{detection?.envHint || 'Set CBT_FRIGATE_URL=http://127.0.0.1:5000 in backend/.env and restart Proctify.'}</p>
                  <button className="btn-secondary btn-sm" disabled={busy === 'frigate-config'} onClick={downloadFrigateConfig}>
                    {busy === 'frigate-config' ? 'Preparing…' : 'Download Frigate config'}
                  </button>
                </>
              )}
            </div>
          </details>

          <p className="text-xs text-gray-400">
            Small CPU model: phones at distance or under desks can be missed, and occlusion can merge people. Always look before acting.
          </p>
        </div>
      </details>
    </div>
  );
}


// Live preview: saved cameras stream through the server (signed token,
// password never in browser); a just-tested unsaved phone URL previews
// directly. RTSP/Frigate previews refresh latest.jpg. Fullscreen for lab TV.
function CameraPreview({ title, saved, testedUrl }:
  { title: string; saved: CameraSlot | null; testedUrl: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const preview = saved?.preview;
  const refreshMs = preview?.refreshMs || 0;
  useEffect(() => { setFailed(false); }, [saved?.id, saved?.stream_url, testedUrl]);
  useEffect(() => {
    if (!refreshMs) return;
    const t = setInterval(() => setTick((v) => v + 1), refreshMs);
    return () => clearInterval(t);
  }, [refreshMs]);
  const src = testedUrl
    ? testedUrl
    : preview?.available
      ? (refreshMs && preview.snapshot_url
          ? `${preview.snapshot_url}&t=${tick}`
          : preview.stream_url || '')
      : '';
  const label = testedUrl
    ? 'Preview (not saved yet)'
    : preview?.available
      ? 'Live'
      : saved
        ? 'No preview'
        : 'No camera saved yet';
  return (
    <div ref={boxRef} className="relative rounded-xl bg-gray-900 overflow-hidden aspect-video">
      {src && !failed ? (
        <img src={src} alt={`${title} live preview`}
          className="absolute inset-0 h-full w-full object-contain bg-black"
          onError={() => setFailed(true)} />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-4">
          <div className="text-gray-100 font-semibold">{failed ? 'Preview could not load' : label}</div>
          <p className="text-gray-400 text-sm mt-1 max-w-md">
            {failed
              ? 'Camera not reachable. Check it is streaming on the same network, then press Test.'
              : 'Add the stream URL below and press Save.'}
          </p>
        </div>
      )}
      {(src && !failed) && (
        <span className="badge-neutral bg-black/70 text-white absolute top-2 left-2">{label}</span>
      )}
      <button type="button" className="btn-secondary btn-sm absolute bottom-2 right-2"
        onClick={() => boxRef.current?.requestFullscreen?.().catch(() => {})}>
        Fullscreen
      </button>
    </div>
  );
}

// Snapshot needs the admin token, so fetch as a blob instead of a plain img src.
function SnapshotThumb({ eventId }: { eventId: number }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let url = '';
    api.get(`/cctv/events/${eventId}/snapshot`, { responseType: 'blob' })
      .then((res) => { url = URL.createObjectURL(res.data); setSrc(url); })
      .catch(() => {});
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [eventId]);
  return src
    ? <img src={src} alt="Alert snapshot" width={128} height={72} className="rounded-lg bg-gray-900 object-cover shrink-0 max-w-[32vw] h-auto" />
    : <div className="rounded-lg bg-gray-900 shrink-0 max-w-[32vw]" style={{ width: 128, height: 72 }} />;
}
