import { useEffect, useRef, useState } from 'react';
import { AlertCircle, FileUp, Loader2, X } from 'lucide-react';

interface GlobalDropOverlayProps {
  uploading: boolean;
  errorMsg: string | null;
  onDismissError: () => void;
  onFileDrop: (file: File) => void;
}

function hasFilePayload(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types ?? []).includes('Files');
}

export function GlobalDropOverlay({
  uploading,
  errorMsg,
  onDismissError,
  onFileDrop,
}: GlobalDropOverlayProps) {
  const [visible, setVisible] = useState(false);
  const depthRef = useRef(0);

  useEffect(() => {
    function handleDragEnter(e: DragEvent) {
      if (!hasFilePayload(e.dataTransfer)) return;
      e.preventDefault();
      depthRef.current += 1;
      setVisible(true);
    }

    function handleDragOver(e: DragEvent) {
      if (!hasFilePayload(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
      if (!visible) setVisible(true);
    }

    function handleDragLeave(e: DragEvent) {
      if (!hasFilePayload(e.dataTransfer)) return;
      depthRef.current = Math.max(0, depthRef.current - 1);
      if (depthRef.current === 0) {
        setVisible(false);
      }
    }

    function handleDrop(e: DragEvent) {
      if (!hasFilePayload(e.dataTransfer)) return;
      e.preventDefault();
      depthRef.current = 0;
      setVisible(false);
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        onFileDrop(file);
      }
    }

    function resetOverlay() {
      depthRef.current = 0;
      setVisible(false);
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') resetOverlay();
    }

    window.addEventListener('dragenter', handleDragEnter);
    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('dragleave', handleDragLeave);
    window.addEventListener('drop', handleDrop);
    window.addEventListener('blur', resetOverlay);
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('dragenter', handleDragEnter);
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('dragleave', handleDragLeave);
      window.removeEventListener('drop', handleDrop);
      window.removeEventListener('blur', resetOverlay);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onFileDrop, visible]);

  return (
    <>
      {visible && (
        <div
          aria-live="polite"
          className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/85 p-6 backdrop-blur-sm"
        >
          <div className="flex w-full max-w-lg flex-col items-center gap-3 rounded-xl border-2 border-dashed border-accent bg-surface/95 px-8 py-12 text-center shadow-2xl">
            <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-accent/40 bg-accent/15 text-accent">
              <FileUp className="h-6 w-6" aria-hidden="true" />
            </div>
            <div className="text-sm font-semibold text-ink">
              Drop Artifact Anywhere to Triage
            </div>
            <p className="text-xs text-muted">
              Uploads immediately into an isolated workspace and switches to Triage with smart next steps.
            </p>
          </div>
        </div>
      )}

      {(uploading || errorMsg) && (
        <div className="fixed bottom-10 right-4 z-50 max-w-sm">
          {uploading ? (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2 rounded-md border border-accent/50 bg-surface px-3.5 py-2.5 text-xs text-ink shadow-xl"
            >
              <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden="true" />
              <span>Uploading and running triage...</span>
            </div>
          ) : errorMsg ? (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-md border border-red-500/50 bg-surface px-3.5 py-2.5 text-xs text-red-300 shadow-xl"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="flex-1">{errorMsg}</span>
              <button
                type="button"
                aria-label="Dismiss upload error"
                onClick={onDismissError}
                className="rounded p-0.5 text-muted hover:text-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      )}
    </>
  );
}
