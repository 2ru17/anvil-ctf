import { useState } from 'react';
import { ArrowRight, FileSearch, FileUp } from 'lucide-react';
import type { TriageJob } from '../types/api';

interface SubTabEmptyStateProps {
  title: string;
  description: string;
  activeJob?: TriageJob | null;
  onLoadActiveJob?: () => void;
  onSelectLocalFile?: () => void;
  onDropFile?: (file: File) => void;
  onJumpToTriage?: () => void;
  loadLocalLabel?: string;
}

export function SubTabEmptyState({
  title,
  description,
  activeJob,
  onLoadActiveJob,
  onSelectLocalFile,
  onDropFile,
  onJumpToTriage,
  loadLocalLabel = 'Select File',
}: SubTabEmptyStateProps) {
  const [dragging, setDragging] = useState(false);

  return (
    <div
      onDragOver={
        onDropFile
          ? (e) => {
              e.preventDefault();
              setDragging(true);
            }
          : undefined
      }
      onDragLeave={onDropFile ? () => setDragging(false) : undefined}
      onDrop={
        onDropFile
          ? (e) => {
              e.preventDefault();
              e.stopPropagation();
              setDragging(false);
              const file = e.dataTransfer.files?.[0];
              if (file) onDropFile(file);
            }
          : undefined
      }
      className={`tactical-transition rounded-lg border border-dashed px-5 py-8 text-center ${
        dragging
          ? 'border-accent bg-accent/10'
          : 'border-border bg-canvas/50'
      }`}
    >
      <div className="mx-auto max-w-lg space-y-3">
        <div>
          <h3 className="text-xs font-semibold text-ink">{title}</h3>
          <p className="mt-1 text-xs text-muted">{description}</p>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          {activeJob && onLoadActiveJob && (
            <button
              type="button"
              onClick={onLoadActiveJob}
              className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25"
            >
              <FileSearch className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Load Active Job ({activeJob.identity.sanitizedName})</span>
            </button>
          )}

          {onSelectLocalFile && (
            <button
              type="button"
              onClick={onSelectLocalFile}
              className="tactical-transition inline-flex items-center gap-1.5 rounded border border-border bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:border-accent/50 hover:text-accent"
            >
              <FileUp className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>{onDropFile ? `Drop File Here or ${loadLocalLabel}` : loadLocalLabel}</span>
            </button>
          )}

          {onJumpToTriage && (
            <button
              type="button"
              onClick={onJumpToTriage}
              className="tactical-transition inline-flex items-center gap-1.5 rounded border border-border bg-surface px-3 py-1.5 text-xs text-muted hover:border-accent/50 hover:text-ink"
            >
              <span>Jump to Triage</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
