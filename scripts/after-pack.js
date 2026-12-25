'use strict';
// Normalize packaged file modes: a build machine with restrictive umask
// must not ship a .deb/AppImage that non-root lab users cannot read/exec.
const fs = require('fs');
const path = require('path');
exports.default = async function afterPack(context) {
  if (context.electronPlatformName === 'win32') return;
  const root = context.appOutDir;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      try {
        const mode = fs.statSync(p).mode;
        fs.chmodSync(p, entry.isDirectory() ? (mode | 0o555) : (mode | 0o444));
      } catch (e) {}
      if (entry.isDirectory()) walk(p);
    }
  };
  try { fs.chmodSync(root, 0o755); walk(root); } catch (e) {}
};
