// Signed exam packages: proctify-sync-v1, verified by the lab backend
// (services/backend/src/services/hybridSync.js).
//
//   checksum   = SHA-256 hex of canonical(payload)
//   signature  = HMAC-SHA256(packageKey, canonical({ ...payload, checksum }))
//                base64url, signature_alg = "HMAC-SHA256"
//   answer key = HMAC-STREAM-V1 encrypt-then-MAC (never plaintext):
//                block i = HMAC(key, "proctify-stream:" || iv || String(i))
//                tag     = HMAC(key, "proctify-tag:" || iv || cipher)
//
// The package key is auto-generated when a lab pairing is created and
// stored in lab_pairings.package_key (owner-only via RLS). The portal
// fetches the selected lab's key automatically to sign in Publish and to
// verify results; the paired lab fetches the same key itself. Faculty
// never see, type, generate, or copy it, it is not in the lab setup
// block, and it is never inside a package.

import type { ClassRow, ExamDraft, QuestionRow, StudentRow, SubjectRow } from './types';
import { uid } from './types';

const enc = new TextEncoder();
const dec = new TextDecoder();

export function canonical(v: any): string {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort()
      .map((k) => JSON.stringify(k) + ':' + canonical(v[k] === undefined ? null : v[k]))
      .join(',') + '}';
  }
  return JSON.stringify(v === undefined ? null : v);
}

const toHex = (buf: ArrayBuffer | Uint8Array): string =>
  [...new Uint8Array(buf as ArrayBuffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

export const b64url = (bytes: Uint8Array): string => {
  let s = '';
  bytes.forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export const fromB64url = (text: string): Uint8Array => {
  const s = atob(String(text).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

async function sha256Hex(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function hmac(key: Uint8Array, parts: Uint8Array[]): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw', key as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const total = parts.reduce((n, p) => n + p.length, 0);
  const msg = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { msg.set(p, off); off += p.length; }
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, msg as BufferSource));
}

/** 64 hex chars (32 bytes) or base64 of 32 bytes — same rule as the lab. */
export function parsePackageKey(raw: string): Uint8Array {
  const text = String(raw || '').trim();
  let bytes: Uint8Array | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(text)) {
    bytes = Uint8Array.from({ length: 32 }, (_, i) => parseInt(text.substr(i * 2, 2), 16));
  } else if (text) {
    try { bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0)); } catch { bytes = null; }
  }
  if (!bytes || bytes.length !== 32) {
    throw new Error('The selected lab has an invalid automatic package key — '
      + 'revoke that pairing in Labs and create a new one.');
  }
  return bytes;
}

export const isValidPackageKey = (raw: string): boolean => {
  try { parsePackageKey(raw); return true; } catch { return false; }
};

async function encryptAnswerKey(key: Uint8Array, answerKey: any[]): Promise<any> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = enc.encode(canonical(answerKey));
  const cipher = new Uint8Array(plain.length);
  for (let off = 0, counter = 0; off < plain.length; off += 32, counter++) {
    const block = await hmac(key, [enc.encode('proctify-stream:'), iv, enc.encode(String(counter))]);
    for (let j = 0; j < 32 && off + j < plain.length; j++) cipher[off + j] = plain[off + j] ^ block[j];
  }
  const tag = await hmac(key, [enc.encode('proctify-tag:'), iv, cipher]);
  const keyId = toHex(await crypto.subtle.digest('SHA-256', key as BufferSource)).slice(0, 16);
  return { alg: 'HMAC-STREAM-V1', key_id: keyId, iv: b64url(iv), tag: b64url(tag), data: b64url(cipher) };
}

/** Decrypt + verify an HMAC-STREAM-V1 answer key (self-check / tests). */
export async function decryptAnswerKey(key: Uint8Array, encrypted: any): Promise<any[]> {
  const iv = fromB64url(encrypted.iv);
  const cipher = fromB64url(encrypted.data);
  const tag = b64url(await hmac(key, [enc.encode('proctify-tag:'), iv, cipher]));
  if (tag !== encrypted.tag) throw new Error('Answer-key tag mismatch — package changed or key is wrong.');
  const plain = new Uint8Array(cipher.length);
  for (let off = 0, counter = 0; off < cipher.length; off += 32, counter++) {
    const block = await hmac(key, [enc.encode('proctify-stream:'), iv, enc.encode(String(counter))]);
    for (let j = 0; j < 32 && off + j < cipher.length; j++) plain[off + j] = cipher[off + j] ^ block[j];
  }
  return JSON.parse(dec.decode(plain));
}

