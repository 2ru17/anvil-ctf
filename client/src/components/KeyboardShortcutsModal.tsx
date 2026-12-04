import { useEffect, useRef } from 'react';
import { Keyboard, X } from 'lucide-react';

interface KeyboardShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_ITEMS: { keys: string[]; description: string }[] = [
  { keys: ['Ctrl', 'K'], description: 'Open global search, jobs, Wireshark fields, and notes' },
  { keys: ['Ctrl', '`'], description: 'Toggle slide-up interactive triage terminal' },
  { keys: ['1', '7'], description: 'Switch between workbenches (when not typing in an input)' },
  { keys: ['?'], description: 'Toggle this keyboard shortcuts cheatsheet' },
  { keys: ['Esc'], description: 'Close active search modal, popover, or cheatsheet' },
];

export function KeyboardShortcutsModal({ open, onClose }: KeyboardShortcutsModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) {
      dialog.showModal();
      closeBtnRef.current?.focus();
    } else if (!open && dialog?.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="shortcuts-modal-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-x-0 top-20 m-0 mx-auto w-[min(32rem,calc(100%-2rem))] overflow-hidden rounded-lg border border-border bg-surface text-ink shadow-2xl backdrop:bg-black/70"
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <Keyboard className="h-4 w-4 text-accent" aria-hidden="true" />
          <h2 id="shortcuts-modal-title" className="text-sm font-semibold text-ink">
            Keyboard Shortcuts
          </h2>
        </div>
        <button
          ref={closeBtnRef}
          type="button"
          aria-label="Close keyboard shortcuts"
          onClick={onClose}
          className="rounded p-1 text-muted hover:bg-subtle hover:text-ink"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="divide-y divide-border/60 p-4">
        {SHORTCUT_ITEMS.map((item) => (
          <div
            key={item.description}
            className="flex items-center justify-between gap-4 py-2.5 first:pt-0 last:pb-0"
          >
            <span className="text-xs text-ink">{item.description}</span>
            <div className="flex shrink-0 items-center gap-1 font-mono text-[11px]">
              {item.keys.length === 2 && item.keys[0] === '1' ? (
                <>
                  <kbd className="rounded border border-border bg-canvas px-1.5 py-0.5 text-accent">
                    1
                  </kbd>
                  <span className="text-muted">to</span>
                  <kbd className="rounded border border-border bg-canvas px-1.5 py-0.5 text-accent">
                    7
                  </kbd>
                </>
              ) : (
                item.keys.map((k, idx) => (
                  <span key={`${k}-${idx}`} className="inline-flex items-center gap-1">
                    {idx > 0 && <span className="text-muted">+</span>}
                    <kbd className="rounded border border-border bg-canvas px-1.5 py-0.5 text-accent">
                      {k}
                    </kbd>
                  </span>
                ))
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="border-t border-border bg-canvas/60 px-4 py-2 text-[11px] text-muted">
        Global file drag-and-drop works from any workbench tab.
      </div>
    </dialog>
  );
}
