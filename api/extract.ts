import express from 'express';
import { extract } from '../server/routes.js';

const app = express();
app.post('/api/extract', express.json({ limit: '700kb' }), extract);
export default app;
