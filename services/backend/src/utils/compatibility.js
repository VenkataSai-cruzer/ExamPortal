'use strict';
/* Teacher <-> Student compatibility handshake.
 *
 * Teacher and Student Kiosk release independently (teacher-vX /
 * student-vX tags), so "same version number" is no longer the rule.
 * Compatibility is decided by the wire PROTOCOL version the student
 * agent reports at register/heartbeat, plus a minimum student app
 * version floor:
 *
 *   protocol missing        -> 'update-needed' (legacy beta agent that
 *                              predates the handshake; still allowed,
 *                              faculty told to update that PC)
 *   protocol < MIN          -> 'too-old'  (blocked from exams)
 *   protocol > MAX          -> 'too-new'  (blocked; update Teacher)
 *   student version < floor -> 'too-old'  (blocked)
 *   otherwise               -> 'compatible'
 *
 * Bump PROTOCOL_VERSION only when the agent<->backend wire contract
 * changes incompatibly, and widen MIN/MAX deliberately: a Teacher
 * should keep accepting at least the previous student protocol so a
 * lab never has to update every PC on the same day.
 */
const PROTOCOL_VERSION = 1;
const MIN_STUDENT_PROTOCOL = 1;
const MAX_STUDENT_PROTOCOL = 1;
const MIN_STUDENT_VERSION = '0.1.0-beta.1';

function parseVersion(v) {
  const m = String(v || '').trim().replace(/^v/, '')
    .match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || null };
}

// Semver-ish compare: core first; a release outranks its prereleases;
// prerelease identifiers compare numerically when both numeric.
function compareVersions(a, b) {
  const pa = parseVersion(a); const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) if (pa.core[i] !== pb.core[i]) return pa.core[i] < pb.core[i] ? -1 : 1;
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === null) return 1;
  if (pb.pre === null) return -1;
  const as = pa.pre.split('.'); const bs = pb.pre.split('.');
  for (let i = 0; i < Math.max(as.length, bs.length); i++) {
    if (as[i] === undefined) return -1;
    if (bs[i] === undefined) return 1;
    const na = /^\d+$/.test(as[i]); const nb = /^\d+$/.test(bs[i]);
    if (na && nb) { if (Number(as[i]) !== Number(bs[i])) return Number(as[i]) < Number(bs[i]) ? -1 : 1; }
    else if (as[i] !== bs[i]) return as[i] < bs[i] ? -1 : 1;
  }
  return 0;
}

function teacherVersion() {
  try { return require('../../package.json').version; } catch (_) { return 'unknown'; }
}

/**
 * @param {{app_version?:string, protocol_version?:number|string|null}} student
 * @returns {{status:string, allowed:boolean, message:string,
 *   teacher_version:string, student_version:string|null,
 *   protocol_version:number|null, teacher_protocol:number,
 *   min_student_version:string}}
 */
function evaluateStudent(student) {
  const version = (student && student.app_version) || null;
  const rawProto = student ? student.protocol_version : null;
  const protocol = rawProto === null || rawProto === undefined || rawProto === ''
    ? null : Number(rawProto);
  const base = {
    teacher_version: teacherVersion(),
    student_version: version,
    protocol_version: Number.isFinite(protocol) ? protocol : null,
    teacher_protocol: PROTOCOL_VERSION,
    min_student_version: MIN_STUDENT_VERSION,
  };
  if (protocol !== null && Number.isFinite(protocol) && protocol > MAX_STUDENT_PROTOCOL) {
    return { ...base, status: 'too-new', allowed: false,
      message: `Student Kiosk ${version || ''} is newer than this Teacher understands. Update Proctify Teacher on the lab PC, then this PC can join exams.`.trim() };
  }
  if (protocol !== null && Number.isFinite(protocol) && protocol < MIN_STUDENT_PROTOCOL) {
    return { ...base, status: 'too-old', allowed: false,
      message: `Student Kiosk ${version || ''} is too old for this Teacher. Update Student Kiosk on this PC, then it can join exams.`.trim() };
  }
  const cmp = version ? compareVersions(version, MIN_STUDENT_VERSION) : null;
  if (cmp !== null && cmp < 0) {
    return { ...base, status: 'too-old', allowed: false,
      message: `Student Kiosk ${version} is below the minimum supported ${MIN_STUDENT_VERSION}. Update Student Kiosk on this PC.` };
  }
  if (protocol === null || !Number.isFinite(protocol)) {
    return { ...base, status: 'update-needed', allowed: true,
      message: 'This PC runs an older Student Kiosk without a compatibility handshake. It can join exams; update it when convenient.' };
  }
  return { ...base, status: 'compatible', allowed: true,
    message: `Student Kiosk ${version || ''} is compatible with this Teacher.`.trim() };
}

module.exports = {
  PROTOCOL_VERSION, MIN_STUDENT_PROTOCOL, MAX_STUDENT_PROTOCOL,
  MIN_STUDENT_VERSION, parseVersion, compareVersions, evaluateStudent,
};
