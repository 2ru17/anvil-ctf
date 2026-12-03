import { useCallback, useEffect, useState } from 'react';
import { CommandPalette } from './components/CommandPalette';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Sidebar } from './components/Sidebar';
import { StatusBar } from './components/StatusBar';
import type { KnowledgeSnippet } from './lib/knowledge';
import { TerminalDrawer, type KnowledgeRunRequest } from './components/TerminalDrawer';
import { TopBar } from './components/TopBar';
import {
  bootstrapSession,
  fetchHealth,
  fetchJobDetail,
  fetchJobs,
} from './lib/apiClient';
import { useHandoffNotes } from './lib/useHandoffNotes';
import type {
  HealthResponse,
  SendToFileRef,
  SendToPayload,
  SendToSubTab,
  TriageJob,
  TriageJobSummary,
  WorkbenchTabId,
} from './types/api';
import { CryptoMiscView } from './views/CryptoMiscView';
import { CyberChefView } from './views/CyberChefView';
import { ForensicsView } from './views/ForensicsView';
import { OsintNotesView } from './views/OsintNotesView';
import { TriageView } from './views/TriageView';
import { WebLabView } from './views/WebLabView';

export function App() {
  const [activeTab, setActiveTab] = useState<WorkbenchTabId>('triage');
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [jobs, setJobs] = useState<TriageJobSummary[]>([]);
  const [activeJob, setActiveJob] = useState<TriageJob | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [scratchpadOpen, setScratchpadOpen] = useState(false);
  const [noteSelection, setNoteSelection] = useState<{ id: string; commandIndex?: number } | null>(null);
  const handoff = useHandoffNotes(activeJob);
  const [knowledgeRun, setKnowledgeRun] = useState<KnowledgeRunRequest | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalMode, setTerminalMode] = useState<
    'pty' | 'fallback' | 'connecting' | 'disconnected'
  >('connecting');
  const [terminalDiagnostic, setTerminalDiagnostic] = useState<string>(
    'Terminal dormant until opened. Click to activate and connect.',
  );
  const [terminalReconnectSeq, setTerminalReconnectSeq] = useState(0);
  const [terminalChdirRequest, setTerminalChdirRequest] = useState<{
    jobId: string;
    seq: number;
  } | null>(null);
  const [sendToPayload, setSendToPayload] = useState<SendToPayload | null>(null);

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

  const handleGlobalShortcut = useCallback((event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      setSearchOpen(value => !value);
    } else if (event.ctrlKey && (event.key === '`' || event.code === 'Backquote')) {
      event.preventDefault();
      setTerminalOpen(value => !value);
    }
  }, []);

  useEffect(() => {
    window.addEventListener('keydown', handleGlobalShortcut);
    return () => window.removeEventListener('keydown', handleGlobalShortcut);
  }, [handleGlobalShortcut]);

  const handleJobLoaded = useCallback((job: TriageJob) => {
    setActiveJob(job);
    setJobs((prev) => {
      const summary: TriageJobSummary = {
        jobId: job.jobId,
        createdAt: job.createdAt,
        filename: job.identity.sanitizedName,
        sizeBytes: job.identity.sizeBytes,
        detectedMime: job.identity.detectedMime,
        magicSignature: job.identity.magicSignature,
        domainTags: job.identity.domainTags,
        flagCount: job.indicators.flags.length,
        artifactCount: job.artifacts.length,
      };
      return [summary, ...prev.filter((item) => item.jobId !== job.jobId)];
    });
  }, []);

  const handleSendTo = useCallback(
    (
      targetTab: WorkbenchTabId,
      payload: string,
      label?: string,
      options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
    ) => {
      setSendToPayload({
        targetTab,
        subTab: options?.subTab,
        payload,
        label,
        fileRef: options?.fileRef,
        timestamp: Date.now(),
      });
      setActiveTab(targetTab);
    },
    [],
  );

  const handleKnowledgeRunFinished = useCallback(() => setKnowledgeRun(null), []);

  const handleOpenNote = useCallback((id: string, commandIndex?: number) => {
    setNoteSelection({ id, commandIndex });
    setActiveTab('osint');
  }, []);

  const handleOpenTool = useCallback(
    (tab: WorkbenchTabId, subTab: SendToSubTab, value = '', label?: string) => {
      handleSendTo(tab, value, label, { subTab });
    },
    [handleSendTo],
  );

  function handleRunKnowledge(snippet: KnowledgeSnippet) {
    if (!activeJob || !snippet.recipe || knowledgeRun) return;
    setTerminalOpen(true);
    setKnowledgeRun({ jobId: activeJob.jobId, recipe: snippet.recipe, text: snippet.text });
  }

  const handleOpenInTerminal = useCallback((jobId: string) => {
    setTerminalOpen(true);
    setTerminalChdirRequest({ jobId, seq: Date.now() });
  }, []);

  const handleOpenTriageJob = useCallback(
    (job: TriageJob) => {
      handleJobLoaded(job);
      setActiveTab('triage');
    },
    [handleJobLoaded],
  );

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-canvas text-ink">
      <TopBar
        health={health}
        healthLoading={healthLoading}
        onRefreshHealth={() => void refreshHealth(true)}
        activeJob={activeJob}
        jobs={jobs}
        onSelectJob={(jobId) => void selectJob(jobId)}
        onOpenSearch={() => setSearchOpen(true)}
        terminalOpen={terminalOpen}
        onToggleTerminal={() => setTerminalOpen((prev) => !prev)}
        scratchpadOpen={scratchpadOpen}
        onSetScratchpadOpen={setScratchpadOpen}
        handoffNotes={handoff.notes}
        syncEnabled={handoff.syncEnabled}
        syncState={handoff.syncState}
        statusesByJob={handoff.statusesByJob}
        onToggleSync={handoff.toggleSync}
        onUpdateNotes={handoff.updateNotes}
        onImportNotes={handoff.importNotes}
      />

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
        <Sidebar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          activeFlagCount={activeJob?.indicators.flags.length ?? 0}
          cyberchefInstalled={health?.cyberchefInstalled ?? false}
        />

        <main
          className={`min-w-0 min-h-0 flex-1 overflow-auto ${
            activeTab === 'cyberchef' ? 'p-1 sm:p-1.5' : 'p-2 sm:p-4'
          }`}
        >
          <ErrorBoundary>
            {activeTab === 'triage' && (
              <TriageView
                activeJob={activeJob}
                jobs={jobs}
                onJobLoaded={handleJobLoaded}
                onSelectJob={(jobId) => void selectJob(jobId)}
                onSendTo={handleSendTo}
                onOpenInTerminal={handleOpenInTerminal}
                handoffNotes={handoff.notes}
                syncEnabled={handoff.syncEnabled}
                syncState={handoff.syncState}
                onToggleSync={handoff.toggleSync}
                onUpdateNotes={handoff.updateNotes}
                onImportNotes={handoff.importNotes}
              />
            )}
            {activeTab === 'forensics' && (
              <ForensicsView
                activeJob={activeJob}
                jobs={jobs}
                health={health}
                incomingPayload={sendToPayload}
                onJobLoaded={handleJobLoaded}
                onOpenTriageJob={handleOpenTriageJob}
                onSendTo={handleSendTo}
              />
            )}
            {activeTab === 'crypto' && (
              <CryptoMiscView
                activeJob={activeJob}
                health={health}
                incomingPayload={sendToPayload}
                onOpenTriageJob={handleOpenTriageJob}
                onSendTo={handleSendTo}
              />
            )}
            {activeTab === 'web' && (
              <WebLabView
                activeJob={activeJob}
                jobs={jobs}
                incomingPayload={sendToPayload}
                onSendTo={handleSendTo}
              />
            )}
            {activeTab === 'osint' && (
              <OsintNotesView
                incomingPayload={sendToPayload}
                selection={noteSelection}
                canRun={Boolean(activeJob && !knowledgeRun)}
                onRun={handleRunKnowledge}
              />
            )}
            {activeTab === 'cyberchef' && (
              <CyberChefView
                searchOpen={searchOpen}
                onShortcut={handleGlobalShortcut}
                installed={health?.cyberchefInstalled ?? false}
                onRefreshHealth={() => void refreshHealth(true)}
                healthLoading={healthLoading}
                incomingPayload={sendToPayload}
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
        knowledgeRun={knowledgeRun}
        onKnowledgeRunFinished={handleKnowledgeRunFinished}
        onModeChange={setTerminalMode}
        reconnectRequest={terminalReconnectSeq}
        onDiagnosticChange={setTerminalDiagnostic}
      />

      <StatusBar
        health={health}
        activeJob={activeJob}
        terminalOpen={terminalOpen}
        terminalMode={terminalMode}
        terminalDiagnostic={terminalDiagnostic}
        onToggleTerminal={() => setTerminalOpen((prev) => !prev)}
        onReconnectTerminal={() => {
          setTerminalOpen(true);
          setTerminalReconnectSeq((n) => n + 1);
        }}
      />

      <CommandPalette
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        jobs={jobs}
        onSelectTab={setActiveTab}
        tsharkInstalled={health?.tools.some((tool) => tool.name === 'tshark' && tool.installed) ?? false}
        onOpenTool={handleOpenTool}
        onOpenNote={handleOpenNote}
        onSelectJob={(jobId) => void selectJob(jobId)}
        onToggleTerminal={() => setTerminalOpen((prev) => !prev)}
        onToggleScratchpad={() => setScratchpadOpen((prev) => !prev)}
        onRefreshHealth={() => void refreshHealth(true)}
      />
    </div>
  );
}
