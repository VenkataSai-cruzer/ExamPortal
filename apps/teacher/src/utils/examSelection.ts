import type { Exam } from '../types';
import { parseDbTimestamp } from './dateTime';

export type ExamListRow = Exam & { created_at?: string; updated_at?: string };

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
  return String((sorted.find((e) => e.flow_state === 'ended') || sorted[0])?.id ?? '');
}

export function defaultCertificatesExamId(list: ExamListRow[]): string {
  const sorted = sortExamsByRecency(list);
  // Practice exams never get certificates, so they are last choice.
  const pick = sorted.find((e) => e.flow_state === 'ended' && !e.is_practice)
    || sorted.find((e) => e.flow_state === 'ended') || sorted[0];
  return String(pick?.id ?? '');
}