function splitName(name: string): { surname: string; first_name: string } {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  return {
    surname: parts.length > 1 ? parts[parts.length - 1] : (parts[0] || ''),
    first_name: parts.length > 1 ? parts.slice(0, -1).join(' ') : '',
  };
}

export interface PublishInput {
  draft: ExamDraft;
  classRow: ClassRow;
  subjectRow: SubjectRow;
  classes: ClassRow[];
  subjects: SubjectRow[];
  questions: QuestionRow[];
  students: StudentRow[];
  packageKey: string;
}

/** Build + sign the exam package. Throws with a faculty-readable message. */
export async function buildExamPackage(input: PublishInput): Promise<Record<string, any>> {
  const { draft, classRow, subjectRow } = input;
  const key = parsePackageKey(input.packageKey);
  const registryEntry = (r: ClassRow | SubjectRow) => ({
    canonical_code: r.code, code: r.code, name: r.name, aliases: r.aliases || [],
  });
  const questions = input.questions.map((q) => ({
    external_id: `portal-${q.id}`,
    question_text: q.question_text,
    option_a: q.option_a, option_b: q.option_b, option_c: q.option_c, option_d: q.option_d,
    question_type: 'mcq', difficulty: q.difficulty || 'medium',
    image_path: null, marks: Number(q.marks) || 1,
    subject_name: subjectRow.name, subject_code: subjectRow.code,
    subject_aliases: subjectRow.aliases || [],
    class_name: classRow.name, class_code: classRow.code,
    class_aliases: classRow.aliases || [],
  }));
  const answerKey = input.questions.map((q) => ({
    external_id: `portal-${q.id}`,
    correct_option: String(q.correct_answer).toUpperCase(), model_answer: null,
  }));
  const students = input.students.map((s) => {
    const name = splitName(s.name);
    return {
      admission_number: String(s.registration_number).trim(),
      surname: name.surname, first_name: name.first_name, other_name: null,
      active: s.active === false ? 0 : 1,
      class_name: classRow.name, class_code: classRow.code,
      class_aliases: classRow.aliases || [],
    };
  });
  // Teacher language Normal/Toast; package/lab store Normal="normal", Toast="random".
  const seatingMode = draft.seating_mode === 'toast' ? 'random' : 'normal';
  const payload: Record<string, any> = {
    format: 'proctify-sync-v1', kind: 'exam',
    package_id: uid(),
    created_at: new Date().toISOString(), source: 'faculty-portal',
    online_student_mode: false,
    registry: {
      classes: input.classes.map(registryEntry),
      subjects: input.subjects.map(registryEntry),
    },
    exam: {
      external_ref: `faculty-portal-${draft.id}`,
      title: draft.title || `${subjectRow.name} — ${classRow.name}`,
      subject_name: subjectRow.name, subject_code: subjectRow.code,
      subject_canonical_code: subjectRow.code, subject_aliases: subjectRow.aliases || [],
      class_name: classRow.name, class_code: classRow.code,
      class_canonical_code: classRow.code, class_aliases: classRow.aliases || [],
      duration_minutes: Number(draft.duration_minutes) || 60,
      num_questions: Number(draft.questions_per_student) || questions.length,
      pass_mark_percent: Number(draft.pass_mark_percent) || 40,
      shuffle_questions: 1, shuffle_options: 1,
      instructions: draft.instructions || null,
      description: null, negative_marking: 0, adaptive: 0,
      question_delivery: draft.question_delivery || 'same',
      is_practice: 0, results_visibility: 'manual',
    },
    questions,
    answer_key_encrypted: await encryptAnswerKey(key, answerKey),
    students,
    seating: {
      mode: seatingMode,
      mode_label: seatingMode === 'random' ? 'Toast (random)' : 'Normal (roll-number order)',
      lab_agnostic: true, prefer_assignments: false, assignments: [],
    },
    summary: {
      questions: questions.length, students: students.length,
      expected_students: students.filter((s) => s.active !== 0).length,
      seating_mode: seatingMode, lab_agnostic: true,
      subject_code: subjectRow.code, class_code: classRow.code,
      registry: { classes: input.classes.length, subjects: input.subjects.length },
    },
  };
  const checksum = await sha256Hex(canonical(payload));
  const signature = b64url(await hmac(key, [enc.encode(canonical({ ...payload, checksum }))]));
  const signed: Record<string, any> = { ...payload, checksum, signature_alg: 'HMAC-SHA256', signature };
  // Self-check before anything leaves the browser: checksum, signature
  // and answer-key decrypt must all round-trip with this key.
  const check = await verifyPackage(signed, input.packageKey);
  if (!check.ok) throw new Error(`Package self-check failed: ${check.detail}`);
  const roundTrip = await decryptAnswerKey(key, signed.answer_key_encrypted);
  if (roundTrip.length !== answerKey.length) throw new Error('Package self-check failed: answer key size.');
  return signed;
}

