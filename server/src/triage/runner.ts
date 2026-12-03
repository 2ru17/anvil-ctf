import crypto from 'node:crypto';
import path from 'node:path';
import { config } from '../config.js';
import { safeExecFile, type SafeExecResult } from '../exec/safeExec.js';
import { resolveBinwalkBinary } from '../exec/toolRegistry.js';
import {
  analyzeStructuredText,
  computeByteEntropy,
  computeFileMetrics,
  detectDomainTags,
  detectMagicMismatch,
  extractIndicators,
} from './analyzers.js';
import { parseBinwalk3Json } from './binwalkParser.js';
import type { CheckCategory, TriageCheckResult, TriageJob } from './types.js';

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

  const domainTags = detectDomainTags(detectedMime, metrics.magicSignature, params.sanitizedName);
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

  if (domainTags.includes('image')) {
    const isPngOrBmp =
      detectedMime.includes('png') ||
      detectedMime.includes('bmp') ||
      metrics.magicSignature.includes('PNG') ||
      metrics.magicSignature.includes('BMP') ||
      ['.png', '.bmp'].includes(ext);

    const isSteghideCarrier =
      detectedMime.includes('jpeg') ||
      detectedMime.includes('bmp') ||
      metrics.magicSignature.includes('JPEG') ||
      metrics.magicSignature.includes('BMP') ||
      ['.jpg', '.jpeg', '.bmp'].includes(ext);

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

    if (isSteghideCarrier) {
      conditionalTasks.push(
        safeExecFile('steghide', ['info', '-p', '', absFile]).then((res) => {
          const check = mapExecToCheck('steghide', 'steghide info', 'steghide', 'image', res, {
            combineStderr: true,
            emptyPlaceholder: 'No steghide info returned.',
          });
          if (check.status === 'nonzero' && check.output.toLowerCase().includes('could not extract')) {
            check.summary = 'no embedded data (empty passphrase)';
          }
          conditionalChecks.push(check);
        }),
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

  let extraIndicatorSource = '';
  if (domainTags.includes('text')) {
    conditionalTasks.push(
      analyzeStructuredText(absFile, params.sanitizedName, detectedMime).then((analysis) => {
        extraIndicatorSource = analysis.rawTextSample;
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
    extraIndicatorSource,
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
    artifacts: [],
    carveHistory: [],
  };
}
