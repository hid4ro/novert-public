import express from 'express';
import type { ErrorRequestHandler } from 'express';
import { format } from '../server/routes.js';

const app = express();
app.post('/api/format', express.json({ limit: '700kb' }), format);

const formatError: ErrorRequestHandler = (error, _req, res, _next) => {
  const status = error.status;
  res.set('Cache-Control', 'no-store');
  if (status >= 400 && status < 500) {
    res.status(status).json({ reason: 'refused' });
  } else {
    res.status(502).json({ reason: 'failed' });
  }
};
app.use(formatError);

export default app;
