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

const MAX_FLAGS = 200;
const MAX_DESC_CHARS = 180;

function cleanArgHint(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let cleaned = raw.trim();
  cleaned = cleaned.replace(/^=/, '');
  if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
    cleaned = cleaned.slice(1, -1).trim();
    cleaned = cleaned.replace(/^=/, '');
  }
  if (cleaned.startsWith('<') && cleaned.endsWith('>')) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  cleaned = cleaned.replace(/,+$/, '').trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, 40);
}

function clampDescription(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_DESC_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_DESC_CHARS - 3).trimEnd()}...`;
}

function extractUsageBlock(lines: string[]): string {
  const usageLines: string[] = [];
  let inUsage = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!inUsage) {
      if (/^(?:usage|synopsis)\s*:/i.test(trimmed)) {
        inUsage = true;
        usageLines.push(line.trimEnd());
      }
      continue;
    }
    if (!trimmed) break;
    if (/^\s{2,}\S/.test(line) && usageLines.length < 3) {
      usageLines.push(line.trimEnd());
    } else {
      break;
    }
  }
  return usageLines.join('\n').trim();
}

function isSectionHeading(line: string): string | null {
  if (/^\s{0,3}[A-Z][A-Za-z0-9 ,()/&_-]{1,64}:\s*$/.test(line) && !/^\s*-/.test(line)) {
    const heading = line.trim().slice(0, -1).trim();
    if (/^(?:usage|example|examples|synopsis)$/i.test(heading)) return null;
    return heading;
  }
  return null;
}

function splitOptionAndDesc(line: string): { optPart: string; descPart: string } | null {
  const match = /^(\s{1,12}-.+?)(?:\s{2,}(.+))?$/.exec(line);
  if (!match) return null;
  return {
    optPart: match[1] ?? '',
    descPart: (match[2] ?? '').trim(),
  };
}

function parseOptionSpec(spec: string): Omit<ParsedHelpFlag, 'description' | 'section'> | null {
  const trimmed = spec.trim();
  if (!trimmed.startsWith('-')) return null;

  // Pattern: -s, --long[=ARG] | -s --long <ARG> | -s ARG, --long ARG
  const pairMatch =
    /^(-\[?[a-zA-Z0-9?@#]\]?(?:\s+(?:<[^>]+>|[A-Z][A-Z0-9_.,:-]*))?)\s*(?:,\s*|\s+)(--[a-zA-Z0-9][a-zA-Z0-9_.-]*(?:\[?=(?:<[^>]+>|[^\s,]+)\]?|\s+(?:<[^>]+>|[A-Z][A-Z0-9_.,:-]*|[a-z][a-z0-9_-]{1,16}))?)$/.exec(
      trimmed,
    );

  if (pairMatch) {
    const rawShort = pairMatch[1]!.trim();
    const rawLong = pairMatch[2]!.trim();

    const shortTokMatch = /^(-\[?[a-zA-Z0-9?@#]\]?)(?:\s+(.+))?$/.exec(rawShort);
    const shortFlag = shortTokMatch?.[1] ?? rawShort.split(/\s+/)[0]!;
    const shortArg = shortTokMatch?.[2];

    const longEqMatch = /^(--[a-zA-Z0-9][a-zA-Z0-9_.-]*)(\[?=[^\s]+\]?)$/.exec(rawLong);
    const longSpaceMatch = /^(--[a-zA-Z0-9][a-zA-Z0-9_.-]*)\s+(.+)$/.exec(rawLong);

    const longFlag = longEqMatch?.[1] ?? longSpaceMatch?.[1] ?? rawLong;
    const rawArg = longEqMatch?.[2] ?? longSpaceMatch?.[2] ?? shortArg;
    const argHint = cleanArgHint(rawArg);

    return {
      flag: shortFlag.includes('[') ? longFlag : shortFlag,
      short: shortFlag.includes('[') ? undefined : shortFlag,
      long: longFlag,
      takesValue: Boolean(argHint),
      attachWithEquals: false,
      ...(argHint ? { argHint } : {}),
    };
  }

  // Pattern: --long[=ARG] or --long <ARG> or --long ARG
  const longMatch =
    /^(--[a-zA-Z0-9][a-zA-Z0-9_.-]*)(?:(\[?=[^\s]+\]?)|\s+(<[^>]+>|[A-Z][A-Z0-9_.,:-]*|[a-z][a-z0-9_-]{1,16}))?$/.exec(
      trimmed,
    );
  if (longMatch) {
    const longFlag = longMatch[1]!;
    const eqArg = longMatch[2];
    const spaceArg = longMatch[3];
    const argHint = cleanArgHint(eqArg ?? spaceArg);
    return {
      flag: longFlag,
      long: longFlag,
      takesValue: Boolean(argHint),
      attachWithEquals: Boolean(eqArg),
      ...(argHint ? { argHint } : {}),
    };
  }

  // Pattern: -x, -x <arg>, -x ARG, -cmd COMMAND, -c cols
  const shortOnlyMatch =
    /^(-[a-zA-Z0-9][a-zA-Z0-9_-]*)(?:\s+(<[^>]+>|\[[^\]]+\]|[A-Z][A-Z0-9_.,:-]*|[a-z][a-z0-9_-]{1,12}))?$/.exec(
      trimmed,
    );
  if (shortOnlyMatch) {
    const shortFlag = shortOnlyMatch[1]!;
    const argHint = cleanArgHint(shortOnlyMatch[2]);
    return {
      flag: shortFlag,
      short: shortFlag.length <= 2 ? shortFlag : undefined,
      takesValue: Boolean(argHint),
      attachWithEquals: false,
      ...(argHint ? { argHint } : {}),
    };
  }

  return null;
}

function isDenseMultiFlagLine(line: string): boolean {
  if (!/^\s{2,10}-/.test(line)) return false;
  const flagTokens = line.match(/(?:^|\s)-[a-zA-Z][a-zA-Z0-9_-]*(?=\s|$)/g);
  return (flagTokens?.length ?? 0) >= 2 && !/\s{3,}[a-z]{3,}/.test(line);
}

function parseDenseMultiFlagLine(line: string, section: string | undefined): ParsedHelpFlag[] {
  const tokens = line.trim().split(/\s+/);
  const out: ParsedHelpFlag[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (!/^-[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(token)) continue;
    const next = tokens[i + 1];
    let argHint: string | undefined;
    if (
      next &&
      (/^(?:\[[-/]+\]|[+-])?[A-Z][A-Z0-9_.,:/[\]-]*$/.test(next) || /^<[^>]+>$/.test(next))
    ) {
      argHint = cleanArgHint(next);
      i += 1;
    }
    out.push({
      flag: token,
      short: token.length <= 2 ? token : undefined,
      takesValue: Boolean(argHint),
      attachWithEquals: false,
      ...(argHint ? { argHint } : {}),
      description: section ? `${section} option` : 'Command option',
      ...(section ? { section } : {}),
    });
  }
  return out;
}

function parseUsageBracketFallback(usage: string): ParsedHelpFlag[] {
  const flags: ParsedHelpFlag[] = [];
  const bracketMatches = usage.matchAll(/\[(-[^\]]+)\]/g);
  for (const match of bracketMatches) {
    const inner = match[1]!.trim();
    const argMatch = /^(-[a-zA-Z0-9])\s+([a-zA-Z0-9_.:[\]-]+)$/.exec(inner);
    if (argMatch) {
      const hint = cleanArgHint(argMatch[2]);
      flags.push({
        flag: argMatch[1]!,
        short: argMatch[1],
        takesValue: true,
        attachWithEquals: false,
        ...(hint ? { argHint: hint } : {}),
        description: `Usage option (${inner})`,
      });
      continue;
    }
    if (/^-[a-zA-Z0-9]{2,40}$/.test(inner)) {
      for (const ch of inner.slice(1)) {
        const f = `-${ch}`;
        flags.push({
          flag: f,
          short: f,
          takesValue: false,
          description: `Flag ${f} from usage synopsis`,
        });
      }
      continue;
    }
    if (/^-[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(inner)) {
      flags.push({
        flag: inner,
        short: inner.length <= 2 ? inner : undefined,
        takesValue: false,
        description: `Flag ${inner} from usage synopsis`,
      });
    }
  }
  return flags;
}

export function parseHelpText(rawText: string): { usage: string; flags: ParsedHelpFlag[] } {
  const normalized = rawText.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const usage = extractUsageBlock(lines);
  const parsed: ParsedHelpFlag[] = [];
  let currentSection: string | undefined;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (!line.trim()) continue;

    const sectionHeading = isSectionHeading(line);
    if (sectionHeading) {
      currentSection = sectionHeading;
      continue;
    }

    // Pattern C: key=VALUE operands (e.g. dd --help)
    const kvMatch = /^\s{1,6}([a-z][a-z0-9_]{1,12})=([A-Z][A-Z0-9_]*)\s{2,}(.+)$/.exec(line);
    if (kvMatch) {
      const key = kvMatch[1]!;
      const hint = cleanArgHint(kvMatch[2]);
      let desc = kvMatch[3]!.trim();
      while (i + 1 < lines.length && /^\s{12,}\S/.test(lines[i + 1]!) && !/^\s*-/.test(lines[i + 1]!)) {
        i += 1;
        desc = `${desc} ${lines[i]!.trim()}`;
      }
      parsed.push({
        flag: `${key}=`,
        takesValue: true,
        attachWithEquals: true,
        ...(hint ? { argHint: hint } : {}),
        description: clampDescription(desc),
        ...(currentSection ? { section: currentSection } : {}),
      });
      continue;
    }

    // Pattern B: dense multi-flag lines (e.g. find --help)
    if (isDenseMultiFlagLine(line)) {
      parsed.push(...parseDenseMultiFlagLine(line, currentSection));
      continue;
    }

    // Pattern A: standard option lines
    const split = splitOptionAndDesc(line);
    if (!split) continue;

    const spec = parseOptionSpec(split.optPart);
    if (!spec) continue;

    let desc = split.descPart;
    if (!desc) {
      let consumed = 0;
      while (
        consumed < 2 &&
        i + 1 < lines.length &&
        /^\s{6,}\S/.test(lines[i + 1]!) &&
        !/^\s{0,12}-/.test(lines[i + 1]!)
      ) {
        i += 1;
        consumed += 1;
        desc = desc ? `${desc} ${lines[i]!.trim()}` : lines[i]!.trim();
      }
    } else if (/^\s{1,12}-/.test(line)) {
      let consumed = 0;
      while (
        consumed < 1 &&
        i + 1 < lines.length &&
        /^\s{18,}\S/.test(lines[i + 1]!) &&
        !/^\s*-/.test(lines[i + 1]!)
      ) {
        i += 1;
        consumed += 1;
        desc = `${desc} ${lines[i]!.trim()}`;
      }
    }

    parsed.push({
      ...spec,
      description: clampDescription(desc || `${spec.long ?? spec.flag} option`),
      ...(currentSection ? { section: currentSection } : {}),
    });
  }

  if (parsed.length < 3 && usage) {
    parsed.push(...parseUsageBracketFallback(usage));
  }

  const deduped = new Map<string, ParsedHelpFlag>();
  for (const item of parsed) {
    const key = `${item.short ?? ''}|${item.long ?? ''}|${item.flag}`;
    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, item);
    } else if (existing.description.endsWith(' option') && !item.description.endsWith(' option')) {
      deduped.set(key, item);
    }
    if (deduped.size >= MAX_FLAGS) break;
  }

  return {
    usage,
    flags: Array.from(deduped.values()),
  };
}
