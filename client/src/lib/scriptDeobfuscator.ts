import { base64ToBytes } from './encoding';

export type ScriptLanguage = 'auto' | 'powershell' | 'javascript';

export interface ScriptDeobfuscationResult {
  languageDetected: 'powershell' | 'javascript';
  transforms: string[];
  output: string;
  extractedHits: string[];
}

function decodeUtf16LeBase64(b64: string): string | null {
  try {
    const bytes = base64ToBytes(b64);
    if (bytes.length < 2) return null;
    // Check if UTF-16LE (many alternating 0x00 bytes)
    let zeroOdd = 0;
    for (let i = 1; i < bytes.length; i += 2) {
      if (bytes[i] === 0) zeroOdd += 1;
    }
    if (bytes.length % 2 === 0 && zeroOdd >= Math.floor(bytes.length / 4)) {
      return new TextDecoder('utf-16le', { fatal: false }).decode(bytes);
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

function extractScriptIndicators(text: string): string[] {
  const hits: string[] = [];
  const seen = new Set<string>();
  const add = (val: string) => {
    const clean = val.trim();
    if (!clean || seen.has(clean) || hits.length >= 40) return;
    seen.add(clean);
    hits.push(clean);
  };

  for (const m of text.matchAll(/\b[A-Za-z][A-Za-z0-9_-]{1,20}\{[^\r\n{}\s]{2,128}\}/g)) {
    add(m[0]);
  }
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>`\\]+/gi)) {
    add(m[0]);
  }
  for (const m of text.matchAll(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g)) {
    add(m[0]);
  }
  return hits;
}

export function deobfuscatePowerShell(input: string): ScriptDeobfuscationResult {
  let text = input;
  const transforms: string[] = [];

  // 1. Decode -enc / -EncodedCommand Base64 (UTF-16LE or UTF-8)
  const encRe = /(?:^|\s)-(?:e|en|enc|encodedcommand)\s+(['"]?)([A-Za-z0-9+/=]{12,})\1/gi;
  const encReplaced = text.replace(encRe, (full, _q, b64: string) => {
    const decoded = decodeUtf16LeBase64(b64);
    if (!decoded) return full;
    transforms.push('Decoded PowerShell -EncodedCommand Base64');
    return `\n# [decoded -enc]\n${decoded}\n`;
  });
  text = encReplaced;

  // Also check standalone PowerShell UTF-16LE Base64 blobs (often start with JAB or SQB or cwB or UwB)
  if (!transforms.length && /^[A-Za-z0-9+/=\s]{16,}$/.test(text.trim())) {
    const cleanB64 = text.trim().replace(/\s+/g, '');
    const decoded = decodeUtf16LeBase64(cleanB64);
    if (decoded && /[\x20-\x7e]{6,}/.test(decoded)) {
      text = decoded;
      transforms.push('Decoded standalone UTF-16LE/UTF-8 Base64 payload');
    }
  }

  // 2. Strip PowerShell backtick obfuscation inside tokens (not \r\n line continuation)
  const withoutBackticks = text.replace(/`([A-Za-z0-9_.\-$])/g, '$1');
  if (withoutBackticks !== text) {
    text = withoutBackticks;
    transforms.push('Removed PowerShell backtick escapes');
  }

  // 3. Fold [char]NN and ([char]0xNN) casts
  const withChars = text.replace(
    /\(\s*\[char\]\s*(0x[0-9a-fA-F]+|\d+)\s*\)|\[char\]\s*(0x[0-9a-fA-F]+|\d+)/gi,
    (full, a?: string, b?: string) => {
      const raw = a ?? b ?? '';
      const num = raw.toLowerCase().startsWith('0x')
        ? Number.parseInt(raw, 16)
        : Number.parseInt(raw, 10);
      if (!Number.isFinite(num) || num < 0 || num > 0xffff) return full;
      return `'${String.fromCharCode(num).replace(/'/g, "''")}'`;
    },
  );
  if (withChars !== text) {
    text = withChars;
    transforms.push('Folded [char] integer casts');
  }

  // 4. Fold PowerShell string format operator: ("{1}{0}" -f 'b','a')
  const withFormat = text.replace(
    /(['"])((?:[^'"]|\1\1)*)\1\s*-f\s*((?:['"][^'"]*['"]\s*,?\s*)+)/gi,
    (full, _q, fmt: string, argsRaw: string) => {
      const args = Array.from(argsRaw.matchAll(/(['"])([^'"]*)\1/g), (m) => m[2] ?? '');
      if (args.length === 0) return full;
      const expanded = fmt.replace(/\{(\d+)\}/g, (m, idxStr: string) => {
        const idx = Number.parseInt(idxStr, 10);
        return args[idx] ?? m;
      });
      transforms.push('Resolved PowerShell -f format strings');
      return `'${expanded}'`;
    },
  );
  text = withFormat;

  // 5. Fold adjacent string concatenations ('a' + 'b' or "a" + "b")
  let prev = '';
  let passes = 0;
  while (text !== prev && passes < 8) {
    prev = text;
    text = text
      .replace(/'([^'\r\n]*)'\s*\+\s*'([^'\r\n]*)'/g, "'$1$2'")
      .replace(/"([^"\r\n]*)"\s*\+\s*"([^"\r\n]*)"/g, '"$1$2"');
    passes += 1;
  }
  if (passes > 1) {
    transforms.push('Joined concatenated string literals');
  }

  // 6. Decode inline [System.Convert]::FromBase64String('...')
  const fromB64 = text.replace(
    /\[(?:System\.)?Convert\]::FromBase64String\(\s*(['"])([A-Za-z0-9+/=]{8,})\1\s*\)/gi,
    (full, _q, b64: string) => {
      const decoded = decodeUtf16LeBase64(b64);
      if (!decoded) return full;
      transforms.push('Decoded Convert::FromBase64String');
      return `[decoded: ${decoded}]`;
    },
  );
  text = fromB64;

  return {
    languageDetected: 'powershell',
    transforms: Array.from(new Set(transforms)),
    output: text,
    extractedHits: extractScriptIndicators(text),
  };
}

export function deobfuscateJavaScript(input: string): ScriptDeobfuscationResult {
  let text = input;
  const transforms: string[] = [];

  // 1. Decode \xNN and \uXXXX / \u{XXXXX} escapes
  const withHexUni = text
    .replace(/\\x([0-9a-fA-F]{2})/g, (_m, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/\\u\{([0-9a-fA-F]{1,6})\}|\\u([0-9a-fA-F]{4})/g, (full, br?: string, u4?: string) => {
      const cp = Number.parseInt(br ?? u4 ?? '', 16);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return full;
      return String.fromCodePoint(cp);
    });
  if (withHexUni !== text) {
    text = withHexUni;
    transforms.push('Unescaped \\xNN and \\uXXXX sequences');
  }

  // 2. Fold String.fromCharCode(...)
  const withFromCharCode = text.replace(
    /String\.fromCharCode\(\s*([0-9a-fA-FxX,\s]+)\s*\)/g,
    (full, listRaw: string) => {
      const parts = listRaw.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length === 0) return full;
      let str = '';
      for (const p of parts) {
        const num = p.toLowerCase().startsWith('0x')
          ? Number.parseInt(p, 16)
          : Number.parseInt(p, 10);
        if (!Number.isFinite(num) || num < 0 || num > 0xffff) return full;
        str += String.fromCharCode(num);
      }
      transforms.push('Folded String.fromCharCode(...)');
      return JSON.stringify(str);
    },
  );
  text = withFromCharCode;

  // 3. Fold atob('...') and decodeURIComponent('...') / unescape('...')
  const withCalls = text
    .replace(/atob\(\s*(['"])([A-Za-z0-9+/=]{4,})\1\s*\)/g, (full, _q, b64: string) => {
      try {
        const bytes = base64ToBytes(b64);
        const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        transforms.push('Decoded atob(...) Base64 literal');
        return JSON.stringify(decoded);
      } catch {
        return full;
      }
    })
    .replace(/(?:decodeURIComponent|unescape)\(\s*(['"])([^'"]*)\1\s*\)/g, (full, _q, body: string) => {
      try {
        const decoded = decodeURIComponent(body);
        transforms.push('Decoded decodeURIComponent/unescape literal');
        return JSON.stringify(decoded);
      } catch {
        return full;
      }
    });
  text = withCalls;

  // 4. Join adjacent string concatenations
  let prev = '';
  let passes = 0;
  while (text !== prev && passes < 8) {
    prev = text;
    text = text
      .replace(/'([^'\r\n]*)'\s*\+\s*'([^'\r\n]*)'/g, "'$1$2'")
      .replace(/"([^"\r\n]*)"\s*\+\s*"([^"\r\n]*)"/g, '"$1$2"');
    passes += 1;
  }
  if (passes > 1) {
    transforms.push('Joined concatenated string literals');
  }

  return {
    languageDetected: 'javascript',
    transforms: Array.from(new Set(transforms)),
    output: text,
    extractedHits: extractScriptIndicators(text),
  };
}

export function deobfuscateScript(
  input: string,
  language: ScriptLanguage = 'auto',
): ScriptDeobfuscationResult {
  if (!input.trim()) {
    return {
      languageDetected: language === 'javascript' ? 'javascript' : 'powershell',
      transforms: [],
      output: '',
      extractedHits: [],
    };
  }

  let detected: 'powershell' | 'javascript';
  if (language === 'powershell' || language === 'javascript') {
    detected = language;
  } else if (
    /(?:^|\s)-(?:e|en|enc|encodedcommand)\b|\[char\]|FromBase64String|Invoke-Expression|\bIEX\b|`[A-Za-z]|-f\s*['"]/i.test(
      input,
    )
  ) {
    detected = 'powershell';
  } else {
    detected = 'javascript';
  }

  return detected === 'powershell'
    ? deobfuscatePowerShell(input)
    : deobfuscateJavaScript(input);
}
