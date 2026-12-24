// Standalone repro #2: determine whether p.setDb(fakeDb) mutates p.db.
'use strict';
process.env.JWT_SECRET = 'repro-secret-for-minimum-length-check-is-long-enough-1234567890';
const p = require('../../src/routes/admin/studentImportPreview');
console.log('RO2 p.db before setDb:', p.db);
const fakeDb = { prepare: () => ({ get: () => ({ n: 1 }) }) };
const r1 = p.setDb(fakeDb);
console.log('RO2 after setDb: p.db =', p.db, 'p.db===r1?', p.db === r1, 'p.db.prepare exists?', !!p.db && !!p.db.prepare);
console.log('RO2 read p.db twice inside a closure (like the handler does):');
const closureRead = (function () { 
  const a = p.db; 
  const b = p.db; 
  return { a, b, eq: a === b }; 
})();
console.log('RO2 closureRead:', closureRead);

// Now try reading once more, with a getter call recorded.
console.log('RO2 getters on p:', Object.getOwnPropertyDescriptor(p, 'db'));
console.log('RO2 p.db again after closure read:', p.db);
console.log('RO2 p.db === fakeDb?', p.db === fakeDb);

// Diagnostic: the handler reads db as a top-level closure variable, not via p.db. We want to
// see whether the SETTER side effect on `settableDatabase._db` reaches the handler's closure `db`.
// The handler captures `db` from module scope. We can check whether module closure `db` is aliased
// to `settableDatabase` or to `residentSetDb` (router.handleError / router.params etc.).
console.log('RO2 module-level closure `db` identity vs router properties:');
console.log('RO2 p.db (router/db proxy) === what handler captures? handler captured db is the value of db variable at module eval time:');
console.log('RO2 p.db accessed as property:', typeof p.db, 'nullish?', p.db == null);
console.log('RO2 p.db getter identity check: Object.getOwnPropertyDescriptor(p, db) === undefined?', Object.getOwnPropertyDescriptor(p, 'db') === undefined);
