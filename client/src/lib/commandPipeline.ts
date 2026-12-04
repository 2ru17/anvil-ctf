import type { JobFileListEntry, ParsedHelpFlag } from '../types/api';
import {
  COMMAND_CATALOG,
  COMMAND_CATALOG_MAP,
  getCatalogCommand,
  mergeCuratedAndLiveFlags,
  type CuratedFlagDef,
} from './commandCatalog';

export interface PipelineFlagChip {
  id: string;
  flag: string;
  takesValue: boolean;
  attachWithEquals?: boolean;
  argHint?: string;
  description?: string;
  value: string;
  isPositional?: boolean;
}

export interface PipelineStage {
  id: string;
  command: string;
  chips: PipelineFlagChip[];
  useGlobalTarget: boolean;
}

export interface AutocompleteSuggestion {
  id: string;
  kind: 'command' | 'flag' | 'file';
  insertText: string;
  label: string;
  detail: string;
  takesValue?: boolean;
  flagDef?: CuratedFlagDef;
}

let idCounter = 0;

export function nextBuilderId(prefix = 'id'): string {
  idCounter += 1;
  return `${prefix}-${idCounter}-${Math.random().toString(36).slice(2, 6)}`;
}

const SAFE_UNQUOTED_RE = /^[a-zA-Z0-9._/:,+@%=-]+$/;

export function quoteShellArg(value: string): string {
  if (!value) return "''";
  if (SAFE_UNQUOTED_RE.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function createEmptyStage(command = '', useGlobalTarget = false): PipelineStage {
  const cat = getCatalogCommand(command);
  return {
    id: nextBuilderId('stage'),
    command,
    chips: [],
    useGlobalTarget: useGlobalTarget && (cat ? cat.acceptsTargetFile : true),
  };
}

export function createFlagChip(def: Pick<CuratedFlagDef, 'flag' | 'takesValue' | 'attachWithEquals' | 'argHint' | 'description'>, value = ''): PipelineFlagChip {
  return {
    id: nextBuilderId('chip'),
    flag: def.flag,
    takesValue: def.takesValue,
    attachWithEquals: def.attachWithEquals,
    argHint: def.argHint,
    description: def.description,
    value,
  };
}

export function createPositionalChip(value = '', argHint = 'ARG'): PipelineFlagChip {
  return {
    id: nextBuilderId('arg'),
    flag: '',
    takesValue: true,
    argHint,
    description: 'Positional argument or pattern',
    value,
    isPositional: true,
  };
}

export function serializeStage(stage: PipelineStage, targetFile: string): string {
  const cmd = stage.command.trim();
  if (!cmd) return '';
  const parts: string[] = [cmd];

  for (const chip of stage.chips) {
    if (chip.isPositional) {
      const val = chip.value.trim();
      if (val) parts.push(quoteShellArg(val));
      continue;
    }

    if (chip.takesValue) {
      const rawVal = chip.value;
      if (rawVal.length > 0) {
        if (chip.flag.endsWith('=')) {
          parts.push(`${chip.flag}${quoteShellArg(rawVal)}`);
        } else if (chip.attachWithEquals) {
          parts.push(`${chip.flag}=${quoteShellArg(rawVal)}`);
        } else {
          parts.push(`${chip.flag} ${quoteShellArg(rawVal)}`);
        }
      } else {
        parts.push(chip.flag);
      }
      continue;
    }

    parts.push(chip.flag);
  }

  const cleanTarget = targetFile.trim();
  if (stage.useGlobalTarget && cleanTarget) {
    const cat = getCatalogCommand(cmd);
    const prefix = cat?.targetArgPrefix;
    const quotedTarget = quoteShellArg(cleanTarget);
    if (prefix) {
      const alreadyHasPrefix = stage.chips.some((c) => c.flag === prefix || c.flag === `${prefix}=`);
      if (!alreadyHasPrefix) {
        if (prefix.endsWith('=')) {
          parts.push(`${prefix}${quotedTarget}`);
        } else {
          parts.push(`${prefix} ${quotedTarget}`);
        }
      }
    } else {
      parts.push(quotedTarget);
    }
  }

  return parts.join(' ');
}

export function serializePipeline(stages: PipelineStage[], targetFile: string): string {
  const rendered = stages
    .map((stage) => serializeStage(stage, targetFile))
    .filter((segment) => segment.length > 0);
  return rendered.join(' | ');
}

interface TokenSpan {
  value: string;
  start: number;
  end: number;
  wasQuoted: boolean;
}

export function splitPipelineSegments(raw: string): { text: string; start: number; end: number }[] {
  const segments: { text: string; start: number; end: number }[] = [];
  let quote: '"' | "'" | null = null;
  let segStart = 0;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < raw.length) {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '\\' && i + 1 < raw.length) {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '|') {
      segments.push({ text: raw.slice(segStart, i), start: segStart, end: i });
      segStart = i + 1;
    }
  }
  segments.push({ text: raw.slice(segStart), start: segStart, end: raw.length });
  return segments;
}

