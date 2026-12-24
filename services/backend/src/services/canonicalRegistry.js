'use strict';
// Canonical registry for classes and subjects.
//
// Every class/subject has a stable canonical_code (e.g. III-CSE-A,
// DATA-STRUCTURES) plus aliases (e.g. "3 CSE A", "DSA"). Names stay the
// teacher-facing display text; codes are the identity that sync packages
// and imports match on first, so "III CSE-A" in one lab and "3 CSE A" in
// another resolve to the same class instead of creating duplicates.
//
// Matching order everywhere: canonical_code -> exact name -> alias.
// Read paths never write: on a database that predates the columns (or has
// rows without codes yet) codes/aliases are derived in memory. Write paths
// (ensure/backfill, upsert, create) persist them.

const TABLES = { class: 'classes', classes: 'classes', subject: 'subjects', subjects: 'subjects' };
const SINGULAR = { classes: 'class', subjects: 'subject' };

class CanonicalConflictError extends Error {
  constructor(message, conflict) {
    super(message);
    this.name = 'CanonicalConflictError';
    this.status = 409;
    this.conflict = conflict || null;
  }
}
class CanonicalValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CanonicalValidationError';
    this.status = 400;
  }
}

function tableFor(kind) {
  const table = TABLES[String(kind || '').toLowerCase()];
  if (!table) throw new CanonicalValidationError(`Unknown registry kind "${kind}". Use "class" or "subject".`);
  return table;
}
function singular(kind) { return SINGULAR[tableFor(kind)]; }

// "III CSE-A" -> "III-CSE-A"; "Data Structures" -> "DATA-STRUCTURES".
function normalizeCode(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' AND ')
    .replace(/['’]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

// Comparison key for names/aliases: case, punctuation and spacing never matter.
function normalizeKey(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}
function compactKey(value) { return normalizeKey(value).replace(/\s+/g, ''); }

function shortHash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(36).toUpperCase();
}

// Deterministic code from a display name. Same name -> same code in every
// lab, which is what lets a package prepared elsewhere match by code even
// before any registry sync has happened.
function deriveCanonicalCode(kind, name) {
  let code = normalizeCode(name);
  if (!code) code = singular(kind).toUpperCase();
  if (code.length > 48) code = `${code.slice(0, 41).replace(/-+$/, '')}-${shortHash(code)}`;
  return code;
}

function uniqueCode(base, reserved) {
  if (!reserved.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!reserved.has(candidate)) return candidate;
  }
}

// Accepts an array, a JSON-array string (the stored form), or a
// comma/semicolon/newline separated string (the form/API form).
function parseAliases(input) {
  if (!input) return [];
  let list;
  if (Array.isArray(input)) list = input;
  else if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try { list = JSON.parse(trimmed); } catch { list = trimmed.split(/[,;\n]+/); }
    } else list = trimmed.split(/[,;\n]+/);
  } else list = [input];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const alias = String(item == null ? '' : item).trim().replace(/\s+/g, ' ');
    if (!alias) continue;
    const key = normalizeKey(alias);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(alias);
  }
  return out;
}
const normalizeAliases = parseAliases;

