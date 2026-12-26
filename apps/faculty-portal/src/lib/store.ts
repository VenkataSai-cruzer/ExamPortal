// Local cache + Supabase sync.
//
// Every mutation writes the local cache immediately (portal keeps working
// offline / in demo mode) and, when signed in with Supabase configured,
// upserts/deletes the same row in its table scoped by faculty_id.
// Tables: classes, subjects, students, questions, exams (local exam_drafts),
// packages, results (+ profiles). See supabase/migrations at repo root.

import { supabase } from './supabase';
import type { PortalData } from './types';
import { emptyData, normalizeCode, parseAliases, uid } from './types';

export type TableName = keyof PortalData;

const cacheKey = (facultyId: string) => `proctify-faculty-portal:${facultyId}`;

export function loadLocal(facultyId: string): PortalData | null {
  try {
    const raw = localStorage.getItem(cacheKey(facultyId));
    if (!raw) return null;
    return { ...emptyData(), ...JSON.parse(raw) };
  } catch { return null; }
}

export function saveLocal(facultyId: string, data: PortalData): void {
  try { localStorage.setItem(cacheKey(facultyId), JSON.stringify(data)); } catch { /* quota */ }
}

/** Columns actually sent to Supabase per table (local-only fields dropped). */
function remoteRow(table: TableName, row: any): Record<string, any> {
  const base = { id: row.id, faculty_id: row.faculty_id };
  switch (table) {
    case 'classes': case 'subjects':
      return { ...base, code: row.code, name: row.name, aliases: row.aliases || [] };
    case 'students':
      return { ...base, registration_number: row.registration_number, name: row.name,
        class_id: row.class_id, class_code: row.class_code, active: row.active !== false };
    case 'questions':
      return { ...base, subject_id: row.subject_id, subject_code: row.subject_code,
        class_id: row.class_id, class_code: row.class_code,
        question_text: row.question_text, option_a: row.option_a, option_b: row.option_b,
        option_c: row.option_c, option_d: row.option_d,
        correct_answer: row.correct_answer, difficulty: row.difficulty, marks: row.marks };
    case 'exam_drafts':
      return { ...base, title: row.title, subject_id: row.subject_id, subject_code: row.subject_code,
        class_id: row.class_id, class_code: row.class_code,
        duration_minutes: row.duration_minutes,
        questions_per_student: row.questions_per_student,
        question_delivery: row.question_delivery, seating_mode: row.seating_mode,
        pass_mark_percent: row.pass_mark_percent, instructions: row.instructions,
        question_ids: row.question_ids || [], status: row.status };
    case 'packages':
      return { ...base, package_id: row.package_id, kind: row.kind,
        exam_draft_id: row.exam_draft_id, lab_pairing_id: row.lab_pairing_id || null,
        seating_mode: row.seating_mode || row.summary?.seating_mode || null,
        status: 'published', published_at: row.published_at || row.created_at,
        title: row.title,
        class_code: row.class_code, subject_code: row.subject_code,
        checksum: row.checksum, summary: row.summary, package: row.package,
        created_at: row.created_at };
    case 'results':
      return { ...base, package_id: row.package_id, exam_title: row.exam_title,
        class_code: row.class_code, subject_code: row.subject_code,
        summary: row.summary, attempts: row.attempts, package: row.package,
        verified: row.verified, created_at: row.created_at };
    default: return base;
  }
}

const TABLES: TableName[] = ['classes', 'subjects', 'students', 'questions', 'exam_drafts', 'packages', 'results'];
const REMOTE_TABLE: Record<TableName,string> = { classes:'classes', subjects:'subjects', students:'students', questions:'questions', exam_drafts:'exams', packages:'packages', results:'results' };

/** Fetch all of this faculty's rows. Throws with the first table error. */
export async function fetchRemote(facultyId: string): Promise<PortalData> {
  if (!supabase) throw new Error('Supabase is not configured.');
  const sb = supabase;
  const data = emptyData();
  await Promise.all(TABLES.map(async (table) => {
    const rows:any[]=[]; const page=1000;
    for(let from=0;;from+=page){
      const { data: chunk, error } = await sb.from(REMOTE_TABLE[table]).select('*').eq('faculty_id', facultyId).order('created_at',{ascending:true}).range(from,from+page-1);
      if (error) throw new Error(`${table}: ${error.message}`);
      rows.push(...(chunk||[])); if(!chunk || chunk.length<page) break;
    }
    (data as any)[table]=rows.map((r:any)=>normalizeRow(table,r));
  }));
  return data;
}

function normalizeRow(table: TableName, r: any): any {
  if (table === 'classes' || table === 'subjects') {
    return { ...r, code: normalizeCode(r.code), aliases: parseAliases(r.aliases) };
  }
  if (table === 'exam_drafts') return { ...r, question_ids: r.question_ids || [] };
  if (table === 'results') return { ...r, attempts: r.attempts || [] };
  return r;
}

