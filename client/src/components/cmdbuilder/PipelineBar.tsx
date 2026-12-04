import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  FileCode2,
  GripVertical,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { CopyButton } from '../CopyButton';
import type { CuratedFlagDef } from '../../lib/commandCatalog';
import {
  buildAutocompleteSuggestions,
  type AutocompleteSuggestion,
  type PipelineFlagChip,
  type PipelineStage,
} from '../../lib/commandPipeline';
import type { JobFileListEntry, ParsedHelpFlag } from '../../types/api';

interface PipelineBarProps {
  stages: PipelineStage[];
  focusedStageId: string;
  targetFile: string;
  activeJobName: string | null;
  jobFiles: JobFileListEntry[];
  liveCommand: string;
  liveFlagsByBinary: Record<string, ParsedHelpFlag[]>;
  cachedBinaries: string[];
  onFocusStage: (stageId: string) => void;
  onAddPipeStage: (command?: string) => void;
  onRemoveStage: (stageId: string) => void;
  onMoveStage: (stageId: string, direction: -1 | 1) => void;
  onReorderStage: (fromId: string, toId: string) => void;
  onSetStageCommand: (stageId: string, command: string) => void;
  onToggleStageTarget: (stageId: string) => void;
  onAddFlagToStage: (stageId: string, flag: CuratedFlagDef) => void;
  onAddPositionalToStage: (stageId: string) => void;
  onUpdateChipValue: (stageId: string, chipId: string, value: string) => void;
  onRemoveChip: (stageId: string, chipId: string) => void;
  onMoveChip: (stageId: string, chipId: string, direction: -1 | 1) => void;
  onReorderChip: (stageId: string, fromChipId: string, toChipId: string) => void;
  onChangeTargetFile: (value: string) => void;
  onResetTargetFile: () => void;
  onEditRawCommand: (raw: string) => void;
  onClearAll: () => void;
  onRunInTerminal: () => void;
  onOpenGlossary: () => void;
}

interface DragPayload {
  kind: 'flag' | 'command' | 'chip' | 'stage';
  flag?: CuratedFlagDef;
  command?: string;
  stageId?: string;
  chipId?: string;
}

function parseDragPayload(e: React.DragEvent): DragPayload | null {
  const raw = e.dataTransfer.getData('application/x-anvil-cmd');
  if (!raw) return null;
  try {
    return JSON.parse(raw) as DragPayload;
  } catch {
    return null;
  }
}

