import {
  tryDecodeBinaryStream,
  tryDecodeDecimalStream,
  tryDecodeEscapedHex,
  tryDecodeOctalStream,
  tryDecodePrefixedHexStream,
} from './byteStreamParser';
import { extractGpsFromExifRows } from './exifGps';
import type { SendToSubTab, TriageCheckResult, TriageJob, WorkbenchTabId } from '../types/api';

export interface RecommendedAction {
  id: string;
  label: string;
  reason: string;
  priority: number;
  kind: 'route' | 'triage-tab';
  targetTab?: WorkbenchTabId;
  subTab?: SendToSubTab;
  payload?: string;
  payloadLabel?: string;
  useActiveFileRef?: boolean;
  triageTab?: 'overview' | 'metadata' | 'hex' | 'carving' | 'type-checks' | 'notes';
}

export interface ExifRow {
  group: string;
  tag: string;
  value: string;
}

export function parseExifRows(output: string): ExifRow[] {
  const rows: ExifRow[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const grpMatch = line.match(/^\[([^\]]+)\]\s+([^:]+?)\s*:\s*(.*)$/);
    if (grpMatch) {
      rows.push({
        group: grpMatch[1] ?? 'Meta',
        tag: (grpMatch[2] ?? '').trim(),
        value: grpMatch[3] ?? '',
      });
      continue;
    }
    const colonIdx = line.indexOf(':');
    if (colonIdx > 0) {
      rows.push({
        group: 'Tag',
        tag: line.slice(0, colonIdx).trim(),
        value: line.slice(colonIdx + 1).trim(),
      });
    }
  }
  return rows;
}

function extractTailHexFromXxd(xxdOutput: string): string {
  const marker = '=== Tail';
  const markerIdx = xxdOutput.indexOf(marker);
  const section = markerIdx >= 0 ? xxdOutput.slice(markerIdx) : xxdOutput;
  let hex = '';
  for (const line of section.split(/\r?\n/)) {
    const match = line.match(/^[0-9a-f]+:\s+((?:[0-9a-f]{2,4}\s+)+)/i);
    if (match?.[1]) {
      hex += match[1].replace(/\s+/g, '').toLowerCase();
    }
  }
  return hex;
}

export function hasTrailingImageBytes(job: TriageJob): boolean {
  const sigLower = job.identity.magicSignature.toLowerCase();
  const mimeLower = job.identity.detectedMime.toLowerCase();
  const extLower = job.identity.sanitizedName.toLowerCase();
  const isPng = sigLower.includes('png') || mimeLower.includes('png') || extLower.endsWith('.png');
  const isJpeg =
    sigLower.includes('jpeg') ||
    mimeLower.includes('jpeg') ||
    extLower.endsWith('.jpg') ||
    extLower.endsWith('.jpeg');

  if (!isPng && !isJpeg) return false;

  const pngCheck = job.checks.find((c) => c.id === 'pngcheck');
  if (pngCheck && pngCheck.status !== 'not_installed') {
    const combined = `${pngCheck.summary ?? ''}\n${pngCheck.output}\n${pngCheck.errorOutput ?? ''}`;
    if (
      pngCheck.status === 'nonzero' ||
      /crc|additional data|trailing|extra|corrupt|error/i.test(combined)
    ) {
      return true;
    }
  }

  const xxdCheck = job.checks.find((c) => c.id === 'xxd');
  if (xxdCheck && xxdCheck.output) {
    const tailHex = extractTailHexFromXxd(xxdCheck.output);
    if (tailHex.length >= 16 && isPng) {
      const iendIdx = tailHex.indexOf('49454e44ae426082');
      if (iendIdx >= 0 && iendIdx + 16 < tailHex.length) {
        return true;
      }
      if (!tailHex.endsWith('49454e44ae426082')) {
        return true;
      }
    }
    if (tailHex.length >= 4 && isJpeg) {
      const eoiIdx = tailHex.indexOf('ffd9');
      if (eoiIdx >= 0 && eoiIdx + 4 < tailHex.length) {
        return true;
      }
      if (!tailHex.endsWith('ffd9')) {
        return true;
      }
    }
  }

  const binwalkCheck = job.checks.find((c) => c.id === 'binwalk');
  if (binwalkCheck && binwalkCheck.status === 'ok' && binwalkCheck.output) {
    if (/^\s*[1-9]\d*\s+0x[0-9a-f]+/im.test(binwalkCheck.output)) {
      return true;
    }
  }

  return false;
}

