export type HandoffStatus = 'unsolved' | 'in_progress' | 'stuck' | 'solved';

export interface HandoffNotes {
  version: 1;
  jobId: string;
  filename: string;
  status: HandoffStatus;
  foundFlags: string[];
  testedPasswords: string[];
  deadEnds: string[];
  freeformNotes: string;
  updatedAt: string;
}

export const HANDOFF_STATUS_META: Record<
  HandoffStatus,
  { label: string; badgeClass: string }
> = {
  unsolved: {
    label: 'Unsolved',
    badgeClass: 'border-border bg-canvas text-muted',
  },
  in_progress: {
    label: 'In Progress',
    badgeClass: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
  },
  stuck: {
    label: 'Stuck (Needs Rotate)',
    badgeClass: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  },
  solved: {
    label: 'Solved',
    badgeClass: 'border-accent/50 bg-accent/15 text-accent',
  },
};

const NOTES_KEY_PREFIX = 'anvil-ctf:handoff:v1:';
const SYNC_PREF_KEY = 'anvil-ctf:handoff:sync-workspace';
const VALID_STATUSES = new Set<HandoffStatus>(['unsolved', 'in_progress', 'stuck', 'solved']);

export function createEmptyHandoffNotes(jobId: string, filename = ''): HandoffNotes {
  return {
    version: 1,
    jobId,
    filename,
    status: 'unsolved',
    foundFlags: [],
    testedPasswords: [],
    deadEnds: [],
    freeformNotes: '',
    updatedAt: new Date().toISOString(),
  };
}

function sanitizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed.slice(0, 512));
    if (out.length >= 200) break;
  }
  return out;
}

export function normalizeHandoffNotes(
  raw: unknown,
  fallbackJobId: string,
  fallbackFilename = '',
): HandoffNotes {
  if (!raw || typeof raw !== 'object') {
    return createEmptyHandoffNotes(fallbackJobId, fallbackFilename);
  }
  const obj = raw as Record<string, unknown>;
  const status =
    typeof obj.status === 'string' && VALID_STATUSES.has(obj.status as HandoffStatus)
      ? (obj.status as HandoffStatus)
      : 'unsolved';

  return {
    version: 1,
    jobId:
      typeof obj.jobId === 'string' && obj.jobId.trim() ? obj.jobId.trim() : fallbackJobId,
    filename:
      typeof obj.filename === 'string' && obj.filename.trim()
        ? obj.filename.trim()
        : fallbackFilename,
    status,
    foundFlags: sanitizeStringArray(obj.foundFlags),
    testedPasswords: sanitizeStringArray(obj.testedPasswords),
    deadEnds: sanitizeStringArray(obj.deadEnds),
    freeformNotes: typeof obj.freeformNotes === 'string' ? obj.freeformNotes.slice(0, 65_536) : '',
    updatedAt:
      typeof obj.updatedAt === 'string' && obj.updatedAt.trim()
        ? obj.updatedAt
        : new Date().toISOString(),
  };
}

export function loadLocalHandoffNotes(jobId: string, filename = ''): HandoffNotes | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${NOTES_KEY_PREFIX}${jobId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return normalizeHandoffNotes(parsed, jobId, filename);
  } catch {
    return null;
  }
}

export function saveLocalHandoffNotes(notes: HandoffNotes): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(`${NOTES_KEY_PREFIX}${notes.jobId}`, JSON.stringify(notes));
  } catch {
    // ignore storage quota errors
  }
}

export function loadSyncPreference(): boolean {
  if (typeof localStorage === 'undefined') return true;
  try {
    const raw = localStorage.getItem(SYNC_PREF_KEY);
    if (raw === null) return true;
    return raw === '1';
  } catch {
    return true;
  }
}

export function saveSyncPreference(enabled: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(SYNC_PREF_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

export function loadAllLocalHandoffStatuses(): Record<string, HandoffStatus> {
  const map: Record<string, HandoffStatus> = {};
  if (typeof localStorage === 'undefined') return map;
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(NOTES_KEY_PREFIX)) continue;
      const jobId = key.slice(NOTES_KEY_PREFIX.length);
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as { status?: unknown };
      if (typeof parsed?.status === 'string' && VALID_STATUSES.has(parsed.status as HandoffStatus)) {
        map[jobId] = parsed.status as HandoffStatus;
      }
    }
  } catch {
    // ignore
  }
  return map;
}

export function exportHandoffJson(notes: HandoffNotes): string {
  return JSON.stringify(notes, null, 2);
}

export function parseImportedHandoffJson(
  jsonText: string,
  targetJobId: string,
  targetFilename = '',
): HandoffNotes {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid Handoff JSON syntax');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Handoff JSON must be an object');
  }
  const obj = parsed as Record<string, unknown>;
  if (
    obj.status !== undefined &&
    (typeof obj.status !== 'string' || !VALID_STATUSES.has(obj.status as HandoffStatus))
  ) {
    throw new Error('Handoff JSON has invalid status value');
  }
  const normalized = normalizeHandoffNotes(parsed, targetJobId, targetFilename);
  // Keep target jobId for active workspace binding while updating timestamp
  return {
    ...normalized,
    jobId: targetJobId,
    filename: targetFilename || normalized.filename,
    updatedAt: new Date().toISOString(),
  };
}
