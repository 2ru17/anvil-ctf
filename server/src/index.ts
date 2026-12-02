import { createWorkbenchServer } from './app.js';
import { config } from './config.js';
import { probeAllTools } from './exec/toolRegistry.js';
import { ensureTriageRoot } from './security/pathContainment.js';
import { loadExistingJobs } from './triage/jobStore.js';
import { loadPtyModule } from './ws/ptyLoader.js';

async function bootstrapServer(): Promise<void> {
  await ensureTriageRoot();
  await loadExistingJobs();
  const [tools, pty] = await Promise.all([probeAllTools(true), loadPtyModule()]);

  const httpServer = createWorkbenchServer();
  await new Promise<void>((resolve) => {
    httpServer.listen(config.port, config.host, () => {
      const installedCount = tools.filter((t) => t.installed).length;
      console.log(
        `[anvil-ctf/server] Listening strictly on http://${config.host}:${config.port} ` +
          `(tools=${installedCount}/${tools.length}, pty=${pty ? 'enabled' : 'fallback'})`,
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
