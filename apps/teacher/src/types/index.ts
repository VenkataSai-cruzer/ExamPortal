export interface Admin {
  id: number;
  username: string;
  role?: string;
  full_name: string;
  school_name: string;
  school_logo: string | null;
}

export interface Student {
  id: number;
  admission_number: string;
  surname: string;
  first_name: string;
  other_name: string | null;
  class_id: number | null;
  class_name?: string | null;
  password_reset?: boolean;
  active?: boolean;
  online?: boolean;
  has_session?: boolean;
  created_at?: string;
}

export interface ClassItem {
  id: number;
  name: string;
  canonical_code?: string;
  code?: string;
  aliases?: string[];
  student_count?: number;
  total_student_count?: number;
  question_count?: number;
}

export interface Subject {
  id: number;
  name: string;
  canonical_code?: string;
  code?: string;
  aliases?: string[];
}

export interface AcademicSession {
  id: number;
  name: string;
  term: string | null;
  is_active: boolean | number;
}

export interface Question {
  id: number;
  subject_id: number;
  subject_name?: string;
  class_id: number | null;
  class_name?: string | null;
  question_text: string;
  option_a: string;
  option_b: string;
  option_c: string;
  option_d: string;
  correct_option: 'A' | 'B' | 'C' | 'D';
  question_type?: 'mcq' | 'descriptive';
  model_answer?: string | null;
  difficulty: 'easy' | 'medium' | 'hard';
  created_at?: string;
}

export interface Exam {
  id: number;
  title: string;
  subject_id: number;
  subject_name?: string;
  class_id: number | null;
  class_name?: string | null;
  session_id: number | null;
  scheduled_date: string;
  scheduled_time: string;
  duration_minutes: number;
  num_questions: number;
  pass_mark_percent: number;
  shuffle_questions: boolean;
  shuffle_options: boolean;
  submitted_attempt_count?: number;
  certificate_eligible_count?: number;
  certificate_missing_count?: number;
  certificate_pending_marking_count?: number;
  seating_locked?: boolean;
  seated_count?: number;
  instructions: string | null;
  is_published: boolean;
  description?: string | null;
  negative_marking?: number;
  published_at: string | null;
  is_released?: boolean;
  released_at?: string | null;
  results_visibility?: 'immediate' | 'manual';
  results_published?: boolean;
  results_published_at?: string | null;
  pool_size?: number;
  attempt_count?: number;
  flow_state?: 'draft' | 'seating_published' | 'kiosk_lobby' | 'live' | 'ended';
  question_delivery?: 'same' | 'random';
  is_paused?: boolean;
  paused_at?: string | null;
  pause_reason?: string | null;
  is_practice?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface StudentExamListItem {
  id: number;
  title: string;
  subject_name: string;
  class_name: string | null;
  scheduled_date: string;
  scheduled_time: string;
  duration_minutes: number;
  num_questions: number;
  pass_mark_percent: number;
  instructions: string | null;
  is_released?: boolean;
  flow_state?: 'draft' | 'seating_published' | 'kiosk_lobby' | 'live' | 'ended';
  question_delivery?: 'same' | 'random';
  system_number?: string | null;
  lab_row?: number | null;
  lab_seat?: number | null;
  identity_status?: 'confirmed' | 'absent' | 'not_confirmed';
  identity_confirmed_at?: string | null;
  attempt_status: 'not_started' | 'in_progress' | 'submitted' | 'auto_submitted';
  attempt_id: number | null;
  can_resume: boolean;
  is_paused?: boolean;
  marking_status?: 'not_required' | 'pending' | 'complete';
  result: { score?: number; percentage?: number; passed?: boolean; markingPending?: boolean } | null;
}

export interface AttemptQuestion {
  id: number;
  question_text: string;
  question_type?: 'mcq' | 'descriptive';
  options: { key: 'A' | 'B' | 'C' | 'D'; text: string }[];
  selected_option: string | null;
  text_answer?: string;
  is_flagged: boolean;
  difficulty?: 'easy' | 'medium' | 'hard';
  locked?: boolean;
}

export interface AttemptSession {
  attemptId: number;
  examTitle: string;
  durationMinutes: number;
  expiresAt: string;
  paused?: boolean;
  pauseReason?: string | null;
  remainingSeconds?: number;
  startedAt: string;
  instructions: string | null;
  adaptive?: boolean;
  currentDifficulty?: 'easy' | 'medium' | 'hard';
  difficultyReached?: 'easy' | 'medium' | 'hard';
  totalQuestions?: number;
  answeredCount?: number;
  questions: AttemptQuestion[];
}

export interface ExamResult {
  score: number;
  totalQuestions: number;
  correctAnswers: number;
  wrongAnswers: number;
  skipped: number;
  percentage: number;
  passed: boolean;
  submittedAt: string;
}

export interface ActivityLogEntry {
  id: number;
  actor: string;
  action: string;
  details: string;
  ip_address: string;
  created_at: string;
}
