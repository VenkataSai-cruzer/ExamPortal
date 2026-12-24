// Lab results packages carry SQLite datetime('now') values: UTC with no
// zone marker ("2026-12-24 11:38:00"). `new Date(value)` treats those as
// local time, so IST faculty saw submitted times 5.5 hours behind.
// Treat naive timestamps as UTC and format in the viewer's timezone;
// values that already carry a zone (ISO with Z/offset) pass through.
export function parsePackageTimestamp(value?: string | null): Date | null {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const naive = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(raw);
  const date = new Date(naive ? `${raw.replace(' ', 'T')}Z` : raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatPackageDateTime(value?: string | null): string {
  if (!value) return '—';
  const date = parsePackageTimestamp(value);
  if (!date) return String(value);
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Unambiguous ISO form for CSV export (naive lab UTC gains its Z). */
export function packageTimestampToIso(value?: string | null): string {
  const date = parsePackageTimestamp(value);
  return date ? date.toISOString() : String(value || '');
}
