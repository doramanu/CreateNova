// Structured, metadata-only logging. Request bodies (transcripts, images, keys) are never logged.

export function createLogger({ silent = false } = {}) {
  const write = (level, msg, meta = {}) => {
    if (silent) return;
    const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...meta });
    (level === 'error' ? process.stderr : process.stdout).write(line + '\n');
  };
  return {
    info: (msg, meta) => write('info', msg, meta),
    warn: (msg, meta) => write('warn', msg, meta),
    error: (msg, meta) => write('error', msg, meta)
  };
}

export function requestLogger(log) {
  return (req, res, next) => {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      if (req.path.startsWith('/api/')) {
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        log.info('request', { method: req.method, path: req.route?.path ? req.baseUrl + req.route.path : req.path, status: res.statusCode, ms: Math.round(ms) });
      }
    });
    next();
  };
}
