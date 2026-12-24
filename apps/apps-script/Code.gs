/**
 * Proctify — Google Apps Script hybrid (faculty preparation only).
 *
 * Faculty prepare in their OWN Google Sheet/Drive. This script validates
 * the draft, publishes a signed exam package JSON to the faculty Drive
 * (Published/ folder), serves it to a paired lab server, and receives
 * signed results back into the Results sheet + Drive.
 *
 * Students never use this: no online student mode. Students write only
 * in the lab kiosk, offline, after the lab imports the package.
 *
 * Setup (once, in the faculty Google account):
 *  1. Open the Proctify template workbook (or run setupWorkbook()).
 *  2. Extensions > Apps Script, paste this file as Code.gs.
 *  3. Project Settings > Script Properties, add:
 *       PROCTIFY_PAIRING_KEY  - long random key shared with the lab server
 *       PROCTIFY_PACKAGE_KEY  - 64 hex chars (32 bytes), same value as
 *                               CBT_SYNC_PACKAGE_KEY in lab backend/.env
 *     Never put these keys in a Sheet cell or share them with students.
 *  4. Deploy > New deployment > Web app:
 *       Execute as: Me   |   Who has access: Anyone with the link
 *     The pairing key (not the link) is the security gate for lab calls.
 *  5. Give the lab admin the /exec URL + pairing key for backend/.env:
 *       CBT_APPS_SCRIPT_URL, CBT_APPS_SCRIPT_PAIRING_KEY
 *
 * Package format: proctify-sync-v1, identical to the lab package format.
 * Apps Script has no Ed25519/AES-GCM, so packages are HMAC-SHA256 signed
 * and the answer key is HMAC-stream encrypted (encrypt-then-MAC); the
 * lab server verifies/decrypts both. Answer keys are never plaintext
 * in the published package.
 */

var TABS = {
  classes: 'Registry_Classes',
  subjects: 'Registry_Subjects',
  students: 'Students',
  questions: 'Questions',
  exam: 'Exam_Draft',
  results: 'Results'
};
var HEADERS = {
  Registry_Classes: ['canonical_code', 'canonical_name', 'aliases'],
  Registry_Subjects: ['canonical_code', 'canonical_name', 'aliases'],
  Students: ['registration_number', 'name', 'class_code', 'class_name'],
  Questions: ['subject_code', 'subject_name', 'class_code', 'class_name',
    'question_text', 'option_a', 'option_b', 'option_c', 'option_d',
    'correct_answer', 'difficulty', 'marks'],
  Exam_Draft: ['title', 'subject_code', 'class_code', 'duration_minutes',
    'questions_per_student', 'question_delivery', 'seating_mode',
    'pass_mark_percent', 'instructions'],
  Results: ['registration_number', 'name', 'class_code', 'subject_code',
    'exam_title', 'score', 'total', 'percentage', 'passed', 'submitted_at']
};

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Proctify')
    .addItem('Set up workbook tabs', 'setupWorkbook')
    .addItem('Validate draft', 'validateDraftUi')
    .addItem('Publish package to Drive', 'publishPackageUi')
    .addToUi();
}

/** Create tabs, headers, canonical-code dropdowns. Safe to re-run. */
function setupWorkbook() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(HEADERS).forEach(function (name) {
    var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
    sheet.getRange(1, 1, 1, HEADERS[name].length).setValues([HEADERS[name]])
      .setFontWeight('bold');
    sheet.setFrozenRows(1);
  });
  seedRegistry_(ss);
  applyDropdowns_(ss);
  return 'Workbook ready. Fill Students, Questions and one Exam_Draft row, then Proctify > Validate draft.';
}

function seedRegistry_(ss) {
  var classes = ss.getSheetByName(TABS.classes);
  if (classes.getLastRow() < 2) {
    classes.getRange(2, 1, 3, 3).setValues([
      ['III-CSE-A', 'III CSE-A', '3 CSE A'],
      ['III-CSE-B', 'III CSE-B', '3 CSE B'],
      ['II-CSE-A', 'II CSE-A', '2 CSE A']
    ]);
  }
  var subjects = ss.getSheetByName(TABS.subjects);
  if (subjects.getLastRow() < 2) {
    subjects.getRange(2, 1, 3, 3).setValues([
      ['DATA-STRUCTURES', 'Data Structures', 'DSA'],
      ['DBMS', 'Database Management Systems', 'DBMS'],
      ['OPERATING-SYSTEMS', 'Operating Systems', 'OS']
    ]);
  }
}

