import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { extractionRoot } from '../exec/extract.js';
import { safeExecFile, type SafeExecResult } from '../exec/safeExec.js';
import { resolveBinwalkBinary } from '../exec/toolRegistry.js';
import { sanitizeFilename } from '../security/pathContainment.js';
import {
  analyzeJpegMarkersAndDqt,
  analyzeStructuredText,
  computeByteEntropy,
  computeFileMetrics,
  detectDomainTags,
  detectMagicMismatch,
  extractIndicators,
} from './analyzers.js';
import { parseBinwalk3Json } from './binwalkParser.js';
import { collectExtractedArtifacts } from './carver.js';
import type { CheckCategory, TriageArtifact, TriageCheckResult, TriageJob } from './types.js';

function mapExecToCheck(
  id: string,
  label: string,
  tool: string,
  category: CheckCategory,
  res: SafeExecResult,
  options: { emptyPlaceholder?: string; summary?: string; combineStderr?: boolean } = {},
): TriageCheckResult {
  const primaryOut = options.combineStderr
    ? [res.stdout, res.stderr].filter((s) => s.trim().length > 0).join('\n')
    : res.stdout;

  if (res.status === 'not_installed') {
    return {
      id,
      label,
      tool,
      category,
      status: 'not_installed',
      exitCode: null,
      durationMs: res.durationMs,
      output: '',
      errorOutput: `${tool} is not installed on this host`,
      summary: 'not installed',
    };
  }

  const trimmedOut = primaryOut.trim();
  const output = trimmedOut || options.emptyPlaceholder || '';

  return {
    id,
    label,
    tool,
    category,
    status: res.status,
    exitCode: res.exitCode,
    durationMs: res.durationMs,
    output,
    ...(res.stderr.trim() ? { errorOutput: res.stderr.trim() } : {}),
    ...(res.truncated ? { truncated: true } : {}),
    ...(options.summary ? { summary: options.summary } : {}),
  };
}