export function tokenizeSegmentWithSpans(segment: string, baseOffset = 0): TokenSpan[] {
  const tokens: TokenSpan[] = [];
  let current = '';
  let tokenStart = -1;
  let quote: '"' | "'" | null = null;
  let wasQuoted = false;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && i + 1 < segment.length) {
        i += 1;
        current += segment[i]!;
      } else if (quote === "'" && segment.slice(i, i + 4) === "'\\''") {
        current += "'";
        i += 3;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      if (tokenStart === -1) tokenStart = baseOffset + i;
      quote = ch;
      wasQuoted = true;
    } else if (ch === '\\' && i + 1 < segment.length) {
      if (tokenStart === -1) tokenStart = baseOffset + i;
      i += 1;
      current += segment[i]!;
    } else if (/\s/.test(ch)) {
      if (tokenStart !== -1) {
        tokens.push({ value: current, start: tokenStart, end: baseOffset + i, wasQuoted });
        current = '';
        tokenStart = -1;
        wasQuoted = false;
      }
    } else {
      if (tokenStart === -1) tokenStart = baseOffset + i;
      current += ch;
    }
  }

  if (tokenStart !== -1) {
    tokens.push({
      value: current,
      start: tokenStart,
      end: baseOffset + segment.length,
      wasQuoted,
    });
  }

  return tokens;
}

export function getMergedFlagsForCommand(
  command: string,
  liveFlagsByBinary: Record<string, ParsedHelpFlag[]>,
): CuratedFlagDef[] {
  const curated = getCatalogCommand(command)?.flags ?? [];
  const live = liveFlagsByBinary[command.trim()] ?? [];
  return mergeCuratedAndLiveFlags(curated, live);
}