/** Dropdowns from registry tabs: canonical codes are selected, never
 *  free-typed, so lab tally never breaks on spelling. */
function applyDropdowns_(ss) {
  function rule(range) {
    return SpreadsheetApp.newDataValidation().requireValueInRange(range, true)
      .setAllowInvalid(false).build();
  }
  var classCodes = ss.getSheetByName(TABS.classes).getRange('A2:A200');
  var subjectCodes = ss.getSheetByName(TABS.subjects).getRange('A2:A200');
  ss.getSheetByName(TABS.students).getRange('C2:C2000').setDataValidation(rule(classCodes));
  var q = ss.getSheetByName(TABS.questions);
  q.getRange('A2:A5000').setDataValidation(rule(subjectCodes));
  q.getRange('C2:C5000').setDataValidation(rule(classCodes));
  q.getRange('J2:J5000').setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['A', 'B', 'C', 'D'], true).build());
  q.getRange('K2:K5000').setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['easy', 'medium', 'hard'], true).build());
  var exam = ss.getSheetByName(TABS.exam);
  exam.getRange('B2:B50').setDataValidation(rule(subjectCodes));
  exam.getRange('C2:C50').setDataValidation(rule(classCodes));
  exam.getRange('F2:F50').setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['same', 'random'], true).build());
  exam.getRange('G2:G50').setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['normal', 'toast'], true).build());
}

function rows_(sheetName) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  if (!sheet || sheet.getLastRow() < 2) return [];
  var values = sheet.getDataRange().getValues();
  var headers = values[0].map(function (h) { return String(h).trim(); });
  return values.slice(1)
    .filter(function (row) { return row.some(function (c) { return String(c).trim() !== ''; }); })
    .map(function (row) {
      var obj = {};
      headers.forEach(function (h, i) { obj[h] = row[i]; });
      return obj;
    });
}
function registry_(sheetName) {
  return rows_(sheetName).map(function (r) {
    return {
      canonical_code: String(r.canonical_code || '').trim().toUpperCase(),
      code: String(r.canonical_code || '').trim().toUpperCase(),
      name: String(r.canonical_name || '').trim(),
      aliases: String(r.aliases || '').split(',').map(function (a) { return a.trim(); })
        .filter(function (a) { return a; })
    };
  }).filter(function (r) { return r.canonical_code && r.name; });
}
function splitName_(name) {
  var parts = String(name || '').trim().split(/\s+/).filter(function (p) { return p; });
  return {
    surname: parts.length > 1 ? parts[parts.length - 1] : (parts[0] || ''),
    first_name: parts.length > 1 ? parts.slice(0, -1).join(' ') : '',
    other_name: null
  };
}