function getCheck(job: TriageJob, id: string): TriageCheckResult | undefined {
  return job.checks.find((c) => c.id === id);
}

function hasTextCipherPatterns(job: TriageJob): { matched: boolean; samplePayload?: string; reason: string } {
  const sigHit = job.indicators.base64Signatures[0];
  if (sigHit) {
    return { matched: true, samplePayload: sigHit.sample, reason: `Base64 ${sigHit.detectedType}` };
  }
  const b64Blob = job.indicators.base64Blobs[0];
  if (b64Blob) {
    return { matched: true, samplePayload: b64Blob, reason: 'Base64 payload detected' };
  }

  const stringsOut = getCheck(job, 'strings')?.output ?? '';
  const textOut = getCheck(job, 'text-structure')?.output ?? '';
  const combined = `${textOut}\n${stringsOut}`.slice(0, 32_000);

  if (/\\x[0-9a-fA-F]{2}(?:.*\\x[0-9a-fA-F]{2}){2,}/.test(combined) || tryDecodeEscapedHex(combined)) {
    return { matched: true, reason: 'Escaped hex (\\xNN) pattern' };
  }
  if (tryDecodePrefixedHexStream(textOut)) {
    return { matched: true, reason: 'Prefixed hex byte stream' };
  }

  const tailLines = textOut.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('---') && !l.includes(': '));
  for (const line of tailLines.slice(0, 12)) {
    if (tryDecodeDecimalStream(line)) {
      return { matched: true, samplePayload: line.trim(), reason: 'Decimal byte stream' };
    }
    if (tryDecodeBinaryStream(line) || tryDecodeOctalStream(line)?.explicit) {
      return { matched: true, samplePayload: line.trim(), reason: 'Binary or octal stream' };
    }
  }

  return { matched: false, reason: '' };
}

