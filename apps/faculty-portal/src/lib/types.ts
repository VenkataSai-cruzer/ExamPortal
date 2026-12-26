// Shared shapes for the Faculty Portal. Every row carries faculty_id so
// Supabase RLS (and the local cache) can scope data to its owner.

export interface FacultyProfile {
  id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
}

/** Canonical registry entry (class or subject): code is selected, never free-typed downstream. */
export interface RegistryRow {
  id: string;
  faculty_id: string;
  code: string;
  name: string;
  aliases: string[];
  updated_at?: string;
}
export type ClassRow = RegistryRow;
export type SubjectRow = RegistryRow;

export interface StudentRow {
  id: string;
  faculty_id: string;
  registration_number: string;
  name: string;
  class_id: string | null;
  class_code: string;
  active: boolean;
  updated_at?: string;
}

export type Difficulty = 'easy' | 'medium' | 'hard';

export interface QuestionRow {
  id: string;
  faculty_id: string;
  subject_id: string | null;
  subject_code: string;
  class_id: string | null;
  class_code: string;
  question_text: string;
  option_a: string;
  option_b: string;
  option_c: string;
  option_d: string;
  correct_answer: 'A' | 'B' | 'C' | 'D';
  difficulty: Difficulty;
  marks: number;
  updated_at?: string;
}

/** Teacher language: Normal = roll-number order, Toast = random in the lab. */
export type SeatingChoice = 'normal' | 'toast';

export interface ExamDraft {
  id: string;
  faculty_id: string;
  title: string;
  subject_id: string | null;
  subject_code: string;
  class_id: string | null;
  class_code: string;
  duration_minutes: number;
  questions_per_student: number;
  question_delivery: 'same' | 'random';
  seating_mode: SeatingChoice;
  pass_mark_percent: number;
  instructions: string;
  /** Empty = every question matching subject (+class when set). */
  question_ids: string[];
  status: 'draft' | 'published';
  updated_at?: string;
}

export interface PackageRow {
  id: string;
  faculty_id: string;
  package_id: string;
  kind: 'exam';
  exam_draft_id: string | null;
  /** Lab pairing this package was sealed for (per-lab row). */
  lab_pairing_id?: string | null;
  lab_name?: string | null;
  seating_mode?: string | null;
  published_at?: string;
  title: string;
  class_code: string;
  subject_code: string;
  checksum: string;
  summary: Record<string, unknown>;
  /** Full signed proctify-sync-v1 package JSON. */
  package: Record<string, any>;
  created_at: string;
}

export interface ResultAttempt {
  admission_number: string;
  name: string;
  score: number | null;
  total: number | null;
  percentage: number | null;
  passed: boolean | null;
  status: string;
  submitted_at: string;
}

export interface ResultRow {
  id: string;
  faculty_id: string;
  package_id: string;
  exam_title: string;
  class_code: string;
  subject_code: string;
  summary: Record<string, unknown>;
  attempts: ResultAttempt[];
  /** Full signed results package as received from the lab. */
  package: Record<string, any>;
  verified: string;
  created_at: string;
}

export interface PortalData {
  classes: ClassRow[];
  subjects: SubjectRow[];
  students: StudentRow[];
  questions: QuestionRow[];
  exam_drafts: ExamDraft[];
  packages: PackageRow[];
  results: ResultRow[];
}

export const emptyData = (): PortalData => ({
  classes: [], subjects: [], students: [], questions: [],
  exam_drafts: [], packages: [], results: [],
});

export const uid = (): string =>
  (crypto as any).randomUUID ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });

export const normalizeCode = (v: string): string =>
  String(v || '').trim().toUpperCase().replace(/\s+/g, '-');

export const parseAliases = (v: string | string[] | null | undefined): string[] =>
  Array.isArray(v) ? v.map((a) => String(a).trim()).filter(Boolean)
    : String(v || '').split(',').map((a) => a.trim()).filter(Boolean);
