'use strict';
// M2.2.2 — Private staging storage for student import uploads.
//
// All staged files live under <data>/import-previews/<previewId>/ (or the
// CBT_IMPORT_STAGING_DIR override). Every path used by the application is
// resolved and containment-checked here. The sweep is idempotent, never follows
// symlinks and never touches data for active, unexpired previews.

const fs = require('fs');
const path = require('path');

const ORPHAN_FILE_GRACE_MS = 60 * 60 * 1000; // 1 hour

function stagingRoot(dbHandle) {
  const base = process.env.CBT_IMPORT_STAGING_DIR
    || (dbHandle && dbHandle.DATA_DIR)
    || process.env.CBT_DATA_DIR
    || path.join(__dirname, '..', '..', 'data');
  return path.join(base, 'import-previews');
}

function containmentError() {
  return new Error('Invalid staged file reference');
}

// Resolve a stored staged name (relative to the staging root) with containment.
function resolveStagedPath(root, stagedFileName) {
  const base = path.resolve(root);
  const resolved = path.resolve(base, String(stagedFileName || ''));
  if (resolved !== base && !resolved.startsWith(base + path.sep)) {
    throw containmentError();
  }
  return resolved;
}

function isPreviewDirectoryName(name) {
  return /^\d+$/.test(String(name));
}

function safeUnlink(filePath) {
  try {
    fs.unlinkSync(filePath);
    return true;
  } catch (err) {
    return false;
  }
}

function removeStagedFile(dbHandle, preview) {
  if (!preview || !preview.staged_file_name) return false;
  const root = stagingRoot(dbHandle);
  let target;
  try {
    target = resolveStagedPath(root, preview.staged_file_name);
  } catch (err) {
    // A tampered/legacy name is cleared from the record but never unlinked.
    try { dbHandle.prepare('UPDATE student_import_previews SET staged_file_name = NULL WHERE id = ?').run(preview.id); } catch (e) { /* ignore */ }
    return false;
  }
  const removed = safeUnlink(target);
  try { dbHandle.prepare('UPDATE student_import_previews SET staged_file_name = NULL WHERE id = ?').run(preview.id); } catch (e) { /* ignore */ }
  return removed;
}

function removeTree(dirPath) {
  let removedFiles = 0;
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch (err) {
    return removedFiles;
  }
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    try {
      // Never follow symlinks out of the staging tree: remove the link itself.
      const stats = fs.lstatSync(full);
      if (stats.isSymbolicLink()) {
        safeUnlink(full);
        removedFiles += 1;
      } else if (stats.isDirectory()) {
        removedFiles += removeTree(full);
      } else if (safeUnlink(full)) {
        removedFiles += 1;
      }
    } catch (err) {
      // Permission errors and files disappearing mid-sweep are ignored.
    }
  }
  try { fs.rmdirSync(dirPath); } catch (err) { /* not empty or already gone */ }
  return removedFiles;
}

/**
 * Remove staged files that no longer belong to a usable preview.
 * - previews deleted from the database -> whole directory removed
 * - expired previews -> staged files removed, record marked 'expired'
 * - active previews -> only unreferenced files older than the grace period
 * Never throws for filesystem problems; returns counters instead.
 */
function sweepImportStaging(options) {
  const { db, now = new Date(), logger = console } = options || {};
  const result = {
    root: null,
    removedFiles: 0,
    removedDirectories: 0,
    markedExpired: 0,
    skipped: true,
    errors: [],
  };
  if (!db || typeof db.prepare !== 'function') return result;

  const root = stagingRoot(db);
  result.root = root;
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (err) {
    // Missing staging directory is a normal, clean state.
    return result;
  }
  result.skipped = false;

  const getPreview = db.prepare('SELECT id, status, expires_at, staged_file_name FROM student_import_previews WHERE id = ?');
  const markExpired = db.prepare("UPDATE student_import_previews SET status = 'expired' WHERE id = ?");
  const clearStaged = db.prepare('UPDATE student_import_previews SET staged_file_name = NULL WHERE id = ?');

  for (const entry of entries) {
    const full = path.join(root, entry.name);
    try {
      const stats = fs.lstatSync(full);
      if (stats.isSymbolicLink()) {
        // A link inside the staging root is never followed or counted as data.
        if (safeUnlink(full)) result.removedFiles += 1;
        continue;
      }
      if (!stats.isDirectory()) {
        if (safeUnlink(full)) result.removedFiles += 1;
        continue;
      }
      if (!isPreviewDirectoryName(entry.name)) {
        const removed = removeTree(full);
        if (removed > 0) result.removedFiles += removed;
        result.removedDirectories += 1;
        continue;
      }

      const previewId = Number(entry.name);
      const preview = getPreview.get(previewId);
      if (!preview) {
        const removed = removeTree(full);
        if (removed > 0) result.removedFiles += removed;
        result.removedDirectories += 1;
        continue;
      }

      const expired = preview.status === 'expired'
        || (preview.expires_at && new Date(preview.expires_at) < now);
      if (expired) {
        const removed = removeTree(full);
        if (removed > 0) result.removedFiles += removed;
        result.removedDirectories += 1;
        if (preview.status !== 'expired') {
          markExpired.run(previewId);
          result.markedExpired += 1;
        }
        if (preview.staged_file_name) clearStaged.run(previewId);
        continue;
      }

      // Active preview: drop only files the record does not reference and that
      // are old enough to be leftovers from a failed upload.
      let files = [];
      try { files = fs.readdirSync(full, { withFileTypes: true }); } catch (err) { continue; }
      const referenced = preview.staged_file_name ? path.basename(preview.staged_file_name) : null;
      for (const file of files) {
        if (!file.isFile() || file.name === referenced) continue;
        const target = path.join(full, file.name);
        try {
          const info = fs.lstatSync(target);
          if (info.isSymbolicLink()) { if (safeUnlink(target)) result.removedFiles += 1; continue; }
          if (now.getTime() - info.mtimeMs > ORPHAN_FILE_GRACE_MS && safeUnlink(target)) {
            result.removedFiles += 1;
          }
        } catch (err) { /* ignore */ }
      }
    } catch (err) {
      result.errors.push(`${entry.name}: ${err.code || err.name}`);
      try { logger.warn('[student-import] staging sweep skipped entry', entry.name, err.code || err.name); } catch (e) { /* ignore */ }
    }
  }
  return result;
}

module.exports = {
  stagingRoot,
  resolveStagedPath,
  removeStagedFile,
  sweepImportStaging,
  isPreviewDirectoryName,
  ORPHAN_FILE_GRACE_MS,
};