const ROMAN_TO_DIGIT = { i: '1', ii: '2', iii: '3', iv: '4', v: '5' };
const DIGIT_TO_ROMAN = { 1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V' };

const SUBJECT_KNOWN_ALIASES = {
  'data structures': ['DSA', 'Data Structure'],
  'data structure': ['DSA', 'Data Structures'],
  dbms: ['Database Management Systems', 'Database Management System'],
  'database management systems': ['DBMS'],
  'database management system': ['DBMS'],
  'operating systems': ['OS', 'Operating System'],
  'operating system': ['OS', 'Operating Systems'],
  'computer networks': ['CN', 'Computer Network'],
  'computer network': ['CN', 'Computer Networks'],
  'oop through java': ['OOP', 'Object Oriented Programming through Java', 'Java OOP'],
  'object oriented programming': ['OOP', 'OOPS'],
  'python programming': ['Python'],
  'machine learning': ['ML'],
  'deep learning': ['DL'],
  'artificial intelligence': ['AI'],
  'data science': ['DS'],
  'engineering mathematics': ['EM', 'Engineering Maths'],
  'digital electronics': ['DE'],
  'signals and systems': ['SS'],
  'software engineering': ['SE'],
  'compiler design': ['CD'],
  'theory of computation': ['TOC'],
  'design and analysis of algorithms': ['DAA', 'Algorithms'],
  'formal languages and automata theory': ['FLAT'],
  'discrete mathematics': ['DM'],
  'web technologies': ['WT'],
  'cloud computing': ['CC'],
  'natural language processing': ['NLP'],
  'computer organization': ['COA'],
  'probability and statistics': ['PS'],
};

// Deterministic alias variants for a name: punctuation/spacing variants,
// roman<->digit year variants for classes, acronyms and known subject
// synonyms. These are what make "3 CSE A" and "DSA" resolve without the
// teacher ever typing them into a registry screen.
function generateAliases(kind, name, code) {
  const display = String(name || '').trim().replace(/\s+/g, ' ');
  if (!display) return [];
  const out = [];
  const push = (alias) => {
    const clean = String(alias || '').trim().replace(/\s+/g, ' ');
    if (!clean) return;
    if (normalizeKey(clean) === normalizeKey(display)) return;
    if (code && normalizeCode(clean) === code) return;
    if (!out.some((a) => normalizeKey(a) === normalizeKey(clean))) out.push(clean);
  };

  push(display.replace(/-/g, ' '));
  push(display.replace(/[^A-Za-z0-9]+/g, ''));
  push(display.replace(/\s+/g, '-'));

  if (singular(kind) === 'class') {
    const m = display.match(/^(I{1,3}|IV|V|[1-5])(?:\s*(?:year|yr))?\s+([A-Za-z&]+)\s*[- ]\s*([A-Za-z0-9]+)$/i);
    if (m) {
      const [, year, branch, section] = m;
      const digit = ROMAN_TO_DIGIT[year.toLowerCase()] || year;
      const roman = DIGIT_TO_ROMAN[digit] || year.toUpperCase();
      for (const y of [digit, roman]) {
        push(`${y} ${branch.toUpperCase()}-${section.toUpperCase()}`);
        push(`${y} ${branch.toUpperCase()} ${section.toUpperCase()}`);
        push(`${y}${branch.toUpperCase()}${section.toUpperCase()}`);
      }
    }
  } else {
    const known = SUBJECT_KNOWN_ALIASES[normalizeKey(display)] || [];
    for (const alias of known) push(alias);
    if (!known.length) {
      const words = normalizeKey(display).split(' ').filter((w) => w && w !== 'and' && w !== 'through' && w !== 'of');
      if (words.length >= 2) {
        const acronym = words.map((w) => w[0]).join('').toUpperCase();
        if (acronym.length >= 2 && acronym.length <= 6) push(acronym);
      }
    }
    // Singular/plural last word ("Data Structures" <-> "Data Structure").
    if (display.includes(' ')) {
      if (/s$/i.test(display) && !/ss$/i.test(display)) push(display.replace(/s$/i, ''));
      else push(`${display}s`);
    }
  }
  return out;
}

function tableExists(db, table) {
  return !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table);
}
function columnsOf(db, table) {
  if (!tableExists(db, table)) return [];
  return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
}
function hasCanonicalColumns(db, table) {
  const cols = columnsOf(db, table);
  return cols.includes('canonical_code') && cols.includes('aliases');
}

function publicEntry(entry) {
  return {
    id: entry.id,
    kind: entry.kind,
    name: entry.name,
    canonical_code: entry.canonical_code,
    code: entry.canonical_code,
    aliases: [...entry.aliases],
  };
}