/** Validate codes/counts/duplicates. Returns {ok, errors, summary}. */
function validateDraft() {
  var errors = [];
  var classes = registry_(TABS.classes);
  var subjects = registry_(TABS.subjects);
  var classCodes = {}; classes.forEach(function (c) { classCodes[c.canonical_code] = c; });
  var subjectCodes = {}; subjects.forEach(function (s) { subjectCodes[s.canonical_code] = s; });
  var examRows = rows_(TABS.exam);
  if (examRows.length !== 1) errors.push('Exam_Draft must have exactly one exam row (found ' + examRows.length + ').');
  var exam = examRows[0] || {};
  var examClass = String(exam.class_code || '').trim().toUpperCase();
  var examSubject = String(exam.subject_code || '').trim().toUpperCase();
  if (!classCodes[examClass]) errors.push('Exam class_code "' + examClass + '" is not in Registry_Classes. Select it from the dropdown.');
  if (!subjectCodes[examSubject]) errors.push('Exam subject_code "' + examSubject + '" is not in Registry_Subjects. Select it from the dropdown.');
  if (['normal', 'toast'].indexOf(String(exam.seating_mode || 'normal').toLowerCase()) < 0) {
    errors.push('seating_mode must be normal or toast.');
  }
  var students = rows_(TABS.students).filter(function (s) {
    return String(s.class_code || '').trim().toUpperCase() === examClass;
  });
  var seen = {};
  students.forEach(function (s, i) {
    var reg = String(s.registration_number || '').trim();
    if (!reg || !String(s.name || '').trim()) errors.push('Students row ' + (i + 2) + ': registration_number and name are required.');
    if (seen[reg]) errors.push('Duplicate registration_number ' + reg + ' in Students.');
    seen[reg] = true;
  });
  if (!students.length) errors.push('No students for class ' + examClass + ' in Students tab.');
  var questions = rows_(TABS.questions).filter(function (q) {
    return String(q.subject_code || '').trim().toUpperCase() === examSubject;
  });
  questions.forEach(function (q, i) {
    ['question_text', 'option_a', 'option_b', 'option_c', 'option_d'].forEach(function (f) {
      if (!String(q[f] || '').trim()) errors.push('Questions row ' + (i + 2) + ': ' + f + ' is empty.');
    });
    if (['A', 'B', 'C', 'D'].indexOf(String(q.correct_answer || '').trim().toUpperCase()) < 0) {
      errors.push('Questions row ' + (i + 2) + ': correct_answer must be A, B, C or D.');
    }
  });
  if (!questions.length) errors.push('No questions for subject ' + examSubject + ' in Questions tab.');
  return {
    ok: errors.length === 0, errors: errors,
    summary: {
      title: String(exam.title || ''), class_code: examClass, subject_code: examSubject,
      students: students.length, questions: questions.length,
      seating_mode: String(exam.seating_mode || 'normal').toLowerCase()
    }
  };
}
function validateDraftUi() {
  var v = validateDraft();
  SpreadsheetApp.getUi().alert(v.ok
    ? 'Draft OK: ' + v.summary.students + ' students, ' + v.summary.questions
      + ' questions, ' + v.summary.class_code + ' / ' + v.summary.subject_code
      + ', seating ' + v.summary.seating_mode + '.'
    : 'Fix these first:\n\n' + v.errors.join('\n'));
  return v;
}

/* ---- package crypto: must match lab backend hybridSync.js ---- */
function canonical_(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical_).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map(function (k) {
      return JSON.stringify(k) + ':' + canonical_(v[k] === undefined ? null : v[k]);
    }).join(',') + '}';
  }
  return JSON.stringify(v === undefined ? null : v);
}
function sha256Hex_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}
function packageKeyBytes_() {
  var raw = PropertiesService.getScriptProperties().getProperty('PROCTIFY_PACKAGE_KEY') || '';
  raw = raw.trim();
  var bytes;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    bytes = [];
    for (var i = 0; i < 64; i += 2) bytes.push(parseInt(raw.substr(i, 2), 16));
  } else if (raw) {
    bytes = Utilities.base64Decode(raw).map(function (b) { return b & 0xff; });
  }
  if (!bytes || bytes.length !== 32) {
    throw new Error('Set Script Property PROCTIFY_PACKAGE_KEY to 64 hex chars (32 bytes), '
      + 'the same value as CBT_SYNC_PACKAGE_KEY on the lab server.');
  }
  return bytes;
}
function hmacBytes_(keyBytes, messageBytes) {
  return Utilities.computeHmacSha256Signature(messageBytes, keyBytes)
    .map(function (b) { return b & 0xff; });
}
function utf8Bytes_(text) {
  return Utilities.newBlob(text).getBytes().map(function (b) { return b & 0xff; });
}
function b64url_(bytes) {
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}
function encryptAnswerKey_(answerKey) {
  var key = packageKeyBytes_();
  var iv = [];
  for (var i = 0; i < 12; i++) iv.push(Math.floor(Math.random() * 256));
  var plain = utf8Bytes_(canonical_(answerKey));
  var cipher = [];
  for (var off = 0, counter = 0; off < plain.length; off += 32, counter++) {
    var block = hmacBytes_(key, utf8Bytes_('proctify-stream:').concat(iv, utf8Bytes_(String(counter))));
    for (var j = 0; j < 32 && off + j < plain.length; j++) cipher.push(plain[off + j] ^ block[j]);
  }
  var tag = hmacBytes_(key, utf8Bytes_('proctify-tag:').concat(iv, cipher));
  return {
    alg: 'HMAC-STREAM-V1',
    key_id: Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, key)
      .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('').slice(0, 16),
    iv: b64url_(iv), tag: b64url_(tag), data: b64url_(cipher)
  };
}

