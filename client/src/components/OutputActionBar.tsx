import { useState, type ReactNode } from 'react';
import {
  ArrowUpLeft,
  Binary,
  Loader2,
  Send,
  Sparkles,
  TerminalSquare,
} from 'lucide-react';
import { uploadBase64Triage } from '../lib/apiClient';
import { utf8ToBase64 } from '../lib/encoding';
import type { SendToFileRef, SendToSubTab, TriageJob, WorkbenchTabId } from '../types/api';
import { CopyButton } from './CopyButton';

export interface OutputActionBarProps {
  value: string;
  label?: string;
  copyLabel?: string;
  compact?: boolean;
  className?: string;
  onUseAsInput?: () => void;
  useAsInputLabel?: string;
  onSendToAutoMagic?: () => void;
  showAutoMagic?: boolean;
  onSendToTriage?: () => void;
  onOpenTriageJob?: (job: TriageJob) => void;
  triageFilename?: string;
  triageBase64?: string;
  onOpenInCyberChef?: () => void;
  showCyberChef?: boolean;
  cyberChefValue?: string;
  onRunInTerminal?: (command: string) => void;
  terminalCommand?: string;
  onSendTo?: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
  extra?: ReactNode;
}

export function OutputActionBar({
  value,
  label = 'Output',
  copyLabel = 'Copy',
  compact = false,
  className = '',
  onUseAsInput,
  useAsInputLabel = 'Use as Input',
  onSendToAutoMagic,
  showAutoMagic = true,
  onSendToTriage,
  onOpenTriageJob,
  triageFilename = 'output.txt',
  triageBase64,
  onOpenInCyberChef,
  showCyberChef = true,
  cyberChefValue,
  onRunInTerminal,
  terminalCommand,
  onSendTo,
  extra,
}: OutputActionBarProps) {
  const [sendingTriage, setSendingTriage] = useState(false);
  const [triageErr, setTriageErr] = useState<string | null>(null);

  const btnSizeClass = compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]';
  const iconSizeClass = compact ? 'h-2.5 w-2.5' : 'h-3 w-3';

  const canSendAutoMagic = Boolean(onSendToAutoMagic || (showAutoMagic && onSendTo));
  const canSendTriage = Boolean(onSendToTriage || onOpenTriageJob);
  const canOpenCyberChef = Boolean(onOpenInCyberChef || (showCyberChef && onSendTo));
  const canRunTerminal = Boolean(onRunInTerminal && (terminalCommand || value));

  async function handleTriageClick() {
    if (onSendToTriage) {
      onSendToTriage();
      return;
    }
    if (!onOpenTriageJob) return;
    setSendingTriage(true);
    setTriageErr(null);
    try {
      const b64 = triageBase64 ?? utf8ToBase64(value);
      const job = await uploadBase64Triage(triageFilename, b64);
      onOpenTriageJob(job);
    } catch (err) {
      setTriageErr(err instanceof Error ? err.message : 'Send to Triage failed');
    } finally {
      setSendingTriage(false);
    }
  }

  return (
    <div className={`flex min-w-0 flex-wrap items-center gap-1.5 ${className}`}>
      <CopyButton
        value={value}
        label={copyLabel}
        className={compact ? 'px-1.5 py-0.5 text-[10px]' : ''}
      />

      {onUseAsInput && (
        <button
          type="button"
          onClick={onUseAsInput}
          className={`tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas text-ink hover:border-accent/50 hover:text-accent ${btnSizeClass}`}
        >
          <ArrowUpLeft className={iconSizeClass} aria-hidden="true" />
          <span>{useAsInputLabel}</span>
        </button>
      )}

      {canSendAutoMagic && (
        <button
          type="button"
          onClick={() => {
            if (onSendToAutoMagic) {
              onSendToAutoMagic();
            } else if (onSendTo) {
              onSendTo('crypto', value, label, { subTab: 'onion' });
            }
          }}
          className={`tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas text-muted hover:border-accent/50 hover:text-accent ${btnSizeClass}`}
        >
          <Sparkles className={iconSizeClass} aria-hidden="true" />
          <span>Send to Auto-Magic</span>
        </button>
      )}

      {canSendTriage && (
        <button
          type="button"
          disabled={sendingTriage}
          onClick={() => void handleTriageClick()}
          className={`tactical-transition inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 font-medium text-accent hover:bg-accent/25 disabled:opacity-50 ${btnSizeClass}`}
        >
          {sendingTriage ? (
            <Loader2 className={`${iconSizeClass} animate-spin`} aria-hidden="true" />
          ) : (
            <Send className={iconSizeClass} aria-hidden="true" />
          )}
          <span>Send to Triage</span>
        </button>
      )}

      {canOpenCyberChef && (
        <button
          type="button"
          onClick={() => {
            if (onOpenInCyberChef) {
              onOpenInCyberChef();
            } else if (onSendTo) {
              onSendTo('cyberchef', cyberChefValue ?? value, label);
            }
          }}
          className={`tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas text-muted hover:border-accent/50 hover:text-ink ${btnSizeClass}`}
        >
          <Binary className={iconSizeClass} aria-hidden="true" />
          <span>Open in CyberChef</span>
        </button>
      )}

      {canRunTerminal && (
        <button
          type="button"
          onClick={() => onRunInTerminal?.(terminalCommand ?? value)}
          className={`tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas text-muted hover:border-accent/50 hover:text-accent ${btnSizeClass}`}
        >
          <TerminalSquare className={iconSizeClass} aria-hidden="true" />
          <span>Run in Terminal</span>
        </button>
      )}

      {extra}

      {triageErr && (
        <span role="alert" className="text-[10px] text-red-300">
          {triageErr}
        </span>
      )}
    </div>
  );
}
