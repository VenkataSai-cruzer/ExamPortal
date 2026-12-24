import type { Exam } from '../types';
import { parseDbTimestamp } from './dateTime';

export type ExamListRow = Exam & { created_at?: string; updated_at?: string };

// A title typed while drafting ("... (Draft)") must not contradict the
// live stage badge once the exam moves on — strip the stale suffix for
// display only; the stored title is untouched.
export function displayExamTitle(e: { title?: string; flow_state?: string | null }): string {
  const title = e.title || '';
  if ((e.flow_state || 'draft') === 'draft') return title;
  return title.replace(/\s*\(draft\)\s*$/i, '');
}

export const examStageLabel = (e: ExamListRow) => ({
  draft: 'Draft', seating_published: 'Seating published', kiosk_lobby: 'Kiosk lobby',
  live: 'Live', ended: 'Ended',
} as Record<string, string>)[e.flow_state || 'draft'] || 'Draft';

// Recency for pickers/defaults: when the exam was actually conducted
// (released_at is stamped at Start Exam), not when its draft was last
// edited — updated_at does not move on flow transitions. A draft's
// scheduled date is not conduct, so it never outranks a finished exam.
function recencyStamp(e: ExamListRow): number {
  const released = parseDbTimestamp(e.released_at)?.getTime();
  if (released) return released;
  if (e.flow_state === 'ended' && e.scheduled_date) {
    const scheduled = Date.parse(`${e.scheduled_date}T${e.scheduled_time || '00:00'}`);
    if (!Number.isNaN(scheduled)) return scheduled;
  }
  return parseDbTimestamp(e.updated_at)?.getTime()
    || parseDbTimestamp(e.created_at)?.getTime() || 0;
}

export function sortExamsByRecency<T extends ExamListRow>(list: T[]): T[] {
  return [...list].sort((a, b) => recencyStamp(b) - recencyStamp(a) || b.id - a.id);
}

// Results/Certificates open on the most recently conducted ended exam,
// never on whatever the API happened to list first (scheduled-date
// order puts a future draft ahead of the exam that just finished).
export function defaultResultsExamId(list: ExamListRow[]): string {
  const sorted = sortExamsByRecency(list);
  // Prefer the latest ended exam that actually has submissions, so the
  // page does not open on an empty 0-attempt exam when real results exist.
  const pick = sorted.find((e) => e.flow_state === 'ended' && (e.submitted_attempt_count ?? 0) > 0)
    || sorted.find((e) => e.flow_state === 'ended') || sorted[0];
  return String(pick?.id ?? '');
}

export function defaultCertificatesExamId(list: ExamListRow[]): string {
  const sorted = sortExamsByRecency(list);
  // Latest ended exam with certificate-eligible (passed, marking
  // complete) submissions first; practice exams are last choice.
  const pick = sorted.find((e) => e.flow_state === 'ended' && !e.is_practice && (e.certificate_eligible_count ?? 0) > 0)
    || sorted.find((e) => e.flow_state === 'ended' && !e.is_practice && (e.submitted_attempt_count ?? 0) > 0)
    || sorted.find((e) => e.flow_state === 'ended' && !e.is_practice)
    || sorted.find((e) => e.flow_state === 'ended') || sorted[0];
  return String(pick?.id ?? '');
}
