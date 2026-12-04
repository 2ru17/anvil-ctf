export type WorkbenchTabId =
  | 'triage'
  | 'forensics'
  | 'crypto'
  | 'web'
  | 'osint'
  | 'cyberchef'
  | 'cmdbuilder';

export type TerminalDirTarget = 'input' | 'extracted' | 'root' | 'home';

export interface ParsedHelpFlag {
  flag: string;
  short?: string;
  long?: string;
  takesValue: boolean;
  attachWithEquals?: boolean;
  argHint?: string;
  description: string;
  section?: string;
}

export interface CmdBuilderHelpResponse {
  binary: string;
  status: 'ok' | 'not_installed' | 'timeout' | 'empty';
  installed: boolean;
  sourceFlag: '--help' | '-h' | null;
  cached: boolean;
  usage: string;
  flags: ParsedHelpFlag[];
  rawHelp: string;
  truncated: boolean;
}

export interface JobFileListEntry {
  relativePath: string;
  inputCwdPath: string;
  bucket: 'input' | 'extracted';
  name: string;
  sizeBytes: number;
}

export interface JobFileListResponse {
  jobId: string;
  primaryInputFile: string;
  files: JobFileListEntry[];
  truncated: boolean;
}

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

export type SendToSubTab =
  | 'bitplanes'
  | 'visual-crypto'
  | 'structure'
  | 'audio'
  | 'archive'
  | 'pcap'
  | 'db-logs'
  | 'disk'
  | 'documents'
  | 'binary'
  | 'signatures'
  | 'qr'
  | 'csv'
  | 'encoding'
  | 'onion'
  | 'hashes'
  | 'rsa'
  | 'http'
  | 'jwt';

export interface SendToFileRef {
  jobId: string;
  relativePath: string;
  name: string;
  downloadUrl: string;
  inlineUrl: string;
}

export interface ToolStatus {
  name: string;
  binary: string;
  category: 'core' | 'forensics' | 'network' | 'archive' | 'utility';
  purpose: string;
  installed: boolean;
  version: string | null;
  checkedAt: string;
}

export interface HealthResponse {
  status: string;
  boundHost: string;
  port: number;
  uptimeSeconds: number;
  workspaceRoot: string;
  ptyAvailable: boolean;
  ptyError: string | null;
  cyberchefInstalled: boolean;
  summary: {
    installed: number;
    total: number;
  };
  tools: ToolStatus[];
}

export interface BootstrapResponse {
  sessionToken: string;
  workspaceRoot: string;
  maxUploadBytes: number;
}

