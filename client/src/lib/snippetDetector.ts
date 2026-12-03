import {
  tryDecodeBinaryStream,
  tryDecodeDecimalStream,
  tryDecodeEscapedHex,
  tryDecodeOctalStream,
  tryDecodePrefixedHexStream,
  tryDecodeUnicodeEscapes,
} from './byteStreamParser';
import { identifySingleHash } from './hashTools';

export type SnippetKind =
  | 'jwt'
  | 'hash'
  | 'flag'
  | 'powershell'
  | 'url'
  | 'escaped-hex'
  | 'decimal'
  | 'binary-octal'
  | 'hex'
  | 'base64'
  | 'base32'
  | 'text';

export interface SnippetDetection {
  kind: SnippetKind;
  label: string;
  tags: string[];
  detail: string;
  primaryAction: 'crypto-onion' | 'crypto-hashes' | 'web-jwt' | 'web-http' | 'forensics-binary';
}

export function detectPastedSnippet(raw: string): SnippetDetection | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const tags: string[] = [];

  if (/^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*$/.test(trimmed)) {
    return {
      kind: 'jwt',
      label: 'JWT Token',
      tags: ['JWT', 'Web Lab'],
      detail: '3-segment JSON Web Token detected',
      primaryAction: 'web-jwt',
    };
  }

  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    return {
      kind: 'url',
      label: 'HTTP URL',
      tags: ['URL', 'HTTP Repeater'],
      detail: 'Target URL ready for HTTP Repeater',
      primaryAction: 'web-http',
    };
  }

  if (
    /(?:powershell|pwsh).*?(?:-enc\b|-encodedcommand\b|frombase64string|iex\b)/i.test(trimmed) ||
    /\[System\.Convert\]::FromBase64String/i.test(trimmed)
  ) {
    return {
      kind: 'powershell',
      label: 'PowerShell / Script',
      tags: ['PowerShell', 'Deobfuscator'],
      detail: 'Encoded PowerShell or script snippet detected',
      primaryAction: 'forensics-binary',
    };
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length > 0 && lines.length <= 50) {
    const hashMatches = lines.map((l) => identifySingleHash(l)).filter((h) => h && h.formats[0] !== 'Unknown');
    if (hashMatches.length === lines.length && hashMatches[0]) {
      const formats = Array.from(new Set(hashMatches.flatMap((h) => h!.formats))).slice(0, 3);
      return {
        kind: 'hash',
        label: formats.join(' / '),
        tags: [...formats, `${hashMatches.length} hash${hashMatches.length === 1 ? '' : 'es'}`],
        detail: `Identified ${formats.join(' / ')} candidate`,
        primaryAction: 'crypto-hashes',
      };
    }
  }

  if (/\b[A-Za-z][A-Za-z0-9_-]{1,20}\{[^\r\n{}\s]{2,128}\}/.test(trimmed)) {
    tags.push('Flag Pattern');
  }

  if (tryDecodeEscapedHex(trimmed) || tryDecodePrefixedHexStream(trimmed) || tryDecodeUnicodeEscapes(trimmed)) {
    return {
      kind: 'escaped-hex',
      label: 'Escaped Hex / Unicode',
      tags: ['Escaped Bytes', ...tags],
      detail: 'Contains \\xNN, 0xNN, or \\uXXXX byte escapes',
      primaryAction: 'crypto-onion',
    };
  }

  if (tryDecodeDecimalStream(trimmed)) {
    return {
      kind: 'decimal',
      label: 'Decimal Byte Stream',
      tags: ['Decimal (0..255)', ...tags],
      detail: 'Space or comma separated decimal byte values',
      primaryAction: 'crypto-onion',
    };
  }

  if (tryDecodeBinaryStream(trimmed) || tryDecodeOctalStream(trimmed)?.explicit) {
    return {
      kind: 'binary-octal',
      label: 'Binary / Octal Stream',
      tags: ['Bit / Octal Stream', ...tags],
      detail: '8-bit binary or octal byte stream',
      primaryAction: 'crypto-onion',
    };
  }

  const cleanHex = trimmed.replace(/(?:0x|\\x|[\s,;:-])+/gi, '');
  if (
    cleanHex.length >= 6 &&
    cleanHex.length % 2 === 0 &&
    /^[0-9a-fA-F]+$/.test(cleanHex) &&
    (/^[0-9a-fA-F]{8,}$/.test(trimmed) || /^(?:[0-9a-fA-F]{2}[\s,;:-]+)+[0-9a-fA-F]{2}$/.test(trimmed))
  ) {
    return {
      kind: 'hex',
      label: 'Hex Stream',
      tags: [`Hex (${cleanHex.length / 2}B)`, ...tags],
      detail: 'Even-length hexadecimal payload',
      primaryAction: 'crypto-onion',
    };
  }

  if (/^[A-Z2-7=\s]{16,}$/.test(trimmed) && trimmed.replace(/\s+/g, '').length % 8 === 0) {
    return {
      kind: 'base32',
      label: 'Base32 Payload',
      tags: ['Base32', ...tags],
      detail: 'RFC 4648 Base32 alphabet match',
      primaryAction: 'crypto-onion',
    };
  }

  const compact = trimmed.replace(/\s+/g, '');
  if (
    compact.length >= 8 &&
    compact.length % 4 === 0 &&
    /^[A-Za-z0-9+/_-]+={0,2}$/.test(compact) &&
    (/[+/=_-]/.test(compact) || (/[A-Z]/.test(compact) && /\d/.test(compact)))
  ) {
    return {
      kind: 'base64',
      label: 'Base64 / Base64URL',
      tags: ['Base64', ...tags],
      detail: 'Base64-encoded block ready to unwrap',
      primaryAction: 'crypto-onion',
    };
  }

  if (tags.includes('Flag Pattern')) {
    return {
      kind: 'flag',
      label: 'Flag Pattern',
      tags,
      detail: 'Matches CTF flag{...} format',
      primaryAction: 'crypto-onion',
    };
  }

  return {
    kind: 'text',
    label: 'Text / Ciphertext',
    tags: [`${trimmed.length} chars`],
    detail: 'Ready for cipher sweep or triage file creation',
    primaryAction: 'crypto-onion',
  };
}
