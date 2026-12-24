'use strict';
// M2.2.2 — Destination-field derivation, automatic column matching and mapping
// validation for the student import preview. This module never writes student
// records; it only describes how source columns would be mapped.

// Student fields this milestone can stage. `class` and `section` are included
// only when the active database actually supports them, so a database without
// the M2.1 sections migration is handled safely (no migration is introduced).
const FIELD_DEFINITIONS = [
  { field: 'admission_number', required: true, column: 'admission_number' },
  { field: 'surname', required: true, column: 'surname' },
  { field: 'first_name', required: true, column: 'first_name' },
  { field: 'other_name', required: false, column: 'other_name' },
  { field: 'class', required: false, column: 'class_id' },
  { field: 'section', required: false, column: 'section_id' },
];

const HEADER_SYNONYMS = {
  admission_number: [
    'admissionnumber', 'admissionno', 'admission', 'admno', 'adm', 'studentid', 'studentnumber',
    'regno', 'registrationnumber', 'registrationno', 'indexnumber', 'rollno', 'rollnumber',
  ],
  surname: ['surname', 'lastname', 'familyname', 'last'],
  first_name: ['firstname', 'givenname', 'forename', 'first'],
  other_name: ['othername', 'othernames', 'middlename', 'middleinitial', 'middle'],
  class: ['class', 'classname', 'grade', 'gradelevel', 'level', 'form'],
  section: ['section', 'sectionname', 'arm', 'stream'],
};

function normalizeHeader(value) {
  return String(value === null || value === undefined ? '' : value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/**
 * Derive supported destinations from the real student schema. `section` is only
 * offered when `students.section_id` exists; nothing is added to the database.
 */
function supportedFields(db) {
  let columns = [];
  try {
    columns = db.prepare('PRAGMA table_info(students)').all().map((c) => c.name);
  } catch (err) {
    columns = [];
  }
  return FIELD_DEFINITIONS
    .filter((def) => columns.length === 0 || columns.includes(def.column))
    .map((def) => ({ field: def.field, required: def.required }));
}

function emptyMapping(headers) {
  return headers.map((h) => ({
    ordinal: h.ordinal,
    source_header: h.source_header,
    duplicate_header: !!h.duplicate_header,
    destination_field: null,
  }));
}

/**
 * Automatic matching: exact synonym matches only. Anything less certain is left
 * for manual mapping, and a second column targeting an already-claimed field is
 * left unmapped so faculty can resolve the conflict explicitly.
 */
function suggestMapping(headers, fields) {
  const available = new Set((fields || []).map((f) => f.field));
  const claimed = new Set();
  return headers.map((header) => {
    const normalized = normalizeHeader(header.source_header);
    let destination = null;
    let conflict = null;
    if (normalized) {
      for (const [field, synonyms] of Object.entries(HEADER_SYNONYMS)) {
        if (!available.has(field) || !synonyms.includes(normalized)) continue;
        if (claimed.has(field)) {
          conflict = field;
        } else {
          destination = field;
          claimed.add(field);
        }
        break;
      }
    }
    const column = {
      ordinal: header.ordinal,
      source_header: header.source_header,
      duplicate_header: !!header.duplicate_header,
      destination_field: destination,
    };
    if (conflict) column.auto_conflict = conflict;
    return column;
  });
}

/**
 * Validate a faculty-supplied mapping. Unknown destinations and duplicate
 * destinations are rejected; missing required destinations are reported so the
 * client can prompt, without silently dropping any column.
 */
function validateMapping(headers, requested, fields) {
  const supported = Array.isArray(fields) ? fields : [];
  const errors = [];
  const columns = headers.map((header) => ({
    ordinal: header.ordinal,
    source_header: header.source_header,
    duplicate_header: !!header.duplicate_header,
    destination_field: null,
  }));
  const byOrdinal = new Map(columns.map((c) => [c.ordinal, c]));

  if (requested === undefined || requested === null) requested = [];
  if (!Array.isArray(requested)) {
    errors.push({ code: 'INVALID_MAPPING', message: 'mapping must be an array of { ordinal, destination_field } entries.' });
    return { columns, errors };
  }

  const usableFields = supported.map((f) => f.field);

  for (const entry of requested) {
    if (!entry || typeof entry !== 'object') {
      errors.push({ code: 'INVALID_MAPPING_ENTRY', message: 'Each mapping entry must be an object.' });
      continue;
    }
    const ordinal = Number(entry.ordinal);
    if (!Number.isInteger(ordinal) || !byOrdinal.has(ordinal)) {
      errors.push({ code: 'UNKNOWN_COLUMN', message: `Mapping entry references unknown column ordinal ${entry.ordinal}.` });
      continue;
    }
    const destination = entry.destination_field;
    if (destination === null || destination === undefined || destination === '') {
      byOrdinal.get(ordinal).destination_field = null;
      continue;
    }
    if (typeof destination !== 'string' || !usableFields.includes(destination)) {
      errors.push({
        code: 'UNKNOWN_DESTINATION',
        message: `Unknown destination field "${destination}". Allowed: ${usableFields.join(', ')}.`,
        ordinal,
      });
      continue;
    }
    byOrdinal.get(ordinal).destination_field = destination;
  }

  // Reject duplicates rather than silently picking a winner.
  const seen = new Map();
  for (const column of columns) {
    if (!column.destination_field) continue;
    if (seen.has(column.destination_field)) {
      const first = seen.get(column.destination_field);
      errors.push({
        code: 'DUPLICATE_DESTINATION',
        message: `Columns "${first.source_header}" and "${column.source_header}" are both mapped to "${column.destination_field}".`,
        destination_field: column.destination_field,
        ordinals: [first.ordinal, column.ordinal],
      });
    } else {
      seen.set(column.destination_field, column);
    }
  }

  return { columns, errors };
}

function summarizeMapping(columns, fields) {
  const mapped = new Map();
  for (const column of columns) {
    if (column.destination_field && !mapped.has(column.destination_field)) {
      mapped.set(column.destination_field, column);
    }
  }
  const missingRequired = fields
    .filter((f) => f.required && !mapped.has(f.field))
    .map((f) => f.field);
  const unmapped = columns
    .filter((c) => !c.destination_field)
    .map((c) => ({ ordinal: c.ordinal, source_header: c.source_header }));
  const counts = new Map();
  for (const column of columns) {
    if (!column.destination_field) continue;
    counts.set(column.destination_field, (counts.get(column.destination_field) || 0) + 1);
  }
  const duplicateDestinations = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([field]) => ({ field, ordinals: columns.filter((c) => c.destination_field === field).map((c) => c.ordinal) }));
  return { missingRequired, unmapped, duplicateDestinations };
}

module.exports = {
  supportedFields,
  emptyMapping,
  suggestMapping,
  validateMapping,
  summarizeMapping,
  normalizeHeader,
  HEADER_SYNONYMS,
  FIELD_DEFINITIONS,
};
