import { useEffect, useState } from 'react';
import {
  Cpu,
  Database,
  FileAudio,
  FileText,
  FolderArchive,
  HardDrive,
  Image as ImageIcon,
  Layers,
  Network,
  Wrench,
} from 'lucide-react';
import { ArchiveLayerProbe } from '../components/forensics/ArchiveLayerProbe';
import { AudioStegoLab } from '../components/forensics/AudioStegoLab';
import { BinaryScriptLab } from '../components/forensics/BinaryScriptLab';
import { DbLogsInspectorLab } from '../components/forensics/DbLogsInspectorLab';
import { DiskBackupInspectorLab } from '../components/forensics/DiskBackupInspectorLab';
import { DocumentInspectorLab } from '../components/forensics/DocumentInspectorLab';
import { ImageBitPlanesLab } from '../components/forensics/ImageBitPlanesLab';
import { PcapInspectorLab } from '../components/forensics/PcapInspectorLab';
import { StructureRepairLab } from '../components/forensics/StructureRepairLab';
import { VisualCryptoLab } from '../components/forensics/VisualCryptoLab';
import type {
  HealthResponse,
  SendToFileRef,
  SendToPayload,
  SendToSubTab,
  TriageJob,
  TriageJobSummary,
  WorkbenchTabId,
} from '../types/api';

interface ForensicsViewProps {
  activeJob: TriageJob | null;
  jobs: TriageJobSummary[];
  health: HealthResponse | null;
  incomingPayload: SendToPayload | null;
  onJobLoaded: (job: TriageJob) => void;
  onOpenTriageJob: (job: TriageJob) => void;
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

type ForensicsSubTab =
  | 'bitplanes'
  | 'visual-crypto'
  | 'structure'
  | 'audio'
  | 'archive'
  | 'disk'
  | 'documents'
  | 'binary'
  | 'pcap'
  | 'db-logs';

export const SUB_TABS: { id: ForensicsSubTab; label: string; icon: typeof ImageIcon }[] = [
  { id: 'bitplanes', label: 'Image Bit-Planes', icon: ImageIcon },
  { id: 'visual-crypto', label: 'Visual Crypto Combiner', icon: Layers },
  { id: 'structure', label: 'Structure Repair', icon: Wrench },
  { id: 'audio', label: 'Audio Stego', icon: FileAudio },
  { id: 'archive', label: 'Archive & Steghide', icon: FolderArchive },
  { id: 'disk', label: 'Disk & Backup', icon: HardDrive },
  { id: 'documents', label: 'Office & PDF', icon: FileText },
  { id: 'binary', label: 'Binary & Scripts', icon: Cpu },
  { id: 'pcap', label: 'Network / PCAP', icon: Network },
  { id: 'db-logs', label: 'DB & Logs', icon: Database },
];

export function ForensicsView({
  activeJob,
  jobs,
  health,
  incomingPayload,
  onJobLoaded,
  onOpenTriageJob,
  onSendTo,
}: ForensicsViewProps) {
  const [subTab, setSubTab] = useState<ForensicsSubTab>('bitplanes');

  useEffect(() => {
    if (incomingPayload?.targetTab !== 'forensics') return;
    if (
      incomingPayload.subTab === 'bitplanes' ||
      incomingPayload.subTab === 'visual-crypto' ||
      incomingPayload.subTab === 'structure' ||
      incomingPayload.subTab === 'audio' ||
      incomingPayload.subTab === 'archive' ||
      incomingPayload.subTab === 'disk' ||
      incomingPayload.subTab === 'documents' ||
      incomingPayload.subTab === 'binary' ||
      incomingPayload.subTab === 'pcap' ||
      incomingPayload.subTab === 'db-logs'
    ) {
      setSubTab(incomingPayload.subTab);
    }
  }, [incomingPayload]);

  const routedFileRef =
    incomingPayload?.targetTab === 'forensics' ? incomingPayload.fileRef : undefined;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-surface p-2">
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
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {subTab === 'bitplanes' && (
        <ImageBitPlanesLab
          activeJob={activeJob}
          incomingFileRef={
            incomingPayload?.subTab === 'bitplanes' ? routedFileRef : undefined
          }
          onSendTo={onSendTo}
        />
      )}

      {subTab === 'visual-crypto' && (
        <VisualCryptoLab
          activeJob={activeJob}
          incomingFileRef={
            incomingPayload?.subTab === 'visual-crypto' ? routedFileRef : undefined
          }
        />
      )}

      {subTab === 'structure' && (
        <StructureRepairLab
          activeJob={activeJob}
          incomingFileRef={
            incomingPayload?.subTab === 'structure' ? routedFileRef : undefined
          }
          onOpenTriageJob={onOpenTriageJob}
          onSendTo={onSendTo}
        />
      )}

      {subTab === 'audio' && (
        <AudioStegoLab
          activeJob={activeJob}
          incomingFileRef={incomingPayload?.subTab === 'audio' ? routedFileRef : undefined}
          onSendTo={onSendTo}
        />
      )}

      {subTab === 'archive' && (
        <ArchiveLayerProbe
          activeJob={activeJob}
          jobs={jobs}
          health={health}
          incomingFileRef={incomingPayload?.subTab === 'archive' ? routedFileRef : undefined}
          onJobLoaded={onJobLoaded}
          onOpenTriageJob={onOpenTriageJob}
          onSendTo={onSendTo}
        />
      )}

      {subTab === 'disk' && (
        <DiskBackupInspectorLab
          activeJob={activeJob}
          jobs={jobs}
          incomingFileRef={incomingPayload?.subTab === 'disk' ? routedFileRef : undefined}
          onOpenTriageJob={onOpenTriageJob}
        />
      )}

      {subTab === 'documents' && (
        <DocumentInspectorLab
          activeJob={activeJob}
          jobs={jobs}
          incomingFileRef={incomingPayload?.subTab === 'documents' ? routedFileRef : undefined}
          onOpenTriageJob={onOpenTriageJob}
        />
      )}

      {subTab === 'binary' && (
        <BinaryScriptLab
          activeJob={activeJob}
          jobs={jobs}
          incomingFileRef={incomingPayload?.subTab === 'binary' ? routedFileRef : undefined}
          onOpenTriageJob={onOpenTriageJob}
          onSendTo={onSendTo}
        />
      )}

      {subTab === 'pcap' && (
        <PcapInspectorLab
          incomingFilter={incomingPayload?.subTab === 'pcap' ? incomingPayload : null}
          activeJob={activeJob}
          jobs={jobs}
          health={health}
          incomingFileRef={incomingPayload?.subTab === 'pcap' ? routedFileRef : undefined}
          onJobLoaded={onJobLoaded}
          onOpenTriageJob={onOpenTriageJob}
          onSendTo={onSendTo}
        />
      )}

      {subTab === 'db-logs' && (
        <DbLogsInspectorLab
          activeJob={activeJob}
          jobs={jobs}
          health={health}
          incomingPayload={incomingPayload}
          incomingFileRef={incomingPayload?.subTab === 'db-logs' ? routedFileRef : undefined}
          onSendTo={onSendTo}
        />
      )}
    </div>
  );
}
