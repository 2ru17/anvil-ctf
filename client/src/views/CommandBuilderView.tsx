import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Workflow } from 'lucide-react';
import { CommandPalettePanel } from '../components/cmdbuilder/CommandPalettePanel';
import { FlagDrawer } from '../components/cmdbuilder/FlagDrawer';
import { PipelineBar } from '../components/cmdbuilder/PipelineBar';
import { fetchCommandHelp, fetchJobFileList } from '../lib/apiClient';
import { getCatalogCommand, type CuratedFlagDef } from '../lib/commandCatalog';
import {
  createEmptyStage,
  createFlagChip,
  createPositionalChip,
  getMergedFlagsForCommand,
  parseCommandLineToPipeline,
  serializePipeline,
  type PipelineStage,
} from '../lib/commandPipeline';
import type {
  CmdBuilderHelpResponse,
  HealthResponse,
  JobFileListEntry,
  ParsedHelpFlag,
  TriageJob,
} from '../types/api';

const STORAGE_KEY = 'anvil_ctf_cmd_builder_v1';
const VALID_BINARY_RE = /^[a-zA-Z0-9._+-]{1,48}$/;

interface CommandBuilderViewProps {
  activeJob: TriageJob | null;
  health: HealthResponse | null;
  incomingSeed?: { command: string; seq: number } | null;
  onRunInTerminal: (command: string) => void;
  onOpenGlossary: () => void;
}

interface PersistedState {
  stages: PipelineStage[];
  focusedStageId: string;
  targetFile: string;
  targetTouched: boolean;
}

function loadInitialState(defaultTarget: string): PersistedState {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      if (Array.isArray(parsed.stages) && parsed.stages.length > 0) {
        return {
          stages: parsed.stages,
          focusedStageId:
            typeof parsed.focusedStageId === 'string' &&
            parsed.stages.some((s) => s.id === parsed.focusedStageId)
              ? parsed.focusedStageId
              : parsed.stages[0]!.id,
          targetFile: typeof parsed.targetFile === 'string' ? parsed.targetFile : defaultTarget,
          targetTouched: Boolean(parsed.targetTouched),
        };
      }
    }
  } catch {
    // ignore invalid sessionStorage state
  }
  const initialStage = createEmptyStage('strings', Boolean(defaultTarget));
  return {
    stages: [initialStage],
    focusedStageId: initialStage.id,
    targetFile: defaultTarget,
    targetTouched: false,
  };
}