// Load entries with effective codes/aliases. Stored codes win (first row
// wins a duplicate); rows without a stored code get their deterministic
// derived code, suffixed on collision. Generated aliases are merged in
// unless they would collide with another entry's name/code/stored alias.
function loadEntries(db, kind) {
  const table = tableFor(kind);
  const kindName = SINGULAR[table];
  if (!tableExists(db, table)) return [];
  const withCols = hasCanonicalColumns(db, table);
  const rows = db.prepare(withCols
    ? `SELECT id, name, canonical_code, aliases FROM ${table} ORDER BY id`
    : `SELECT id, name FROM ${table} ORDER BY id`).all();

  const reserved = new Set();
  const entries = rows.map((row) => {
    const storedCode = withCols ? normalizeCode(row.canonical_code) : '';
    return {
      id: row.id,
      kind: kindName,
      name: row.name,
      stored_code: storedCode || null,
      canonical_code: null,
      stored_aliases: withCols ? parseAliases(row.aliases) : [],
      aliases: [],
    };
  });
  // Reserve stored codes first so derived codes never steal one.
  for (const entry of entries) {
    if (entry.stored_code && !reserved.has(entry.stored_code)) {
      entry.canonical_code = entry.stored_code;
      reserved.add(entry.stored_code);
    }
  }
  for (const entry of entries) {
    if (!entry.canonical_code) {
      entry.canonical_code = uniqueCode(deriveCanonicalCode(kindName, entry.name), reserved);
      reserved.add(entry.canonical_code);
    }
  }
  // Alias ownership, to keep generated aliases unambiguous. Stored aliases
  // are kept as-is even when they conflict (readiness reports those).
  const nameKeys = new Map(entries.map((e) => [normalizeKey(e.name), e.id]));
  const codeKeys = new Map(entries.map((e) => [e.canonical_code, e.id]));
  const storedAliasKeys = new Map();
  for (const entry of entries) {
    for (const alias of entry.stored_aliases) {
      const key = normalizeKey(alias);
      if (!storedAliasKeys.has(key)) storedAliasKeys.set(key, entry.id);
    }
  }
  const generatedClaims = new Map();
  for (const entry of entries) {
    for (const alias of generateAliases(kindName, entry.name, entry.canonical_code)) {
      const key = normalizeKey(alias);
      generatedClaims.set(key, (generatedClaims.get(key) || 0) + 1);
    }
  }
  for (const entry of entries) {
    const merged = [];
    const seen = new Set();
    const add = (alias, generated) => {
      const key = normalizeKey(alias);
      if (!key || seen.has(key)) return;
      if (alias.trim().toLowerCase() === entry.name.trim().toLowerCase()) return;
      if (normalizeCode(alias) === entry.canonical_code && alias === entry.canonical_code) return;
      if (generated) {
        if (nameKeys.has(key) && nameKeys.get(key) !== entry.id) return;
        if (codeKeys.has(normalizeCode(alias)) && codeKeys.get(normalizeCode(alias)) !== entry.id) return;
        if (storedAliasKeys.has(key) && storedAliasKeys.get(key) !== entry.id) return;
        if ((generatedClaims.get(key) || 0) > 1) return;
      }
      seen.add(key);
      merged.push(alias);
    };
    entry.stored_aliases.forEach((a) => add(a, false));
    generateAliases(kindName, entry.name, entry.canonical_code).forEach((a) => add(a, true));
    entry.aliases = merged;
  }
  return entries;
}

function listRegistry(db, kind) {
  return loadEntries(db, kind).map(publicEntry);
}
function registrySnapshot(db) {
  return { classes: listRegistry(db, 'classes'), subjects: listRegistry(db, 'subjects') };
}
const registryOptions = registrySnapshot;

function decorateRow(kind, row) {
  if (!row) return row;
  const code = normalizeCode(row.canonical_code) || deriveCanonicalCode(kind, row.name);
  const aliases = parseAliases(row.aliases);
  for (const alias of generateAliases(kind, row.name, code)) {
    if (!aliases.some((a) => normalizeKey(a) === normalizeKey(alias))) aliases.push(alias);
  }
  return { ...row, canonical_code: code, code, aliases };
}