function looksLikeScriptObfuscation(job: TriageJob): boolean {
  const ext = job.identity.sanitizedName.toLowerCase();
  const stringsOut = getCheck(job, 'strings')?.output ?? '';
  const textOut = getCheck(job, 'text-structure')?.output ?? '';
  const sample = `${stringsOut}\n${textOut}`;
  if (/\.(ps1|psm1|vbs)$/i.test(ext)) return true;
  if (ext.endsWith('.js') && /eval\(|atob\(|fromCharCode|\\x[0-9a-f]{2}/i.test(sample)) {
    return true;
  }
  return /(?:powershell|pwsh).*?(?:-enc\b|-encodedcommand\b|frombase64string|iex\b)/i.test(sample);
}

function looksLikeLogFile(job: TriageJob): boolean {
  const ext = job.identity.sanitizedName.toLowerCase();
  if (ext.endsWith('.log')) return true;
  const textOut = getCheck(job, 'text-structure')?.output ?? '';
  return /\b(?:GET|POST|PUT|DELETE)\s+\/[^\s]*\s+HTTP\/1\.[01]/i.test(textOut) ||
    /\b(?:sshd|Failed password|Accepted publickey)\b/i.test(textOut);
}

function looksLikeCsvOrGeo(job: TriageJob): boolean {
  const name = job.identity.sanitizedName.toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.tsv')) return true;
  const textOut = getCheck(job, 'text-structure')?.output ?? '';
  return /Detected delimiter:/i.test(textOut);
}

export function recommendNextActions(job: TriageJob): RecommendedAction[] {
  const actions: RecommendedAction[] = [];
  const tags = new Set(job.identity.domainTags);
  const nameLower = job.identity.sanitizedName.toLowerCase();
  const mimeLower = job.identity.detectedMime.toLowerCase();
  const sigLower = job.identity.magicSignature.toLowerCase();

  const isPngOrJpg =
    sigLower.includes('png') ||
    sigLower.includes('jpeg') ||
    mimeLower.includes('png') ||
    mimeLower.includes('jpeg') ||
    /\.(png|jpe?g)$/i.test(nameLower);

  const isImage = tags.has('image') || isPngOrJpg;
  const trailingOrCrc = hasTrailingImageBytes(job);

  if (trailingOrCrc || (job.identity.magicMismatch && isPngOrJpg)) {
    const pngCheck = getCheck(job, 'pngcheck');
    const reason =
      pngCheck && pngCheck.status === 'nonzero'
        ? 'PNG chunk or CRC warning'
        : job.identity.magicMismatch
          ? 'Image header mismatch'
          : 'Trailing bytes after IEND/EOI';
    actions.push({
      id: 'structure-repair',
      label: 'Structure Repair',
      reason,
      priority: 98,
      kind: 'route',
      targetTab: 'forensics',
      subTab: 'structure',
      useActiveFileRef: true,
    });
  } else if (job.identity.magicMismatch) {
    actions.push({
      id: 'hex-magic-fix',
      label: 'Fix Magic Bytes',
      reason: `${job.identity.magicMismatch.extension} mismatch`,
      priority: 96,
      kind: 'triage-tab',
      triageTab: 'hex',
    });
  }

  if (job.indicators.jwts.length > 0) {
    actions.push({
      id: 'inspect-jwt',
      label: 'JWT Workbench',
      reason: `${job.indicators.jwts.length} JWT detected`,
      priority: 94,
      kind: 'route',
      targetTab: 'web',
      subTab: 'jwt',
      payload: job.indicators.jwts[0],
      payloadLabel: 'Detected JWT',
    });
  }

  if ((job.indicators.hashes?.length ?? 0) > 0) {
    const first = job.indicators.hashes[0]!;
    actions.push({
      id: 'crack-hashes',
      label: 'Hash Cracker',
      reason: `${job.indicators.hashes.length} ${first.candidates[0] ?? 'hash'} hit`,
      priority: 91,
      kind: 'route',
      targetTab: 'crypto',
      subTab: 'hashes',
      payload: job.indicators.hashes.map((h) => h.hash).join('\n'),
      payloadLabel: 'Detected hashes',
    });
  }

  if (tags.has('pcap')) {
    const phsOut = getCheck(job, 'tshark-phs')?.output ?? '';
    const hasUsb = /usb|usbhid/i.test(phsOut);
    actions.push({
      id: 'inspect-pcap',
      label: hasUsb ? 'USB HID / PCAP' : 'Network / PCAP',
      reason: hasUsb ? 'USB traffic detected' : 'Packet capture ready',
      priority: 92,
      kind: 'route',
      targetTab: 'forensics',
      subTab: 'pcap',
      payloadLabel: hasUsb ? 'USB HID capture' : 'PCAP capture',
      useActiveFileRef: true,
    });
  }

  if (tags.has('sqlite')) {
    actions.push({
      id: 'inspect-sqlite',
      label: 'DB & Logs (SQLite)',
      reason: getCheck(job, 'sqlite-schema')?.summary || 'SQLite 3 header',
      priority: 90,
      kind: 'route',
      targetTab: 'forensics',
      subTab: 'db-logs',
      useActiveFileRef: true,
    });
  }

  if (tags.has('audio')) {
    actions.push({
      id: 'inspect-audio',
      label: 'Audio Stego',
      reason: 'Spectrogram & DTMF/Morse',
      priority: 89,
      kind: 'route',
      targetTab: 'forensics',
      subTab: 'audio',
      useActiveFileRef: true,
    });
  }

  if (tags.has('archive')) {
    const archSummary = getCheck(job, 'archive-list')?.summary ?? '';
    const encrypted = /encrypt/i.test(archSummary);
    actions.push({
      id: 'inspect-archive',
      label: encrypted ? 'Crack Archive' : 'Archive Probe',
      reason: encrypted ? 'Encrypted archive' : 'Archive layers detected',
      priority: encrypted ? 90 : 86,
      kind: 'route',
      targetTab: 'forensics',
      subTab: 'archive',
      useActiveFileRef: true,
    });
  }

  if (tags.has('disk')) {
    actions.push({
      id: 'inspect-disk',
      label: 'Disk & Backup',
      reason: 'Filesystem or disk blob',
      priority: 87,
      kind: 'route',
      targetTab: 'forensics',
      subTab: 'disk',
      useActiveFileRef: true,
    });
  }

  if (tags.has('document')) {
    actions.push({
      id: 'inspect-doc',
      label: 'Office & PDF',
      reason: 'Document streams & metadata',
      priority: 86,
      kind: 'route',
      targetTab: 'forensics',
      subTab: 'documents',
      useActiveFileRef: true,
    });
  }

  if (tags.has('binary')) {
    actions.push({
      id: 'inspect-binary',
      label: 'Binary & Scripts',
      reason: sigLower.includes('python') ? 'PYC bytecode' : 'ELF / PE symbols',
      priority: 85,
      kind: 'route',
      targetTab: 'forensics',
      subTab: 'binary',
      useActiveFileRef: true,
    });
  }

  if (isImage) {
    const zstegCheck = getCheck(job, 'zsteg');
    const zstegHit =
      zstegCheck &&
      zstegCheck.status === 'ok' &&
      Boolean(zstegCheck.output.trim()) &&
      !zstegCheck.output.includes('No zsteg LSB payloads detected');

    actions.push({
      id: 'inspect-bitplanes',
      label: 'Bit-Planes',
      reason: zstegHit ? 'zsteg LSB hit' : 'RGB/Alpha bit planes',
      priority: zstegHit ? 88 : 80,
      kind: 'route',
      targetTab: 'forensics',
      subTab: 'bitplanes',
      useActiveFileRef: true,
    });

    const steghideCheck = getCheck(job, 'steghide');
    if (steghideCheck || /\.(jpe?g|bmp)$/i.test(nameLower)) {
      actions.push({
        id: 'steghide-probe',
        label: 'Steghide Probe',
        reason: steghideCheck?.summary || 'JPEG/BMP carrier',
        priority: 79,
        kind: 'route',
        targetTab: 'forensics',
        subTab: 'archive',
        payloadLabel: 'Steghide Probe',
        useActiveFileRef: true,
      });
    }

    const zbarCheck = getCheck(job, 'zbarimg');
    if (zbarCheck && zbarCheck.status === 'ok' && zbarCheck.summary !== '0 symbols' && !zbarCheck.output.includes('No QR')) {
      actions.push({
        id: 'qr-lab',
        label: 'QR Reassembler',
        reason: 'QR/barcode detected',
        priority: 76,
        kind: 'route',
        targetTab: 'crypto',
        subTab: 'qr',
        useActiveFileRef: true,
      });
    }
  }

  const exifCheck = getCheck(job, 'exiftool');
  if (exifCheck && exifCheck.status !== 'not_installed' && exifCheck.output) {
    const gps = extractGpsFromExifRows(parseExifRows(exifCheck.output));
    if (gps) {
      actions.push({
        id: 'exif-gps',
        label: 'EXIF GPS Map',
        reason: gps.decimalPair,
        priority: 82,
        kind: 'triage-tab',
        triageTab: 'metadata',
      });
    }
  }

  if (!tags.has('binary') && looksLikeScriptObfuscation(job)) {
    actions.push({
      id: 'script-deobfuscate',
      label: 'Script Deobfuscator',
      reason: 'PowerShell/JS obfuscation',
      priority: 84,
      kind: 'route',
      targetTab: 'forensics',
      subTab: 'binary',
      useActiveFileRef: true,
    });
  }

  if (looksLikeLogFile(job)) {
    actions.push({
      id: 'analyze-logs',
      label: 'DB & Logs',
      reason: 'Log entries detected',
      priority: 78,
      kind: 'route',
      targetTab: 'forensics',
      subTab: 'db-logs',
      useActiveFileRef: true,
    });
  }

  const textCipher = hasTextCipherPatterns(job);
  if (textCipher.matched) {
    actions.push({
      id: 'auto-magic-onion',
      label: 'Onion & Auto-Magic',
      reason: textCipher.reason,
      priority: 83,
      kind: 'route',
      targetTab: 'crypto',
      subTab: 'onion',
      payload: textCipher.samplePayload ?? '',
      payloadLabel: 'Auto-Decode from triage',
      useActiveFileRef: !textCipher.samplePayload,
    });
  } else if (tags.has('text') && job.identity.sizeBytes > 0 && job.identity.sizeBytes <= 256 * 1024) {
    actions.push({
      id: 'text-onion',
      label: 'Onion & Auto-Magic',
      reason: 'Text / cipher sweep',
      priority: 65,
      kind: 'route',
      targetTab: 'crypto',
      subTab: 'onion',
      payloadLabel: 'Auto-Decode from triage',
      useActiveFileRef: true,
    });
  }

  if (job.indicators.base64Signatures.length > 0) {
    actions.push({
      id: 'sig-radar',
      label: 'Signature Radar',
      reason: job.indicators.base64Signatures[0]!.detectedType,
      priority: 75,
      kind: 'route',
      targetTab: 'crypto',
      subTab: 'signatures',
      payload: job.indicators.base64Signatures[0]!.sample,
      payloadLabel: 'Base64 signature hit',
    });
  }

  if (looksLikeCsvOrGeo(job)) {
    actions.push({
      id: 'csv-cruncher',
      label: 'CSV & Geo Cruncher',
      reason: 'Delimited table data',
      priority: 74,
      kind: 'route',
      targetTab: 'crypto',
      subTab: 'csv',
      useActiveFileRef: true,
    });
  }

  if (job.indicators.urls.length > 0) {
    actions.push({
      id: 'http-repeater',
      label: 'HTTP Repeater',
      reason: `${job.indicators.urls.length} URL(s) found`,
      priority: 70,
      kind: 'route',
      targetTab: 'web',
      subTab: 'http',
      payload: job.indicators.urls[0],
      payloadLabel: 'Extracted URL',
    });
  }

  const deduped: RecommendedAction[] = [];
  const seenDest = new Set<string>();
  const sorted = [...actions].sort((a, b) => b.priority - a.priority);
  for (const item of sorted) {
    const destKey =
      item.kind === 'triage-tab'
        ? `triage:${item.triageTab}`
        : `${item.targetTab}:${item.subTab ?? ''}:${item.id === 'steghide-probe' ? 'steghide' : ''}`;
    if (seenDest.has(destKey)) continue;
    seenDest.add(destKey);
    deduped.push(item);
    if (deduped.length >= 4) break;
  }

  return deduped;
}

export function getRelevantSubTabs(job: TriageJob | null): Set<SendToSubTab> {
  const relevant = new Set<SendToSubTab>();
  if (!job) return relevant;

  const tags = new Set(job.identity.domainTags);
  const nameLower = job.identity.sanitizedName.toLowerCase();
  const mimeLower = job.identity.detectedMime.toLowerCase();
  const sigLower = job.identity.magicSignature.toLowerCase();

  if (tags.has('image')) {
    relevant.add('bitplanes');
    relevant.add('visual-crypto');
    relevant.add('qr');
  }
  if (
    hasTrailingImageBytes(job) ||
    sigLower.includes('png') ||
    sigLower.includes('jpeg') ||
    mimeLower.includes('png') ||
    mimeLower.includes('jpeg') ||
    /\.(png|jpe?g)$/i.test(nameLower)
  ) {
    relevant.add('structure');
  }
  if (tags.has('audio')) {
    relevant.add('audio');
  }
  if (
    tags.has('archive') ||
    getCheck(job, 'steghide') !== undefined ||
    /\.(jpe?g|bmp|wav)$/i.test(nameLower)
  ) {
    relevant.add('archive');
  }
  if (tags.has('disk')) {
    relevant.add('disk');
  }
  if (tags.has('document')) {
    relevant.add('documents');
  }
  if (tags.has('binary') || looksLikeScriptObfuscation(job)) {
    relevant.add('binary');
  }
  if (tags.has('pcap')) {
    relevant.add('pcap');
  }
  if (tags.has('sqlite') || looksLikeLogFile(job)) {
    relevant.add('db-logs');
  }
  if (tags.has('text') || hasTextCipherPatterns(job).matched) {
    relevant.add('onion');
  }
  if ((job.indicators.hashes?.length ?? 0) > 0) {
    relevant.add('hashes');
  }
  if (
    job.indicators.base64Signatures.length > 0 ||
    job.indicators.base64Blobs.length > 0
  ) {
    relevant.add('signatures');
  }
  if (looksLikeCsvOrGeo(job)) {
    relevant.add('csv');
  }
  if (job.indicators.jwts.length > 0) {
    relevant.add('jwt');
  }
  if (job.indicators.urls.length > 0) {
    relevant.add('http');
  }

  return relevant;
}
