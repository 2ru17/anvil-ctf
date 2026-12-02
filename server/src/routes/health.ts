import { Router } from 'express';
import { config, isCyberChefInstalled } from '../config.js';
import { probeAllTools } from '../exec/toolRegistry.js';
import { SESSION_TOKEN } from '../security/localhostGuard.js';
import { getPtyLoadError, isPtyAvailable } from '../ws/ptyLoader.js';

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

healthRouter.get('/health', async (req, res, next) => {
  try {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const tools = await probeAllTools(forceRefresh);
    const installedCount = tools.filter((t) => t.installed).length;

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      data: {
        status: 'ok',
        boundHost: config.host,
        port: config.port,
        uptimeSeconds: Math.floor(process.uptime()),
        workspaceRoot: config.triageRoot,
        ptyAvailable: isPtyAvailable(),
        ptyError: getPtyLoadError(),
        cyberchefInstalled: isCyberChefInstalled(),
        summary: {
          installed: installedCount,
          total: tools.length,
        },
        tools,
      },
    });
  } catch (err) {
    next(err);
  }
});
