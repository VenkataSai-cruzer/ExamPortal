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
  const [frigateConfigured, setFrigateConfigured] = useState(false);
  const [detection, setDetection] = useState<Detection | null>(null);
  const [native, setNative] = useState<NativeStatus | null>(null);
  const [testedPreview, setTestedPreview] = useState<Record<number, string>>({});
  const [expectedPeople, setExpectedPeople] = useState<number | null>(null);
  const [checklist, setChecklist] = useState<{ key: string; label: string; done: boolean }[]>([]);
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
      setFrigateConfigured(!!setup.data.frigateConfigured);
      setDetection(setup.data.detection || null);
      setNative(setup.data.native || null);
      setExpectedPeople(setup.data.expectedPeople);
      setChecklist(setup.data.checklist || []);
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

  return (
    <div className="page-section">
      <div className="page-header flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">CCTV</h1>
          <p className="page-subtitle">
            Two lab cameras, person/phone tracking, abnormal-movement alerts.
            Alerts are evidence for teacher review only — never automatic punishment.
          </p>
        </div>
        <span className={`${frigateConfigured ? 'badge-success' : 'badge-neutral'} max-w-full break-words text-left`}>
          {!loaded ? 'Checking detection…' : frigateConfigured ? (native?.running ? 'Detection ON — native, frames flowing' : 'Detection ON — Frigate connected') : native?.running ? 'Detector running — no frames yet' : 'Detection OFF'}
        </span>
      </div>

      {loadError && (
        <div className="card p-3 flex flex-wrap items-center justify-between gap-3 text-sm text-red-700 bg-red-50 border-red-200/30" role="alert">
          <span>Could not load CCTV setup: {loadError} Values below may be defaults, not saved settings.</span>
          <button className="btn-secondary btn-sm" onClick={load}>Try again</button>
        </div>
      )}

      <div className="card p-3">
        <div className="font-semibold text-gray-900 mb-2">Setup checklist</div>
        {checklist.length === 0 && <p className="text-sm text-gray-400">Checklist unavailable.</p>}
        <ul className="grid sm:grid-cols-2 gap-1 text-sm">
          {checklist.map((item) => (
            <li key={item.key} className={item.done ? 'text-emerald-700' : 'text-gray-500'}>
              {item.done ? '✓' : '○'} {item.label}
            </li>
          ))}
        </ul>
        {!frigateConfigured && (
          <p className="text-xs text-gray-500 mt-2">
            Press Start detection below. Mock alerts (Advanced) prove the
            alert pipeline at home without any camera.
          </p>
        )}
      </div>


      <div className={`card p-3 text-sm ${native?.health?.framesFlowing ? 'bg-emerald-50 text-emerald-900' : native?.running ? 'bg-amber-50 text-amber-900' : 'bg-blue-50 text-blue-900'}`} role="status">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="font-semibold">
              Detection{' '}
              {native?.health?.framesFlowing
                ? '(ON — frames flowing)'
                : native?.running
                  ? '(running — waiting for camera frames)'
                  : native?.nextRestartAt
                    ? '(crashed — auto-restarting)'
                    : '(stopped)'}
            </div>
            <p className="mt-1">
              Person / phone / movement detection runs on this PC.
              One-time setup: save Camera 1/2 and press Start detection
              once — after that, cameras and detection resume
              automatically every time Teacher opens. Stop is respected
              until you start it again.
              {native?.running && native.pid ? ` PID ${native.pid}.` : ''}
            </p>
            {native?.running && !native.health?.framesFlowing && (
              <p className="mt-1 font-medium">
                Camera offline — retrying automatically. No need to restart;
                detection resumes by itself when the camera comes back.
                Process is running but no frames yet — this is not detection yet.
                Check the phone/camera app is streaming, same Wi-Fi, the saved IP
                has not changed (hotspot IPs change), path is /video for IP Webcam,
                and Windows Firewall allows python.exe on Private networks.
              </p>
            )}
            {!native?.running && native?.lastExit && !native.lastExit.stoppedByTeacher && (
              <p className="mt-1 font-medium">
                Detector exited with code {native.lastExit.code ?? '?'}
                {native.lastExit.at ? ` at ${new Date(native.lastExit.at).toLocaleTimeString()}` : ''}
                {native.nextRestartAt
                  ? ` — auto-restarting at ${new Date(native.nextRestartAt).toLocaleTimeString()} (attempt ${native.restartCount || 1}).`
                  : '. Fix the error in the log below, then press Start.'}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2">
              Speed
              <select className="input w-32" value={settings.native_fps || 5}
                onChange={(e) => saveSettings({ native_fps: Number(e.target.value) })}>
                <option value={2}>2 fps (light CPU)</option>
                <option value={5}>5 fps (recommended)</option>
                <option value={10}>10 fps (heavy CPU)</option>
              </select>
            </label>
            {native?.running ? (
              <button className="btn-secondary" disabled={busy === 'native-stop'}
                onClick={() => nativeAction('stop')}>
                {busy === 'native-stop' ? 'Stopping…' : 'Stop detection'}
              </button>
            ) : (
              <button className="btn-primary" disabled={busy === 'native-start' || busy === 'native-setup' || native?.setup?.running || !!startBlocker}
                title={startBlocker || undefined}
                onClick={startDetection}>
                {native?.setup?.running || busy === 'native-setup' ? 'Setting up detection…'
                  : busy === 'native-start' ? 'Starting…' : 'Start detection'}
              </button>
            )}
          </div>
        </div>
        {!native?.running && startBlocker && (
          <p className="mt-2 font-medium" role="status">{startBlocker}</p>
        )}
        {native?.health && native.health.cameras.length > 0 && (
          <ul className="mt-2 grid sm:grid-cols-2 gap-1 text-xs">
            {native.health.cameras.map((cam) => (
              <li key={cam.slot} className="bg-white/60 rounded-lg px-2 py-1 break-words">
                <b>{cam.name || `Camera ${cam.slot}`}</b>: {cam.state}
                {cam.framesFlowing
                  ? ` · ${cam.fps_actual} fps · ${cam.person_count} person(s) now`
                    + (cam.phone_count ? ` · ${cam.phone_count} phone(s)` : '')
                    + ` · last frame ${cam.lastFrameAgeSeconds ?? '?'}s ago`
                  : cam.lastFrameAgeSeconds !== null
                    ? ` · no frames for ${cam.lastFrameAgeSeconds}s`
                    : ' · no frames yet'}
                {cam.lastDetectionAgeSeconds !== null
                  ? ` · last detection ${cam.lastDetectionAgeSeconds}s ago`
                  : ' · no detection yet'}
                {cam.reconnects ? ` · reconnects ${cam.reconnects}` : ''}
                {cam.last_error ? <span className="block">{cam.last_error}</span> : null}
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs mt-2 opacity-80">
          First Start sets everything up automatically on this PC — no
          terminal or manual steps. Accuracy honesty: small CPU model;
          phones at distance/under desks can be missed. Teacher review only.
        </p>
        {native?.setup && (native.setup.running || native.setup.logs.length > 0) && (
          <details className="mt-2" open={native.setup.running || native.setup.ok === false}>
            <summary className="cursor-pointer text-xs font-medium">
              {native.setup.running
                ? `Setting up detection — step ${native.setup.step?.current ?? 1} of ${native.setup.step?.total ?? 4}: ${native.setup.step?.label ?? 'Working'} (first time can take a few minutes)`
                : native.setup.ok ? 'Detection setup complete' : 'Detection setup failed — fix below, then press Start detection again'}
            </summary>
            {native.setup.ok === false && native.setup.error && (
              <p className="mt-1 text-xs font-medium" role="alert">{native.setup.error}</p>
            )}
            <pre className="mt-1 bg-gray-900 text-gray-100 rounded-lg px-3 py-2 overflow-x-auto text-xs whitespace-pre-wrap break-all">{native.setup.logs.join('\n')}</pre>
          </details>
        )}
        {native?.logs && native.logs.length > 0 && (
          <details className="mt-2" open={!native.running}>
            <summary className="cursor-pointer text-xs font-medium">
              Detector log (last {Math.min(native.logs.length, 30)} lines)
            </summary>
            <pre className="mt-1 bg-gray-900 text-gray-100 rounded-lg px-3 py-2 overflow-x-auto text-xs whitespace-pre-wrap break-all">
              {native.logs.join('\n')}
            </pre>
          </details>
        )}
      </div>

      <details className="card p-3">
        <summary className="font-semibold text-gray-900 cursor-pointer">Advanced: Frigate / Docker detection (optional)</summary>
      <div className={`mt-3 text-sm ${detection?.reachable ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}`} role="status">
        <div className="font-semibold">
          {detection?.reachable ? 'Detection is ON' : 'Detection is OFF'} — preview and detection are different
        </div>
        <p className="mt-1">{detection?.message || 'Checking Frigate detection service…'}</p>
        {!detection?.reachable && (
          <div className="mt-2 space-y-1">
            <p>Live preview below only shows video. Person/phone/movement detection runs in Frigate on the lab server:</p>
            <code className="block bg-gray-900 text-gray-100 rounded-lg px-3 py-2 overflow-x-auto">
              {detection?.startCommand || 'cd deployment/cctv && docker compose up -d'}
            </code>
            <p>{detection?.envHint || 'Set CBT_FRIGATE_URL=http://127.0.0.1:5000 in backend/.env and restart Proctify.'}
              {' '}Until then, use mock alerts to test pop-up/sound/Live Monitor. No detections are faked.</p>
            <ol className="list-decimal ml-5 space-y-1 mt-2">
              <li>Install <b>Docker Desktop</b> (free, docker.com/products/docker-desktop), start it, wait until it says running. Check: <code>docker --version</code></li>
              <li>Press <b>Download Frigate config</b> — generated from your saved Camera 1/2 (phone /video or RTSP). May contain camera passwords: do not share/commit.</li>
              <li>Run one command from the repo folder (installs config with backup, starts Frigate, health-checks it):</li>
            </ol>
            <code className="block bg-gray-900 text-gray-100 rounded-lg px-3 py-2 overflow-x-auto mt-1">
              {'.\\scripts\\start-cctv-detection.ps1 -ConfigFile "$env:USERPROFILE\\Downloads\\config.yml"'}
            </code>
            <p className="mt-1">Linux/Mint: <code>./scripts/start-cctv-detection.sh ~/Downloads/config.yml</code></p>
            <p>Then add <code>CBT_FRIGATE_URL=http://127.0.0.1:5000</code> to <code>backend/.env</code>, restart Proctify.
              This page polls every 5 seconds and flips to Detection ON automatically.
              CPU honesty: 1 phone camera at 5 fps is OK on a modern laptop; 2 cameras may lag without a Coral TPU / Intel iGPU.</p>
            <button className="btn-primary btn-sm mt-2" disabled={busy === 'frigate-config'} onClick={downloadFrigateConfig}>
              {busy === 'frigate-config' ? 'Preparing…' : 'Download Frigate config (from saved cameras)'}
            </button>
          </div>
        )}
      </div>
      </details>

      <div className="grid lg:grid-cols-2 gap-4">
        {[1, 2].map((slot) => (
          <div key={slot} className="card p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-gray-900">Camera {slot}</h2>
              <span className={slots[slot] && forms[slot].stream_url.trim() === (slots[slot]?.stream_url || '') && forms[slot].name.trim() === (slots[slot]?.name || '') && forms[slot].zone_preset === slots[slot]?.zone_preset ? 'badge-success' : 'badge-warning'}>
                {!slots[slot] ? 'Not set up' : forms[slot].stream_url.trim() === (slots[slot]?.stream_url || '') && forms[slot].name.trim() === (slots[slot]?.name || '') && forms[slot].zone_preset === slots[slot]?.zone_preset ? 'Saved' : 'Unsaved changes'}
              </span>
            </div>
            <CameraPreview
              title={forms[slot].name || `Camera ${slot}`}
              saved={slots[slot]}
              testedUrl={testedPreview[slot] || ''}
              detectionOn={frigateConfigured}
            />
            <div>
              <label className="label">Name</label>
              <input className="input" value={forms[slot].name}
                onChange={(e) => setForms({ ...forms, [slot]: { ...forms[slot], name: e.target.value } })} />
            </div>
            <div>
              <label className="label">Stream URL (RTSP lab camera or phone IP-webcam)</label>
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
                  {showUrl[slot] ? 'Hide URL' : 'Show URL'}
                </button>
              </div>
              <p className="text-xs text-gray-400 mt-1">
                Hidden by default so the camera address/username is not on screen.
                A password in the URL is stored encrypted and never shown back —
                re-saving without retyping it keeps the saved password. Same LAN/Wi-Fi only.
              </p>
            </div>
            <div>
              <label className="label">Zone preset (what this camera watches)</label>
              <select className="input" value={forms[slot].zone_preset}
                onChange={(e) => setForms({ ...forms, [slot]: { ...forms[slot], zone_preset: e.target.value } })}>
                {ZONES.map((z) => <option key={z.value} value={z.value}>{z.label} — {z.hint}</option>)}
              </select>
            </div>
            {testMsg[slot] && <p className="text-sm text-gray-600 bg-gray-50 rounded-lg px-3 py-2">{testMsg[slot]}</p>}
            <div className="flex gap-2">
              <button className="btn-secondary" disabled={!forms[slot].stream_url.trim() || busy === `test${slot}`}
                onClick={() => testSlot(slot)}>
                {busy === `test${slot}` ? 'Testing…' : 'Test connection'}
              </button>
              <button className="btn-primary" disabled={!forms[slot].stream_url.trim() || busy === `save${slot}`}
                onClick={() => saveSlot(slot)}>
                {busy === `save${slot}` ? 'Saving…' : `Save Camera ${slot}`}
              </button>
            </div>
          </div>
        ))}
      </div>

      <details className="card p-3">
        <summary className="font-semibold text-gray-900 cursor-pointer">
          Home test with your phone camera (do this before the lab)
        </summary>
        <div className="text-sm text-gray-600 mt-3 space-y-2">
          <p><b>Android:</b> install a free IP-webcam app (e.g. “IP Webcam”), start the server in the app,
            note the address it shows (like <code>http://192.168.1.50:8080</code>), then paste
            <code> http://192.168.1.50:8080/video</code> above as Camera 1 and press Test connection.</p>
          <p><b>iPhone:</b> install a free IP-camera app that shows an RTSP or MJPEG URL (e.g. “IP Camera Lite”),
            start streaming, paste the URL it shows above, and press Test connection.</p>
          <p>Phone and laptop must be on the <b>same Wi-Fi</b>. Keep the phone plugged in, screen awake,
            placed high in a corner like a lab camera. Full steps: <code>docs/HOME-CAMERA-TEST.md</code>.</p>
          <p>A phone proves reachability and the alert pipeline. Real person/phone detection:
            press <b>Start detection</b> above — the mock alerts below prove pop-up,
            sound, Live Monitor and snapshot flow without a camera.</p>
        </div>
      </details>

      <div className="card p-3 space-y-3">
        <h2 className="font-semibold text-gray-900">Alerts</h2>
        <div className="flex flex-wrap gap-6 text-sm text-gray-700">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={settings.popup_enabled}
              onChange={(e) => saveSettings({ popup_enabled: e.target.checked })} />
            Pop-up in Live Monitor
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={settings.native_auto_start !== false}
              onChange={(e) => saveSettings({ native_auto_start: e.target.checked })} />
            Start detection automatically when Teacher opens
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={settings.sound_enabled}
              onChange={(e) => saveSettings({ sound_enabled: e.target.checked })} />
            Sound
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
            <span className="text-xs text-gray-400">
              blank = seated students{expectedPeople !== null ? ` (now ${expectedPeople})` : ''}
              {settings.expected_people_override !== null ? ` · override ${settings.expected_people_override} saved` : ''}
            </span>
            {expectedError && <span role="alert" className="text-xs text-red-600">{expectedError}</span>}
          </div>
        </div>
        <details>
          <summary className="cursor-pointer text-sm font-medium text-gray-800">Advanced — test alerts (no camera needed)</summary>
          <div className="mt-2">
          <div className="flex flex-wrap gap-2">
            {MOCK_TYPES.map((m) => (
              <button key={m.type} className="btn-secondary btn-sm" disabled={busy === m.type}
                onClick={() => sendMock(m.type)}>
                {busy === m.type ? 'Sending…' : m.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-gray-400 mt-2">
            Mock alerts are labelled TEST below and in Live Monitor, with pop-up/sound if enabled. They are not real detections.
          </p>
          </div>
        </details>
      </div>

      <div className="card p-3">
        <h2 className="font-semibold text-gray-900 mb-2">Recent alerts</h2>
        {events.length === 0 ? (
          <p className="text-sm text-gray-400">No alerts yet. Send a mock alert above to test.</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {events.map((ev) => (
              <li key={ev.id} className="py-3 flex gap-3 items-start">
                <SnapshotThumb eventId={ev.id} />
                <div className="min-w-0 flex-1">
                  <div className={`text-sm font-medium break-words ${ev.acknowledged_at ? 'text-gray-400' : ev.source === 'mock' ? 'text-blue-800' : 'text-amber-800'}`}>
                    {ev.source === 'mock' && <span className="badge-primary mr-2">TEST</span>}
                    {ALERT_LABELS[ev.alert_type || ''] || ev.label}
                    {ev.source === 'mock' ? ' — mock test, not a real detection' : ''} · {ev.camera || 'camera'}
                    {ev.zone ? ` · zone: ${ev.zone}` : ''}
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
        <p className="text-xs text-gray-400 mt-2">
          Tracking follows people, not identities. Occlusion can merge boxes and a phone under a desk
          is invisible — always look before acting. No marks are deducted automatically.
        </p>
      </div>
    </div>
  );
}


// Live preview: saved cameras stream through the server (signed token,
// password never in browser); a just-tested unsaved phone URL previews
// directly. RTSP/Frigate previews refresh latest.jpg. Fullscreen for lab TV.
function CameraPreview({ title, saved, testedUrl, detectionOn }:
  { title: string; saved: CameraSlot | null; testedUrl: string; detectionOn: boolean }) {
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
    ? 'LIVE preview (tested, not saved yet)'
    : preview?.kind === 'frigate-snapshot'
      ? 'Preview — Frigate latest frame (refreshing)'
      : preview?.available
        ? 'LIVE preview'
        : saved
          ? 'No preview available'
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
              ? 'Keep the phone/camera app streaming on the same Wi-Fi/LAN, then Test connection again. For Android IP Webcam the video path is /video.'
              : preview?.note || 'Paste the stream URL, press Test connection, then Save — live video appears here.'}
          </p>
        </div>
      )}
      <div className="absolute top-2 left-2 flex flex-wrap gap-2">
        <span className="badge-neutral bg-black/70 text-white">{label}</span>
        <span className={detectionOn ? 'badge-success' : 'badge-warning'}>
          {detectionOn ? 'Detection ON' : 'Detection OFF'}
        </span>
      </div>
      <button type="button" className="btn-secondary btn-sm absolute bottom-2 right-2"
        onClick={() => boxRef.current?.requestFullscreen?.().catch(() => {})}>
        Fullscreen
      </button>
      {preview?.note && src && !failed && (
        <div className="absolute bottom-2 left-2 max-w-[70%] text-xs text-white bg-black/60 rounded px-2 py-1 break-words">
          {preview.note}
        </div>
      )}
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