export async function upsertRemote(table: TableName, row: any): Promise<void> {
  if (!supabase) return;
  const payload = remoteRow(table, row);
  const { error } = await supabase.from(REMOTE_TABLE[table])
    .upsert(payload, { onConflict: 'id' });
  if (!error) return;
  // Per-lab packages migration not applied yet: keep publishing working
  // (separate row per lab locally) instead of breaking Publish; lab
  // scoping activates as soon as 20261226000000_per_lab_packages runs.
  if (table === 'packages' && /lab_pairing_id/.test(error.message || '')) {
    const { lab_pairing_id, ...legacy } = payload;
    const retry = await supabase.from(REMOTE_TABLE[table])
      .upsert(legacy, { onConflict: 'id' });
    if (!retry.error) return;
    throw new Error(`${table}: ${retry.error.message}`);
  }
  throw new Error(`${table}: ${error.message}`);
}

export async function deleteRemote(table: TableName, id: string, facultyId: string): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.from(REMOTE_TABLE[table]).delete()
    .eq('id', id).eq('faculty_id', facultyId);
  if (error) throw new Error(`${table}: ${error.message}`);
}

/** Push a whole local dataset up (first login with existing local work). */
export async function pushAllRemote(data: PortalData): Promise<void> {
  if(!supabase) return;
  for (const table of TABLES) {
    const rows=(data as any)[table].map((r:any)=>remoteRow(table,r));
    for(let i=0;i<rows.length;i+=200){
      const chunk=rows.slice(i,i+200);
      const {error}=await supabase.from(REMOTE_TABLE[table]).upsert(chunk,{onConflict:'id'});
      if(error && table==='packages' && /lab_pairing_id/.test(error.message||'')){
        const legacy=chunk.map(({lab_pairing_id,...rest}:any)=>rest);
        const retry=await supabase.from(REMOTE_TABLE[table]).upsert(legacy,{onConflict:'id'});
        if(!retry.error) continue;
        throw new Error(`${table}: ${retry.error.message}`);
      }
      if(error) throw new Error(`${table}: ${error.message}`);
    }
  }
}

export const isEmptyData = (d: PortalData): boolean =>
  TABLES.every((t) => (d as any)[t].length === 0);

/** Small labelled sample so demo mode can publish a package immediately. */
export function seedDemoData(facultyId: string): PortalData {
  const cls = { id: uid(), faculty_id: facultyId, code: 'III-CSE-A', name: 'III CSE-A', aliases: ['3 CSE A'] };
  const sub = { id: uid(), faculty_id: facultyId, code: 'DATA-STRUCTURES', name: 'Data Structures', aliases: ['DSA'] };
  const students = [
    ['23A51A0501', 'Ananya Sharma'], ['23A51A0502', 'Rahul Verma'],
    ['23A51A0503', 'Priya Nair'], ['23A51A0504', 'Kiran Reddy'],
  ].map(([registration_number, name]) => ({
    id: uid(), faculty_id: facultyId, registration_number, name,
    class_id: cls.id, class_code: cls.code, active: true,
  }));
  const q = (question_text: string, a: string, b: string, c: string, d: string,
    correct_answer: 'A' | 'B' | 'C' | 'D', difficulty: 'easy' | 'medium' | 'hard') => ({
    id: uid(), faculty_id: facultyId, subject_id: sub.id, subject_code: sub.code,
    class_id: cls.id, class_code: cls.code, question_text,
    option_a: a, option_b: b, option_c: c, option_d: d,
    correct_answer, difficulty, marks: 1,
  });
  const questions = [
    q('Which data structure follows LIFO order?', 'Queue', 'Stack', 'Array', 'Graph', 'B', 'easy'),
    q('Time complexity of binary search on a sorted array?', 'O(n)', 'O(log n)', 'O(n log n)', 'O(1)', 'B', 'easy'),
    q('Which traversal visits root between left and right subtrees?', 'Preorder', 'Postorder', 'Inorder', 'Level order', 'C', 'medium'),
    q('A complete binary tree with n nodes has how many leaf nodes (approx)?', 'n/4', 'n/2', 'n-1', 'log n', 'B', 'hard'),
  ];
  return {
    ...emptyData(),
    classes: [cls], subjects: [sub], students, questions,
    exam_drafts: [{
      id: uid(), faculty_id: facultyId, title: 'DSA Unit Test 1 (demo)',
      subject_id: sub.id, subject_code: sub.code, class_id: cls.id, class_code: cls.code,
      duration_minutes: 30, questions_per_student: 4, question_delivery: 'same',
      seating_mode: 'normal', pass_mark_percent: 40,
      instructions: 'Answer all questions.', question_ids: [], status: 'draft',
    }],
  };
}
