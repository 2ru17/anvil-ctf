import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchJobNotes, saveJobNotes } from './apiClient';
import {
  createEmptyHandoffNotes,
  loadAllLocalHandoffStatuses,
  loadLocalHandoffNotes,
  loadSyncPreference,
  normalizeHandoffNotes,
  saveLocalHandoffNotes,
  saveSyncPreference,
  type HandoffNotes,
  type HandoffStatus,
} from './handoffNotes';
import type { TriageJob } from '../types/api';

export type NotesSyncState = 'idle' | 'saving' | 'saved' | 'error';

export function useHandoffNotes(activeJob: TriageJob | null) {
  const [syncEnabled, setSyncEnabled] = useState<boolean>(() => loadSyncPreference());
  const [syncState, setSyncState] = useState<NotesSyncState>('idle');
  const [statusesByJob, setStatusesByJob] = useState<Record<string, HandoffStatus>>(() =>
    loadAllLocalHandoffStatuses(),
  );
  const [notes, setNotes] = useState<HandoffNotes | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const activeJobIdRef = useRef<string | null>(null);

  const activeJobId = activeJob?.jobId ?? null;
  const activeFilename = activeJob?.identity.sanitizedName ?? '';

  useEffect(() => {
    activeJobIdRef.current = activeJobId;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    if (!activeJobId) {
      setNotes(null);
      setSyncState('idle');
      return;
    }

    const local = loadLocalHandoffNotes(activeJobId, activeFilename);
    const initial = local ?? createEmptyHandoffNotes(activeJobId, activeFilename);
    setNotes(initial);
    setSyncState('idle');

    if (local) {
      setStatusesByJob((prev) => ({ ...prev, [activeJobId]: local.status }));
    }

    let cancelled = false;
    void fetchJobNotes(activeJobId)
      .then((remote) => {
        if (cancelled || activeJobIdRef.current !== activeJobId || !remote) return;
        const normalizedRemote = normalizeHandoffNotes(remote, activeJobId, activeFilename);
        const localTime = local ? Date.parse(local.updatedAt) : 0;
        const remoteTime = Date.parse(normalizedRemote.updatedAt);
        if (!local || (Number.isFinite(remoteTime) && remoteTime > localTime)) {
          saveLocalHandoffNotes(normalizedRemote);
          setNotes(normalizedRemote);
          setStatusesByJob((prev) => ({
            ...prev,
            [activeJobId]: normalizedRemote.status,
          }));
        }
      })
      .catch(() => {
        // Ignore offline/missing workspace note sync errors on load
      });

    return () => {
      cancelled = true;
    };
  }, [activeJobId, activeFilename]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  const persistNotes = useCallback(
    (next: HandoffNotes, immediateSync = false) => {
      saveLocalHandoffNotes(next);
      setStatusesByJob((prev) => ({ ...prev, [next.jobId]: next.status }));
      setNotes(next);

      if (!syncEnabled) {
        setSyncState('idle');
        return;
      }

      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }

      const delay = immediateSync ? 10 : 450;
      setSyncState('saving');
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void saveJobNotes(next.jobId, next)
          .then(() => {
            if (activeJobIdRef.current === next.jobId) {
              setSyncState('saved');
            }
          })
          .catch(() => {
            if (activeJobIdRef.current === next.jobId) {
              setSyncState('error');
            }
          });
      }, delay);
    },
    [syncEnabled],
  );

  const updateNotes = useCallback(
    (updater: (prev: HandoffNotes) => HandoffNotes) => {
      setNotes((prev) => {
        if (!prev) return prev;
        const updated: HandoffNotes = {
          ...updater(prev),
          updatedAt: new Date().toISOString(),
        };
        saveLocalHandoffNotes(updated);
        setStatusesByJob((s) => ({ ...s, [updated.jobId]: updated.status }));

        if (syncEnabled) {
          if (saveTimerRef.current !== null) {
            window.clearTimeout(saveTimerRef.current);
          }
          setSyncState('saving');
          saveTimerRef.current = window.setTimeout(() => {
            saveTimerRef.current = null;
            void saveJobNotes(updated.jobId, updated)
              .then(() => {
                if (activeJobIdRef.current === updated.jobId) setSyncState('saved');
              })
              .catch(() => {
                if (activeJobIdRef.current === updated.jobId) setSyncState('error');
              });
          }, 450);
        }
        return updated;
      });
    },
    [syncEnabled],
  );

  const importNotes = useCallback(
    (imported: HandoffNotes) => {
      persistNotes(imported, true);
    },
    [persistNotes],
  );

  const toggleSync = useCallback(
    (nextEnabled: boolean) => {
      setSyncEnabled(nextEnabled);
      saveSyncPreference(nextEnabled);
      if (nextEnabled && notes) {
        setSyncState('saving');
        void saveJobNotes(notes.jobId, notes)
          .then(() => setSyncState('saved'))
          .catch(() => setSyncState('error'));
      } else {
        setSyncState('idle');
      }
    },
    [notes],
  );

  return {
    notes,
    syncEnabled,
    syncState,
    statusesByJob,
    updateNotes,
    importNotes,
    toggleSync,
  };
}
