import { useId, useRef, useState } from 'react';
import {
  AlertCircle,
  ClipboardList,
  Download,
  Flag,
  Plus,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { CopyButton } from '../CopyButton';
import {
  exportHandoffJson,
  HANDOFF_STATUS_META,
  parseImportedHandoffJson,
  type HandoffNotes,
  type HandoffStatus,
} from '../../lib/handoffNotes';
import type { NotesSyncState } from '../../lib/useHandoffNotes';
import type { TriageJob } from '../../types/api';

interface HandoffScratchpadProps {
  activeJob: TriageJob | null;
  notes: HandoffNotes | null;
  syncEnabled: boolean;
  syncState: NotesSyncState;
  onToggleSync: (enabled: boolean) => void;
  onUpdateNotes: (updater: (prev: HandoffNotes) => HandoffNotes) => void;
  onImportNotes: (imported: HandoffNotes) => void;
  compact?: boolean;
}

interface StringListEditorProps {
  id: string;
  label: string;
  placeholder: string;
  items: string[];
  accentValue?: boolean;
  onAdd: (value: string) => void;
  onRemove: (value: string) => void;
  headerAction?: React.ReactNode;
}

function StringListEditor({
  id,
  label,
  placeholder,
  items,
  accentValue = false,
  onAdd,
  onRemove,
  headerAction,
}: StringListEditorProps) {
  const [draft, setDraft] = useState('');

  function commit() {
    const trimmed = draft.trim();
    if (!trimmed) return;
    onAdd(trimmed);
    setDraft('');
  }

  return (
    <div className="space-y-1.5 rounded border border-border bg-canvas p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="text-[11px] font-semibold text-muted">
          {label} ({items.length})
        </label>
        {headerAction}
      </div>

      <div className="flex items-center gap-1.5">
        <input
          id={id}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            }
          }}
          placeholder={placeholder}
          className="min-w-0 flex-1 rounded border border-border bg-surface px-2 py-1 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
        />
        <button
          type="button"
          onClick={commit}
          aria-label={`Add to ${label}`}
          className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-1 text-[11px] text-ink hover:border-accent/50"
        >
          <Plus className="h-3 w-3" aria-hidden="true" />
          Add
        </button>
      </div>

      {items.length > 0 && (
        <div className="max-h-28 space-y-1 overflow-y-auto pt-1">
          {items.map((item) => (
            <div
              key={item}
              className="flex items-center justify-between gap-2 rounded bg-surface px-2 py-1 font-mono text-[11px]"
            >
              <code
                className={`min-w-0 flex-1 truncate ${accentValue ? 'text-accent' : 'text-ink'}`}
              >
                {item}
              </code>
              <div className="flex shrink-0 items-center gap-1">
                <CopyButton value={item} label="Copy" />
                <button
                  type="button"
                  aria-label={`Remove ${item}`}
                  onClick={() => onRemove(item)}
                  className="rounded p-0.5 text-muted hover:text-red-300"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function HandoffScratchpad({
  activeJob,
  notes,
  syncEnabled,
  syncState,
  onToggleSync,
  onUpdateNotes,
  onImportNotes,
  compact = false,
}: HandoffScratchpadProps) {
  const uid = useId();
  const [importOpen, setImportOpen] = useState(false);
  const [importDraft, setImportDraft] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const importFileRef = useRef<HTMLInputElement | null>(null);

  if (!activeJob || !notes) {
    return (
      <div className="rounded border border-border bg-canvas px-4 py-6 text-center text-xs text-muted">
        Select or upload a triage job to track status, flags, tested keys, dead ends, and teammate handoff notes.
      </div>
    );
  }

  const exportedJson = exportHandoffJson(notes);
  const statusMeta = HANDOFF_STATUS_META[notes.status];

  function handleExportDownload() {
    if (!activeJob || !notes) return;
    const blob = new Blob([exportHandoffJson(notes)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `handoff-${activeJob.identity.sanitizedName}-${activeJob.jobId.slice(0, 8)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function applyImportedJson(rawJson: string) {
    if (!activeJob) return;
    setImportError(null);
    try {
      const parsed = parseImportedHandoffJson(
        rawJson,
        activeJob.jobId,
        activeJob.identity.sanitizedName,
      );
      onImportNotes(parsed);
      setImportOpen(false);
      setImportDraft('');
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to import handoff JSON');
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <ClipboardList className="h-4 w-4 text-accent" aria-hidden="true" />
          <span className="font-mono text-xs font-semibold text-ink">
            {activeJob.identity.sanitizedName}
          </span>
          <span
            className={`rounded border px-2 py-0.5 font-mono text-[10px] ${statusMeta.badgeClass}`}
          >
            {statusMeta.label}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label
            htmlFor={`${uid}-sync`}
            className="inline-flex items-center gap-1.5 text-[11px] text-muted"
          >
            <input
              id={`${uid}-sync`}
              type="checkbox"
              checked={syncEnabled}
              onChange={(e) => onToggleSync(e.target.checked)}
              className="accent-accent"
            />
            Sync to workspace notes.json
          </label>
          {syncEnabled && syncState !== 'idle' && (
            <span
              role="status"
              aria-live="polite"
              className={`font-mono text-[10px] ${
                syncState === 'error'
                  ? 'text-red-300'
                  : syncState === 'saved'
                    ? 'text-accent'
                    : 'text-muted'
              }`}
            >
              {syncState === 'saving'
                ? 'syncing...'
                : syncState === 'saved'
                  ? 'synced'
                  : 'sync failed'}
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <label htmlFor={`${uid}-status`} className="text-xs font-medium text-muted">
            Challenge Status:
          </label>
          <select
            id={`${uid}-status`}
            value={notes.status}
            onChange={(e) => {
              const nextStatus = e.target.value as HandoffStatus;
              onUpdateNotes((prev) => ({ ...prev, status: nextStatus }));
            }}
            className="rounded border border-border bg-canvas px-2.5 py-1 font-mono text-xs text-ink"
          >
            <option value="unsolved">Unsolved</option>
            <option value="in_progress">In Progress</option>
            <option value="stuck">Stuck (Needs Rotate)</option>
            <option value="solved">Solved</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <CopyButton value={exportedJson} label="Copy JSON" />
          <button
            type="button"
            onClick={handleExportDownload}
            className="inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2.5 py-1 text-[11px] font-semibold text-accent hover:bg-accent/25"
          >
            <Download className="h-3 w-3" aria-hidden="true" />
            Export Handoff JSON
          </button>
          <button
            type="button"
            onClick={() => setImportOpen((v) => !v)}
            aria-expanded={importOpen}
            className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2.5 py-1 text-[11px] text-ink hover:border-accent/50"
          >
            <Upload className="h-3 w-3" aria-hidden="true" />
            Import Handoff JSON
          </button>
        </div>
      </div>

      {importOpen && (
        <div className="space-y-2 rounded border border-border bg-canvas p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor={`${uid}-import-paste`} className="text-xs font-medium text-ink">
              Paste Handoff JSON or Load File
            </label>
            <div className="flex items-center gap-1.5">
              <input
                ref={importFileRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void file.text().then((txt) => applyImportedJson(txt));
                  }
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => importFileRef.current?.click()}
                className="rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-ink hover:border-accent/50"
              >
                Choose .json File
              </button>
            </div>
          </div>
          <textarea
            id={`${uid}-import-paste`}
            rows={4}
            value={importDraft}
            onChange={(e) => setImportDraft(e.target.value)}
            placeholder='{"status": "stuck", "foundFlags": [], ...}'
            className="w-full rounded border border-border bg-surface p-2 font-mono text-xs text-ink"
          />
          {importError && (
            <div
              role="alert"
              className="flex items-center gap-1.5 text-xs text-red-300"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{importError}</span>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setImportOpen(false);
                setImportError(null);
              }}
              className="rounded border border-border bg-surface px-2.5 py-1 text-[11px] text-muted"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => applyImportedJson(importDraft)}
              className="rounded border border-accent/50 bg-accent/15 px-3 py-1 text-[11px] font-semibold text-accent"
            >
              Apply Handoff JSON
            </button>
          </div>
        </div>
      )}

      <div className={`grid grid-cols-1 gap-3 ${compact ? '' : 'lg:grid-cols-3'}`}>
        <StringListEditor
          id={`${uid}-flags`}
          label="Found Flag(s)"
          placeholder="Add flag{...}"
          items={notes.foundFlags}
          accentValue
          onAdd={(val) =>
            onUpdateNotes((prev) => ({
              ...prev,
              foundFlags: prev.foundFlags.includes(val)
                ? prev.foundFlags
                : [...prev.foundFlags, val],
            }))
          }
          onRemove={(val) =>
            onUpdateNotes((prev) => ({
              ...prev,
              foundFlags: prev.foundFlags.filter((x) => x !== val),
            }))
          }
          headerAction={
            activeJob.indicators.flags.length > 0 ? (
              <button
                type="button"
                onClick={() =>
                  onUpdateNotes((prev) => {
                    const merged = [...prev.foundFlags];
                    for (const hit of activeJob.indicators.flags) {
                      if (!merged.includes(hit)) merged.push(hit);
                    }
                    return { ...prev, foundFlags: merged };
                  })
                }
                className="inline-flex items-center gap-1 rounded border border-accent/40 bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent hover:bg-accent/20"
              >
                <Flag className="h-2.5 w-2.5" aria-hidden="true" />
                Import Hits ({activeJob.indicators.flags.length})
              </button>
            ) : null
          }
        />

        <StringListEditor
          id={`${uid}-passwords`}
          label="Tested Passwords / Keys"
          placeholder="Add tested key or passphrase..."
          items={notes.testedPasswords}
          onAdd={(val) =>
            onUpdateNotes((prev) => ({
              ...prev,
              testedPasswords: prev.testedPasswords.includes(val)
                ? prev.testedPasswords
                : [...prev.testedPasswords, val],
            }))
          }
          onRemove={(val) =>
            onUpdateNotes((prev) => ({
              ...prev,
              testedPasswords: prev.testedPasswords.filter((x) => x !== val),
            }))
          }
        />

        <StringListEditor
          id={`${uid}-deadends`}
          label="Dead Ends"
          placeholder="Add ruled-out hypothesis..."
          items={notes.deadEnds}
          onAdd={(val) =>
            onUpdateNotes((prev) => ({
              ...prev,
              deadEnds: prev.deadEnds.includes(val) ? prev.deadEnds : [...prev.deadEnds, val],
            }))
          }
          onRemove={(val) =>
            onUpdateNotes((prev) => ({
              ...prev,
              deadEnds: prev.deadEnds.filter((x) => x !== val),
            }))
          }
        />
      </div>

      <div>
        <div className="mb-1 flex items-center justify-between">
          <label htmlFor={`${uid}-freeform`} className="text-[11px] font-medium text-muted">
            Freeform Handoff Notes &amp; Next Steps
          </label>
          <span className="inline-flex items-center gap-1 font-mono text-[10px] text-muted">
            <Sparkles className="h-2.5 w-2.5 text-accent" aria-hidden="true" />
            Saved in localStorage{syncEnabled ? ' + workspace' : ''}
          </span>
        </div>
        <textarea
          id={`${uid}-freeform`}
          rows={compact ? 3 : 5}
          value={notes.freeformNotes}
          onChange={(e) => {
            const val = e.target.value;
            onUpdateNotes((prev) => ({ ...prev, freeformNotes: val }));
          }}
          placeholder="Document observations, offsets, partial leads, or rotation instructions for teammates..."
          className="w-full rounded border border-border bg-canvas p-2.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
        />
      </div>
    </div>
  );
}
