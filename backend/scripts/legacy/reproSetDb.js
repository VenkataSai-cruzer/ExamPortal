// Minimal standalone repro for the route-setDb mutation question.
'use strict';
const path = require('path');
const routePath = path.resolve(__dirname, 'src/routes/admin/studentImportPreview');
const fakeDb = { prepare(q){ return { get(){ return {}; } }; } };

// Require the route module exactly once via a fresh local require.
const p = require(routePath);
console.log('REPRO p ===', typeof p);
console.log('REPRO p.keys:', Object.keys(p));
console.log('REPRO p.hasOwnProperty setDb:', p.hasOwnProperty('setDb'));
console.log('REPRO p.setDb === function?', typeof p.setDb === 'function');
console.log('REPRO p.setDb.toString().slice(0,60):', p.setDb.toString().slice(0,60));

// Now call p.setDb(fakeDb).
const resultOfCall = p.setDb(fakeDb);
console.log('REPRO p.setDb(fakeDb) returned:', resultOfCall);
console.log('REPRO resultOfCall === fakeDb?', resultOfCall === fakeDb);
console.log('REPRO after call p.db === fakeDb?', p.db === fakeDb);
console.log('REPR after call p.db:', p.db);
console.log('REPRO after call p.db is truthy?', !!p.db);
console.log('REPRO after call p.db.prepare exists?', !!p.db && !!p.db.prepare);

// Now read p.db again with a getter-like read.
console.log('REPRO Object.getOwnPropertyDescriptor(p, db):', Object.getOwnPropertyDescriptor(p, 'db'));
console.log('REPRO Object.keys includes db:', Object.keys(p).includes('db'));

// Extra: read via global shadow from test if any (none here).
console.log('REPRO global.__testDb exists?', !!global.__testDb);
