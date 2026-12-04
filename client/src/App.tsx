import { useCallback, useEffect, useState } from 'react';
import { CommandPalette } from './components/CommandPalette';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GlobalDropOverlay } from './components/GlobalDropOverlay';
import { KeyboardShortcutsModal } from './components/KeyboardShortcutsModal';
import { Sidebar } from './components/Sidebar';
import { StatusBar } from './components/StatusBar';
import { knowledgeSections, type KnowledgeSnippet } from './lib/knowledge';
import { TerminalDrawer, type KnowledgeRunRequest } from './components/TerminalDrawer';
import { TopBar } from './components/TopBar';
import {
  bootstrapSession,
  fetchHealth,
  fetchJobDetail,
  fetchJobs,
  uploadTriageFile,
} from './lib/apiClient';
import { useHandoffNotes } from './lib/useHandoffNotes';
import type {
  HealthResponse,
  SendToFileRef,
  SendToPayload,
  SendToSubTab,
  TerminalDirTarget,
  TriageJob,
  TriageJobSummary,
  WorkbenchTabId,
} from './types/api';
import { CommandBuilderView } from './views/CommandBuilderView';
import { CryptoMiscView } from './views/CryptoMiscView';
import { CyberChefView } from './views/CyberChefView';
import { ForensicsView } from './views/ForensicsView';
import { OsintNotesView } from './views/OsintNotesView';
import { TriageView } from './views/TriageView';
import { WebLabView } from './views/WebLabView';

const WORKBENCH_ORDER: WorkbenchTabId[] = [
  'triage',
  'forensics',
  'crypto',
  'web',
  'osint',
  'cyberchef',
  'cmdbuilder',
];

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => Element | null;
  };
  const tag = el.tagName?.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === 'function' && el.closest('.xterm')) return true;
  return false;
}

