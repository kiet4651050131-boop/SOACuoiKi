const { randomUUID } = require('node:crypto');
const { runWithRequestId } = require('./request-context');

function requestLoggingMiddleware(service) {
  return (req, res, next) => {
    const id = typeof req.headers['x-request-id'] === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(req.headers['x-request-id'])
      ? req.headers['x-request-id']
      : randomUUID();
    const started = Date.now();
    req.headers['x-request-id'] = id;
    res.setHeader('X-Request-Id', id);
    const originalJson = res.json.bind(res);
    res.json = (body) => {
      if (Array.isArray(body)) return originalJson(body);
      return originalJson({
        ...(body && typeof body === 'object' ? body : { error: body }),
        request_id: id,
      });
    };
    runWithRequestId(id, () => {
      res.once('finish', () => {
        console.log(JSON.stringify({
          time: new Date().toISOString(),
          request_id: id,
          service,
          path: req.path,
          status: res.statusCode,
          duration_ms: Date.now() - started,
        }));
      });
      next();
    });
  };
}

module.exports = { requestLoggingMiddleware };