export interface TriageCheckResult {
  id: string;
  label: string;
  tool: string;
  category: CheckCategory;
  status: 'ok' | 'nonzero' | 'timeout' | 'not_installed' | 'error' | 'skipped';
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

export interface DetectedHashHit {
  hash: string;
  candidates: string[];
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

export interface CarveResponse {
  jobId: string;
  methodsUsed: string[];
  logs: string[];
  artifacts: TriageArtifact[];
}

export interface JobBytesResponse {
  jobId: string;
  relativePath: string;
  fileSize: number;
  offset: number;
  length: number;
  hex: string;
}

export interface HexBytePatch {
  offset: number;
  hex: string;
}

export interface PatchSliceRequest {
  relativePath?: string;
  filename?: string;
  patches?: HexBytePatch[];
  startOffset?: number;
  endOffset?: number;
}

export interface TerminalExecResponse {
  command: string;
  cwd: string;
  status: 'ok' | 'nonzero' | 'timeout' | 'not_installed' | 'error';
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  truncated: boolean;
}

export interface SendToPayload {
  targetTab: WorkbenchTabId;
  subTab?: SendToSubTab;
  payload: string;
  label?: string;
  fileRef?: SendToFileRef;
  timestamp: number;
}

export interface ArchiveExtractResponse {
  installed: boolean;
  success: boolean;
  tool: '7z' | 'unrar';
  wrongPassword: boolean;
  log: string;
  extractedFiles: TriageArtifact[];
  allArtifacts: TriageArtifact[];
}

export type PcapSearchMode = 'filter' | 'ascii' | 'hex' | 'regex';
export type PcapStreamProto = 'tcp' | 'udp' | 'http';
export type PcapStreamFormat = 'ascii' | 'hex';
export type PcapExportProtocol = 'http' | 'smb' | 'tftp' | 'imf' | 'dicom';

export interface PcapFieldEntry {
  field: string;
  name: string;
  type: string;
}

export interface PcapFieldsResponse {
  installed: boolean;
  total: number;
  fields: PcapFieldEntry[];
}

export interface PcapPacketRow {
  frameNumber: number;
  timeRelative: string;
  src: string;
  dst: string;
  protocol: string;
  length: number;
  info: string;
  tcpStream: number | null;
  udpStream: number | null;
}

export interface PcapQueryRequest {
  displayFilter?: string;
  searchMode?: PcapSearchMode;
  searchValue?: string;
  limit?: number;
  offset?: number;
  relativePath?: string;
}

export interface PcapQueryResponse {
  installed: boolean;
  effectiveFilter: string;
  rows: PcapPacketRow[];
  totalCount: number;
  limit: number;
  offset: number;
  filterError?: string;
}

export interface PcapPacketDetailResponse {
  installed: boolean;
  frameNumber: number;
  layers: Record<string, unknown>;
  frameHex: string;
  errorOutput?: string;
}

export interface PcapStreamResponse {
  installed: boolean;
  proto: PcapStreamProto;
  index: number;
  format: PcapStreamFormat;
  content: string;
  errorOutput?: string;
  truncated: boolean;
}

export interface PcapExportResponse {
  installed: boolean;
  protocol: PcapExportProtocol;
  exported: TriageArtifact[];
  allArtifacts: TriageArtifact[];
  log: string;
}

export interface UsbHidSourceSummary {
  src: string;
  count: number;
  lengths: number[];
}

export interface UsbHidKeyEvent {
  frameNumber: number;
  timeRelative: string;
  keycode: number;
  modifier: number;
  key: string;
}

export interface UsbHidMousePoint {
  frameNumber: number;
  timeRelative: string;
  buttons: number;
  leftClick: boolean;
  rightClick: boolean;
  middleClick: boolean;
  dx: number;
  dy: number;
  x: number;
  y: number;
}

export interface UsbHidResponse {
  installed: boolean;
  totalReports: number;
  sources: UsbHidSourceSummary[];
  keyboard: {
    reportCount: number;
    text: string;
    rawText: string;
    events: UsbHidKeyEvent[];
    truncatedEvents: boolean;
  };
  mouse: {
    reportCount: number;
    leftClickCount: number;
    points: UsbHidMousePoint[];
    bounds: {
      minX: number;
      maxX: number;
      minY: number;
      maxY: number;
    };
    truncatedPoints: boolean;
  };
  errorOutput?: string;
}

export interface HttpRepeaterHeader {
  key: string;
  value: string;
  enabled: boolean;
}

export interface HttpRepeaterRequest {
  method: string;
  url: string;
  headers: { key: string; value: string; enabled?: boolean }[];
  cookies?: string;
  body?: string;
  followRedirects: boolean;
  timeoutMs: number;
}

export interface HttpRepeaterResponse {
  status: number;
  statusText: string;
  url: string;
  redirected: boolean;
  durationMs: number;
  sizeBytes: number;
  headers: { name: string; value: string }[];
  setCookies: string[];
  body: string;
  truncated: boolean;
  isBinary: boolean;
  error?: string;
}

export type RsaAttackMode =
  | 'auto'
  | 'direct'
  | 'common_modulus'
  | 'low_e'
  | 'wiener'
  | 'trial_division'
  | 'fermat'
  | 'pollard_rho';

export interface RsaAttackRequest {
  n?: string;
  e: string;
  c: string;
  p?: string;
  q?: string;
  dp?: string;
  e2?: string;
  c2?: string;
  attack?: RsaAttackMode;
  timeoutMs?: number;
}

export interface RsaAttackAttempt {
  attack: string;
  success: boolean;
  detail: string;
  durationMs: number;
}

export interface RsaAttackResponse {
  installed: boolean;
  usedPycryptodome: boolean;
  solved: boolean;
  attackUsed: string | null;
  detail?: string;
  modulusBits: number | null;
  plaintext: {
    mDecimal: string;
    mHex: string;
    byteLength: number;
    utf8Preview: string;
    asciiPreview: string;
    printableRatio: number;
  } | null;
  recoveredFactors: {
    p: string | null;
    q: string | null;
    d: string | null;
  } | null;
  attempts: RsaAttackAttempt[];
  durationMs: number;
  error?: string;
}

export interface JobWordlistResponse {
  jobId: string | null;
  jobSeedCount: number;
  permutationCount: number;
  miniCount: number;
  totalCount: number;
  preview: string[];
  candidates: string[];
}

export interface ArchiveProbeResponse {
  installed: boolean;
  found: boolean;
  matchedPassword: string | null;
  tool: '7z' | 'unrar';
  attempts: number;
  totalCandidates: number;
  durationMs: number;
  timedOut: boolean;
  extractedFiles: TriageArtifact[];
  allArtifacts: TriageArtifact[];
  log: string;
}

export interface SteghideProbeResponse {
  installed: boolean;
  found: boolean;
  matchedPassword: string | null;
  attempts: number;
  totalCandidates: number;
  durationMs: number;
  timedOut: boolean;
  extractedFiles: TriageArtifact[];
  allArtifacts: TriageArtifact[];
  log: string;
}

export interface SqliteColumnInfo {
  cid: number;
  name: string;
  type: string;
  notnull: boolean;
  pk: boolean;
}

export interface SqliteTableInfo {
  name: string;
  type: 'table' | 'view';
  sql: string;
  rowCount: number;
  columns: SqliteColumnInfo[];
}

export interface SqliteHeaderInfo {
  fileSize: number;
  pageSize: number;
  totalPages: number;
  firstFreelistPage: number;
  totalFreelistPages: number;
  textEncoding: string;
}

export interface SqliteSchemaResponse {
  installed: boolean;
  relativePath: string;
  header: SqliteHeaderInfo | null;
  tables: SqliteTableInfo[];
  indexes: { name: string; table: string; sql: string }[];
  triggers: { name: string; table: string; sql: string }[];
  freelistSnippets: string[];
  durationMs?: number;
  error?: string;
}

export type SqliteCellValue =
  | null
  | string
  | number
  | boolean
  | {
      __blob: true;
      byteLength: number;
      hexPreview: string;
      asciiPreview: string;
    };

export interface SqliteQueryResponse {
  installed: boolean;
  relativePath: string;
  sql?: string;
  columns: string[];
  rows: SqliteCellValue[][];
  rowCount: number;
  truncated: boolean;
  limit?: number;
  durationMs?: number;
  error?: string;
}

export interface SqliteSearchHit {
  source: 'table' | 'freelist';
  table: string;
  column: string;
  rowId: number | string;
  value: string;
  rowPreview: string;
}

export interface SqliteSearchResponse {
  installed: boolean;
  relativePath: string;
  mode: 'flags' | 'keyword' | 'regex';
  tablesScanned: number;
  matchCount: number;
  truncated: boolean;
  matches: SqliteSearchHit[];
  durationMs?: number;
  error?: string;
}

export interface HashCrackResponse {
  installed: boolean;
  engine: 'john' | 'hashcat';
  formatUsed?: string;
  cracked: boolean;
  plaintext: string | null;
  durationMs: number;
  wordlistSize: number;
  log: string;
}

export interface DiskPartitionEntry {
  slot: string;
  startSector: number;
  endSector: number;
  lengthSectors: number;
  description: string;
}

export interface DiskFsEntry {
  type: string;
  deleted: boolean;
  inode: string;
  path: string;
  offsetSector: number;
}

export interface DiskArchiveEntry {
  path: string;
  sizeBytes: number;
  packedBytes: number;
  attributes: string;
  encrypted: boolean;
}

export interface DiskInspectResponse {
  relativePath: string;
  fileDescription: string;
  mimeType: string;
  compressedType: 'gzip' | 'bzip2' | 'xz' | null;
  tools: {
    '7z': boolean;
    fls: boolean;
    icat: boolean;
    bzip2: boolean;
    xz: boolean;
    gzip: boolean;
  };
  partitions: DiskPartitionEntry[];
  fsEntries: DiskFsEntry[];
  archiveEntries: DiskArchiveEntry[];
  logs: string[];
}

export interface DiskExtractResponse {
  installed: boolean;
  tool: string;
  job: TriageJob | null;
  error?: string;
}

export interface OfficeEntryItem {
  path: string;
  sizeBytes: number;
  compressedBytes: number;
  category: 'xml' | 'metadata' | 'comments' | 'media' | 'macro' | 'other';
}

export interface OfficeInspectResponse {
  installed: boolean;
  relativePath: string;
  format?: string;
  entryCount?: number;
  entries?: OfficeEntryItem[];
  metadata?: Record<string, string>;
  comments?: { source: string; author: string; date: string; text: string }[];
  trackedChanges?: { type: string; author: string; date: string; text: string }[];
  media?: { entryPath: string; sizeBytes: number }[];
  macros?: {
    entryPath: string;
    sizeBytes: number;
    suspiciousKeywords: string[];
    strings: string[];
    decompressedSnippets: string[];
  }[];
  textPreview?: string;
  error?: string;
}

export interface OfficeEntryViewResponse {
  installed: boolean;
  entryPath: string;
  sizeBytes: number;
  content: string;
  truncated: boolean;
}

export interface OfficeEntryExtractResponse {
  installed: boolean;
  job: TriageJob | null;
  error?: string;
}

export interface PdfInspectResponse {
  relativePath: string;
  tools: {
    pdfinfo: boolean;
    pdftotext: boolean;
    qpdf: boolean;
    pdfdetach: boolean;
  };
  metadata: string;
  text: string;
  qpdfOutput: string;
  qpdfTruncated: boolean;
  attachments: { index: number; name: string }[];
  streams: {
    suspiciousKeys: { key: string; count: number }[];
    objectCount: number;
    flateStreams: {
      index: number;
      objectHeader: string;
      compressedBytes: number;
      decompressedBytes: number;
      preview: string;
    }[];
    trailingAfterEofBytes: number;
    trailingPreview: string;
  };
}

export interface PdfDetachResponse {
  installed: boolean;
  job: TriageJob | null;
  error?: string;
}

export interface PycDisasmPayload {
  ok: boolean;
  disassembled?: boolean;
  header?: {
    magicNumber: number;
    magicHex: string;
    versionGuess: string;
    hostPython: string;
    headerSize: number;
    mode?: string;
    mtime?: string;
    sourceSize?: number;
    sourceHash?: string;
  };
  codeObjects?: { name: string; filename: string; firstLine: number; argCount: number; depth: number }[];
  constants?: string[];
  names?: string[];
  varnames?: string[];
  freevars?: string[];
  disassembly?: string;
  truncated?: boolean;
  error?: string;
}

export interface BinaryInspectResponse {
  relativePath: string;
  kind: 'elf' | 'pe' | 'pyc' | 'other';
  upxDetected: boolean;
  tools: {
    readelf: boolean;
    nm: boolean;
    objdump: boolean;
    upx: boolean;
    python3: boolean;
  };
  headers: string;
  sections: string;
  symbols: string;
  imports: string;
  upxInfo: string;
  pyc: PycDisasmPayload | null;
}

export interface UpxUnpackResponse {
  installed: boolean;
  job: TriageJob | null;
  log?: string;
  error?: string;
}
