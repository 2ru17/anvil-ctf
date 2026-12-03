import { useEffect, useState } from 'react';
import { KeyRound, Layers, QrCode, Radar, Shield, Table2 } from 'lucide-react';
import { CsvGeoCruncherLab } from '../components/crypto/CsvGeoCruncherLab';
import { OnionClassicalLab } from '../components/crypto/OnionClassicalLab';
import { QrReassemblerLab } from '../components/crypto/QrReassemblerLab';
import { RsaLab } from '../components/crypto/RsaLab';
import { SignatureRadarLab } from '../components/crypto/SignatureRadarLab';
import type {
  HealthResponse,
  SendToFileRef,
  SendToPayload,
  SendToSubTab,
  TriageJob,
  WorkbenchTabId,
} from '../types/api';

interface CryptoMiscViewProps {
  activeJob: TriageJob | null;
  health: HealthResponse | null;
  incomingPayload: SendToPayload | null;
  onOpenTriageJob: (job: TriageJob) => void;
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

type CryptoSubTab = 'onion' | 'rsa' | 'signatures' | 'qr' | 'csv';

export const SUB_TABS: { id: CryptoSubTab; label: string; icon: typeof Radar }[] = [
  { id: 'onion', label: 'Onion & Classical', icon: Layers },
  { id: 'rsa', label: 'RSA Lab', icon: KeyRound },
  { id: 'signatures', label: 'Signature Radar', icon: Radar },
  { id: 'qr', label: 'QR Reassembler', icon: QrCode },
  { id: 'csv', label: 'CSV & Geo Cruncher', icon: Table2 },
];

export function CryptoMiscView({
  activeJob,
  health,
  incomingPayload,
  onOpenTriageJob,
  onSendTo,
}: CryptoMiscViewProps) {
  const [subTab, setSubTab] = useState<CryptoSubTab>('onion');

  useEffect(() => {
    if (incomingPayload?.targetTab !== 'crypto') return;
    if (incomingPayload.subTab === 'encoding' || incomingPayload.subTab === 'onion') {
      setSubTab('onion');
      return;
    }
    if (
      incomingPayload.subTab === 'rsa' ||
      incomingPayload.subTab === 'signatures' ||
      incomingPayload.subTab === 'qr' ||
      incomingPayload.subTab === 'csv'
    ) {
      setSubTab(incomingPayload.subTab);
    }
  }, [incomingPayload]);

  const routedFileRef =
    incomingPayload?.targetTab === 'crypto' ? incomingPayload.fileRef : undefined;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface p-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {SUB_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`tactical-transition inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium ${
                  active
                    ? 'border-accent/60 bg-subtle text-accent'
                    : 'border-transparent text-muted hover:border-border hover:bg-canvas/60 hover:text-ink'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <span className="hidden items-center gap-1 px-2 font-mono text-[10px] text-muted sm:inline-flex">
          <Shield className="h-3 w-3 text-accent" aria-hidden="true" />
          offline solvers
        </span>
      </div>

      {subTab === 'onion' && (
        <OnionClassicalLab
          activeJob={activeJob}
          incomingPayload={incomingPayload}
          onOpenTriageJob={onOpenTriageJob}
          onSendTo={onSendTo}
        />
      )}

      {subTab === 'rsa' && (
        <RsaLab
          health={health}
          onOpenTriageJob={onOpenTriageJob}
          onSendTo={onSendTo}
        />
      )}

      {subTab === 'signatures' && (
        <SignatureRadarLab
          incomingPayload={incomingPayload}
          onOpenTriageJob={onOpenTriageJob}
        />
      )}

      {subTab === 'qr' && (
        <QrReassemblerLab
          incomingFileRef={incomingPayload?.subTab === 'qr' ? routedFileRef : undefined}
          onSendTo={onSendTo}
        />
      )}

      {subTab === 'csv' && (
        <CsvGeoCruncherLab
          incomingFileRef={incomingPayload?.subTab === 'csv' ? routedFileRef : undefined}
        />
      )}
    </div>
  );
}
