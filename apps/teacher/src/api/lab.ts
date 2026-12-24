import axios from 'axios';
import api from './client';

// Defensive client for the lab-readiness backend add-ons.
//
// These endpoints may land separately from this UI, so every call here
// is written to degrade gracefully: a 404/501 (route not deployed yet)
// is reported as `available: false` instead of throwing, and payloads
// are normalised from the several shapes a backend might reasonably
// return. Nothing in this file invents data — unknown stays unknown.
//
// Assumed contract (documented for the backend work):
//   GET  /api/admin/lab-readiness/setup-check?exam_id=<id>
//        -> { ready?: boolean, checked_at?: string,
//             checks|items|results: [{ id|key, label|name,
//               status: 'pass'|'fail'|'warn'|..., detail|message,
//               hint|action }],
//             pc_health|pcs|devices?: [...], spares|spare_systems?: [...] }
//        POST with { exam_id } is tried once, on explicit user action
//        only, if GET answers 404/405 (a checker that runs on demand).

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'unknown';

export interface SetupCheckItem {
  id: string;
  label: string;
  status: CheckStatus;
  detail?: string;
  hint?: string;
}

export interface LabPc {
  id: string;
  label: string;
  online: boolean | null;
  flagged: boolean;
  detail?: string;
}

export interface SetupCheckResult {
  available: boolean;
  ready: boolean | null;
  checkedAt: string | null;
  items: SetupCheckItem[];
  pcs: LabPc[];
  spares: LabPc[];
  error?: string;
}

/** True when the backend simply does not have this route yet. */
export function isNotAvailable(err: unknown): boolean {
  if (!axios.isAxiosError(err)) return false;
  const status = err.response?.status;
  return status === 404 || status === 501;
}

function isMethodNotAllowed(err: unknown): boolean {
  return axios.isAxiosError(err) && err.response?.status === 405;
}

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : undefined;

function firstArray(obj: Record<string, unknown>, keys: string[]): unknown[] {
  for (const key of keys) {
    if (Array.isArray(obj[key])) return obj[key] as unknown[];
  }
  return [];
}

export function normaliseCheckStatus(raw: unknown): CheckStatus {
  if (raw === true) return 'pass';
  if (raw === false) return 'fail';
  const s = String(raw ?? '').toLowerCase();
  if (['pass', 'passed', 'ok', 'ready', 'green', 'success', 'healthy', 'available'].includes(s)) return 'pass';
  if (['warn', 'warning', 'amber', 'yellow', 'partial', 'degraded'].includes(s)) return 'warn';
  if (['fail', 'failed', 'error', 'red', 'blocked', 'missing', 'unavailable', 'critical'].includes(s)) return 'fail';
  return 'unknown';
}

function normalisePc(raw: unknown, index: number): LabPc {
  const r = asRecord(raw);
  const label =
    str(r.system_number) || str(r.label) || str(r.device_label) || str(r.hostname) ||
    str(r.name) || str(r.device_id) || `PC ${index + 1}`;
  const reasons = asArray(r.flag_reasons).map((x) => String(x)).filter(Boolean);
  // Online but missing system number/row/seat = not ready to use.
  // Only judge when the payload actually carries assignment fields,
  // so spare lists without layout data are not falsely flagged.
  const unassigned =
    typeof r.has_system_assignment === 'boolean' ? !r.has_system_assignment
    : ('lab_row' in r || 'lab_seat' in r) ? !(str(r.system_number) && r.lab_row && r.lab_seat)
    : r.system_number === null;
  if (unassigned) reasons.unshift('Not assigned — set system number, row and seat in Laboratory');
  const online =
    typeof r.online === 'boolean' ? r.online
    : typeof r.is_online === 'boolean' ? r.is_online
    : r.status ? ['online', 'ready', 'healthy', 'ok'].includes(String(r.status).toLowerCase())
    : null;
  return {
    id: String(r.id ?? r.device_id ?? label),
    label,
    online,
    flagged: Boolean(r.health_flagged ?? r.flagged) || unassigned || reasons.length > 0,
    detail:
      reasons.join(' · ') || str(r.detail) || str(r.health) ||
      (r.lab_row ? `Row ${r.lab_row}, Seat ${r.lab_seat ?? '-'}` : undefined),
  };
}

function normaliseSetupCheck(data: unknown): SetupCheckResult {
  const root = asRecord(data);
  const body = asRecord(root.data ?? root.setup_check ?? root.result ?? root);
  let rawItems = firstArray(body, ['checks', 'items', 'results', 'checklist']);
  // Also accept a map: { server: { status, detail }, kiosks: {...} }
  if (rawItems.length === 0 && body.checks && typeof body.checks === 'object') {
    rawItems = Object.entries(body.checks as Record<string, unknown>).map(([key, value]) => ({
      id: key,
      ...(typeof value === 'object' && value !== null ? (value as object) : { status: value }),
    }));
  }
  const items: SetupCheckItem[] = rawItems.map((raw, i) => {
    const r = asRecord(raw);
    return {
      id: String(r.id ?? r.key ?? i),
      label: str(r.label) || str(r.name) || str(r.title) || str(r.key) || `Check ${i + 1}`,
      status: normaliseCheckStatus(r.status ?? r.state ?? r.ok ?? r.passed ?? r.ready),
      detail: str(r.detail) || str(r.message) || str(r.description),
      hint: str(r.hint) || str(r.action) || str(r.fix) || str(r.remediation),
    };
  });
  const readyRaw = body.ready ?? body.ok ?? body.all_passed;
  return {
    available: true,
    ready: typeof readyRaw === 'boolean' ? readyRaw
      : items.length ? items.every((i) => i.status === 'pass' || i.status === 'warn')
      : null,
    checkedAt: str(body.checked_at) || str(body.checkedAt) || str(body.generated_at) || null,
    items,
    pcs: firstArray(body, ['pc_health', 'pcs', 'devices', 'systems']).map(normalisePc),
    spares: firstArray(body, ['spares', 'spare_systems', 'spare_devices', 'spareDevices']).map(normalisePc),
  };
}

const unavailableCheck = (error?: string): SetupCheckResult => ({
  available: false, ready: null, checkedAt: null, items: [], pcs: [], spares: [], error,
});

/**
 * Run the one-click setup checker. `allowPostFallback` must only be set
 * from an explicit button press, so merely opening the page never
 * creates a check run on a POST-only backend.
 */
export async function fetchSetupCheck(
  examId: number | null,
  allowPostFallback: boolean,
): Promise<SetupCheckResult> {
  try {
    const res = await api.get('/admin/lab-readiness/setup-check', {
      params: examId ? { exam_id: examId } : undefined,
    });
    return normaliseSetupCheck(res.data);
  } catch (err) {
    if ((isNotAvailable(err) || isMethodNotAllowed(err)) && allowPostFallback) {
      try {
        const res = await api.post('/admin/lab-readiness/setup-check', { exam_id: examId });
        return normaliseSetupCheck(res.data);
      } catch (postErr) {
        if (isNotAvailable(postErr) || isMethodNotAllowed(postErr)) return unavailableCheck();
        throw postErr;
      }
    }
    if (isNotAvailable(err) || isMethodNotAllowed(err)) return unavailableCheck();
    throw err;
  }
}
