import { existsSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { config } from './config.js';
import { errorHandler } from './errors.js';
import { archiveRouter } from './routes/archive.js';
import { binaryRouter } from './routes/binary.js';
import { cmdBuilderRouter } from './routes/cmdBuilder.js';
import { cryptoRouter } from './routes/crypto.js';
import { diskRouter } from './routes/disk.js';
import { documentRouter } from './routes/document.js';
import { healthRouter } from './routes/health.js';
import { knowledgeRouter } from './routes/knowledge.js';
import { pcapRouter } from './routes/pcap.js';
import { sqliteRouter } from './routes/sqlite.js';
import { terminalExecRouter } from './routes/terminalExec.js';
import { triageRouter } from './routes/triage.js';
import { webRouter } from './routes/web.js';
import { localhostMiddleware, requireSessionToken } from './security/localhostGuard.js';
import { attachTerminalWebSocket } from './ws/terminalWs.js';

export function createWorkbenchServer(): http.Server {
  const app = express();
  app.disable('x-powered-by');
  app.use(localhostMiddleware);
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET' && req.path === '/bootstrap') return next();
    requireSessionToken(req, res, next);
  });
  app.use('/api/triage/upload-base64', express.json({ limit: '16mb' }));
  app.use(express.json({ limit: '1mb' }));

  app.use('/api', healthRouter);
  app.use('/api/triage', triageRouter);
  app.use('/api/archive', archiveRouter);
  app.use('/api/binary', binaryRouter);
  app.use('/api/cmd-builder', cmdBuilderRouter);
  app.use('/api/crypto', cryptoRouter);
  app.use('/api/disk', diskRouter);
  app.use('/api/document', documentRouter);
  app.use('/api/pcap', pcapRouter);
  app.use('/api/sqlite', sqliteRouter);
  app.use('/api/web', webRouter);
  app.use('/api/terminal', terminalExecRouter);
  app.use('/api/knowledge', knowledgeRouter);

  // Serve built client assets when running in production (`npm start`)
  if (existsSync(config.clientDistDir)) {
    app.use(express.static(config.clientDistDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      res.sendFile(path.join(config.clientDistDir, 'index.html'));
    });
  }

  app.use(errorHandler);

  const httpServer = http.createServer(app);
  attachTerminalWebSocket(httpServer);
  return httpServer;
}
