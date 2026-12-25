'use strict';
// Linux login autostart (freedesktop.org autostart spec).
// app.setLoginItemSettings() is Windows/macOS only and does nothing on
// Linux, so the packaged app writes its own entry into
// ~/.config/autostart on every launch (self-healing if deleted, and the
// Exec path is refreshed after an update/move). TryExec makes desktop
// environments skip the entry silently after uninstall, when the binary
// is gone. Identical copy lives in apps/student-kiosk/ (separate
// Electron packages, no shared workspace).
const fs = require('fs');
const os = require('os');
const path = require('path');

// Desktop-entry Exec quoting: wrap in double quotes, escape " ` $ \ and
// double any % (field codes).
function quoteExecArg(value) {
  return '"' + String(value).replace(/(["`$\\])/g, '\\$1').replace(/%/g, '%%') + '"';
}

function desktopEntry({ name, comment, execPath, args = [] }) {
  const exec = [quoteExecArg(execPath), ...args.map(quoteExecArg)].join(' ');
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${name}`,
    `Comment=${comment}`,
    `Exec=${exec}`,
    `TryExec=${execPath}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    'Hidden=false',
    '',
  ].join('\n');
}

// The real on-disk binary: for AppImage, process.execPath points inside
// the temporary mount, so autostart/relaunch must use $APPIMAGE.
function launchPath(env = process.env, execPath = process.execPath) {
  return env.APPIMAGE || execPath;
}

function ensureLinuxAutostart({ fileName, name, comment, args = [], env = process.env, execPath = process.execPath, homeDir = os.homedir() }) {
  // Per the XDG spec a relative XDG_CONFIG_HOME must be ignored.
  const configHome = (env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME))
    ? env.XDG_CONFIG_HOME : path.join(homeDir, '.config');
  const dir = path.join(configHome, 'autostart');
  const file = path.join(dir, fileName);
  const content = desktopEntry({ name, comment, execPath: launchPath(env, execPath), args });
  fs.mkdirSync(dir, { recursive: true });
  let existing = null;
  try { existing = fs.readFileSync(file, 'utf8'); } catch (e) {}
  if (existing !== content) fs.writeFileSync(file, content, 'utf8');
  return file;
}

module.exports = { quoteExecArg, desktopEntry, launchPath, ensureLinuxAutostart };
