import express from 'express';
import { aiStatus } from '../server/routes.js';

const app = express();
app.get('/api/ai-status', aiStatus);
export default app;
