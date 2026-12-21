function sanitizeText(value) {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'string') return value;
  // Remove HTML tags while preserving text content and common math notation.
  return value.replace(/<\/?[^>]+(>|$)/g, '').trim();
}

function sanitizeObject(obj, fields) {
  const out = { ...obj };
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(out, field)) {
      out[field] = sanitizeText(out[field]);
    }
  }
  return out;
}

module.exports = { sanitizeText, sanitizeObject };