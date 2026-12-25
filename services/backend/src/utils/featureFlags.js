// Local feature flags — free-tier pattern (no paid flag service):
// defaults in code, optional overrides in <dataDir>/feature-flags.json,
// env override CBT_FLAG_<NAME>=on|off for support. Flags gate optional
// behaviour only; exam-critical paths never depend on a flag service.
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  // Telemetry/crash upload: OFF unless the institution explicitly opts
  // in. Even when on, Proctify only records consent locally today —
  // diagnostics are shared manually by the admin (no silent upload).
  telemetryOptIn: false,
  crashReportOptIn: false,
  betaChannel: false, // derived from version at runtime; see diagnostics
};

function loadFlags(dataDir) {
  const flags = { ...DEFAULTS };
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'feature-flags.json'), 'utf8'));
    for (const key of Object.keys(DEFAULTS)) {
      if (typeof raw[key] === 'boolean') flags[key] = raw[key];
    }
  } catch (_) { /* no file = defaults */ }
  for (const key of Object.keys(DEFAULTS)) {
    const env = process.env[`CBT_FLAG_${key.replace(/([A-Z])/g, '_$1').toUpperCase()}`];
    if (env === 'on' || env === 'true') flags[key] = true;
    if (env === 'off' || env === 'false') flags[key] = false;
  }
  return flags;
}

module.exports = { loadFlags, DEFAULTS };