export function PipelineBar({
  stages,
  focusedStageId,
  targetFile,
  activeJobName,
  jobFiles,
  liveCommand,
  liveFlagsByBinary,
  cachedBinaries,
  onFocusStage,
  onAddPipeStage,
  onRemoveStage,
  onMoveStage,
  onReorderStage,
  onSetStageCommand,
  onToggleStageTarget,
  onAddFlagToStage,
  onAddPositionalToStage,
  onUpdateChipValue,
  onRemoveChip,
  onMoveChip,
  onReorderChip,
  onChangeTargetFile,
  onResetTargetFile,
  onEditRawCommand,
  onClearAll,
  onRunInTerminal,
  onOpenGlossary,
}: PipelineBarProps) {
  const [rawInputFocused, setRawInputFocused] = useState(false);
  const [cursorPos, setCursorPos] = useState(liveCommand.length);
  const [autocompleteOpen, setAutocompleteOpen] = useState(false);
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(0);
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);

  const rawInputRef = useRef<HTMLInputElement>(null);

  const autocomplete = useMemo(() => {
    if (!rawInputFocused && !autocompleteOpen) {
      return { tokenStart: 0, tokenEnd: 0, items: [] as AutocompleteSuggestion[] };
    }
    return buildAutocompleteSuggestions({
      text: liveCommand,
      cursorPos,
      liveFlagsByBinary,
      cachedBinaries,
      jobFiles,
    });
  }, [rawInputFocused, autocompleteOpen, liveCommand, cursorPos, liveFlagsByBinary, cachedBinaries, jobFiles]);

  const showDropdown = autocompleteOpen && autocomplete.items.length > 0;
  const clampedIdx = Math.min(activeSuggestionIdx, Math.max(0, autocomplete.items.length - 1));
  const activeSuggestion = autocomplete.items[clampedIdx];

  useEffect(() => {
    setActiveSuggestionIdx(0);
  }, [liveCommand, cursorPos]);

  function applySuggestion(suggestion: AutocompleteSuggestion) {
    const before = liveCommand.slice(0, autocomplete.tokenStart);
    const after = liveCommand.slice(autocomplete.tokenEnd);
    const needsTrailingSpace =
      !(suggestion.kind === 'flag' && suggestion.insertText.endsWith('=')) &&
      (!after || !after.startsWith(' '));
    const inserted = needsTrailingSpace ? `${suggestion.insertText} ` : suggestion.insertText;
    const nextValue = `${before}${inserted}${after}`;
    const nextCursor = before.length + inserted.length;

    onEditRawCommand(nextValue);
    setCursorPos(nextCursor);
    setAutocompleteOpen(false);

    requestAnimationFrame(() => {
      if (rawInputRef.current) {
        rawInputRef.current.focus();
        rawInputRef.current.setSelectionRange(nextCursor, nextCursor);
      }
    });
  }

  function handleDropOnStage(e: React.DragEvent, stageId: string) {
    e.preventDefault();
    setDragOverTarget(null);
    const payload = parseDragPayload(e);
    if (!payload) return;

    if (payload.kind === 'flag' && payload.flag) {
      onAddFlagToStage(stageId, payload.flag);
      onFocusStage(stageId);
    } else if (payload.kind === 'command' && payload.command) {
      onSetStageCommand(stageId, payload.command);
      onFocusStage(stageId);
    } else if (payload.kind === 'stage' && payload.stageId && payload.stageId !== stageId) {
      onReorderStage(payload.stageId, stageId);
    }
  }

  function handleDropOnPipeZone(e: React.DragEvent) {
    e.preventDefault();
    setDragOverTarget(null);
    const payload = parseDragPayload(e);
    if (!payload) return;
    if (payload.kind === 'command' && payload.command) {
      onAddPipeStage(payload.command);
    }
  }

  return (
    <section
      aria-label="Interactive command pipeline builder"
      className="rounded-lg border border-border bg-surface p-3 space-y-3"
    >
      {/* Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <CopyButton value={liveCommand} label="Copy Command" />

          <button
            type="button"
            disabled={!liveCommand.trim()}
            onClick={onRunInTerminal}
            className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/60 bg-accent/20 px-2.5 py-1 text-xs font-semibold text-accent hover:bg-accent/30 disabled:opacity-40"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Run in Terminal</span>
          </button>

          <button
            type="button"
            onClick={() => onAddPipeStage('')}
            className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-1 text-xs font-medium text-ink hover:border-accent/50 hover:text-accent"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Pipe (|)</span>
          </button>

          <button
            type="button"
            onClick={onClearAll}
            className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-1 text-xs text-muted hover:text-ink"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Clear</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onOpenGlossary}
          className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/40 bg-canvas px-2.5 py-1 text-xs font-semibold text-accent hover:bg-accent/15"
        >
          <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Command Glossary</span>
        </button>
      </div>

      {/* Target File Slot */}
      <div className="flex flex-wrap items-center gap-2 rounded border border-border bg-canvas/70 px-2.5 py-1.5">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-muted">
          <FileCode2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
          <label htmlFor="cmd-target-file">Target File</label>
        </div>

        <input
          id="cmd-target-file"
          type="text"
          value={targetFile}
          onChange={(e) => onChangeTargetFile(e.target.value)}
          placeholder="Optional target path (e.g. test.txt or /etc/passwd)"
          className="min-w-[180px] flex-1 rounded border border-border bg-surface px-2 py-1 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
        />

        {targetFile && (
          <button
            type="button"
            onClick={() => onChangeTargetFile('')}
            title="Clear target file slot"
            className="rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-muted hover:text-ink"
          >
            Clear target
          </button>
        )}

        {activeJobName && targetFile !== activeJobName && (
          <button
            type="button"
            onClick={onResetTargetFile}
            title={`Use active triage input: ${activeJobName}`}
            className="rounded border border-accent/40 bg-accent/10 px-2 py-0.5 font-mono text-[11px] text-accent hover:bg-accent/20"
          >
            Use {activeJobName}
          </button>
        )}

        {jobFiles.length > 1 && (
          <div className="flex flex-wrap items-center gap-1">
            {jobFiles.slice(0, 4).map((entry) => (
              <button
                key={entry.relativePath}
                type="button"
                onClick={() => onChangeTargetFile(entry.inputCwdPath)}
                title={`Select ${entry.relativePath} (${entry.sizeBytes} bytes)`}
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                  targetFile === entry.inputCwdPath
                    ? 'border-accent/60 bg-accent/15 text-accent'
                    : 'border-border bg-surface text-muted hover:text-ink'
                }`}
              >
                {entry.inputCwdPath}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Multi-Stage Drag-and-Drop Track */}
      <div className="flex flex-wrap items-stretch gap-2">
        {stages.map((stage, stageIdx) => {
          const isFocused = stage.id === focusedStageId;
          const isDropHot = dragOverTarget === `stage-${stage.id}`;
          return (
            <div key={stage.id} className="flex items-stretch gap-2">
              {stageIdx > 0 && (
                <div className="flex items-center px-0.5 font-mono text-sm font-bold text-accent" aria-hidden="true">
                  |
                </div>
              )}

              <div
                onClick={() => onFocusStage(stage.id)}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverTarget(`stage-${stage.id}`);
                }}
                onDragLeave={() => setDragOverTarget(null)}
                onDrop={(e) => handleDropOnStage(e, stage.id)}
                className={`tactical-transition flex min-w-[210px] max-w-full flex-col gap-2 rounded-md border p-2.5 ${
                  isDropHot
                    ? 'border-accent bg-accent/10'
                    : isFocused
                      ? 'border-accent/60 bg-canvas shadow-[inset_0_2px_0_0_#4ADE80]'
                      : 'border-border bg-canvas/80 hover:border-border/90'
                }`}
              >
                {/* Stage Header */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(
                          'application/x-anvil-cmd',
                          JSON.stringify({ kind: 'stage', stageId: stage.id }),
                        );
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      title="Drag to reorder pipe stage"
                      className="cursor-grab text-muted hover:text-ink"
                    >
                      <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                    <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[10px] text-muted">
                      #{stageIdx + 1}
                    </span>
                    <span className="truncate font-mono text-xs font-semibold text-accent">
                      {stage.command || 'empty stage'}
                    </span>
                  </div>

                  <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                    {stages.length > 1 && (
                      <>
                        <button
                          type="button"
                          disabled={stageIdx === 0}
                          aria-label={`Move stage ${stageIdx + 1} left`}
                          onClick={() => onMoveStage(stage.id, -1)}
                          className="rounded p-0.5 text-muted hover:bg-subtle hover:text-ink disabled:opacity-30"
                        >
                          <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={stageIdx === stages.length - 1}
                          aria-label={`Move stage ${stageIdx + 1} right`}
                          onClick={() => onMoveStage(stage.id, 1)}
                          className="rounded p-0.5 text-muted hover:bg-subtle hover:text-ink disabled:opacity-30"
                        >
                          <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      aria-label={`Remove stage ${stageIdx + 1}`}
                      onClick={() => onRemoveStage(stage.id)}
                      className="rounded p-0.5 text-muted hover:bg-subtle hover:text-red-300"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Stage Chips */}
                <div className="flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                  {stage.chips.map((chip: PipelineFlagChip, chipIdx) => {
                    const needsVal = chip.takesValue && !chip.value.trim();
                    return (
                      <div
                        key={chip.id}
                        draggable
                        onDragStart={(e) => {
                          e.stopPropagation();
                          e.dataTransfer.setData(
                            'application/x-anvil-cmd',
                            JSON.stringify({ kind: 'chip', stageId: stage.id, chipId: chip.id }),
                          );
                          e.dataTransfer.effectAllowed = 'move';
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                        }}
                        onDrop={(e) => {
                          const payload = parseDragPayload(e);
                          if (
                            payload?.kind === 'chip' &&
                            payload.stageId === stage.id &&
                            payload.chipId &&
                            payload.chipId !== chip.id
                          ) {
                            e.preventDefault();
                            e.stopPropagation();
                            onReorderChip(stage.id, payload.chipId, chip.id);
                          }
                        }}
                        title={chip.description || chip.flag || 'Argument'}
                        className={`inline-flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[11px] ${
                          needsVal
                            ? 'border-amber-500/60 bg-amber-500/10 text-amber-200'
                            : 'border-border bg-surface text-ink'
                        }`}
                      >
                        {!chip.isPositional && (
                          <span className="font-semibold text-accent">{chip.flag}</span>
                        )}

                        {chip.takesValue && (
                          <input
                            type="text"
                            aria-label={`${chip.isPositional ? 'Positional argument' : `Value for ${chip.flag}`}`}
                            value={chip.value}
                            draggable={false}
                            onDragStart={(e) => e.preventDefault()}
                            onChange={(e) => onUpdateChipValue(stage.id, chip.id, e.target.value)}
                            placeholder={chip.argHint ? chip.argHint.toLowerCase() : 'value'}
                            size={Math.max(7, Math.min(24, (chip.value || chip.argHint || 'value').length + 1))}
                            className="rounded border border-border/80 bg-canvas px-1.5 py-0.5 font-mono text-[11px] text-ink placeholder:text-muted/70 focus:border-accent focus:outline-none"
                          />
                        )}

                        {stage.chips.length > 1 && (
                          <>
                            <button
                              type="button"
                              disabled={chipIdx === 0}
                              aria-label={`Move ${chip.flag || 'argument'} left`}
                              onClick={() => onMoveChip(stage.id, chip.id, -1)}
                              className="text-muted hover:text-ink disabled:opacity-30"
                            >
                              <ArrowLeft className="h-2.5 w-2.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              disabled={chipIdx === stage.chips.length - 1}
                              aria-label={`Move ${chip.flag || 'argument'} right`}
                              onClick={() => onMoveChip(stage.id, chip.id, 1)}
                              className="text-muted hover:text-ink disabled:opacity-30"
                            >
                              <ArrowRight className="h-2.5 w-2.5" aria-hidden="true" />
                            </button>
                          </>
                        )}

                        <button
                          type="button"
                          aria-label={`Remove ${chip.flag || 'argument'}`}
                          onClick={() => onRemoveChip(stage.id, chip.id)}
                          className="text-muted hover:text-red-300"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() => onAddPositionalToStage(stage.id)}
                    title="Append positional argument, pattern, or file path"
                    className="rounded border border-dashed border-border px-1.5 py-0.5 font-mono text-[10px] text-muted hover:border-accent/50 hover:text-ink"
                  >
                    + arg
                  </button>

                  {targetFile.trim() && (
                    <button
                      type="button"
                      aria-pressed={stage.useGlobalTarget}
                      onClick={() => onToggleStageTarget(stage.id)}
                      title="Toggle appending the Target File slot to this stage"
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                        stage.useGlobalTarget
                          ? 'border-accent/50 bg-accent/15 text-accent'
                          : 'border-border bg-surface text-muted hover:text-ink'
                      }`}
                    >
                      {stage.useGlobalTarget ? `+ ${targetFile.trim()}` : '+ target'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {/* Drop target for appending a new piped command */}
        <button
          type="button"
          onClick={() => onAddPipeStage('')}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOverTarget('pipe-end');
          }}
          onDragLeave={() => setDragOverTarget(null)}
          onDrop={handleDropOnPipeZone}
          className={`tactical-transition flex min-w-[100px] items-center justify-center gap-1 rounded-md border border-dashed px-3 py-2 font-mono text-xs ${
            dragOverTarget === 'pipe-end'
              ? 'border-accent bg-accent/15 text-accent'
              : 'border-border bg-canvas/40 text-muted hover:border-accent/50 hover:text-ink'
          }`}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Pipe (|)</span>
        </button>
      </div>

      {/* Synced Live Command Input + Autocomplete */}
      <div className="relative">
        <label htmlFor="cmd-live-input" className="sr-only">
          Live command pipeline editor with autocomplete
        </label>
        <div className="flex items-center gap-2 rounded border border-border bg-canvas px-3 py-2 focus-within:border-accent">
          <span className="select-none font-mono text-xs font-bold text-accent" aria-hidden="true">
            $
          </span>
          <input
            id="cmd-live-input"
            ref={rawInputRef}
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={showDropdown}
            aria-controls="cmd-autocomplete-listbox"
            aria-activedescendant={showDropdown && activeSuggestion ? `cmd-ac-${activeSuggestion.id}` : undefined}
            value={liveCommand}
            onFocus={(e) => {
              setRawInputFocused(true);
              setCursorPos(e.currentTarget.selectionStart ?? liveCommand.length);
              setAutocompleteOpen(true);
            }}
            onBlur={() => {
              setRawInputFocused(false);
              window.setTimeout(() => setAutocompleteOpen(false), 140);
            }}
            onClick={(e) => {
              setCursorPos(e.currentTarget.selectionStart ?? liveCommand.length);
              setAutocompleteOpen(true);
            }}
            onChange={(e) => {
              const val = e.target.value;
              setCursorPos(e.target.selectionStart ?? val.length);
              setAutocompleteOpen(true);
              onEditRawCommand(val);
            }}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                setAutocompleteOpen(false);
                onRunInTerminal();
                return;
              }
              if (!showDropdown) {
                if (e.key === 'ArrowDown' && autocomplete.items.length > 0) {
                  e.preventDefault();
                  setAutocompleteOpen(true);
                }
                return;
              }
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveSuggestionIdx((idx) => (idx + 1) % autocomplete.items.length);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveSuggestionIdx(
                  (idx) => (idx - 1 + autocomplete.items.length) % autocomplete.items.length,
                );
              } else if (e.key === 'Tab' || (e.key === 'Enter' && !e.nativeEvent.isComposing)) {
                if (activeSuggestion) {
                  e.preventDefault();
                  applySuggestion(activeSuggestion);
                }
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setAutocompleteOpen(false);
              }
            }}
            placeholder="Type a command or pipe (e.g. strings test.txt | grep -i flag | sort -u)..."
            className="w-full bg-transparent font-mono text-xs text-ink placeholder:text-muted focus:outline-none"
          />
          <span className="hidden shrink-0 font-mono text-[10px] text-muted sm:inline">
            Tab autocomplete · Ctrl+Enter run
          </span>
        </div>

        {showDropdown && (
          <div
            id="cmd-autocomplete-listbox"
            role="listbox"
            aria-label="Command, flag, and file autocomplete suggestions"
            className="absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-md border border-border bg-surface p-1 shadow-2xl"
          >
            {autocomplete.items.map((item, idx) => (
              <button
                key={item.id}
                id={`cmd-ac-${item.id}`}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={idx === clampedIdx}
                onMouseDown={(e) => {
                  e.preventDefault();
                  applySuggestion(item);
                }}
                className="flex w-full items-center justify-between gap-3 rounded px-2.5 py-1.5 text-left text-xs hover:bg-subtle aria-selected:bg-subtle"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 rounded border border-border bg-canvas px-1.5 py-0.5 font-mono text-[10px] uppercase text-muted">
                    {item.kind}
                  </span>
                  <span className="truncate font-mono font-semibold text-accent">{item.label}</span>
                </div>
                <span className="truncate text-[11px] text-muted">{item.detail}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
