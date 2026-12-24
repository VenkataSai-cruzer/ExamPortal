// Verifies the better-sqlite3 prebuilt binary loads (no Visual Studio /
// node-gyp build needed). Run after: npm ci --ignore-scripts
const Database = require('better-sqlite3');
const db = new Database(':memory:');
db.exec('CREATE TABLE t (x)');
db.prepare('INSERT INTO t VALUES (?)').run(1);
const row = db.prepare('SELECT x FROM t').get();
db.close();
if (!row || row.x !== 1) { console.error('better-sqlite3 check FAILED'); process.exit(1); }
console.log('better-sqlite3 prebuild OK (' + process.platform + '-' + process.arch + ', Node ' + process.version + ')');
