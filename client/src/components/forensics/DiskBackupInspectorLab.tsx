import { useCallback, useEffect, useId, useState } from 'react';
import {
  AlertCircle,
  FileArchive,
  HardDrive,
  Loader2,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { extractDiskItem, inspectDiskBlob } from '../../lib/apiClient';
import { formatBytes } from '../../lib/clipboard';
import { SubTabEmptyState } from '../SubTabEmptyState';
import type {
  DiskInspectResponse,
  SendToFileRef,
  TriageJob,
  TriageJobSummary,
} from '../../types/api';

interface DiskBackupInspectorLabProps {
  activeJob: TriageJob | null;
  jobs: TriageJobSummary[];
  incomingFileRef?: SendToFileRef;
  onOpenTriageJob: (job: TriageJob) => void;
  onJumpToTriage?: () => void;
}

export function DiskBackupInspectorLab({
  activeJob,
  jobs,
  incomingFileRef,
  onOpenTriageJob,
  onJumpToTriage,
}: DiskBackupInspectorLabProps) {
  const uid = useId();
  const [selectedJobId, setSelectedJobId] = useState('');
  const [relativePathOverride, setRelativePathOverride] = useState<string | undefined>(undefined);
  const [targetName, setTargetName] = useState('');
  const [loading, setLoading] = useState(false);
  const [extractingKey, setExtractingKey] = useState<string | null>(null);
  const [deletedOnly, setDeletedOnly] = useState(false);
  const [fsFilter, setFsFilter] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [data, setData] = useState<DiskInspectResponse | null>(null);

  const effectiveJobId = selectedJobId || activeJob?.jobId || '';

  const runInspect = useCallback(async (jobId: string, relPath?: string) => {
    if (!jobId) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await inspectDiskBlob(jobId, relPath);
      setData(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Disk inspection failed');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (incomingFileRef) {
      setSelectedJobId(incomingFileRef.jobId);
      setRelativePathOverride(incomingFileRef.relativePath);
      setTargetName(incomingFileRef.name);
      void runInspect(incomingFileRef.jobId, incomingFileRef.relativePath);
      return;
    }
    if (activeJob && activeJob.identity.domainTags.includes('disk')) {
      setSelectedJobId(activeJob.jobId);
      setRelativePathOverride(undefined);
      setTargetName(activeJob.identity.sanitizedName);
      void runInspect(activeJob.jobId, activeJob.inputRelativePath);
    } else if (activeJob && !selectedJobId) {
      setSelectedJobId(activeJob.jobId);
      setRelativePathOverride(undefined);
      setTargetName(activeJob.identity.sanitizedName);
    }
  }, [incomingFileRef, activeJob, selectedJobId, runInspect]);

  async function handleExtract(
    key: string,
    params: Parameters<typeof extractDiskItem>[1],
  ) {
    if (!effectiveJobId) return;
    setExtractingKey(key);
    setErrorMsg(null);
    try {
      const res = await extractDiskItem(effectiveJobId, {
        ...params,
        relativePath: relativePathOverride,
      });
      if (!res.installed) {
        setErrorMsg(res.error || 'Required extraction tool is not installed on this host.');
        return;
      }
      if (res.job) {
        onOpenTriageJob(res.job);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Extraction failed');
    } finally {
      setExtractingKey(null);
    }
  }

  const filteredFsEntries = (data?.fsEntries ?? []).filter((entry) => {
    if (deletedOnly && !entry.deleted) return false;
    if (fsFilter.trim()) {
      return entry.path.toLowerCase().includes(fsFilter.trim().toLowerCase());
    }
    return true;
  });

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-accent" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-ink">
                Disk Image &amp; Misnamed Backup Inspector
              </h2>
              <p className="text-xs text-muted">
                Read-only inspection of <code className="font-mono text-ink">.dd</code>, <code className="font-mono text-ink">.img</code>, <code className="font-mono text-ink">.iso</code>, <code className="font-mono text-ink">.ext4</code>, <code className="font-mono text-ink">.bkp</code>/<code className="font-mono text-ink">.bkp2</code>, and compressed blobs via safe <code className="font-mono text-ink">execFile</code> runners.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {jobs.length > 0 && (
              <select
                aria-label="Target job for disk inspection"
                value={effectiveJobId}
                onChange={(e) => {
                  const chosen = jobs.find((j) => j.jobId === e.target.value);
                  setSelectedJobId(e.target.value);
                  setRelativePathOverride(undefined);
                  setTargetName(chosen?.filename ?? '');
                  setData(null);
                }}
                className="max-w-[240px] rounded border border-border bg-canvas px-2.5 py-1 font-mono text-xs text-ink"
              >
                {jobs.map((j) => (
                  <option key={j.jobId} value={j.jobId}>
                    {j.filename} ({j.jobId.slice(0, 8)})
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              disabled={!effectiveJobId || loading}
              onClick={() => void runInspect(effectiveJobId, relativePathOverride)}
              className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Inspect Blob
            </button>
          </div>
        </div>

        {!effectiveJobId && (
          <SubTabEmptyState
            title="No Disk Image or Backup Selected"
            description="Upload a .dd, .img, .iso, .ext4, .bkp, or compressed archive in Triage, or load an active job."
            activeJob={activeJob}
            onLoadActiveJob={
              activeJob
                ? () => {
                    setSelectedJobId(activeJob.jobId);
                    setRelativePathOverride(undefined);
                    setTargetName(activeJob.identity.sanitizedName);
                    void runInspect(activeJob.jobId, activeJob.inputRelativePath);
                  }
                : undefined
            }
            onJumpToTriage={onJumpToTriage}
          />
        )}

        {errorMsg && (
          <div className="flex items-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {data && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-canvas p-3 text-xs">
              <div className="space-y-1">
                <div className="font-mono font-semibold text-ink">
                  {targetName || data.relativePath}
                </div>
                <div className="font-mono text-[11px] text-muted">
                  {data.fileDescription} ({data.mimeType})
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {Object.entries(data.tools).map(([tool, installed]) => (
                  <span
                    key={tool}
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                      installed
                        ? 'border-accent/40 bg-accent/10 text-accent'
                        : 'border-border bg-surface text-amber-300'
                    }`}
                  >
                    {tool}: {installed ? 'ok' : 'missing'}
                  </span>
                ))}
              </div>
            </div>

            {data.compressedType && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-accent/40 bg-accent/10 px-3.5 py-2.5 text-xs">
                <div className="flex items-center gap-2">
                  <FileArchive className="h-4 w-4 text-accent" />
                  <span className="text-ink">
                    Compressed stream detected: <strong className="font-mono text-accent">{data.compressedType}</strong>
                  </span>
                </div>
                <button
                  type="button"
                  disabled={extractingKey === 'decompress'}
                  onClick={() =>
                    void handleExtract('decompress', {
                      mode: 'decompress',
                      compression: data.compressedType!,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded border border-accent/60 bg-canvas px-3 py-1 font-semibold text-accent hover:bg-subtle disabled:opacity-50"
                >
                  {extractingKey === 'decompress' && <Loader2 className="h-3 w-3 animate-spin" />}
                  Decompress &amp; Re-Triage
                </button>
              </div>
            )}

            {data.partitions.length > 0 && (
              <div className="space-y-1.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Partition Table ({data.partitions.length})
                </h3>
                <div className="overflow-x-auto rounded border border-border bg-canvas">
                  <table className="w-full text-left font-mono text-xs">
                    <thead className="border-b border-border bg-surface text-[11px] text-muted">
                      <tr>
                        <th className="px-3 py-1.5">Slot</th>
                        <th className="px-3 py-1.5">Start</th>
                        <th className="px-3 py-1.5">End</th>
                        <th className="px-3 py-1.5">Length</th>
                        <th className="px-3 py-1.5">Description</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {data.partitions.map((p, idx) => (
                        <tr key={`${p.slot}-${idx}`}>
                          <td className="px-3 py-1 text-accent">{p.slot}</td>
                          <td className="px-3 py-1 tabular-nums text-ink">{p.startSector}</td>
                          <td className="px-3 py-1 tabular-nums text-muted">{p.endSector}</td>
                          <td className="px-3 py-1 tabular-nums text-muted">{p.lengthSectors}</td>
                          <td className="px-3 py-1 text-ink">{p.description}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {data.fsEntries.length > 0 && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                    Sleuth Kit Filesystem Entries ({filteredFsEntries.length} / {data.fsEntries.length})
                  </h3>
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <label htmlFor={`${uid}-deleted-only`} className="inline-flex items-center gap-1.5 text-ink">
                      <input
                        id={`${uid}-deleted-only`}
                        type="checkbox"
                        checked={deletedOnly}
                        onChange={(e) => setDeletedOnly(e.target.checked)}
                        className="accent-accent"
                      />
                      <Trash2 className="h-3 w-3 text-amber-300" />
                      Deleted Only
                    </label>
                    <input
                      type="text"
                      value={fsFilter}
                      onChange={(e) => setFsFilter(e.target.value)}
                      placeholder="Filter path..."
                      className="rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
                    />
                  </div>
                </div>
                <div className="max-h-72 overflow-auto rounded border border-border bg-canvas">
                  <table className="w-full text-left font-mono text-xs">
                    <thead className="sticky top-0 border-b border-border bg-surface text-[11px] text-muted">
                      <tr>
                        <th className="px-3 py-1.5">Type</th>
                        <th className="px-3 py-1.5">Inode</th>
                        <th className="px-3 py-1.5">Path</th>
                        <th className="px-3 py-1.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {filteredFsEntries.slice(0, 300).map((entry, idx) => {
                        const isDir = entry.type.startsWith('d/');
                        const key = `icat:${entry.offsetSector}:${entry.inode}:${idx}`;
                        return (
                          <tr key={key} className="hover:bg-subtle/40">
                            <td className="px-3 py-1 text-muted">
                              {entry.type}{' '}
                              {entry.deleted && (
                                <span className="rounded bg-amber-500/20 px-1 py-0.5 text-[10px] text-amber-200">
                                  DEL
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-1 text-accent">{entry.inode}</td>
                            <td className="px-3 py-1 text-ink">{entry.path}</td>
                            <td className="px-3 py-1 text-right">
                              {!isDir && (
                                <button
                                  type="button"
                                  disabled={extractingKey === key || !data.tools.icat}
                                  onClick={() =>
                                    void handleExtract(key, {
                                      mode: 'fls-icat',
                                      inode: entry.inode,
                                      offsetSector: entry.offsetSector,
                                      outputName: entry.path.split('/').pop() || `inode_${entry.inode}.bin`,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2 py-0.5 text-[10px] text-accent hover:bg-accent/25 disabled:opacity-40"
                                >
                                  {extractingKey === key && <Loader2 className="h-3 w-3 animate-spin" />}
                                  Extract &amp; Re-Triage
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {data.archiveEntries.length > 0 && (
              <div className="space-y-1.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Container Entries via 7z ({data.archiveEntries.length})
                </h3>
                <div className="max-h-72 overflow-auto rounded border border-border bg-canvas">
                  <table className="w-full text-left font-mono text-xs">
                    <thead className="sticky top-0 border-b border-border bg-surface text-[11px] text-muted">
                      <tr>
                        <th className="px-3 py-1.5">Path</th>
                        <th className="px-3 py-1.5">Size</th>
                        <th className="px-3 py-1.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {data.archiveEntries.slice(0, 300).map((entry) => {
                        const key = `7z:${entry.path}`;
                        return (
                          <tr key={entry.path} className="hover:bg-subtle/40">
                            <td className="px-3 py-1 text-ink">{entry.path}</td>
                            <td className="px-3 py-1 tabular-nums text-muted">
                              {formatBytes(entry.sizeBytes)}
                            </td>
                            <td className="px-3 py-1 text-right">
                              <button
                                type="button"
                                disabled={extractingKey === key || entry.encrypted}
                                onClick={() =>
                                  void handleExtract(key, {
                                    mode: '7z-entry',
                                    entryPath: entry.path,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2 py-0.5 text-[10px] text-accent hover:bg-accent/25 disabled:opacity-40"
                              >
                                {extractingKey === key && <Loader2 className="h-3 w-3 animate-spin" />}
                                Extract &amp; Re-Triage
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {data.logs.length > 0 && (
              <pre className="max-h-32 overflow-auto rounded border border-border bg-canvas p-2.5 font-mono text-[11px] text-muted">
                {data.logs.join('\n')}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