/** Build + sign the exam package from the Sheet. Answer key encrypted. */
function buildPackage() {
  var v = validateDraft();
  if (!v.ok) throw new Error(v.errors.join('\n'));
  var classes = registry_(TABS.classes);
  var subjects = registry_(TABS.subjects);
  var examRow = rows_(TABS.exam)[0];
  var classCode = v.summary.class_code;
  var subjectCode = v.summary.subject_code;
  var classEntry = classes.filter(function (c) { return c.canonical_code === classCode; })[0];
  var subjectEntry = subjects.filter(function (s) { return s.canonical_code === subjectCode; })[0];
  var questionRows = rows_(TABS.questions).filter(function (q) {
    return String(q.subject_code || '').trim().toUpperCase() === subjectCode;
  });
  var questions = questionRows.map(function (q, i) {
    return {
      external_id: 'sheet-q' + (i + 1),
      question_text: String(q.question_text), option_a: String(q.option_a),
      option_b: String(q.option_b), option_c: String(q.option_c), option_d: String(q.option_d),
      question_type: 'mcq', difficulty: String(q.difficulty || 'medium').toLowerCase(),
      image_path: null, marks: Number(q.marks) || 1,
      subject_name: subjectEntry.name, subject_code: subjectCode,
      subject_aliases: subjectEntry.aliases,
      class_name: classEntry.name, class_code: classCode, class_aliases: classEntry.aliases
    };
  });
  var answerKey = questionRows.map(function (q, i) {
    return {
      external_id: 'sheet-q' + (i + 1),
      correct_option: String(q.correct_answer).trim().toUpperCase(), model_answer: null
    };
  });
  var students = rows_(TABS.students)
    .filter(function (s) { return String(s.class_code || '').trim().toUpperCase() === classCode; })
    .map(function (s) {
      var name = splitName_(s.name);
      return {
        admission_number: String(s.registration_number).trim(),
        surname: name.surname, first_name: name.first_name, other_name: null, active: 1,
        class_name: classEntry.name, class_code: classCode, class_aliases: classEntry.aliases
      };
    });
  var seatingMode = v.summary.seating_mode === 'toast' ? 'random' : 'normal';
  var encrypted = encryptAnswerKey_(answerKey);
  var payload = {
    format: 'proctify-sync-v1', kind: 'exam',
    package_id: Utilities.getUuid(),
    created_at: new Date().toISOString(), source: 'apps-script-faculty-drive',
    online_student_mode: false,
    registry: { classes: classes, subjects: subjects },
    exam: {
      external_ref: 'apps-script-' + classCode + '-' + subjectCode,
      title: String(examRow.title || (subjectEntry.name + ' — ' + classEntry.name)),
      subject_name: subjectEntry.name, subject_code: subjectCode,
      subject_canonical_code: subjectCode, subject_aliases: subjectEntry.aliases,
      class_name: classEntry.name, class_code: classCode,
      class_canonical_code: classCode, class_aliases: classEntry.aliases,
      duration_minutes: Number(examRow.duration_minutes) || 60,
      num_questions: Number(examRow.questions_per_student) || questions.length,
      pass_mark_percent: Number(examRow.pass_mark_percent) || 40,
      shuffle_questions: 1, shuffle_options: 1,
      instructions: String(examRow.instructions || '') || null,
      description: null, negative_marking: 0, adaptive: 0,
      question_delivery: String(examRow.question_delivery || 'same').toLowerCase(),
      is_practice: 0, results_visibility: 'manual'
    },
    questions: questions,
    answer_key_encrypted: encrypted,
    students: students,
    seating: {
      mode: seatingMode,
      mode_label: seatingMode === 'random' ? 'Toast (random)' : 'Normal (roll-number order)',
      lab_agnostic: true, prefer_assignments: false, assignments: []
    },
    summary: {
      questions: questions.length, students: students.length,
      expected_students: students.length, seating_mode: seatingMode,
      lab_agnostic: true, subject_code: subjectCode, class_code: classCode,
      registry: { classes: classes.length, subjects: subjects.length }
    }
  };
  var checksum = sha256Hex_(canonical_(payload));
  var signed = {};
  Object.keys(payload).forEach(function (k) { signed[k] = payload[k]; });
  signed.checksum = checksum;
  signed.signature_alg = 'HMAC-SHA256';
  // Lab verifies over canonical({payload..., checksum}); signature and
  // signature_alg are excluded from that object.
  var verifyObj = {};
  Object.keys(payload).forEach(function (k) { verifyObj[k] = payload[k]; });
  verifyObj.checksum = checksum;
  signed.signature = b64url_(hmacBytes_(packageKeyBytes_(),
    utf8Bytes_(canonical_(verifyObj))));
  return signed;
}

