const D = require('./node_modules/better-sqlite3');
require('dotenv').config();
const db = new D(process.env.CBT_DATA_DIR + '/cbt.db');
const r = db.prepare('UPDATE students SET password_reset=0').run();
console.log('Cleared password_reset for', r.changes, 'students');
db.close();
