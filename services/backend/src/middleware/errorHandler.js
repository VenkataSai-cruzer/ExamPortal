// Global JSON error handler. Without it, a malformed JSON body got
// Express's default HTML error page and a synchronous throw in a
// route leaked a stack page to the LAN; an async throw in Express 4
// is not forwarded here at all, so routes that can throw validate
// their input types up front (see routes/auth.js).
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  let status = Number(err && (err.status || err.statusCode)) || 500;
  let message = 'Something went wrong. Please try again.';
  if (err && err.type === 'entity.parse.failed') {
    status = 400;
    message = 'Request body is not valid JSON.';
  } else if (err && err.type === 'entity.too.large') {
    status = 413;
    message = 'Request body is too large.';
  } else if (status >= 400 && status < 500 && err && err.message) {
    message = err.message;
  }
  if (status >= 500) console.error('[error]', req.method, req.path, err && err.message);
  if (req.path && req.path.startsWith('/api')) {
    return res.status(status).json({ error: message });
  }
  return res.status(status).type('text/plain').send(message);
}

// Unknown API routes answer JSON 404, never the SPA shell (a typo'd
// endpoint returning index.html with 200 hid real client bugs).
function apiNotFound(req, res) {
  res.status(404).json({ error: 'Not found.' });
}

module.exports = { errorHandler, apiNotFound };
