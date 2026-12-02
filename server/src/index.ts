import { createWorkbenchServer } from './app.js';
import { config } from './config.js';
import { probeAllTools } from './exec/toolRegistry.js';
import { ensureTriageRoot } from './security/pathContainment.js';
import { loadExistingJobs } from './triage/jobStore.js';

async function bootstrapServer(): Promise<void> {
  await ensureTriageRoot();
  await loadExistingJobs();

  await probeAllTools(true);
  const httpServer = createWorkbenchServer();
  await new Promise<void>((resolve) => {
    httpServer.listen(config.port, config.host, () => {
      console.log(
        `[anvil-ctf/server] Listening strictly on http://${config.host}:${config.port} `
      );
      resolve();
    });
  });

  const shutdown = () => {
    httpServer.close(() => {
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrapServer().catch((err) => {
  console.error('[anvil-ctf/server] Fatal startup error:', err);
  process.exit(1);
});
