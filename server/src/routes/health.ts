import { Router } from 'express';
import { config } from '../config.js';
import { SESSION_TOKEN } from '../security/localhostGuard.js';

export const healthRouter = Router();

healthRouter.get('/bootstrap', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    data: {
      sessionToken: SESSION_TOKEN,
      workspaceRoot: config.triageRoot,
      maxUploadBytes: config.maxUploadBytes,
    },
  });
});
