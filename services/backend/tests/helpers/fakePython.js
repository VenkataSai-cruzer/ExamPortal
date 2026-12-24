const fs = require('fs');
const path = require('path');

// A fake "python" for native-detector tests: answers the backend's
// interpreter probe and the detector --check, then, when spawned with
// --config-stdin, emits a heartbeat like the real detector and stays
// alive. Env knobs (inherited by the spawned process):
//   FAKE_PY_EXECUTABLE  probe executable (e.g. a WindowsApps stub path)
//   FAKE_PY_READY=0     --check reports not ready (exit 3)
//   FAKE_PY_COUNTER     file counting spawns; first spawn crashes (3)
//   FAKE_PY_CRASH=always  every spawn crashes (3)
function writeFakePython(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'fake-python');
  const script = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
if (args.includes('-c')) {
  console.log(JSON.stringify({
    executable: process.env.FAKE_PY_EXECUTABLE || '/fake/python3.12',
    version: [3, 12, 0],
  }));
  process.exit(0);
}
if (args.includes('--check')) {
  const ready = process.env.FAKE_PY_READY !== '0';
  console.log(JSON.stringify({
    python: '3.12.0', executable: '/fake/python3.12',
    python_supported: true, model: '/fake/yolox_tiny.onnx',
    model_exists: ready, model_ok: ready,
    numpy: ready ? '2.0.0' : null, opencv: ready ? '4.10.0' : null,
    ready,
  }));
  process.exit(ready ? 0 : 3);
}
if (args.includes('--config-stdin')) {
  let raw = '';
  process.stdin.on('data', (d) => { raw += d; });
  process.stdin.on('end', () => {
    const config = JSON.parse(raw.trim().split('\\n')[0]);
    const cam = (config.cameras || [])[0] || {};
    console.log('[detector] stream open (' + cam.url + ')');
    const heartbeat = () => console.log('[detector] heartbeat ' + JSON.stringify({
      slot: cam.slot || 1, name: cam.name || 'Camera 1', state: 'open',
      frames_processed: 42, fps_actual: 5, fps_target: config.fps || 5,
      person_count: 1, phone_count: 0,
      last_frame_at: Date.now() / 1000,
      last_detection_at: Date.now() / 1000,
      reconnects: 0, pending_events: 0, last_error: null,
      at: Date.now() / 1000,
    }));
    heartbeat();
    let spawns = 0;
    if (process.env.FAKE_PY_COUNTER) {
      try { spawns = Number(fs.readFileSync(process.env.FAKE_PY_COUNTER, 'utf8')) || 0; } catch (e) {}
      spawns += 1;
      fs.writeFileSync(process.env.FAKE_PY_COUNTER, String(spawns));
    }
    if (process.env.FAKE_PY_CRASH === 'always'
        || (process.env.FAKE_PY_COUNTER && spawns === 1)) {
      console.error('[detector] simulated crash');
      process.exit(3);
    }
    setInterval(heartbeat, 200);
  });
} else {
  process.exit(2);
}
`;
  fs.writeFileSync(file, script, { mode: 0o755 });
  return file;
}

module.exports = { writeFakePython };
