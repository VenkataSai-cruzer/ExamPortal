'use strict';

/**
 * M2.2 final remediation — shared import-activity registry.
 *
 * Confirmation is CPU and database bound. The import pipeline yields between
 * password hashes (bcrypt async), so the event loop keeps serving other
 * requests; this registry lets the rest of the server see that an import is in
 * progress and lets cancellation refuse to interleave with a confirmation.
 *
 * The registry is process-local deliberately: it is a coordination signal, not
 * a job queue. Durable import history lives in `student_import_runs`.
 */

const running = new Map();

function beginImport(previewId) {
  const id = Number(previewId);
  if (!Number.isInteger(id) || id < 1) return false;
  running.set(id, { startedAt: Date.now() });
  return true;
}

function endImport(previewId) {
  running.delete(Number(previewId));
}

function isImportRunning() {
  return running.size > 0;
}

function isPreviewConfirming(previewId) {
  return running.has(Number(previewId));
}

function runningImports() {
  return [...running.entries()].map(([previewId, info]) => ({ previewId, startedAt: info.startedAt }));
}

module.exports = {
  beginImport,
  endImport,
  isImportRunning,
  isPreviewConfirming,
  runningImports,
};
