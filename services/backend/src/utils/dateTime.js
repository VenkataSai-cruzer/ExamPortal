// SQLite datetime('now') values are UTC with no zone marker. Anything
// shown to faculty (exports, certificate issue date, cert numbers,
// exam conduct date) must be in the server's local timezone, not UTC:
// in IST the UTC date is still "yesterday" until 05:30 local.
function parseDbTimestamp(value) {
  if (!value) return null;
  const raw = String(value).trim();
  const naive = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(raw);
  const date = new Date(naive ? `${raw.replace(' ', 'T')}Z` : raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

const pad = (n) => String(n).padStart(2, '0');

function localDateString(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatLocalDate(value) {
  const date = parseDbTimestamp(value);
  return date ? localDateString(date) : String(value || '').slice(0, 10);
}

function formatLocalDateTime(value) {
  const date = parseDbTimestamp(value);
  if (!date) return value || '';
  return `${localDateString(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

module.exports = { parseDbTimestamp, localDateString, formatLocalDate, formatLocalDateTime };
