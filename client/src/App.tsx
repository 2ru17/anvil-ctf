import { useCallback, useEffect, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Sidebar } from './components/Sidebar';
import { StatusBar } from './components/StatusBar';
import { TerminalDrawer } from './components/TerminalDrawer';
import { TopBar } from './components/TopBar';
import {
  bootstrapSession,
  fetchHealth,
  fetchJobDetail,
  fetchJobs,
} from './lib/apiClient';
import type {
  HealthResponse,
  TriageJob,
  TriageJobSummary,
  WorkbenchTabId,
} from './types/api';
import { CyberChefView } from './views/CyberChefView';

export function App() {
  const [activeTab, setActiveTab] = useState<WorkbenchTabId>('triage');
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [jobs, setJobs] = useState<TriageJobSummary[]>([]);
  const [activeJob, setActiveJob] = useState<TriageJob | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalMode, setTerminalMode] = useState<
    'pty' | 'fallback' | 'connecting' | 'disconnected'
  >('connecting');
  const [terminalChdirRequest] = useState<{
    jobId: string;
    seq: number;
  } | null>(null);

  const refreshHealth = useCallback(async (forceRefresh = false) => {
    setHealthLoading(true);
    try {
      const next = await fetchHealth(forceRefresh);
      setHealth(next);
    } catch (err) {
      console.error('[anvil-ctf/client] Health check failed:', err);
    } finally {
      setHealthLoading(false);
    }
  }, []);

  const refreshJobsList = useCallback(async () => {
    try {
      const list = await fetchJobs();
      setJobs(list);
    } catch (err) {
      console.error('[anvil-ctf/client] Failed to load jobs:', err);
    }
  }, []);

  const selectJob = useCallback(async (jobId: string) => {
    try {
      const detail = await fetchJobDetail(jobId);
      setActiveJob(detail);
    } catch (err) {
      console.error('[anvil-ctf/client] Failed to load job details:', err);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        await bootstrapSession();
        await Promise.all([refreshHealth(false), refreshJobsList()]);
      } catch (err) {
        console.error('[anvil-ctf/client] Initial bootstrap failed:', err);
      }
    })();
  }, [refreshHealth, refreshJobsList]);

  useEffect(() => {
    function handleGlobalShortcut(e: KeyboardEvent) {
      if (e.ctrlKey && (e.key === '`' || e.code === 'Backquote')) {
        e.preventDefault();
        setTerminalOpen((prev) => !prev);
      }
    }

    window.addEventListener('keydown', handleGlobalShortcut);
    return () => window.removeEventListener('keydown', handleGlobalShortcut);
  }, []);

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-canvas text-ink">
      <TopBar
        health={health}
        healthLoading={healthLoading}
        onRefreshHealth={() => void refreshHealth(true)}
        activeJob={activeJob}
        jobs={jobs}
        onSelectJob={(jobId) => void selectJob(jobId)}
        onOpenSearch={undefined}
        terminalOpen={terminalOpen}
        onToggleTerminal={() => setTerminalOpen((prev) => !prev)}
      />

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
        <Sidebar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          activeFlagCount={activeJob?.indicators.flags.length ?? 0}
          cyberchefInstalled={health?.cyberchefInstalled ?? false}
        />

        <main className="min-w-0 min-h-0 flex-1 overflow-auto p-2 sm:p-4">
          <ErrorBoundary>
            {activeTab === 'cyberchef' && (
              <CyberChefView
                installed={health?.cyberchefInstalled ?? false}
                onRefreshHealth={() => void refreshHealth(true)}
                healthLoading={healthLoading}
                incomingPayload={null}
              />
            )}
          </ErrorBoundary>
        </main>
      </div>

      <TerminalDrawer
        open={terminalOpen}
        onClose={() => setTerminalOpen(false)}
        activeJobId={activeJob?.jobId ?? null}
        activeJobWorkspace={activeJob?.workspacePath ?? null}
        chdirRequest={terminalChdirRequest}
        knowledgeRun={null}
        onKnowledgeRunFinished={() => {}}
        onModeChange={setTerminalMode}
      />

      <StatusBar
        health={health}
        activeJob={activeJob}
        terminalOpen={terminalOpen}
        terminalMode={terminalMode}
        onToggleTerminal={() => setTerminalOpen((prev) => !prev)}
      />

    </div>
  );
}
