// SQLite datetime('now') values are UTC but carry no zone marker
// ("2026-12-24 08:48:39"). Parsing them as-is makes the browser treat
// them as local time, so IST users saw times 5.5 hours behind. Treat
// naive DB timestamps as UTC and format in the viewer's timezone.
export function parseDbTimestamp(value?: string | null): Date | null {
  if (!value) return null;
  const raw = String(value).trim();
  const naive = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(raw);
  const date = new Date(naive ? `${raw.replace(' ', 'T')}Z` : raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDbDateTime(value?: string | null): string {
  if (!value) return '—';
  const date = parseDbTimestamp(value);
  if (!date) return String(value);
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
