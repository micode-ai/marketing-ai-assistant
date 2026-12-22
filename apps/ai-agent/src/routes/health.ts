import { Router } from 'express';
import { MODEL } from '../lib/model';

export const healthRouter = Router();

healthRouter.get('/', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'ai-agent',
    model: MODEL,
    timestamp: new Date().toISOString(),
  });
});