function publishedFolder_() {
  var ssFile = DriveApp.getFileById(SpreadsheetApp.getActiveSpreadsheet().getId());
  var parents = ssFile.getParents();
  var root = parents.hasNext() ? parents.next() : DriveApp.getRootFolder();
  var folders = root.getFoldersByName('Proctify Published');
  return folders.hasNext() ? folders.next() : root.createFolder('Proctify Published');
}

/** Publish signed package JSON to faculty Drive Published folder. */
function publishPackage() {
  var pkg = buildPackage();
  var folder = publishedFolder_();
  var name = 'proctify-' + pkg.summary.class_code + '-' + pkg.summary.subject_code
    + '-' + pkg.package_id + '.sync.json';
  folder.createFile(name, JSON.stringify(pkg), MimeType.PLAIN_TEXT);
  return { package_id: pkg.package_id, file: name, summary: pkg.summary };
}
function publishPackageUi() {
  var r = publishPackage();
  SpreadsheetApp.getUi().alert('Published to Drive folder "Proctify Published":\n' + r.file
    + '\n\nLab server: Hybrid Sync > Pull from faculty Drive.');
  return r;
}

function listPublished_() {
  var files = publishedFolder_().getFiles();
  var out = [];
  while (files.hasNext()) {
    var f = files.next();
    if (/\.sync\.json$/.test(f.getName())) {
      out.push({
        file_id: f.getId(), name: f.getName(),
        created_at: f.getDateCreated().toISOString(),
        package_id: (f.getName().match(/([0-9a-f-]{36})\.sync\.json$/) || [])[1] || null
      });
    }
  }
  return out.sort(function (a, b) { return b.created_at.localeCompare(a.created_at); });
}
function pullPackage_(packageId) {
  var list = listPublished_();
  var target = packageId
    ? list.filter(function (p) { return p.package_id === packageId; })[0]
    : list[0];
  if (!target) return null;
  return JSON.parse(DriveApp.getFileById(target.file_id).getBlob().getDataAsString());
}

/** Receive signed results: write Results rows + JSON to faculty Drive. */
function receiveResults_(pkg) {
  if (!pkg || pkg.format !== 'proctify-sync-v1' || pkg.kind !== 'results') {
    throw new Error('Not a Proctify results package.');
  }
  var folder = publishedFolder_();
  folder.createFile('proctify-results-' + pkg.package_id + '.sync.json',
    JSON.stringify(pkg), MimeType.PLAIN_TEXT);
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(TABS.results);
  var rows = (pkg.attempts || []).map(function (a) {
    return [
      a.admission_number,
      [a.surname, a.first_name].filter(function (x) { return x; }).join(' '),
      pkg.exam.class_code || '', pkg.exam.subject_code || '', pkg.exam.title || '',
      a.score, a.total_questions, a.percentage, a.passed ? 'PASS' : 'FAIL',
      a.submitted_at || ''
    ];
  });
  if (rows.length) {
    sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, HEADERS.Results.length)
      .setValues(rows);
  }
  return { written_rows: rows.length, summary: pkg.summary || {} };
}

/**
 * Web app endpoint for the paired lab server only.
 * POST JSON {action: 'list'|'pull'|'results', pairing_key, package_id?, package?}
 */
function doPost(e) {
  try {
    var body = JSON.parse(e.postData.contents || '{}');
    var expected = PropertiesService.getScriptProperties()
      .getProperty('PROCTIFY_PAIRING_KEY') || '';
    if (!expected || body.pairing_key !== expected) {
      return json_({ ok: false, error: 'Invalid pairing key.' });
    }
    if (body.action === 'list') return json_({ ok: true, packages: listPublished_() });
    if (body.action === 'pull') {
      var pkg = pullPackage_(body.package_id);
      if (!pkg) return json_({ ok: false, error: 'No published package found in faculty Drive.' });
      return json_({ ok: true, package: pkg });
    }
    if (body.action === 'results') {
      return json_({ ok: true, result: receiveResults_(body.package) });
    }
    return json_({ ok: false, error: 'Unknown action.' });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}
function doGet() {
  return json_({
    ok: true, service: 'proctify-apps-script-hybrid',
    online_student_mode: false,
    note: 'Lab server POSTs with pairing key. Students never use this.'
  });
}
function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