// Migration + backfill. Idempotent; safe on every startup and before any
// write path. Existing duplicate/invalid stored codes are reassigned
// deterministically (first row keeps the code) so the unique index holds.
function ensureCanonicalRegistry(db) {
  const stats = {};
  for (const table of ['classes', 'subjects']) {
    const kind = SINGULAR[table];
    if (!tableExists(db, table)) {
      db.exec(`CREATE TABLE IF NOT EXISTS ${table} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        canonical_code TEXT,
        aliases TEXT)`);
    }
    const cols = columnsOf(db, table);
    if (!cols.includes('canonical_code')) db.exec(`ALTER TABLE ${table} ADD COLUMN canonical_code TEXT`);
    if (!cols.includes('aliases')) db.exec(`ALTER TABLE ${table} ADD COLUMN aliases TEXT`);

    const entries = loadEntries(db, kind);
    let backfilled = 0;
    const update = db.prepare(`UPDATE ${table} SET canonical_code=?, aliases=? WHERE id=?`);
    for (const entry of entries) {
      const aliasesJson = JSON.stringify(entry.aliases);
      const row = db.prepare(`SELECT canonical_code, aliases FROM ${table} WHERE id=?`).get(entry.id);
      if (row.canonical_code !== entry.canonical_code || row.aliases !== aliasesJson) {
        update.run(entry.canonical_code, aliasesJson, entry.id);
        backfilled++;
      }
    }
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_${table}_canonical_code
      ON ${table}(canonical_code) WHERE canonical_code IS NOT NULL`);
    stats[table] = { total: entries.length, backfilled };
  }
  return { ...registrySnapshot(db), stats };
}
const backfillCanonicalRegistry = ensureCanonicalRegistry;
const migrateCanonicalRegistry = ensureCanonicalRegistry;

function inputParts(input) {
  if (input === null || input === undefined) return {};
  if (typeof input === 'string' || typeof input === 'number') return { value: String(input) };
  return {
    id: input.id ?? input.entry_id ?? null,
    code: input.canonical_code ?? input.code ?? input.class_code ?? input.subject_code ?? null,
    name: input.name ?? input.class_name ?? input.subject_name ?? input.subject ?? null,
    aliases: input.aliases ?? null,
    value: input.value ?? null,
  };
}

function resolveInEntries(entries, input) {
  const parts = inputParts(input);
  const byId = (id) => entries.find((e) => Number(e.id) === Number(id));
  if (parts.id !== null && parts.id !== undefined && parts.id !== '') {
    const hit = byId(parts.id);
    if (hit) return { entry: hit, matched_by: 'id' };
  }
  const codeInput = parts.code || parts.value;
  if (codeInput) {
    const code = normalizeCode(codeInput);
    const hit = entries.find((e) => e.canonical_code === code);
    if (hit) return { entry: hit, matched_by: 'code' };
  }
  const nameInput = parts.name || parts.value || parts.code;
  if (nameInput) {
    const key = normalizeKey(nameInput);
    let hit = entries.find((e) => e.aliases.some((a) => a === String(nameInput).trim()));
    if (hit) return { entry: hit, matched_by: 'alias' };
    hit = entries.find((e) => normalizeKey(e.name) === key);
    if (hit) return { entry: hit, matched_by: 'name' };
    hit = entries.find((e) => e.aliases.some((a) => normalizeKey(a) === key));
    if (hit) return { entry: hit, matched_by: 'alias' };
    const compact = compactKey(nameInput);
    hit = entries.find((e) => compactKey(e.name) === compact
      || e.aliases.some((a) => compactKey(a) === compact));
    if (hit) return { entry: hit, matched_by: 'alias' };
  }
  // Any of the supplied aliases may be the one this lab knows.
  for (const alias of parseAliases(parts.aliases)) {
    const key = normalizeKey(alias);
    const hit = entries.find((e) => normalizeKey(e.name) === key
      || e.aliases.some((a) => normalizeKey(a) === key));
    if (hit) return { entry: hit, matched_by: 'alias' };
  }
  return null;
}

function resolveCanonical(db, kind, input) {
  const hit = resolveInEntries(loadEntries(db, kind), input);
  if (!hit) return null;
  return { ...publicEntry(hit.entry), matched_by: hit.matched_by };
}
const resolve = resolveCanonical;

function levenshtein(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}
function tokenSet(value) {
  return new Set(normalizeKey(value).split(' ').filter(Boolean)
    .map((t) => ROMAN_TO_DIGIT[t] || t));
}
function similarity(input, candidate) {
  const a = compactKey(input);
  const b = compactKey(candidate);
  if (!a || !b) return 0;
  if (a === b) return 1;
  let score = 0;
  if (b.startsWith(a) || a.startsWith(b)) score = Math.max(score, 0.85);
  const ta = tokenSet(input);
  const tb = tokenSet(candidate);
  const shared = [...ta].filter((t) => tb.has(t)).length;
  if (ta.size && tb.size) score = Math.max(score, (2 * shared) / (ta.size + tb.size));
  const dist = levenshtein(a, b);
  score = Math.max(score, 1 - dist / Math.max(a.length, b.length));
  return score;
}

function suggestInEntries(entries, input, limit = 5) {
  const parts = inputParts(input);
  const needle = parts.name || parts.value || parts.code || '';
  if (!String(needle).trim()) return [];
  const scored = [];
  for (const entry of entries) {
    let best = { score: similarity(needle, entry.canonical_code), matched_on: 'code' };
    const nameScore = similarity(needle, entry.name);
    if (nameScore > best.score) best = { score: nameScore, matched_on: 'name' };
    for (const alias of entry.aliases) {
      const s = similarity(needle, alias);
      if (s > best.score) best = { score: s, matched_on: 'alias' };
    }
    if (parts.code && normalizeCode(parts.code) === entry.canonical_code) {
      best = { score: 1, matched_on: 'code' };
    }
    if (best.score >= 0.45) {
      scored.push({ ...publicEntry(entry), score: Math.round(best.score * 1000) / 1000, matched_on: best.matched_on });
    }
  }
  return scored.sort((x, y) => y.score - x.score || x.name.localeCompare(y.name)).slice(0, limit);
}
function suggestCanonical(db, kind, input, limit = 5) {
  return suggestInEntries(loadEntries(db, kind), input, limit);
}
const suggest = suggestCanonical;

// Mapping block shared by import preview / readiness: what the input was,
// what it resolved to (if anything), and close suggestions otherwise.
function mappingFor(db, kind, input) {
  const entries = loadEntries(db, kind);
  return mappingInEntries(entries, kind, input);
}
function mappingInEntries(entries, kind, input) {
  const parts = inputParts(input);
  const inputName = parts.name || parts.value || null;
  const inputCode = parts.code ? normalizeCode(parts.code) : null;
  if (!inputName && !inputCode && (parts.id === null || parts.id === undefined)) {
    return {
      input: null, input_code: null, status: 'blank', matched_by: null,
      id: null, name: null, canonical_code: null, code: null, aliases: [],
      proposed_code: null, suggestions: [],
    };
  }
  const hit = resolveInEntries(entries, input);
  if (hit) {
    return {
      input: inputName, input_code: inputCode, status: 'matched',
      matched_by: hit.matched_by, ...publicEntry(hit.entry),
      proposed_code: hit.entry.canonical_code, suggestions: [],
    };
  }
  const suggestions = suggestInEntries(entries, input);
  return {
    input: inputName, input_code: inputCode,
    status: suggestions.length ? 'suggested' : 'unmatched',
    matched_by: null, id: null, name: null,
    canonical_code: null, code: null, aliases: [],
    proposed_code: inputCode || (inputName ? deriveCanonicalCode(kind, inputName) : null),
    suggestions,
  };
}

function aliasConflicts(entries, aliases, selfId) {
  const conflicts = [];
  for (const alias of aliases) {
    const key = normalizeKey(alias);
    const code = normalizeCode(alias);
    for (const entry of entries) {
      if (selfId !== null && Number(entry.id) === Number(selfId)) continue;
      if (normalizeKey(entry.name) === key) conflicts.push({ alias, field: 'name', existing: publicEntry(entry) });
      else if (entry.canonical_code === code) conflicts.push({ alias, field: 'canonical_code', existing: publicEntry(entry) });
      else if (entry.aliases.some((a) => normalizeKey(a) === key)) {
        conflicts.push({ alias, field: 'alias', existing: publicEntry(entry) });
      }
    }
  }
  return conflicts;
}

// Stored-registry integrity problems (duplicate codes, aliases claimed by
// or colliding with another entry). Generated aliases are filtered at load
// time, so anything reported here came from stored data.
function findConflicts(db) {
  const conflicts = [];
  for (const table of ['classes', 'subjects']) {
    const kind = SINGULAR[table];
    if (!tableExists(db, table) || !hasCanonicalColumns(db, table)) continue;
    const rows = db.prepare(`SELECT id, name, canonical_code, aliases FROM ${table} ORDER BY id`).all();
    const codeOwners = new Map();
    for (const row of rows) {
      const code = normalizeCode(row.canonical_code);
      if (!code) {
        conflicts.push({ kind, type: 'missing_code', id: row.id, name: row.name });
      } else if (codeOwners.has(code)) {
        conflicts.push({ kind, type: 'duplicate_code', value: code, ids: [codeOwners.get(code), row.id] });
      } else codeOwners.set(code, row.id);
    }
    const entries = rows.map((row) => ({
      id: row.id, kind, name: row.name,
      canonical_code: normalizeCode(row.canonical_code),
      aliases: parseAliases(row.aliases),
    }));
    for (const entry of entries) {
      for (const conflict of aliasConflicts(entries, entry.aliases, entry.id)) {
        // Report each colliding pair once.
        if (Number(entry.id) < Number(conflict.existing.id)) {
          conflicts.push({
            kind, type: 'alias_conflict', value: conflict.alias,
            field: conflict.field, ids: [entry.id, conflict.existing.id],
          });
        }
      }
    }
  }
  return conflicts;
}

function cleanInput(kind, input) {
  const parts = inputParts(input);
  const name = String(parts.name || parts.value || '').trim().replace(/\s+/g, ' ');
  let code = null;
  if (parts.code) {
    code = normalizeCode(parts.code);
    if (!code) throw new CanonicalValidationError(`Invalid canonical_code "${parts.code}".`);
  }
  return { id: parts.id, name, code, aliases: parseAliases(parts.aliases) };
}

// Create-or-match by code, then name, then alias. A row matched by
// name/alias adopts the supplied code (the old code is kept as an alias),
// which is how a lab whose class was created locally as "3 CSE A" takes on
// the package's III-CSE-A identity. Conflicting supplied aliases are
// dropped and reported, never allowed to hijack another entry.
function upsertCanonical(db, kind, input, options = {}) {
  const table = tableFor(kind);
  const kindName = SINGULAR[table];
  ensureCanonicalRegistry(db);
  const { id, name, code, aliases } = cleanInput(kindName, input);
  const entries = loadEntries(db, kindName);
  // Supplied aliases only identify an existing entry when a code is also
  // supplied (package registry entries: name "Data Structures", aliases
  // ["DSA"], lab entry named "DSA"). Without a code, a new name stays a
  // new entry and a colliding alias is dropped below instead of merging
  // two different subjects into one.
  let hit = resolveInEntries(entries, { id, code, name });
  if (!hit && code && aliases.length) {
    hit = resolveInEntries(entries, { aliases });
  }

  if (!hit && !name) {
    throw new CanonicalValidationError(`A ${kindName} name is required to create a registry entry.`);
  }

  const droppedAliases = [];
  const keepAliases = (list, selfId, ownName, ownCode) => {
    const kept = [];
    for (const alias of list) {
      if (alias.trim().toLowerCase() === String(ownName).trim().toLowerCase()) continue;
      if (alias === ownCode) continue;
      if (aliasConflicts(entries, [alias], selfId).length) { droppedAliases.push(alias); continue; }
      if (!kept.some((a) => normalizeKey(a) === normalizeKey(alias))) kept.push(alias);
    }
    return kept;
  };

  if (hit) {
    const entry = hit.entry;
    let finalCode = entry.canonical_code;
    let adoptedCode = false;
    let previousCode = null;
    if (code && code !== entry.canonical_code) {
      const owner = entries.find((e) => e.canonical_code === code && Number(e.id) !== Number(entry.id));
      if (owner) {
        throw new CanonicalConflictError(
          `canonical_code "${code}" already belongs to ${kindName} "${owner.name}".`,
          { field: 'canonical_code', value: code, existing: publicEntry(owner) });
      }
      previousCode = entry.canonical_code;
      finalCode = code;
      adoptedCode = true;
    }
    const extra = [...aliases];
    if (name && normalizeKey(name) !== normalizeKey(entry.name)) extra.push(name);
    if (previousCode) extra.push(previousCode);
    const merged = keepAliases([...entry.aliases, ...extra], entry.id, entry.name, finalCode);
    db.prepare(`UPDATE ${table} SET canonical_code=?, aliases=? WHERE id=?`)
      .run(finalCode, JSON.stringify(merged), entry.id);
    return {
      ...publicEntry({ ...entry, canonical_code: finalCode, aliases: merged }),
      created: false, matched_by: hit.matched_by,
      adopted_code: adoptedCode, previous_code: previousCode,
      dropped_aliases: droppedAliases,
    };
  }

  const reserved = new Set(entries.map((e) => e.canonical_code));
  const finalCode = code || uniqueCode(deriveCanonicalCode(kindName, name), reserved);
  const merged = keepAliases(
    [...aliases, ...generateAliases(kindName, name, finalCode)], null, name, finalCode);
  const info = db.prepare(`INSERT INTO ${table} (name, canonical_code, aliases) VALUES (?, ?, ?)`)
    .run(name, finalCode, JSON.stringify(merged));
  return {
    id: Number(info.lastInsertRowid), kind: kindName, name,
    canonical_code: finalCode, code: finalCode, aliases: merged,
    created: true, matched_by: null, adopted_code: false,
    previous_code: null, dropped_aliases: droppedAliases,
  };
}
const upsert = upsertCanonical;

// Strict create for the meta API: any name/code/alias collision with an
// existing entry is a 409, nothing is silently merged or adopted.
function createCanonical(db, kind, input) {
  const table = tableFor(kind);
  const kindName = SINGULAR[table];
  ensureCanonicalRegistry(db);
  const { name, code, aliases } = cleanInput(kindName, input);
  if (!name) throw new CanonicalValidationError(`${kindName === 'class' ? 'Class' : 'Subject'} name is required.`);
  const entries = loadEntries(db, kindName);

  const nameHit = entries.find((e) => normalizeKey(e.name) === normalizeKey(name));
  if (nameHit) {
    throw new CanonicalConflictError(
      `A ${kindName} with this name already exists.`,
      { field: 'name', value: name, existing: publicEntry(nameHit) });
  }
  const nameAsAlias = entries.find((e) => e.canonical_code === normalizeCode(name)
    || e.aliases.some((a) => normalizeKey(a) === normalizeKey(name)));
  if (nameAsAlias) {
    throw new CanonicalConflictError(
      `"${name}" is already a code or alias of ${kindName} "${nameAsAlias.name}".`,
      { field: 'name', value: name, existing: publicEntry(nameAsAlias) });
  }
  if (code) {
    const codeHit = entries.find((e) => e.canonical_code === code);
    if (codeHit) {
      throw new CanonicalConflictError(
        `canonical_code "${code}" already belongs to ${kindName} "${codeHit.name}".`,
        { field: 'canonical_code', value: code, existing: publicEntry(codeHit) });
    }
  }
  const conflicts = aliasConflicts(entries, aliases, null);
  if (conflicts.length) {
    const first = conflicts[0];
    throw new CanonicalConflictError(
      `Alias "${first.alias}" already belongs to ${kindName} "${first.existing.name}".`,
      { field: 'aliases', value: first.alias, existing: first.existing });
  }

  const reserved = new Set(entries.map((e) => e.canonical_code));
  const finalCode = code || uniqueCode(deriveCanonicalCode(kindName, name), reserved);
  const merged = [];
  for (const alias of [...aliases, ...generateAliases(kindName, name, finalCode)]) {
    if (alias.trim().toLowerCase() === name.trim().toLowerCase() || alias === finalCode) continue;
    if (aliasConflicts(entries, [alias], null).length) continue;
    if (!merged.some((a) => normalizeKey(a) === normalizeKey(alias))) merged.push(alias);
  }
  const info = db.prepare(`INSERT INTO ${table} (name, canonical_code, aliases) VALUES (?, ?, ?)`)
    .run(name, finalCode, JSON.stringify(merged));
  return {
    id: Number(info.lastInsertRowid), kind: kindName, name,
    canonical_code: finalCode, code: finalCode, aliases: merged, created: true,
  };
}

module.exports = {
  CanonicalConflictError,
  CanonicalValidationError,
  normalizeCode,
  normalizeKey,
  compactKey,
  deriveCanonicalCode,
  deterministicCode: deriveCanonicalCode,
  parseAliases,
  normalizeAliases,
  generateAliases,
  ensureCanonicalRegistry,
  backfillCanonicalRegistry,
  migrateCanonicalRegistry,
  loadEntries,
  listRegistry,
  registrySnapshot,
  registryOptions,
  decorateRow,
  resolveCanonical,
  resolve,
  suggestCanonical,
  suggest,
  mappingFor,
  mappingInEntries,
  findConflicts,
  upsertCanonical,
  upsert,
  createCanonical,
};
