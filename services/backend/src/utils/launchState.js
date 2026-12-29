// Per-PC Start Kiosk launch state machine (real-time, honest counts).
//
// One START_KIOSK command row per PC carries its launch_state through:
//   queued -> sent -> received -> window_open -> loading -> lobby_ready
//                                                        \-> failed
// "Lobby" counts ONLY lobby_ready (presence confirmed on the assigned
// PC). A PC still loading is reported as loading, never as in-lobby —
// the old UI counted presence alone while the window was still on the
// connecting screen, so Teacher saw "1 in lobby" before it arrived.
//
// States are monotonic per command: a late/duplicate ack can never move
// a PC backwards (e.g. a re-acked 'received' after lobby_ready). A retry
// is a NEW command row, so it starts fresh at queued/sent.
const STATES = ['queued', 'sent', 'received', 'window_open', 'loading', 'lobby_ready', 'failed'];
const RANK = Object.fromEntries(STATES.map((s, i) => [s, i]));

// Batched dispatch: 30 PCs opening the lobby in the same instant is a
// thundering herd on one Teacher PC. 5 PCs every 400ms keeps the whole
// lab opening in ~2.4s while smoothing Teacher load.
const BATCH_SIZE = Math.max(1, Number(process.env.CBT_KIOSK_BATCH_SIZE) || 5);
const BATCH_MS = Math.max(0, Number(process.env.CBT_KIOSK_BATCH_MS ?? 400) || 0);

// Individual retry jitter: failed PCs retry alone, spread out, never
// in a synchronized wave. Deterministic per device so tests are stable.
function retryJitterMs(deviceId, attempt = 1) {
  let h = 0;
  const s = String(deviceId || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return (h % 3000) + attempt * 1000; // 1-6s spread
}

function setLaunchState(db, commandId, state, detail) {
  if (!commandId || !(state in RANK)) return false;
  const row = db.prepare('SELECT launch_state FROM device_commands WHERE id = ?').get(commandId);
  if (!row) return false;
  const cur = row.launch_state;
  // failed is terminal for this command unless already lobby_ready;
  // otherwise only move forward.
  if (cur === 'lobby_ready') return false;
  if (state !== 'failed' && cur && RANK[state] <= RANK[cur]) return false;
  db.prepare(`UPDATE device_commands SET launch_state = ?, launch_state_at = datetime('now'),
    launch_detail = COALESCE(?, launch_detail) WHERE id = ?`)
    .run(state, detail || null, commandId);
  return true;
}

// Latest START_KIOSK command for one PC in one exam, as launch status.
function pcLaunchStatus(db, examId, deviceId) {
  const cmd = db.prepare(`SELECT * FROM device_commands
    WHERE device_id = ? AND command = 'START_KIOSK'
    ORDER BY id DESC LIMIT 20`).all(deviceId)
    .find((c) => { try { return Number(JSON.parse(c.payload || '{}').examId) === Number(examId); } catch { return false; } });
  return cmd || null;
}

// Honest per-PC launch status for an exam: every seated PC, its state,
// seconds in that state, and counts that reconcile (ready+loading+
// failed+waiting = seated). Presence is the lobby_ready proof; a PC
// whose window opened but has no presence yet is 'loading'.
function launchStatusForExam(db, examId) {
  const plan = db.prepare(`SELECT id FROM seating_plans WHERE exam_id = ? AND status = 'locked'
    ORDER BY id DESC LIMIT 1`).get(examId);
  const seats = plan ? db.prepare(`
    SELECT sa.student_id, sa.device_id, s.admission_number,
      kd.system_number, kd.hostname, kd.last_heartbeat
    FROM seating_assignments sa JOIN students s ON s.id = sa.student_id
    LEFT JOIN kiosk_devices kd ON kd.device_id = sa.device_id
    WHERE sa.plan_id = ? ORDER BY kd.lab_row, kd.lab_seat, kd.system_number`).all(plan.id) : [];
  const presence = new Map(db.prepare(
    'SELECT student_id, status, confirmed_at, device_id FROM exam_presence WHERE exam_id = ?').all(examId)
    .map((r) => [r.student_id, r]));
  const { isPresenceForLaunch } = require('./presence');
  const now = Date.now();
  const pcs = seats.map((seat) => {
    const cmd = pcLaunchStatus(db, examId, seat.device_id);
    const pres = presence.get(seat.student_id);
    let state = cmd?.launch_state || 'waiting';
    // Presence confirmed on the assigned PC in THIS launch = lobby
    // really open, whatever the last ack said (ack may have been
    // lost). A confirmation from a previous launch or another PC is
    // stale: this PC is still loading until its lobby re-confirms.
    if (isPresenceForLaunch(pres, cmd, seat.device_id)) state = 'lobby_ready';
    else if (pres?.status === 'absent') state = 'absent';
    else if (state === 'window_open') state = 'loading';
    else if (cmd?.status === 'failed') state = 'failed';
    const since = cmd?.launch_state_at || cmd?.created_at;
    const secondsInState = since
      ? Math.max(0, Math.round((now - new Date(String(since).replace(' ', 'T') + 'Z').getTime()) / 1000))
      : null;
    // A PC stuck loading/sent past the bound is failed for the teacher,
    // with the reason, not silently "waiting" forever.
    let detail = cmd?.launch_detail || null;
    if (['sent', 'received', 'window_open', 'loading'].includes(state) && secondsInState > 50) {
      state = 'failed';
      detail = detail || 'Kiosk did not reach the lobby after automatic retries — check this PC.';
    }
    const online = require('./labDevices').isDeviceOnline(
      { last_heartbeat: seat.last_heartbeat });
    return {
      deviceId: seat.device_id, studentId: seat.student_id,
      online, ready: state === 'lobby_ready',
      admissionNumber: seat.admission_number,
      systemNumber: seat.system_number || null, hostname: seat.hostname || null,
      state, secondsInState, detail,
      commandId: cmd?.id || null,
      retry: (() => { try { return Number(JSON.parse(cmd?.payload || '{}').retry) || 0; } catch { return 0; } })(),
    };
  });
  const counts = { seated: pcs.length, lobbyReady: 0, ready: 0, online: 0, loading: 0, queued: 0, failed: 0, absent: 0, waiting: 0 };
  for (const pc of pcs) {
    if (pc.online) counts.online += 1;
    if (pc.state === 'lobby_ready') { counts.lobbyReady += 1; counts.ready += 1; }
    else if (['sent', 'received', 'window_open', 'loading'].includes(pc.state)) counts.loading += 1;
    else if (pc.state === 'queued') counts.queued += 1;
    else if (pc.state === 'failed') counts.failed += 1;
    else if (pc.state === 'absent') counts.absent += 1;
    else counts.waiting += 1;
  }
  return { examId: Number(examId), counts, pcs };
}

// Presence confirmed on the assigned PC is the lobby_ready proof.
function markLobbyReady(db, examId, deviceId) {
  const cmd = pcLaunchStatus(db, examId, deviceId);
  if (cmd) setLaunchState(db, cmd.id, 'lobby_ready');
}

module.exports = { STATES, BATCH_SIZE, BATCH_MS, retryJitterMs, setLaunchState, launchStatusForExam, markLobbyReady };
