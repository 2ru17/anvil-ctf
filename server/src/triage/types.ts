import type { ExecStatus } from '../exec/safeExec.js';

export type CheckCategory =
  | 'core'
  | 'image'
  | 'audio'
  | 'pcap'
  | 'archive'
  | 'text'
  | 'sqlite'
  | 'disk'
  | 'document'
  | 'binary';

export interface DetectedHashHit {
  hash: string;
  candidates: string[];
}

export interface TriageCheckResult {
  id: string;
  label: string;
  tool: string;
  category: CheckCategory;
  status: ExecStatus | 'skipped';
  exitCode: number | null;
  durationMs: number;
  output: string;
  errorOutput?: string;
  truncated?: boolean;
  summary?: string;
}

export interface Base64SignatureHit {
  prefix: string;
  detectedType: string;
  sample: string;
}

export interface ExtractedIndicators {
  flags: string[];
  urls: string[];
  emails: string[];
  ips: string[];
  jwts: string[];
  base64Blobs: string[];
  base64Signatures: Base64SignatureHit[];
  hashes: DetectedHashHit[];
}

export interface TriageArtifact {
  relativePath: string;
  name: string;
  sizeBytes: number;
  sha256: string;
  downloadUrl: string;
}

export interface MagicMismatch {
  extension: string;
  expected: string;
  detected: string;
}

export interface FileIdentity {
  originalName: string;
  sanitizedName: string;
  sizeBytes: number;
  sha256: string;
  md5: string;
  magicBytesHex: string;
  magicBytesAscii: string;
  magicSignature: string;
  detectedMime: string;
  fileDescription: string;
  domainTags: CheckCategory[];
  magicMismatch: MagicMismatch | null;
}

export interface EntropyWindow {
  offset: number;
  length: number;
  entropy: number;
}

export interface ByteEntropyProfile {
  windowSize: number;
  fileSize: number;
  overall: number;
  min: number;
  max: number;
  highEntropyCount: number;
  totalWindows: number;
  bins: EntropyWindow[];
}

export interface TriageJob {
  jobId: string;
  createdAt: string;
  workspacePath: string;
  inputRelativePath: string;
  identity: FileIdentity;
  entropy?: ByteEntropyProfile;
  indicators: ExtractedIndicators;
  checks: TriageCheckResult[];
  artifacts: TriageArtifact[];
  carveHistory: {
    ranAt: string;
    methodsUsed: string[];
    logs: string[];
  }[];
}

export interface TriageJobSummary {
  jobId: string;
  createdAt: string;
  filename: string;
  sizeBytes: number;
  detectedMime: string;
  magicSignature: string;
  domainTags: CheckCategory[];
  flagCount: number;
  artifactCount: number;
}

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
