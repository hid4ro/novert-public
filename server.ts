import 'dotenv/config';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import extract from './api/extract.js';
import format from './api/format.js';
import aiStatus from './api/ai-status.js';

const app = express();
app.use(extract, format, aiStatus);
if (process.env.NODE_ENV === 'production') {
  app.use(express.static('dist'));
} else {
  const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
  app.use(vite.middlewares);
}
app.listen(Number(process.env.PORT) || 3000, '0.0.0.0');