export async function runInitialTriage(params: {
  jobId?: string;
  workspacePath: string;
  inputFilePath: string;
  inputRelativePath: string;
  originalName: string;
  sanitizedName: string;
}): Promise<TriageJob> {
  const jobId = params.jobId ?? crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  const absFile = params.inputFilePath;
  const ext = path.extname(params.sanitizedName).toLowerCase();

  // Pass 1: file metrics + entropy + libmagic description/MIME to guide conditional checks.
  const [metrics, entropy, fileDescRes, fileMimeRes, binwalkChoice] = await Promise.all([
    computeFileMetrics(absFile),
    computeByteEntropy(absFile),
    safeExecFile('file', ['--brief', '--', absFile]),
    safeExecFile('file', ['--brief', '--mime-type', '--', absFile]),
    resolveBinwalkBinary(),
  ]);

  const fileDescription =
    fileDescRes.status === 'ok' && fileDescRes.stdout.trim()
      ? fileDescRes.stdout.trim()
      : metrics.magicSignature;

  const detectedMime =
    fileMimeRes.status === 'ok' && fileMimeRes.stdout.trim()
      ? fileMimeRes.stdout.trim()
      : 'application/octet-stream';

  const domainTags = detectDomainTags(
    detectedMime,
    metrics.magicSignature,
    params.sanitizedName,
    fileDescription,
  );
  const magicMismatch = detectMagicMismatch(
    params.sanitizedName,
    metrics.magicSignature,
    detectedMime,
  );

  const fileCheck = mapExecToCheck('file', 'file identification', 'file', 'core', fileDescRes, {
    summary: `${detectedMime} | ${fileDescription}`.slice(0, 96),
  });
  if (fileDescRes.status === 'ok') {
    fileCheck.output = `Description: ${fileDescription}\nMIME Type:   ${detectedMime}\nMagic Sig:   ${metrics.magicSignature}`;
  }

  // Pass 2: always-run core checks + conditional checks in parallel.
  const tailOffset = metrics.sizeBytes > 512 ? Math.max(0, metrics.sizeBytes - 512) : 0;

  const [
    exifRes,
    xxdHeadRes,
    xxdTailRes,
    stringsRes,
    binwalkRes,
  ] = await Promise.all([
    safeExecFile('exiftool', ['-S', '-G1', '--', absFile]),
    safeExecFile('xxd', ['-s', '0', '-l', '512', '--', absFile]),
    tailOffset > 0
      ? safeExecFile('xxd', ['-s', String(tailOffset), '-l', '512', '--', absFile])
      : Promise.resolve<SafeExecResult | null>(null),
    safeExecFile('strings', ['-n', '6', '--', absFile]),
    binwalkChoice === null
      ? Promise.resolve<SafeExecResult>({
          status: 'not_installed',
          exitCode: null,
          stdout: '',
          stderr: 'Neither binwalk3 nor binwalk is installed on this host',
          truncated: false,
          durationMs: 0,
        })
      : binwalkChoice.isV3
        ? safeExecFile(binwalkChoice.binary, ['--log', '-', '--', absFile])
        : safeExecFile(binwalkChoice.binary, ['--', absFile]),
  ]);

  const xxdOutput =
    xxdHeadRes.status === 'not_installed'
      ? ''
      : [
          '=== Head (offset 0, 512 bytes) ===',
          xxdHeadRes.stdout.trim() || '(empty)',
          ...(xxdTailRes
            ? ['', `=== Tail (offset ${tailOffset}, 512 bytes) ===`, xxdTailRes.stdout.trim() || '(empty)']
            : []),
        ].join('\n');

  const xxdCheck = mapExecToCheck('xxd', 'xxd hex preview', 'xxd', 'core', xxdHeadRes, {
    summary: metrics.sizeBytes > 512 ? 'head + tail 512B' : `${metrics.sizeBytes}B`,
  });
  if (xxdHeadRes.status !== 'not_installed') {
    xxdCheck.output = xxdOutput;
  }

  const exifCheck = mapExecToCheck('exiftool', 'exiftool metadata', 'exiftool', 'core', exifRes, {
    emptyPlaceholder: 'No metadata tags extracted.',
  });

  const stringsCheck = mapExecToCheck('strings', 'strings (-n 6)', 'strings', 'core', stringsRes, {
    emptyPlaceholder: 'No printable strings >= 6 chars found.',
  });

  const binwalkToolName = binwalkChoice?.binary ?? 'binwalk';
  const binwalkLabel = `${binwalkToolName} signature scan`;
  let binwalkCheck: TriageCheckResult;
  if (binwalkChoice?.isV3 && binwalkRes.status !== 'not_installed') {
    const parsedBinwalk = parseBinwalk3Json(binwalkRes.stdout);
    if (parsedBinwalk) {
      binwalkCheck = {
        id: 'binwalk',
        label: binwalkLabel,
        tool: binwalkToolName,
        category: 'core',
        status: binwalkRes.status,
        exitCode: binwalkRes.exitCode,
        durationMs: binwalkRes.durationMs,
        output: parsedBinwalk.formatted,
        summary: `${parsedBinwalk.entries.length} signature(s) (${binwalkToolName})`,
        ...(binwalkRes.stderr.trim() ? { errorOutput: binwalkRes.stderr.trim() } : {}),
        ...(binwalkRes.truncated ? { truncated: true } : {}),
      };
    } else {
      binwalkCheck = mapExecToCheck('binwalk', binwalkLabel, binwalkToolName, 'core', binwalkRes, {
        emptyPlaceholder: 'No embedded signatures detected.',
        combineStderr: true,
      });
    }
  } else {
    binwalkCheck = mapExecToCheck('binwalk', binwalkLabel, binwalkToolName, 'core', binwalkRes, {
      emptyPlaceholder: 'No embedded signatures detected.',
      combineStderr: true,
    });
  }

  const conditionalChecks: TriageCheckResult[] = [];
  const conditionalTasks: Promise<void>[] = [];
  const extraIndicatorChunks: string[] = [];
  let initialArtifacts: TriageArtifact[] = [];

  const isSteghideCarrier =
    detectedMime.includes('jpeg') ||
    detectedMime.includes('bmp') ||
    detectedMime.includes('wav') ||
    detectedMime.includes('audio/basic') ||
    metrics.magicSignature.includes('JPEG') ||
    metrics.magicSignature.includes('BMP') ||
    metrics.magicSignature.includes('WAV') ||
    metrics.magicSignature.includes('AU audio') ||
    ['.jpg', '.jpeg', '.bmp', '.wav', '.au'].includes(ext);

  if (domainTags.includes('image')) {
    const isPngOrBmp =
      detectedMime.includes('png') ||
      detectedMime.includes('bmp') ||
      metrics.magicSignature.includes('PNG') ||
      metrics.magicSignature.includes('BMP') ||
      ['.png', '.bmp'].includes(ext);

    const isPng =
      detectedMime.includes('png') || metrics.magicSignature.includes('PNG') || ext === '.png';

    const isJpeg =
      detectedMime.includes('jpeg') ||
      metrics.magicSignature.includes('JPEG') ||
      ['.jpg', '.jpeg'].includes(ext);

    if (isPngOrBmp) {
      conditionalTasks.push(
        safeExecFile('zsteg', ['--', absFile]).then((res) => {
          conditionalChecks.push(
            mapExecToCheck('zsteg', 'zsteg LSB scan', 'zsteg', 'image', res, {
              emptyPlaceholder: 'No zsteg LSB payloads detected.',
              combineStderr: true,
            }),
          );
        }),
      );
    }

    if (isPng) {
      conditionalTasks.push(
        safeExecFile('pngcheck', ['-v', absFile], { timeoutMs: 8_000 }).then((res) => {
          const check = mapExecToCheck('pngcheck', 'pngcheck chunk validation', 'pngcheck', 'image', res, {
            combineStderr: true,
            emptyPlaceholder: 'No pngcheck output produced.',
          });
          if (res.status === 'ok') {
            check.summary = 'PNG chunks & CRCs valid';
          } else if (res.status === 'nonzero') {
            check.summary = 'PNG chunk/CRC warning';
          }
          conditionalChecks.push(check);
        }),
      );
    }

    if (isJpeg) {
      conditionalTasks.push(
        analyzeJpegMarkersAndDqt(absFile)
          .then((dqt) => {
            if (!dqt) return;
            conditionalChecks.push({
              id: 'jpeg-dqt',
              label: 'JPEG DQT & markers',
              tool: 'internal',
              category: 'image',
              status: 'ok',
              exitCode: 0,
              durationMs: 1,
              output: dqt.output,
              summary: dqt.summary,
            });
          })
          .catch(() => undefined),
      );
    }

    conditionalTasks.push(
      safeExecFile('zbarimg', ['--quiet', '--', absFile]).then((res) => {
        const check = mapExecToCheck('zbarimg', 'zbarimg QR/barcode', 'zbarimg', 'image', res, {
          combineStderr: true,
          emptyPlaceholder: 'No QR or barcode symbols detected.',
        });
        // zbarimg exits with status 4 when no barcode is present in a valid image
        if (res.status === 'nonzero' && res.exitCode === 4) {
          check.status = 'ok';
          check.output = 'No QR or barcode symbols detected.';
          check.summary = '0 symbols';
        }
        conditionalChecks.push(check);
      }),
    );
  }

  if (isSteghideCarrier) {
    conditionalTasks.push(
      (async () => {
        const infoRes = await safeExecFile('steghide', ['info', '-p', '', absFile], {
          timeoutMs: 5_000,
          maxBufferBytes: 512 * 1024,
        });
        const checkCategory: CheckCategory = domainTags.includes('audio') ? 'audio' : 'image';
        const check = mapExecToCheck('steghide', 'steghide empty-pass check', 'steghide', checkCategory, infoRes, {
          combineStderr: true,
          emptyPlaceholder: 'No steghide info returned.',
        });
        const combined = `${infoRes.stdout}\n${infoRes.stderr}`;
        const embeddedMatch = combined.match(/embedded file\s+"([^"]+)"/i);

        if (infoRes.status === 'ok' && embeddedMatch) {
          const embeddedName = sanitizeFilename(embeddedMatch[1]);
          const staging = await fs.mkdtemp(path.join(params.workspacePath, '.steghide-auto-'));
          try {
            const stagedOut = path.join(staging, 'payload.bin');
            const extRes = await safeExecFile(
              'steghide',
              ['extract', '-sf', absFile, '-xf', stagedOut, '-p', '', '-f', '-q'],
              { timeoutMs: 5_000, maxBufferBytes: 512 * 1024 },
            );
            const st = await fs.lstat(stagedOut).catch(() => null);
            if (
              extRes.status === 'ok' &&
              st?.isFile() &&
              !st.isSymbolicLink() &&
              st.size > 0 &&
              st.size <= config.maxUploadBytes
            ) {
              const extRoot = await extractionRoot(jobId);
              const destDir = path.join(extRoot, 'steghide-auto');
              await fs.mkdir(destDir, { recursive: true, mode: 0o700 });
              const destFile = path.join(destDir, embeddedName);
              await fs.rename(stagedOut, destFile);
              await fs.chmod(destFile, 0o600);
              initialArtifacts = await collectExtractedArtifacts(jobId, params.workspacePath, extRoot);
              if (st.size <= 65_536) {
                const rawSample = await fs.readFile(destFile, 'utf8').catch(() => '');
                if (rawSample) extraIndicatorChunks.push(rawSample);
              }
              check.summary = `auto-extracted ${embeddedName} (${st.size}B)`;
              check.output = `${check.output}\n\n[auto-extract] Extracted "${embeddedName}" (${st.size} bytes) into extracted/steghide-auto/${embeddedName}`;
            }
          } finally {
            await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
          }
        } else if (
          check.status === 'nonzero' &&
          check.output.toLowerCase().includes('could not extract')
        ) {
          check.summary = 'no embedded data (empty passphrase)';
        }
        conditionalChecks.push(check);
      })(),
    );
  }

  if (domainTags.includes('pcap')) {
    conditionalTasks.push(
      Promise.all([
        safeExecFile('tshark', ['-n', '-r', absFile, '-q', '-z', 'io,phs']),
        safeExecFile('tshark', [
          '-n',
          '-r',
          absFile,
          '-Y',
          'dns.qry.name',
          '-T',
          'fields',
          '-e',
          'frame.number',
          '-e',
          'ip.src',
          '-e',
          'dns.qry.name',
          '-e',
          'dns.a',
        ]),
        safeExecFile('tshark', [
          '-n',
          '-r',
          absFile,
          '-Y',
          'http.request',
          '-T',
          'fields',
          '-e',
          'frame.number',
          '-e',
          'ip.src',
          '-e',
          'http.host',
          '-e',
          'http.request.method',
          '-e',
          'http.request.uri',
        ]),
      ]).then(([phsRes, dnsRes, httpRes]) => {
        conditionalChecks.push(
          mapExecToCheck('tshark-phs', 'tshark protocol hierarchy', 'tshark', 'pcap', phsRes, {
            emptyPlaceholder: 'No protocol hierarchy stats produced.',
            combineStderr: true,
          }),
        );
        conditionalChecks.push(
          mapExecToCheck('tshark-dns', 'tshark DNS queries', 'tshark', 'pcap', dnsRes, {
            emptyPlaceholder: 'No DNS queries found in capture.',
          }),
        );
        conditionalChecks.push(
          mapExecToCheck('tshark-http', 'tshark HTTP requests', 'tshark', 'pcap', httpRes, {
            emptyPlaceholder: 'No HTTP requests found in capture.',
          }),
        );
      }),
    );
  }

  if (domainTags.includes('archive')) {
    const isRar =
      detectedMime.includes('rar') || metrics.magicSignature.includes('RAR') || ext === '.rar';

    if (isRar) {
      conditionalTasks.push(
        safeExecFile('unrar', ['l', '-p-', '--', absFile]).then(async (unrarRes) => {
          if (unrarRes.status === 'not_installed') {
            const sevenRes = await safeExecFile('7z', ['l', '-slt', '-y', '-p', '--', absFile]);
            const encrypted = /Encrypted\s*=\s*\+/i.test(sevenRes.stdout);
            conditionalChecks.push(
              mapExecToCheck('archive-list', 'archive listing (7z fallback)', '7z', 'archive', sevenRes, {
                combineStderr: true,
                summary: encrypted ? 'encrypted entries detected' : undefined,
              }),
            );
            return;
          }
          const encrypted = /\*[^*\n]+$/m.test(unrarRes.stdout) || /encrypted/i.test(unrarRes.stdout);
          conditionalChecks.push(
            mapExecToCheck('archive-list', 'unrar archive listing', 'unrar', 'archive', unrarRes, {
              combineStderr: true,
              summary: encrypted ? 'encrypted entries detected' : 'unencrypted or header-clear',
            }),
          );
        }),
      );
    } else {
      conditionalTasks.push(
        Promise.all([
          safeExecFile('7z', ['l', '-y', '-p', '--', absFile]),
          safeExecFile('7z', ['l', '-slt', '-y', '-p', '--', absFile]),
        ]).then(([listRes, sltRes]) => {
          const encrypted = /Encrypted\s*=\s*\+/i.test(sltRes.stdout);
          conditionalChecks.push(
            mapExecToCheck('archive-list', '7z archive tree & encryption', '7z', 'archive', listRes, {
              combineStderr: true,
              summary:
                listRes.status === 'not_installed'
                  ? 'not installed'
                  : encrypted
                    ? 'encrypted archive detected'
                    : 'no encryption flag',
            }),
          );
        }),
      );
    }
  }

  if (domainTags.includes('sqlite')) {
    conditionalTasks.push(
      safeExecFile('python3', [config.sqliteScriptPath], {
        stdin: JSON.stringify({ action: 'schema', dbPath: absFile }),
        timeoutMs: config.sqliteTimeoutMs,
      }).then((res) => {
        if (res.status === 'not_installed') {
          conditionalChecks.push(
            mapExecToCheck('sqlite-schema', 'SQLite 3 schema summary', 'python3', 'sqlite', res),
          );
          return;
        }
        let summary = 'SQLite inspection error';
        let output = res.stdout || res.stderr || 'No schema details produced.';
        let status = res.status;
        if (res.status === 'ok') {
          try {
            const parsed = JSON.parse(res.stdout) as {
              ok?: boolean;
              error?: string;
              header?: {
                pageSize?: number;
                totalPages?: number;
                totalFreelistPages?: number;
                textEncoding?: string;
              };
              tables?: { name: string; rowCount: number; columns?: { name: string }[] }[];
              freelistSnippets?: string[];
            };
            if (parsed.ok) {
              const tables = parsed.tables ?? [];
              const hdr = parsed.header;
              const lines: string[] = [
                `Encoding: ${hdr?.textEncoding ?? 'unknown'} | Page Size: ${hdr?.pageSize ?? 0}B | Total Pages: ${hdr?.totalPages ?? 0} | Freelist Pages: ${hdr?.totalFreelistPages ?? 0}`,
                `Tables (${tables.length}):`,
                ...tables.map(
                  (t) =>
                    `  - ${t.name}: ${t.rowCount} row(s), ${(t.columns ?? []).length} column(s)`,
                ),
              ];
              if (parsed.freelistSnippets && parsed.freelistSnippets.length > 0) {
                lines.push(`Freelist ASCII snippets (${parsed.freelistSnippets.length}):`);
                lines.push(...parsed.freelistSnippets.slice(0, 15).map((s) => `  ${s}`));
              }
              output = lines.join('\n');
              summary = `${tables.length} table(s), ${hdr?.totalFreelistPages ?? 0} freelist page(s)`;
            } else {
              status = 'nonzero';
              output = parsed.error || output;
            }
          } catch {
            // Keep raw stdout if JSON parsing fails
          }
        }
        conditionalChecks.push({
          id: 'sqlite-schema',
          label: 'SQLite 3 schema summary',
          tool: 'python3',
          category: 'sqlite',
          status,
          exitCode: res.exitCode,
          durationMs: res.durationMs,
          output,
          ...(res.stderr.trim() ? { errorOutput: res.stderr.trim() } : {}),
          summary,
        });
      }),
    );
  }

  if (domainTags.includes('document')) {
    const isPdf =
      detectedMime.includes('pdf') || metrics.magicSignature.includes('PDF') || ext === '.pdf';
    const isOffice = ['.docx', '.xlsx', '.pptx', '.odt'].includes(ext) ||
      detectedMime.includes('officedocument') ||
      detectedMime.includes('opendocument');

    if (isPdf) {
      conditionalTasks.push(
        Promise.all([
          safeExecFile('pdfinfo', ['--', absFile], { timeoutMs: config.docTimeoutMs }),
          safeExecFile('pdftotext', ['--', absFile, '-'], {
            timeoutMs: config.docTimeoutMs,
            maxBufferBytes: 1024 * 1024,
          }),
        ]).then(([infoRes, textRes]) => {
          conditionalChecks.push(
            mapExecToCheck('pdfinfo', 'pdfinfo metadata', 'pdfinfo', 'document', infoRes, {
              combineStderr: true,
              emptyPlaceholder: 'No PDF metadata returned.',
            }),
          );
          if (textRes.status === 'ok' && textRes.stdout.trim()) {
            extraIndicatorChunks.push(textRes.stdout.slice(0, 128_000));
          }
          conditionalChecks.push(
            mapExecToCheck('pdftotext', 'pdftotext extraction', 'pdftotext', 'document', textRes, {
              combineStderr: true,
              emptyPlaceholder: 'No extractable text layer found.',
            }),
          );
        }),
      );
    }

    if (isOffice) {
      conditionalTasks.push(
        safeExecFile('python3', [config.officeScriptPath], {
          stdin: JSON.stringify({ action: 'inspect', filePath: absFile }),
          timeoutMs: config.docTimeoutMs,
          maxBufferBytes: 2 * 1024 * 1024,
        }).then((res) => {
          if (res.status === 'not_installed') {
            conditionalChecks.push(
              mapExecToCheck('office-inspect', 'Office/ODT XML & macro summary', 'python3', 'document', res),
            );
            return;
          }
          let summary = 'Office inspection';
          let output = res.stdout;
          try {
            const parsed = JSON.parse(res.stdout) as {
              ok?: boolean;
              format?: string;
              entryCount?: number;
              metadata?: Record<string, string>;
              comments?: { author?: string; text?: string }[];
              trackedChanges?: { type?: string; text?: string }[];
              media?: { entryPath?: string }[];
              macros?: { entryPath?: string; suspiciousKeywords?: string[]; strings?: string[] }[];
              textPreview?: string;
              error?: string;
            };
            if (parsed.ok) {
              const metaPairs = Object.entries(parsed.metadata ?? {});
              const comments = parsed.comments ?? [];
              const changes = parsed.trackedChanges ?? [];
              const macros = parsed.macros ?? [];
              const media = parsed.media ?? [];
              summary = `${parsed.format ?? 'office'}: ${parsed.entryCount ?? 0} entries, ${comments.length} comment(s), ${macros.length} macro(s)`;
              const lines = [
                `Format: ${parsed.format ?? 'office'} | Entries: ${parsed.entryCount ?? 0}`,
                `Metadata (${metaPairs.length}):`,
                ...metaPairs.map(([k, v]) => `  ${k}: ${v}`),
                `Comments (${comments.length}):`,
                ...comments.slice(0, 20).map((c) => `  [${c.author || 'anon'}] ${c.text ?? ''}`),
                `Tracked Changes / Hidden (${changes.length}):`,
                ...changes.slice(0, 20).map((t) => `  [${t.type ?? 'change'}] ${t.text ?? ''}`),
                `Embedded Media (${media.length}): ${media.map((m) => m.entryPath).join(', ') || 'none'}`,
                `VBA Macros (${macros.length}): ${macros.map((m) => `${m.entryPath} [${(m.suspiciousKeywords ?? []).join(', ')}]`).join('; ') || 'none'}`,
              ];
              output = lines.join('\n');
              extraIndicatorChunks.push(
                output,
                parsed.textPreview ?? '',
                ...macros.flatMap((m) => m.strings ?? []),
              );
            } else if (parsed.error) {
              output = parsed.error;
            }
          } catch {
            // keep raw stdout
          }
          conditionalChecks.push({
            id: 'office-inspect',
            label: 'Office/ODT XML & macro summary',
            tool: 'python3',
            category: 'document',
            status: res.status,
            exitCode: res.exitCode,
            durationMs: res.durationMs,
            output,
            summary,
          });
        }),
      );
    }
  }

  if (domainTags.includes('binary')) {
    const isPyc =
      ext === '.pyc' ||
      metrics.magicSignature.includes('Python bytecode') ||
      fileDescription.toLowerCase().includes('byte-compiled');
    const isElf =
      metrics.magicSignature.includes('ELF') ||
      fileDescription.includes('ELF') ||
      ['.elf', '.so'].includes(ext);

    if (isPyc) {
      conditionalTasks.push(
        safeExecFile('python3', [config.pycScriptPath], {
          stdin: JSON.stringify({ filePath: absFile }),
          timeoutMs: config.binaryTimeoutMs,
          maxBufferBytes: 2 * 1024 * 1024,
        }).then((res) => {
          if (res.status === 'not_installed') {
            conditionalChecks.push(
              mapExecToCheck('pyc-disasm', 'Python .pyc static disassembly', 'python3', 'binary', res),
            );
            return;
          }
          let summary = 'pyc bytecode';
          let output = res.stdout;
          try {
            const parsed = JSON.parse(res.stdout) as {
              ok?: boolean;
              disassembled?: boolean;
              header?: { versionGuess?: string };
              constants?: string[];
              names?: string[];
              disassembly?: string;
              error?: string;
            };
            if (parsed.ok) {
              const consts = parsed.constants ?? [];
              summary = parsed.disassembled
                ? `${parsed.header?.versionGuess ?? 'pyc'}, ${consts.length} constant(s)`
                : parsed.header?.versionGuess ?? 'header only';
              output = [
                `Header: ${JSON.stringify(parsed.header ?? {})}`,
                `Names: ${(parsed.names ?? []).slice(0, 60).join(', ')}`,
                `Constants (${consts.length}):\n${consts.slice(0, 60).join('\n')}`,
                parsed.error ? `Note: ${parsed.error}` : '',
                parsed.disassembly ? `\n--- Disassembly ---\n${parsed.disassembly}` : '',
              ]
                .filter(Boolean)
                .join('\n');
              extraIndicatorChunks.push(consts.join('\n'));
            }
          } catch {
            // keep raw stdout
          }
          conditionalChecks.push({
            id: 'pyc-disasm',
            label: 'Python .pyc static disassembly',
            tool: 'python3',
            category: 'binary',
            status: res.status,
            exitCode: res.exitCode,
            durationMs: res.durationMs,
            output,
            summary,
          });
        }),
      );
    }

    if (isElf) {
      conditionalTasks.push(
        safeExecFile('readelf', ['-h', '--', absFile], { timeoutMs: config.binaryTimeoutMs }).then(
          (res) => {
            conditionalChecks.push(
              mapExecToCheck('readelf', 'readelf ELF header', 'readelf', 'binary', res, {
                combineStderr: true,
                emptyPlaceholder: 'No ELF header output.',
              }),
            );
          },
        ),
      );
    }
  }

  if (domainTags.includes('disk')) {
    const isCompressedOnly =
      ['GZIP stream', 'BZIP2 stream', 'XZ stream', 'Zstandard stream'].includes(
        metrics.magicSignature,
      );
    if (!isCompressedOnly) {
      conditionalTasks.push(
        safeExecFile('fls', ['-r', '-p', '--', absFile], {
          timeoutMs: config.diskTimeoutMs,
          maxBufferBytes: 1024 * 1024,
        }).then((res) => {
          const check = mapExecToCheck('fls-list', 'Sleuth Kit fls listing', 'fls', 'disk', res, {
            combineStderr: true,
            emptyPlaceholder: 'No filesystem directory entries parsed directly.',
          });
          if (res.status === 'ok') {
            const count = res.stdout.split(/\r?\n/).filter(Boolean).length;
            check.summary = `${count} filesystem entry(s)`;
          }
          conditionalChecks.push(check);
        }),
      );
    }
  }

  if (domainTags.includes('text')) {
    conditionalTasks.push(
      analyzeStructuredText(absFile, params.sanitizedName, detectedMime).then((analysis) => {
        extraIndicatorChunks.push(analysis.rawTextSample);
        conditionalChecks.push({
          id: 'text-structure',
          label: 'text / CSV / JSON & Base64 scan',
          tool: 'internal',
          category: 'text',
          status: 'ok',
          exitCode: 0,
          durationMs: 1,
          output: analysis.output,
          summary: analysis.summary,
        });
      }),
    );
  }

  await Promise.all(conditionalTasks);

  const indicatorCorpus = [
    stringsRes.stdout,
    exifRes.stdout,
    ...extraIndicatorChunks,
  ]
    .filter(Boolean)
    .join('\n');

  const indicators = extractIndicators(indicatorCorpus);
  const checks: TriageCheckResult[] = [
    fileCheck,
    exifCheck,
    xxdCheck,
    stringsCheck,
    binwalkCheck,
    ...conditionalChecks,
  ];

  return {
    jobId,
    createdAt: new Date().toISOString(),
    workspacePath: params.workspacePath,
    inputRelativePath: params.inputRelativePath,
    identity: {
      originalName: params.originalName,
      sanitizedName: params.sanitizedName,
      sizeBytes: metrics.sizeBytes,
      sha256: metrics.sha256,
      md5: metrics.md5,
      magicBytesHex: metrics.magicBytesHex,
      magicBytesAscii: metrics.magicBytesAscii,
      magicSignature: metrics.magicSignature,
      detectedMime,
      fileDescription,
      domainTags,
      magicMismatch,
    },
    entropy,
    indicators,
    checks,
    artifacts: initialArtifacts,
    carveHistory: [],
  };
}