export function parseCommandLineToPipeline(
  rawCommand: string,
  liveFlagsByBinary: Record<string, ParsedHelpFlag[]>,
  currentTargetFile = '',
): PipelineStage[] {
  const segments = splitPipelineSegments(rawCommand);
  const cleanTarget = currentTargetFile.trim();
  const stages: PipelineStage[] = [];

  for (let sIdx = 0; sIdx < segments.length; sIdx += 1) {
    const seg = segments[sIdx]!;
    const tokens = tokenizeSegmentWithSpans(seg.text, seg.start).map((t) => t.value);
    if (tokens.length === 0) {
      if (segments.length > 1 && sIdx === segments.length - 1) {
        stages.push(createEmptyStage('', false));
      }
      continue;
    }

    const command = tokens[0]!;
    const knownFlags = getMergedFlagsForCommand(command, liveFlagsByBinary);
    const cat = getCatalogCommand(command);
    const chips: PipelineFlagChip[] = [];
    let useGlobalTarget = false;

    const remaining = tokens.slice(1);
    if (cleanTarget && remaining.length > 0 && sIdx === 0) {
      const last = remaining[remaining.length - 1];
      const prev = remaining.length >= 2 ? remaining[remaining.length - 2] : undefined;
      if (cat?.targetArgPrefix === '-r' && prev === '-r' && last === cleanTarget) {
        remaining.splice(remaining.length - 2, 2);
        useGlobalTarget = true;
      } else if (cat?.targetArgPrefix === 'if=' && last === `if=${cleanTarget}`) {
        remaining.pop();
        useGlobalTarget = true;
      } else if (!cat?.targetArgPrefix && last === cleanTarget) {
        remaining.pop();
        useGlobalTarget = true;
      }
    }

    for (let i = 0; i < remaining.length; i += 1) {
      const tok = remaining[i]!;

      // key=value (e.g. dd bs=1) or --flag=value
      const eqIdx = tok.indexOf('=');
      if (eqIdx > 0) {
        const keyPart = tok.slice(0, eqIdx);
        const valPart = tok.slice(eqIdx + 1);
        const matchEq = knownFlags.find(
          (f) => f.flag === `${keyPart}=` || f.flag === keyPart || f.long === keyPart,
        );
        if (matchEq) {
          chips.push(createFlagChip(matchEq, valPart));
          continue;
        }
        if (tok.startsWith('--')) {
          chips.push(
            createFlagChip(
              {
                flag: keyPart,
                takesValue: true,
                attachWithEquals: true,
                argHint: 'VALUE',
                description: 'Option with value',
              },
              valPart,
            ),
          );
          continue;
        }
      }

      const exactFlag = knownFlags.find(
        (f) => f.flag === tok || f.short === tok || f.long === tok,
      );
      if (exactFlag) {
        if (exactFlag.takesValue) {
          const nextTok = remaining[i + 1];
          if (nextTok !== undefined && !nextTok.startsWith('-')) {
            chips.push(createFlagChip(exactFlag, nextTok));
            i += 1;
          } else {
            chips.push(createFlagChip(exactFlag, ''));
          }
        } else {
          chips.push(createFlagChip(exactFlag, ''));
        }
        continue;
      }

      if (tok.startsWith('-') && tok.length > 1) {
        const nextTok = remaining[i + 1];
        const looksLikeFlagWithArg =
          nextTok !== undefined &&
          !nextTok.startsWith('-') &&
          i + 1 < remaining.length - (sIdx === 0 && !useGlobalTarget && cat?.acceptsTargetFile ? 1 : 0);
        chips.push(
          createFlagChip(
            {
              flag: tok,
              takesValue: looksLikeFlagWithArg,
              argHint: looksLikeFlagWithArg ? 'ARG' : undefined,
              description: 'Custom flag',
            },
            looksLikeFlagWithArg ? nextTok! : '',
          ),
        );
        if (looksLikeFlagWithArg) i += 1;
        continue;
      }

      chips.push(createPositionalChip(tok));
    }

    stages.push({
      id: nextBuilderId('stage'),
      command,
      chips,
      useGlobalTarget,
    });
  }

  return stages.length > 0 ? stages : [createEmptyStage('', Boolean(cleanTarget))];
}

