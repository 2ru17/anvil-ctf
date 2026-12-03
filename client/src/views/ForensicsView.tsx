import { useEffect, useMemo, useState } from 'react';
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
import { getRelevantSubTabs } from '../lib/triageAdvisor';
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
  onJumpToTriage?: () => void;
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

export const SUB_TABS: {
  id: ForensicsSubTab;
  label: string;
  caption: string;
  icon: typeof ImageIcon;
}[] = [
  {
    id: 'bitplanes',
    label: 'Image Bit-Planes',
    caption: 'Step through RGB/Alpha bit planes and extract raw LSB bitstreams from PNG, BMP, or JPEG images.',
    icon: ImageIcon,
  },
  {
    id: 'visual-crypto',
    label: 'Visual Crypto Combiner',
    caption: 'Overlay two or more image shares using XOR, AND, OR, or DIFF blending to reveal hidden patterns.',
    icon: Layers,
  },
  {
    id: 'structure',
    label: 'Structure Repair',
    caption: 'Validate PNG chunk CRCs, brute-force corrupted IHDR width/height, and carve trailing bytes past IEND or EOI.',
    icon: Wrench,
  },
  {
    id: 'audio',
    label: 'Audio Stego',
    caption: 'Inspect audio spectrograms, scrub or reverse playback, and decode DTMF tones or keyed Morse code.',
    icon: FileAudio,
  },
  {
    id: 'archive',
    label: 'Archive & Steghide',
    caption: 'Extract ZIP/RAR/7z layers and run job-seeded wordlist probes against encrypted archives or steghide carriers.',
    icon: FolderArchive,
  },
  {
    id: 'disk',
    label: 'Disk & Backup',
    caption: 'List partitions, filesystems, deleted inodes, and misnamed backup archives in read-only mode.',
    icon: HardDrive,
  },
  {
    id: 'documents',
    label: 'Office & PDF',
    caption: 'Inspect PDF object streams, attachments, Office XML metadata, comments, tracked changes, and VBA macros.',
    icon: FileText,
  },
  {
    id: 'binary',
    label: 'Binary & Scripts',
    caption: 'Inspect ELF/PE headers, symbols, UPX packing, static .pyc disassembly, and PowerShell or JS deobfuscation.',
    icon: Cpu,
  },
  {
    id: 'pcap',
    label: 'Network / PCAP',
    caption: 'Filter packets with tshark, follow TCP/UDP/HTTP streams, export objects, and decode USB HID keystrokes or mouse paths.',
    icon: Network,
  },
  {
    id: 'db-logs',
    label: 'DB & Logs',
    caption: 'Query SQLite schemas, recover freelist strings, and filter web or auth logs for attack anomalies.',
    icon: Database,
  },
];

export function ForensicsView({
  activeJob,
  jobs,
  health,
  incomingPayload,
  onJobLoaded,
  onOpenTriageJob,
  onJumpToTriage,
  onSendTo,
}: ForensicsViewProps) {
  const [subTab, setSubTab] = useState<ForensicsSubTab>('bitplanes');
  const relevantSubTabs = useMemo(() => getRelevantSubTabs(activeJob), [activeJob]);
  const activeTabSpec = SUB_TABS.find((t) => t.id === subTab) ?? SUB_TABS[0]!;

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
      <div className="space-y-1.5 rounded-lg border border-border bg-surface p-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {SUB_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = subTab === tab.id;
            const matchesJob = relevantSubTabs.has(tab.id);
            return (
              <button
                key={tab.id}
                type="button"
                title={matchesJob ? 'Matches active triage job' : undefined}
                onClick={() => setSubTab(tab.id)}
                className={`tactical-transition inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium ${
                  active
                    ? 'border-accent/60 bg-subtle text-accent'
                    : matchesJob
                      ? 'border-accent/30 bg-accent/5 text-ink hover:border-accent/50'
                      : 'border-transparent text-muted hover:border-border hover:bg-canvas/60 hover:text-ink'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tab.label}</span>
                {matchesJob && (
                  <span
                    aria-label="Matches active job"
                    className="h-1.5 w-1.5 rounded-full bg-accent"
                  />
                )}
              </button>
            );
          })}
        </div>
        <p className="px-1 text-[11px] text-muted">{activeTabSpec.caption}</p>
      </div>

      {subTab === 'bitplanes' && (
        <ImageBitPlanesLab
          activeJob={activeJob}
          incomingFileRef={
            incomingPayload?.subTab === 'bitplanes' ? routedFileRef : undefined
          }
          onJumpToTriage={onJumpToTriage}
          onSendTo={onSendTo}
        />
      )}

      {subTab === 'visual-crypto' && (
        <VisualCryptoLab
          activeJob={activeJob}
          incomingFileRef={
            incomingPayload?.subTab === 'visual-crypto' ? routedFileRef : undefined
          }
          onJumpToTriage={onJumpToTriage}
        />
      )}

      {subTab === 'structure' && (
        <StructureRepairLab
          activeJob={activeJob}
          incomingFileRef={
            incomingPayload?.subTab === 'structure' ? routedFileRef : undefined
          }
          onOpenTriageJob={onOpenTriageJob}
          onJumpToTriage={onJumpToTriage}
          onSendTo={onSendTo}
        />
      )}

      {subTab === 'audio' && (
        <AudioStegoLab
          activeJob={activeJob}
          incomingFileRef={incomingPayload?.subTab === 'audio' ? routedFileRef : undefined}
          onJumpToTriage={onJumpToTriage}
          onSendTo={onSendTo}
        />
      )}

      {subTab === 'archive' && (
        <ArchiveLayerProbe
          activeJob={activeJob}
          jobs={jobs}
          health={health}
          incomingFileRef={incomingPayload?.subTab === 'archive' ? routedFileRef : undefined}
          incomingLabel={incomingPayload?.subTab === 'archive' ? incomingPayload.label : undefined}
          onJobLoaded={onJobLoaded}
          onOpenTriageJob={onOpenTriageJob}
          onJumpToTriage={onJumpToTriage}
          onSendTo={onSendTo}
        />
      )}

      {subTab === 'disk' && (
        <DiskBackupInspectorLab
          activeJob={activeJob}
          jobs={jobs}
          incomingFileRef={incomingPayload?.subTab === 'disk' ? routedFileRef : undefined}
          onOpenTriageJob={onOpenTriageJob}
          onJumpToTriage={onJumpToTriage}
        />
      )}

      {subTab === 'documents' && (
        <DocumentInspectorLab
          activeJob={activeJob}
          jobs={jobs}
          incomingFileRef={incomingPayload?.subTab === 'documents' ? routedFileRef : undefined}
          onOpenTriageJob={onOpenTriageJob}
          onJumpToTriage={onJumpToTriage}
        />
      )}

      {subTab === 'binary' && (
        <BinaryScriptLab
          activeJob={activeJob}
          jobs={jobs}
          incomingPayload={incomingPayload}
          incomingFileRef={incomingPayload?.subTab === 'binary' ? routedFileRef : undefined}
          onOpenTriageJob={onOpenTriageJob}
          onJumpToTriage={onJumpToTriage}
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
          onJumpToTriage={onJumpToTriage}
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
          onOpenTriageJob={onOpenTriageJob}
          onJumpToTriage={onJumpToTriage}
          onSendTo={onSendTo}
        />
      )}
    </div>
  );
}
