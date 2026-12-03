import fs from 'node:fs/promises';
import { Router } from 'express';
import { BadRequestError, ForbiddenError } from '../errors.js';
import { safeExecFile } from '../exec/safeExec.js';
import { resolveContainedJobPath, terminalWorkspace } from '../security/pathContainment.js';

// Each command has a fixed read-only invocation. User operands are parsed separately.
const FILE_COMMANDS = new Map<string, readonly string[]>([
  ['cat', ['--']], ['head', ['--']], ['tail', ['--']], ['wc', ['--']],
  ['stat', ['--']], ['sha256sum', ['--']], ['md5sum', ['--']], ['base64', ['--']],
  ['file', ['--']], ['exiftool', ['--']], ['strings', ['--']], ['xxd', ['-l', '4096', '--']],
  ['binwalk', ['--']], ['binwalk3', ['--']], ['zsteg', ['--']], ['steghide', ['info', '-p', '']],
  ['tshark', ['-n', '-c', '100', '-r']], ['7z', ['l', '-p', '--']], ['unrar', ['l', '-p-', '--']],
  ['zbarimg', ['--quiet', '--']], ['sox', ['--i']], ['jq', ['.']],
  ['fls', ['-r', '-p', '--']], ['pdfinfo', ['--']], ['readelf', ['-h', '-S', '--']],
  ['nm', ['-D', '--']], ['pngcheck', ['-v']],
]);

const SHELL_META_RE = /[;|&$`><\r\n]/;

function tokenizeCommand(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (!ch) continue;

    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && i + 1 < input.length) {
        i += 1;
        current += input[i];
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }

  if (quote) {
    throw new BadRequestError('Unterminated quote in command');
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

async function fileOperand(operand: string | undefined, jobId: unknown, directories: boolean): Promise<string> {
  if (typeof jobId !== 'string' || !operand || operand.startsWith('-')) {
    throw new BadRequestError('Select a job and specify a relative artifact path');
  }
  const { targetPath, normalizedRelative } = await resolveContainedJobPath(jobId, operand, { requireExisting: true });
  if (!/^(input|extracted)(\/|$)/.test(normalizedRelative)) {
    throw new ForbiddenError('Use a path in input/ or extracted/');
  }
  const stat = await fs.stat(targetPath);
  if (!stat.isFile() && !(directories && stat.isDirectory())) throw new BadRequestError('Invalid artifact type');
  return targetPath;
}

async function readOnlyArgs(cmd: string, args: string[], jobId: unknown, cwd: string): Promise<string[]> {
  if (cmd === 'pwd' && args.length === 0) return [];
  if (cmd === 'ls') {
    const flags = /^-[alh]{1,3}$/.test(args[0] ?? '') ? args.shift() : undefined;
    if (args.length <= 1) {
      const dir = !args.length || args[0] === '.' ? cwd : await fileOperand(args[0], jobId, true);
      return [...(flags ? [flags] : []), '--', dir];
    }
  }
  if (cmd === 'grep' && args.length === 2) {
    return ['-F', '-e', args[0]!, '--', await fileOperand(args[1], jobId, false)];
  }
  if ((cmd === 'head' || cmd === 'tail') && args.length === 3 && args[0] === '-n' && /^\d{1,4}$/.test(args[1]!)) {
    return ['-n', args[1]!, '--', await fileOperand(args[2], jobId, false)];
  }
  const options = FILE_COMMANDS.get(cmd);
  if (options && args.length === 1) return [...options, await fileOperand(args[0], jobId, false)];
  throw new BadRequestError('Unsupported command or arguments. Type help for the supported forms.');
}

export const terminalExecRouter = Router();

terminalExecRouter.post('/exec', async (req, res, next) => {
  try {
    const body = req.body as { command?: unknown; jobId?: unknown } | undefined;
    const rawCommand = typeof body?.command === 'string' ? body.command.trim() : '';
    const rawJobId = body?.jobId;

    if (!rawCommand) {
      throw new BadRequestError('Command string is required');
    }
    if (rawCommand.length > 512) {
      throw new BadRequestError('Command exceeds maximum length (512 chars)');
    }
    if (rawCommand.includes('\0') || SHELL_META_RE.test(rawCommand)) {
      throw new ForbiddenError('Shell operators (|, ;, &, $, >, <, backticks) are disabled in safe-exec fallback mode');
    }

    const cwd = await terminalWorkspace(rawJobId);

    const tokens = tokenizeCommand(rawCommand);
    const cmd = tokens[0];
    if (!cmd) {
      throw new BadRequestError('Empty command');
    }

    if (cmd === 'help' && tokens.length === 1) {
      res.json({
        data: {
          command: rawCommand,
          cwd,
          status: 'ok',
          exitCode: 0,
          stdout: [
            'pwd | ls [-alh] [path] | grep TEXT FILE | head/tail [-n COUNT] FILE',
            `Single-file commands: ${Array.from(FILE_COMMANDS.keys()).sort().join(', ')}`,
            'Use paths under input/ and extracted/ in the selected job.',
          ].join('\n'),
          stderr: '',
          durationMs: 0,
          truncated: false,
        },
      });
      return;
    }

    const args = await readOnlyArgs(cmd, tokens.slice(1), rawJobId, cwd);
    const execResult = await safeExecFile(cmd, args, { cwd });
    res.json({
      data: {
        command: rawCommand,
        cwd,
        ...execResult,
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new BadRequestError('Artifact does not exist'));
      return;
    }
    next(err);
  }
});