export function buildAutocompleteSuggestions(params: {
  text: string;
  cursorPos: number;
  liveFlagsByBinary: Record<string, ParsedHelpFlag[]>;
  cachedBinaries: string[];
  jobFiles: JobFileListEntry[];
}): { tokenStart: number; tokenEnd: number; items: AutocompleteSuggestion[] } {
  const { text, cursorPos, liveFlagsByBinary, cachedBinaries, jobFiles } = params;
  const segments = splitPipelineSegments(text);
  const activeSeg =
    segments.find((seg) => cursorPos >= seg.start && cursorPos <= seg.end) ??
    segments[segments.length - 1] ?? { text, start: 0, end: text.length };

  const tokens = tokenizeSegmentWithSpans(activeSeg.text, activeSeg.start);
  const activeToken = tokens.find((t) => cursorPos >= t.start && cursorPos <= t.end);

  const tokenStart = activeToken ? activeToken.start : cursorPos;
  const tokenEnd = activeToken ? activeToken.end : cursorPos;
  const prefix = activeToken ? activeToken.value : '';
  const lowerPrefix = prefix.toLowerCase();

  const isCommandPosition =
    tokens.length === 0 ||
    (activeToken ? tokens[0] === activeToken : false) ||
    (!activeToken && tokens.length === 0);

  if (isCommandPosition) {
    const seen = new Set<string>();
    const items: AutocompleteSuggestion[] = [];

    for (const cmd of COMMAND_CATALOG) {
      if (lowerPrefix && !cmd.name.toLowerCase().startsWith(lowerPrefix) && !cmd.summary.toLowerCase().includes(lowerPrefix)) {
        continue;
      }
      seen.add(cmd.name);
      items.push({
        id: `cmd-${cmd.name}`,
        kind: 'command',
        insertText: cmd.name,
        label: cmd.name,
        detail: cmd.summary,
      });
    }

    for (const bin of cachedBinaries) {
      if (seen.has(bin)) continue;
      if (lowerPrefix && !bin.toLowerCase().includes(lowerPrefix)) continue;
      seen.add(bin);
      items.push({
        id: `bin-${bin}`,
        kind: 'command',
        insertText: bin,
        label: bin,
        detail: 'Inspected local binary',
      });
    }

    return { tokenStart, tokenEnd, items: items.slice(0, 14) };
  }

  const stageCommand = tokens[0]?.value ?? '';
  if (prefix.startsWith('-')) {
    const flags = getMergedFlagsForCommand(stageCommand, liveFlagsByBinary);
    const items: AutocompleteSuggestion[] = flags
      .filter((f) => {
        if (lowerPrefix === '-') return true;
        return (
          f.flag.toLowerCase().startsWith(lowerPrefix) ||
          Boolean(f.long?.toLowerCase().startsWith(lowerPrefix)) ||
          Boolean(f.short?.toLowerCase().startsWith(lowerPrefix))
        );
      })
      .slice(0, 14)
      .map((f, idx) => ({
        id: `flag-${f.flag}-${idx}`,
        kind: 'flag',
        insertText: f.takesValue && f.attachWithEquals ? `${f.flag}=` : f.flag,
        label: f.argHint ? `${f.flag} ${f.argHint}` : f.flag,
        detail: f.description,
        takesValue: f.takesValue,
        flagDef: f,
      }));
    return { tokenStart, tokenEnd, items };
  }

  // File / argument completion from active triage job input/ and extracted/
  const items: AutocompleteSuggestion[] = jobFiles
    .filter((entry) => {
      if (!lowerPrefix) return true;
      return (
        entry.inputCwdPath.toLowerCase().includes(lowerPrefix) ||
        entry.name.toLowerCase().includes(lowerPrefix) ||
        entry.relativePath.toLowerCase().includes(lowerPrefix)
      );
    })
    .slice(0, 14)
    .map((entry) => ({
      id: `file-${entry.relativePath}`,
      kind: 'file',
      insertText: quoteShellArg(entry.inputCwdPath),
      label: entry.inputCwdPath,
      detail: `${entry.bucket}/ · ${entry.sizeBytes} bytes`,
    }));

  // Also offer remaining catalog commands if user didn't match files
  if (items.length === 0 && !prefix) {
    const catCmd = COMMAND_CATALOG_MAP.get(stageCommand);
    if (catCmd) {
      for (const f of catCmd.flags.slice(0, 6)) {
        items.push({
          id: `hint-flag-${f.flag}`,
          kind: 'flag',
          insertText: f.flag,
          label: f.argHint ? `${f.flag} ${f.argHint}` : f.flag,
          detail: f.description,
          takesValue: f.takesValue,
          flagDef: f,
        });
      }
    }
  }

  return { tokenStart, tokenEnd, items };
}