export function App() {
  const [activeTab, setActiveTab] = useState<WorkbenchTabId>('triage');
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [jobs, setJobs] = useState<TriageJobSummary[]>([]);
  const [activeJob, setActiveJob] = useState<TriageJob | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [scratchpadOpen, setScratchpadOpen] = useState(false);
  const [globalUploading, setGlobalUploading] = useState(false);
  const [globalDropError, setGlobalDropError] = useState<string | null>(null);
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
    jobId: string | null;
    target?: TerminalDirTarget;
    seq: number;
  } | null>(null);
  const [terminalCommandRequest, setTerminalCommandRequest] = useState<{
    command: string;
    execute?: boolean;
    seq: number;
  } | null>(null);
  const [builderCommandSeed, setBuilderCommandSeed] = useState<{
    command: string;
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

  const handleGlobalShortcut = useCallback(
    (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setShortcutsOpen(false);
        setSearchOpen((value) => !value);
        return;
      }
      if (event.ctrlKey && (event.key === '`' || event.code === 'Backquote')) {
        event.preventDefault();
        setTerminalOpen((value) => !value);
        return;
      }
      if (event.key === 'Escape') {
        setShortcutsOpen(false);
        setSearchOpen(false);
        setScratchpadOpen(false);
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey || isEditableTarget(event.target)) {
        return;
      }
      if (event.key === '?') {
        event.preventDefault();
        setSearchOpen(false);
        setShortcutsOpen((value) => !value);
        return;
      }
      if (!searchOpen && !shortcutsOpen && event.key >= '1' && event.key <= '7') {
        const nextTab = WORKBENCH_ORDER[Number.parseInt(event.key, 10) - 1];
        if (nextTab) {
          event.preventDefault();
          setActiveTab(nextTab);
        }
      }
    },
    [searchOpen, shortcutsOpen],
  );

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
    setTerminalChdirRequest({ jobId, target: 'input', seq: Date.now() });
  }, []);

  const handleRunCommandInTerminal = useCallback((command: string, execute = false) => {
    setTerminalOpen(true);
    setTerminalCommandRequest({ command, execute, seq: Date.now() });
  }, []);

  const handleOpenInBuilder = useCallback((command: string) => {
    setBuilderCommandSeed({ command, seq: Date.now() });
    setActiveTab('cmdbuilder');
  }, []);

  const handleOpenCommandGlossary = useCallback(() => {
    const firstGlossary = knowledgeSections.find(
      (section) => section.document === 'CLI Command Glossary',
    );
    if (firstGlossary) {
      setNoteSelection({ id: firstGlossary.id });
    }
    setActiveTab('osint');
  }, []);

  const handleOpenTriageJob = useCallback(
    (job: TriageJob) => {
      handleJobLoaded(job);
      setActiveTab('triage');
    },
    [handleJobLoaded],
  );

  const handleGlobalFileDrop = useCallback(
    (file: File) => {
      setGlobalDropError(null);
      setGlobalUploading(true);
      void uploadTriageFile(file)
        .then((job) => {
          handleOpenTriageJob(job);
        })
        .catch((err) => {
          setGlobalDropError(err instanceof Error ? err.message : 'File upload failed');
        })
        .finally(() => {
          setGlobalUploading(false);
        });
    },
    [handleOpenTriageJob],
  );

  const handleJumpToTriage = useCallback(() => {
    setActiveTab('triage');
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
        onOpenSearch={() => {
          setShortcutsOpen(false);
          setSearchOpen(true);
        }}
        onOpenShortcuts={() => {
          setSearchOpen(false);
          setShortcutsOpen(true);
        }}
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
                onRunCommandInTerminal={handleRunCommandInTerminal}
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
                onJumpToTriage={handleJumpToTriage}
              />
            )}
            {activeTab === 'crypto' && (
              <CryptoMiscView
                activeJob={activeJob}
                health={health}
                incomingPayload={sendToPayload}
                onOpenTriageJob={handleOpenTriageJob}
                onSendTo={handleSendTo}
                onJumpToTriage={handleJumpToTriage}
              />
            )}
            {activeTab === 'web' && (
              <WebLabView
                activeJob={activeJob}
                jobs={jobs}
                incomingPayload={sendToPayload}
                onSendTo={handleSendTo}
                onOpenTriageJob={handleOpenTriageJob}
                onRunCommandInTerminal={handleRunCommandInTerminal}
              />
            )}
            {activeTab === 'osint' && (
              <OsintNotesView
                incomingPayload={sendToPayload}
                selection={noteSelection}
                canRun={Boolean(activeJob && !knowledgeRun)}
                onRun={handleRunKnowledge}
                onOpenInBuilder={handleOpenInBuilder}
              />
            )}
            {activeTab === 'cyberchef' && (
              <CyberChefView
                searchOpen={searchOpen}
                shortcutsOpen={shortcutsOpen}
                onShortcut={handleGlobalShortcut}
                installed={health?.cyberchefInstalled ?? false}
                onRefreshHealth={() => void refreshHealth(true)}
                healthLoading={healthLoading}
                incomingPayload={sendToPayload}
              />
            )}
            {activeTab === 'cmdbuilder' && (
              <CommandBuilderView
                activeJob={activeJob}
                health={health}
                incomingSeed={builderCommandSeed}
                onRunInTerminal={(cmd) => handleRunCommandInTerminal(cmd, true)}
                onOpenGlossary={handleOpenCommandGlossary}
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
        commandRequest={terminalCommandRequest}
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
        onOpenShortcuts={() => {
          setSearchOpen(false);
          setShortcutsOpen(true);
        }}
        onRefreshHealth={() => void refreshHealth(true)}
      />

      <KeyboardShortcutsModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      <GlobalDropOverlay
        uploading={globalUploading}
        errorMsg={globalDropError}
        onDismissError={() => setGlobalDropError(null)}
        onFileDrop={handleGlobalFileDrop}
      />
    </div>
  );
}
