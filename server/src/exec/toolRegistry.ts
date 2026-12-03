import { safeExecFile } from './safeExec.js';

export type ToolCategory = 'core' | 'forensics' | 'network' | 'archive' | 'utility';

export interface ToolStatus {
  name: string;
  binary: string;
  category: ToolCategory;
  purpose: string;
  installed: boolean;
  version: string | null;
  checkedAt: string;
}

interface ToolSpec {
  name: string;
  binary: string;
  category: ToolCategory;
  purpose: string;
  probeArgs: string[];
  fallbackArgs?: string[];
  parseVersion: (output: string) => string | null;
}

function firstNonEmptyLine(text: string): string | null {
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length > 0) {
      return trimmed.slice(0, 96);
    }
  }
  return null;
}

const TOOL_SPECS: ToolSpec[] = [
  {
    name: 'bwrap',
    binary: 'bwrap',
    category: 'utility',
    purpose: 'Filesystem isolation for artifact extraction',
    probeArgs: ['--version'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'file',
    binary: 'file',
    category: 'core',
    purpose: 'MIME type and magic file identification',
    probeArgs: ['--version'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'exiftool',
    binary: 'exiftool',
    category: 'core',
    purpose: 'EXIF, XMP, and container metadata inspection',
    probeArgs: ['-ver'],
    parseVersion: (out) => {
      const line = firstNonEmptyLine(out);
      return line ? `ExifTool ${line}` : null;
    },
  },
  {
    name: 'strings',
    binary: 'strings',
    category: 'core',
    purpose: 'ASCII and UTF printable string extraction',
    probeArgs: ['--version'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'xxd',
    binary: 'xxd',
    category: 'core',
    purpose: 'Hexdump inspection for file headers and trailers',
    probeArgs: ['-v'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'binwalk3',
    binary: 'binwalk3',
    category: 'core',
    purpose: 'Rust binwalk v3 signature scanning and recursive carving',
    probeArgs: ['--version'],
    fallbackArgs: ['--help'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'binwalk',
    binary: 'binwalk',
    category: 'core',
    purpose: 'Embedded signature scanning and carving',
    probeArgs: ['--version'],
    fallbackArgs: ['--help'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'zsteg',
    binary: 'zsteg',
    category: 'forensics',
    purpose: 'PNG and BMP LSB steganography scanner',
    probeArgs: ['--version'],
    fallbackArgs: ['-v'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'steghide',
    binary: 'steghide',
    category: 'forensics',
    purpose: 'JPEG, BMP, and WAV steganography metadata check',
    probeArgs: ['--version'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'tshark',
    binary: 'tshark',
    category: 'network',
    purpose: 'PCAP protocol hierarchy, DNS, and HTTP analysis',
    probeArgs: ['--version'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: '7z',
    binary: '7z',
    category: 'archive',
    purpose: 'Archive listing, encryption check, and extraction',
    probeArgs: [],
    parseVersion: (out) => {
      const match = out.match(/7-Zip[^\r\n]*/i);
      return match ? match[0].trim().slice(0, 96) : firstNonEmptyLine(out);
    },
  },
  {
    name: 'unrar',
    binary: 'unrar',
    category: 'archive',
    purpose: 'RAR archive inspection and extraction',
    probeArgs: [],
    parseVersion: (out) => {
      const match = out.match(/UNRAR[^\r\n]*/i);
      return match ? match[0].trim().slice(0, 96) : firstNonEmptyLine(out);
    },
  },
  {
    name: 'zbarimg',
    binary: 'zbarimg',
    category: 'forensics',
    purpose: 'QR code and barcode decoding from images',
    probeArgs: ['--version'],
    parseVersion: (out) => {
      const line = firstNonEmptyLine(out);
      return line ? `zbarimg ${line}` : null;
    },
  },
  {
    name: 'sox',
    binary: 'sox',
    category: 'forensics',
    purpose: 'Audio inspection and spectrogram processing',
    probeArgs: ['--version'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'python3',
    binary: 'python3',
    category: 'utility',
    purpose: 'Local Python scripting runtime',
    probeArgs: ['--version'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'sqlite3',
    binary: 'sqlite3',
    category: 'forensics',
    purpose: 'Read-only SQLite 3 database inspection',
    probeArgs: ['--version'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'curl',
    binary: 'curl',
    category: 'utility',
    purpose: 'Local HTTP diagnostics and header inspection',
    probeArgs: ['--version'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'fls',
    binary: 'fls',
    category: 'forensics',
    purpose: 'Sleuth Kit filesystem directory and deleted inode listing',
    probeArgs: ['-V'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'icat',
    binary: 'icat',
    category: 'forensics',
    purpose: 'Sleuth Kit raw inode file extractor',
    probeArgs: ['-V'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'pdfinfo',
    binary: 'pdfinfo',
    category: 'forensics',
    purpose: 'PDF metadata and page structure summary',
    probeArgs: ['-v'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'pdftotext',
    binary: 'pdftotext',
    category: 'forensics',
    purpose: 'PDF text stream extraction',
    probeArgs: ['-v'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'qpdf',
    binary: 'qpdf',
    category: 'forensics',
    purpose: 'PDF object stream decompression and inspection',
    probeArgs: ['--version'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'pdfdetach',
    binary: 'pdfdetach',
    category: 'forensics',
    purpose: 'PDF embedded attachment listing and extraction',
    probeArgs: ['-v'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'readelf',
    binary: 'readelf',
    category: 'forensics',
    purpose: 'ELF binary header, section, and dynamic symbol inspection',
    probeArgs: ['--version'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'nm',
    binary: 'nm',
    category: 'forensics',
    purpose: 'Object and binary symbol table listing',
    probeArgs: ['--version'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'objdump',
    binary: 'objdump',
    category: 'forensics',
    purpose: 'ELF and PE binary header, section, and import table dump',
    probeArgs: ['--version'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'upx',
    binary: 'upx',
    category: 'forensics',
    purpose: 'UPX packer detection and safe unpacking',
    probeArgs: ['--version'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'pngcheck',
    binary: 'pngcheck',
    category: 'forensics',
    purpose: 'PNG chunk structure and CRC integrity validation',
    probeArgs: ['-V'],
    fallbackArgs: ['-h'],
    parseVersion: firstNonEmptyLine,
  },
  {
    name: 'john',
    binary: 'john',
    category: 'utility',
    purpose: 'Offline password and hash wordlist cracker',
    probeArgs: ['--list=build-info'],
    fallbackArgs: [],
    parseVersion: (out) => {
      for (const rawLine of out.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.includes('mkdir:') || line.includes('/home/') || line.includes('/Users/')) {
          continue;
        }
        return line.slice(0, 96);
      }
      return 'john (available)';
    },
  },
  {
    name: 'hashcat',
    binary: 'hashcat',
    category: 'utility',
    purpose: 'Offline hash cracker',
    probeArgs: ['--version'],
    parseVersion: firstNonEmptyLine,
  },
];

let cachedTools: ToolStatus[] = [];
let lastProbedMs = 0;
const CACHE_TTL_MS = 30_000;

async function probeSingleTool(spec: ToolSpec): Promise<ToolStatus> {
  const checkedAt = new Date().toISOString();
  let res = await safeExecFile(spec.binary, spec.probeArgs, { timeoutMs: 4_000 });

  if (res.status === 'not_installed') {
    return {
      name: spec.name,
      binary: spec.binary,
      category: spec.category,
      purpose: spec.purpose,
      installed: false,
      version: null,
      checkedAt,
    };
  }

  let combined = `${res.stdout}\n${res.stderr}`.trim();
  if (!combined && spec.fallbackArgs) {
    res = await safeExecFile(spec.binary, spec.fallbackArgs, { timeoutMs: 4_000 });
    combined = `${res.stdout}\n${res.stderr}`.trim();
  }

  const parsedVersion = spec.parseVersion(combined) ?? `${spec.binary} (available)`;

  return {
    name: spec.name,
    binary: spec.binary,
    category: spec.category,
    purpose: spec.purpose,
    installed: true,
    version: parsedVersion,
    checkedAt,
  };
}

export async function probeAllTools(forceRefresh = false): Promise<ToolStatus[]> {
  const now = Date.now();
  if (!forceRefresh && cachedTools.length > 0 && now - lastProbedMs < CACHE_TTL_MS) {
    return cachedTools;
  }

  const results = await Promise.all(TOOL_SPECS.map((spec) => probeSingleTool(spec)));
  cachedTools = results;
  lastProbedMs = Date.now();
  return results;
}

export function getCachedToolMap(): Map<string, ToolStatus> {
  return new Map(cachedTools.map((tool) => [tool.name, tool]));
}

export async function isToolInstalled(name: string): Promise<boolean> {
  if (cachedTools.length === 0) {
    await probeAllTools();
  }
  return cachedTools.find((tool) => tool.name === name)?.installed ?? false;
}

export async function resolveBinwalkBinary(): Promise<{
  binary: 'binwalk3' | 'binwalk';
  isV3: boolean;
} | null> {
  if (cachedTools.length === 0) {
    await probeAllTools();
  }
  const bw3 = cachedTools.find((tool) => tool.name === 'binwalk3');
  if (bw3?.installed) {
    return { binary: 'binwalk3', isV3: true };
  }
  const bw2 = cachedTools.find((tool) => tool.name === 'binwalk');
  if (bw2?.installed) {
    const isV3 = /\b3\.\d+/.test(bw2.version ?? '');
    return { binary: 'binwalk', isV3 };
  }
  return null;
}
