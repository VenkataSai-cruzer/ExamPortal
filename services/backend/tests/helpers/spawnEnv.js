// Environment for servers spawned by tests.
//
// backend/.env is for the operator's real server and may legitimately
// enable TLS. dotenv does not override variables that already exist, so
// spawned servers pin CBT_TLS=0 (honoured by utils/tls.js) and stay on
// plain HTTP no matter what .env says. That keeps `npm test` green on a
// machine whose .env enables HTTPS, matching CI (which has no .env).
// JWT_SECRET and friends still flow through.
module.exports = function testSpawnEnv(overrides = {}) {
  const env = { ...process.env };
  delete env.CBT_TLS_CERT_FILE;
  delete env.CBT_TLS_KEY_FILE;
  env.CBT_TLS = '0';
  env.CBT_SEED_STARTER = '1'; // tests use starter classes/subjects; fresh installs seed none
  env.JWT_SECRET = env.JWT_SECRET && env.JWT_SECRET.length>=32 ? env.JWT_SECRET : 'test-only-jwt-secret-at-least-32-chars-long';
  env.CBT_ADMIN_PASSWORD = env.CBT_ADMIN_PASSWORD || 'test-admin-password';
  return { ...env, ...overrides };
};