export function CommandBuilderView({
  activeJob,
  health,
  incomingSeed,
  onRunInTerminal,
  onOpenGlossary,
}: CommandBuilderViewProps) {
  const activeJobName = activeJob?.identity.sanitizedName ?? null;
  const [initial] = useState(() => loadInitialState(activeJobName ?? ''));

  const [stages, setStages] = useState<PipelineStage[]>(initial.stages);
  const [focusedStageId, setFocusedStageId] = useState<string>(initial.focusedStageId);
  const [targetFile, setTargetFile] = useState<string>(initial.targetFile);
  const [targetTouched, setTargetTouched] = useState<boolean>(initial.targetTouched);
  const [rawOverride, setRawOverride] = useState<string | null>(null);

  const [helpCache, setHelpCache] = useState<Record<string, CmdBuilderHelpResponse>>({});
  const [helpLoadingBin, setHelpLoadingBin] = useState<string | null>(null);
  const [helpError, setHelpError] = useState<string | null>(null);

  const [customLookupLoading, setCustomLookupLoading] = useState(false);
  const [customLookupResult, setCustomLookupResult] = useState<CmdBuilderHelpResponse | null>(null);
  const [customLookupError, setCustomLookupError] = useState<string | null>(null);

  const [jobFiles, setJobFiles] = useState<JobFileListEntry[]>([]);
  const lastJobIdRef = useRef<string | null>(activeJob?.jobId ?? null);
  const lastSeedSeqRef = useRef<number>(0);

  const serializedCommand = useMemo(
    () => serializePipeline(stages, targetFile),
    [stages, targetFile],
  );
  const liveCommand = rawOverride ?? serializedCommand;

  const focusedStage = useMemo(
    () => stages.find((s) => s.id === focusedStageId) ?? stages[0],
    [stages, focusedStageId],
  );
  const focusedCommand = focusedStage?.command.trim() ?? '';

  const liveFlagsByBinary = useMemo(() => {
    const out: Record<string, ParsedHelpFlag[]> = {};
    for (const [bin, res] of Object.entries(helpCache)) {
      out[bin] = res.flags;
    }
    return out;
  }, [helpCache]);

  const cachedBinaries = useMemo(
    () =>
      Object.values(helpCache)
        .filter((res) => res.installed)
        .map((res) => res.binary),
    [helpCache],
  );

  const focusedFlags = useMemo(
    () => (focusedCommand ? getMergedFlagsForCommand(focusedCommand, liveFlagsByBinary) : []),
    [focusedCommand, liveFlagsByBinary],
  );

  // Persist builder state across tab switches
  useEffect(() => {
    try {
      const payload: PersistedState = {
        stages,
        focusedStageId,
        targetFile,
        targetTouched,
      };
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
  }, [stages, focusedStageId, targetFile, targetTouched]);

  // Auto-populate targetFile and fetch job file list when active triage job changes
  useEffect(() => {
    const nextJobId = activeJob?.jobId ?? null;
    if (nextJobId !== lastJobIdRef.current) {
      lastJobIdRef.current = nextJobId;
      if (activeJobName && !targetTouched) {
        setTargetFile(activeJobName);
        setRawOverride(null);
      }
    } else if (activeJobName && !targetFile && !targetTouched) {
      setTargetFile(activeJobName);
    }

    if (!nextJobId) {
      setJobFiles([]);
      return;
    }

    let cancelled = false;
    void fetchJobFileList(nextJobId)
      .then((res) => {
        if (!cancelled) setJobFiles(res.files);
      })
      .catch(() => {
        if (!cancelled) setJobFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeJob?.jobId, activeJob?.artifacts.length, activeJobName, targetFile, targetTouched]);

  const probeBinaryHelp = useCallback(
    async (binary: string, forceRefresh = false): Promise<CmdBuilderHelpResponse | null> => {
      const clean = binary.trim();
      if (
        !clean ||
        !VALID_BINARY_RE.test(clean) ||
        clean === '.' ||
        clean === '..' ||
        clean.startsWith('-')
      ) {
        return null;
      }
      if (!forceRefresh && helpCache[clean]) {
        return helpCache[clean]!;
      }

      setHelpLoadingBin(clean);
      setHelpError(null);
      try {
        const res = await fetchCommandHelp(clean, forceRefresh);
        setHelpCache((prev) => ({ ...prev, [clean]: res }));
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to probe --help';
        setHelpError(msg);
        return null;
      } finally {
        setHelpLoadingBin((cur) => (cur === clean ? null : cur));
      }
    },
    [helpCache],
  );

  // Auto-fetch live --help whenever the focused command changes
  useEffect(() => {
    if (!focusedCommand) return;
    if (helpCache[focusedCommand]) return;
    void probeBinaryHelp(focusedCommand, false);
  }, [focusedCommand, helpCache, probeBinaryHelp]);

  // Apply incoming command seed from Notes ("Open in Builder")
  useEffect(() => {
    if (!incomingSeed || incomingSeed.seq === lastSeedSeqRef.current) return;
    lastSeedSeqRef.current = incomingSeed.seq;
    const parsedStages = parseCommandLineToPipeline(
      incomingSeed.command,
      liveFlagsByBinary,
      targetFile,
    );
    setStages(parsedStages);
    setFocusedStageId(parsedStages[0]?.id ?? '');
    setRawOverride(null);
  }, [incomingSeed, liveFlagsByBinary, targetFile]);

  function commitStages(nextStages: PipelineStage[], focusId?: string) {
    setRawOverride(null);
    setStages(nextStages);
    if (focusId) setFocusedStageId(focusId);
  }

  function handleAddCommand(command: string, asPipe = false) {
    const clean = command.trim();
    if (!clean) return;
    const cat = getCatalogCommand(clean);
    const acceptsFile = cat ? cat.acceptsTargetFile : true;

    if (!asPipe && focusedStage && !focusedStage.command.trim()) {
      const updated = stages.map((s) =>
        s.id === focusedStage.id
          ? {
              ...s,
              command: clean,
              useGlobalTarget: acceptsFile && Boolean(targetFile.trim()) && stages.indexOf(s) === 0,
            }
          : s,
      );
      commitStages(updated, focusedStage.id);
      return;
    }

    const useTarget =
      !asPipe &&
      stages.length === 1 &&
      !stages[0]!.command.trim() &&
      acceptsFile &&
      Boolean(targetFile.trim());
    const nextStage = createEmptyStage(clean, useTarget);
    commitStages([...stages, nextStage], nextStage.id);
  }

  function handleAddPipeStage(command = '') {
    const clean = command.trim();
    const nextStage = createEmptyStage(clean, false);
    commitStages([...stages, nextStage], nextStage.id);
  }

  function handleRemoveStage(stageId: string) {
    if (stages.length === 1) {
      const reset = createEmptyStage('', false);
      commitStages([reset], reset.id);
      return;
    }
    const idx = stages.findIndex((s) => s.id === stageId);
    const remaining = stages.filter((s) => s.id !== stageId);
    const fallbackFocus =
      stageId === focusedStageId
        ? remaining[Math.max(0, idx - 1)]?.id ?? remaining[0]!.id
        : focusedStageId;
    commitStages(remaining, fallbackFocus);
  }

  function handleMoveStage(stageId: string, direction: -1 | 1) {
    const idx = stages.findIndex((s) => s.id === stageId);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= stages.length) return;
    const copy = [...stages];
    const [moved] = copy.splice(idx, 1);
    copy.splice(targetIdx, 0, moved!);
    commitStages(copy, stageId);
  }

  function handleReorderStage(fromId: string, toId: string) {
    const fromIdx = stages.findIndex((s) => s.id === fromId);
    const toIdx = stages.findIndex((s) => s.id === toId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    const copy = [...stages];
    const [moved] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, moved!);
    commitStages(copy, fromId);
  }

  function handleSetStageCommand(stageId: string, command: string) {
    const cat = getCatalogCommand(command);
    const updated = stages.map((s, idx) =>
      s.id === stageId
        ? {
            ...s,
            command: command.trim(),
            useGlobalTarget:
              idx === 0 && (cat ? cat.acceptsTargetFile : true) && Boolean(targetFile.trim()),
          }
        : s,
    );
    commitStages(updated, stageId);
  }

  function handleToggleStageTarget(stageId: string) {
    const updated = stages.map((s) =>
      s.id === stageId ? { ...s, useGlobalTarget: !s.useGlobalTarget } : s,
    );
    commitStages(updated);
  }

  function handleAddFlagToStage(stageId: string, flagDef: CuratedFlagDef) {
    const newChip = createFlagChip(flagDef, '');
    const updated = stages.map((s) =>
      s.id === stageId ? { ...s, chips: [...s.chips, newChip] } : s,
    );
    commitStages(updated, stageId);
  }

  function handleAddPositionalToStage(stageId: string) {
    const newChip = createPositionalChip('', 'ARG');
    const updated = stages.map((s) =>
      s.id === stageId ? { ...s, chips: [...s.chips, newChip] } : s,
    );
    commitStages(updated, stageId);
  }

  function handleUpdateChipValue(stageId: string, chipId: string, value: string) {
    const updated = stages.map((s) =>
      s.id === stageId
        ? {
            ...s,
            chips: s.chips.map((c) => (c.id === chipId ? { ...c, value } : c)),
          }
        : s,
    );
    commitStages(updated);
  }

  function handleRemoveChip(stageId: string, chipId: string) {
    const updated = stages.map((s) =>
      s.id === stageId ? { ...s, chips: s.chips.filter((c) => c.id !== chipId) } : s,
    );
    commitStages(updated);
  }

  function handleMoveChip(stageId: string, chipId: string, direction: -1 | 1) {
    const updated = stages.map((s) => {
      if (s.id !== stageId) return s;
      const idx = s.chips.findIndex((c) => c.id === chipId);
      const targetIdx = idx + direction;
      if (idx < 0 || targetIdx < 0 || targetIdx >= s.chips.length) return s;
      const copy = [...s.chips];
      const [moved] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, moved!);
      return { ...s, chips: copy };
    });
    commitStages(updated);
  }

  function handleReorderChip(stageId: string, fromChipId: string, toChipId: string) {
    const updated = stages.map((s) => {
      if (s.id !== stageId) return s;
      const fromIdx = s.chips.findIndex((c) => c.id === fromChipId);
      const toIdx = s.chips.findIndex((c) => c.id === toChipId);
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return s;
      const copy = [...s.chips];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved!);
      return { ...s, chips: copy };
    });
    commitStages(updated);
  }

  function handleEditRawCommand(raw: string) {
    setRawOverride(raw);
    const parsed = parseCommandLineToPipeline(raw, liveFlagsByBinary, targetFile);
    setStages(parsed);
    if (!parsed.some((s) => s.id === focusedStageId)) {
      setFocusedStageId(parsed[parsed.length - 1]?.id ?? parsed[0]?.id ?? '');
    }
  }

  function handleClearAll() {
    const fresh = createEmptyStage('', Boolean(targetFile.trim()));
    commitStages([fresh], fresh.id);
  }

  async function handleLookupCustomBinary(binary: string, addToPipeline: boolean) {
    setCustomLookupLoading(true);
    setCustomLookupError(null);
    try {
      const res = await fetchCommandHelp(binary, false);
      setHelpCache((prev) => ({ ...prev, [binary]: res }));
      setCustomLookupResult(res);
      if (addToPipeline) {
        handleAddCommand(binary, Boolean(stages.some((s) => s.command.trim())));
      }
    } catch (err) {
      setCustomLookupError(err instanceof Error ? err.message : 'Binary lookup failed');
    } finally {
      setCustomLookupLoading(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Workflow className="h-4 w-4 text-accent" aria-hidden="true" />
          <h1 className="text-sm font-semibold text-ink">Interactive CLI Command Builder</h1>
        </div>
        <p className="text-xs text-muted">
          {activeJob
            ? `Active job: ${activeJob.identity.sanitizedName} (${jobFiles.length} workspace files)`
            : 'No active triage job loaded. Build and copy or run any local command.'}
        </p>
      </div>

      {/* Top Panel: Live --help Flag Drawer */}
      <FlagDrawer
        focusedCommand={focusedCommand}
        flags={focusedFlags}
        helpResult={focusedCommand ? helpCache[focusedCommand] ?? null : null}
        loading={Boolean(focusedCommand && helpLoadingBin === focusedCommand)}
        error={helpError}
        onAddFlag={(flagDef) => {
          if (focusedStage) handleAddFlagToStage(focusedStage.id, flagDef);
        }}
        onRefreshHelp={() => {
          if (focusedCommand) void probeBinaryHelp(focusedCommand, true);
        }}
      />

      {/* Middle Panel: Interactive Pipeline Bar + Synced Type-Ahead Editor */}
      <PipelineBar
        stages={stages}
        focusedStageId={focusedStage?.id ?? ''}
        targetFile={targetFile}
        activeJobName={activeJobName}
        jobFiles={jobFiles}
        liveCommand={liveCommand}
        liveFlagsByBinary={liveFlagsByBinary}
        cachedBinaries={cachedBinaries}
        onFocusStage={setFocusedStageId}
        onAddPipeStage={handleAddPipeStage}
        onRemoveStage={handleRemoveStage}
        onMoveStage={handleMoveStage}
        onReorderStage={handleReorderStage}
        onSetStageCommand={handleSetStageCommand}
        onToggleStageTarget={handleToggleStageTarget}
        onAddFlagToStage={handleAddFlagToStage}
        onAddPositionalToStage={handleAddPositionalToStage}
        onUpdateChipValue={handleUpdateChipValue}
        onRemoveChip={handleRemoveChip}
        onMoveChip={handleMoveChip}
        onReorderChip={handleReorderChip}
        onChangeTargetFile={(val) => {
          setTargetTouched(true);
          setTargetFile(val);
          setRawOverride(null);
        }}
        onResetTargetFile={() => {
          if (activeJobName) {
            setTargetTouched(false);
            setTargetFile(activeJobName);
            setRawOverride(null);
          }
        }}
        onEditRawCommand={handleEditRawCommand}
        onClearAll={handleClearAll}
        onRunInTerminal={() => {
          const cmd = liveCommand.trim();
          if (cmd) onRunInTerminal(cmd);
        }}
        onOpenGlossary={onOpenGlossary}
      />

      {/* Bottom Panel: Searchable Command Palette + Any-Binary Lookup */}
      <CommandPalettePanel
        health={health}
        helpCache={helpCache}
        customLookupLoading={customLookupLoading}
        customLookupResult={customLookupResult}
        customLookupError={customLookupError}
        onAddCommand={handleAddCommand}
        onLookupCustomBinary={(bin, add) => void handleLookupCustomBinary(bin, add)}
      />
    </div>
  );
}
