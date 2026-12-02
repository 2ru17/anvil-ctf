export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function utf8ToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

export function base64ToBytes(input: string): Uint8Array {
  const clean = input
    .trim()
    .replace(/^data:[^;,]+;base64,/i, '')
    .replace(/\s+/g, '')
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  const bin = atob(padded);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function decodeBase64Utf8(input: string): string {
  try {
    const bytes = base64ToBytes(input);
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return '[invalid Base64 input]';
  }
}

export function bytesToHex(bytes: Uint8Array, sep = ' '): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(sep);
}

export function formatHexAsciiDump(hexString: string): string {
  const clean = hexString.replace(/[^0-9a-fA-F]/g, '');
  if (!clean) return '';
  const totalBytes = Math.floor(clean.length / 2);
  const lines: string[] = [];

  for (let offset = 0; offset < totalBytes; offset += 16) {
    const rowCount = Math.min(16, totalBytes - offset);
    const hexParts: string[] = [];
    let ascii = '';

    for (let i = 0; i < rowCount; i += 1) {
      const idx = (offset + i) * 2;
      const byteVal = Number.parseInt(clean.slice(idx, idx + 2), 16);
      hexParts.push(byteVal.toString(16).padStart(2, '0'));
      if (i === 7) hexParts.push('');
      ascii += byteVal >= 0x20 && byteVal <= 0x7e ? String.fromCharCode(byteVal) : '.';
    }

    const offsetLabel = offset.toString(16).padStart(6, '0');
    const hexCol = hexParts.join(' ').padEnd(48, ' ');
    lines.push(`${offsetLabel}  ${hexCol}  |${ascii}|`);
  }

  return lines.join('\n');
}
