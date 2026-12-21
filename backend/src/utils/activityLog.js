const dbAccess = require('../db/db');
let _db;
const _getDb = () => _db || (typeof dbAccess.currentDbHandle === 'function' ? dbAccess.currentDbHandle() : dbAccess);
module.exports.getDb = _getDb;
module.exports.setDb = (handle) => { _db = handle; return _db; };

function logActivity(actor, action, details = '', ipAddress = '', dbHandle) {
  const handle = dbHandle || _getDb();
  try {
    handle.prepare(
      `INSERT INTO activity_log (actor, action, details, ip_address) VALUES (?, ?, ?, ?)`
    ).run(actor, action, typeof details === 'string' ? details : JSON.stringify(details), ipAddress);
  } catch (err) {
    console.error('Failed to write activity log:', err.message);
  }
}

module.exports.logActivity = logActivity;