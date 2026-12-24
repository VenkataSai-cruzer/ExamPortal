const crypto = require('crypto');
const dbAccess = require('../db/db');
let _db;
const _getDb = () => _db || (typeof dbAccess.currentDbHandle === 'function' ? dbAccess.currentDbHandle() : dbAccess);
module.exports.getDb = _getDb;
module.exports.setDb = (handle) => { _db = handle; return _db; };

// Tamper-evident audit log: each entry hashes the previous entry's hash
// plus its own fields, forming a chain. Editing or deleting history
// breaks every subsequent hash, which verifyActivityChain() detects.
function entryHash({ prevHash, actor, action, details, ipAddress, createdAt }) {
  return crypto.createHash('sha256')
    .update([prevHash || '', actor, action, details || '', ipAddress || '', createdAt].join('|'))
    .digest('hex');
}

function logActivity(actor, action, details = '', ipAddress = '', dbHandle) {
  const handle = dbHandle || _getDb();
  try {
    const detailsText = typeof details === 'string' ? details : JSON.stringify(details);
    const createdAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
    let prevHash = null;
    let hash = null;
    try {
      const last = handle.prepare(
        'SELECT entry_hash FROM activity_log WHERE entry_hash IS NOT NULL ORDER BY id DESC LIMIT 1'
      ).get();
      prevHash = last ? last.entry_hash : 'GENESIS';
      hash = entryHash({ prevHash, actor, action, details: detailsText, ipAddress, createdAt });
    } catch (e) { /* older schema without hash columns */ }
    handle.prepare(
      `INSERT INTO activity_log (actor, action, details, ip_address, prev_hash, entry_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(actor, action, detailsText, ipAddress, prevHash, hash, createdAt);
  } catch (err) {
    console.error('Failed to write activity log:', err.message);
  }
}

function verifyActivityChain(dbHandle) {
  const handle = dbHandle || _getDb();
  const rows = handle.prepare(
    'SELECT * FROM activity_log WHERE entry_hash IS NOT NULL ORDER BY id ASC'
  ).all();
  let prev = 'GENESIS';
  for (const row of rows) {
    if (row.prev_hash !== prev) return { valid: false, brokenAtId: row.id, checked: rows.length };
    const expected = entryHash({
      prevHash: row.prev_hash, actor: row.actor, action: row.action,
      details: row.details, ipAddress: row.ip_address, createdAt: row.created_at,
    });
    if (expected !== row.entry_hash) return { valid: false, brokenAtId: row.id, checked: rows.length };
    prev = row.entry_hash;
  }
  return { valid: true, checked: rows.length };
}

module.exports.logActivity = logActivity;
module.exports.verifyActivityChain = verifyActivityChain;
module.exports.entryHash = entryHash;