export interface VerifyResult { ok: boolean; detail: string }

/**
 * Verify a proctify-sync-v1 package (exam or results).
 * Checksum always; HMAC signature when a package key is supplied;
 * Ed25519 (lab-exported) when the browser supports it and the package
 * carries signing_public_key. `ok:false` only on a real mismatch —
 * "not checked" is reported in detail with ok:true for checksum-only.
 */
export async function verifyPackage(pkg: any, packageKey?: string): Promise<VerifyResult> {
  if (!pkg || pkg.format !== 'proctify-sync-v1') {
    return { ok: false, detail: 'Not a Proctify sync package (format is not proctify-sync-v1).' };
  }
  const { checksum, signature, signing_public_key, signing_key_id, signature_alg, hmac_signature, ...rest } = pkg;
  if (!checksum || (await sha256Hex(canonical(rest))) !== checksum) {
    return { ok: false, detail: 'Checksum mismatch — file was changed or corrupted.' };
  }
  const signedText = enc.encode(canonical({ ...rest, checksum }));
  if (hmac_signature) {
    if (!packageKey || !isValidPackageKey(packageKey)) return { ok:false, detail:'Select the lab that produced this package — its automatic package key is needed to verify the HMAC signature.' };
    const expected = b64url(await hmac(parsePackageKey(packageKey), [signedText]));
    return expected===hmac_signature ? {ok:true,detail:'Checksum + lab HMAC-SHA256 signature verified.'} : {ok:false,detail:'Lab HMAC verification failed — wrong lab selected or tampered package.'};
  }
  if (signature_alg === 'HMAC-SHA256') {
    if (!packageKey || !isValidPackageKey(packageKey)) {
      return { ok: false, detail: 'Select the lab that produced this package — its automatic package key is needed to verify the HMAC signature.' };
    }
    const expected = b64url(await hmac(parsePackageKey(packageKey), [signedText]));
    return expected === signature
      ? { ok: true, detail: 'Checksum + HMAC-SHA256 signature verified.' }
      : { ok: false, detail: 'HMAC signature verification failed — wrong lab selected or tampered package.' };
  }
  if (signing_public_key && signature) {
    try {
      const der = Uint8Array.from(
        atob(String(signing_public_key).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')),
        (c) => c.charCodeAt(0));
      const pub = await crypto.subtle.importKey('spki', der as BufferSource, { name: 'Ed25519' }, false, ['verify']);
      const ok = await crypto.subtle.verify('Ed25519', pub, fromB64url(signature) as BufferSource, signedText as BufferSource);
      return ok
        ? { ok: true, detail: 'Checksum + Ed25519 lab signature verified.' }
        : { ok: false, detail: 'Ed25519 signature verification failed.' };
    } catch {
      return { ok: false, detail: 'Ed25519 signature cannot be trusted from the file alone. Select the lab that produced this package so its automatic key can verify it, or use Supabase push.' };
    }
  }
  return { ok: false, detail: 'No signature present — unsigned packages are not accepted.' };
}

export function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export const packageFilename = (pkg: Record<string, any>): string =>
  `proctify-${pkg.summary?.class_code || 'class'}-${pkg.summary?.subject_code || 'subject'}-${pkg.package_id}.sync.json`;
