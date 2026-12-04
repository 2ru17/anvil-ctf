import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createWorkbenchServer } from '../src/app.ts';
import { parseHelpText } from '../src/cmdBuilder/helpParser.ts';
import { clearHelpCache } from '../src/cmdBuilder/helpService.ts';
import { config } from '../src/config.ts';
import { COMMAND_CATALOG } from '../../client/src/lib/commandCatalog.ts';
import {
  buildAutocompleteSuggestions,
  parseCommandLineToPipeline,
  quoteShellArg,
  serializePipeline,
} from '../../client/src/lib/commandPipeline.ts';

test('parseHelpText parses GNU, wrapped, dense find, dd key=VALUE, and ssh usage fallback', () => {
  const cutSample = `
Usage: cut OPTION... [FILE]...
  -b, --bytes=LIST
         select only these bytes
  -d, --delimiter=DELIM
         use DELIM instead of TAB for field delimiter
      --output-delimiter=STRING
         use STRING as the output delimiter
`;
  const cutParsed = parseHelpText(cutSample);
  assert.match(cutParsed.usage, /Usage: cut/);
  const bFlag = cutParsed.flags.find((f) => f.flag === '-b');
  assert.equal(bFlag?.long, '--bytes');
  assert.equal(bFlag?.takesValue, true);
  assert.equal(bFlag?.argHint, 'LIST');
  assert.match(bFlag?.description ?? '', /select only these bytes/);
  const outDelim = cutParsed.flags.find((f) => f.flag === '--output-delimiter');
  assert.equal(outDelim?.takesValue, true);
  assert.equal(outDelim?.attachWithEquals, true);
  assert.equal(outDelim?.argHint, 'STRING');

  const findSample = `
Usage: find [-H] [-L] [-P] [path...] [expression]

Tests (N can be +N or -N or N):
      -links N -lname PATTERN -mmin N -mtime N -name PATTERN -newer FILE
      -nouser -nogroup -path PATTERN -perm [-/]MODE -regex PATTERN
`;
  const findParsed = parseHelpText(findSample);
  assert.equal(findParsed.flags.find((f) => f.flag === '-name')?.argHint, 'PATTERN');
  assert.equal(findParsed.flags.find((f) => f.flag === '-name')?.takesValue, true);
  assert.equal(findParsed.flags.find((f) => f.flag === '-nouser')?.takesValue, false);
  assert.equal(findParsed.flags.find((f) => f.flag === '-perm')?.takesValue, true);

  const ddSample = `
Usage: dd [OPERAND]...
  bs=BYTES        read and write up to BYTES bytes at a time
  skip=N          skip N ibs-sized blocks at start of input
`;
  const ddParsed = parseHelpText(ddSample);
  assert.equal(ddParsed.flags.find((f) => f.flag === 'bs=')?.argHint, 'BYTES');
  assert.equal(ddParsed.flags.find((f) => f.flag === 'skip=')?.attachWithEquals, true);

  const sshSample = `
usage: ssh [-46AaCfGgKkMNnqsTtVvXxYy] [-i identity_file] [-p port] destination
`;
  const sshParsed = parseHelpText(sshSample);
  assert.equal(sshParsed.flags.find((f) => f.flag === '-i')?.takesValue, true);
  assert.equal(sshParsed.flags.find((f) => f.flag === '-i')?.argHint, 'identity_file');
  assert.equal(sshParsed.flags.find((f) => f.flag === '-p')?.argHint, 'port');
  assert.ok(sshParsed.flags.some((f) => f.flag === '-v' && !f.takesValue));
});

test('Client commandCatalog and commandPipeline serialize, parse, quote, and autocomplete', () => {
  const required = [
    'ls', 'cat', 'file', 'find', 'stat', 'tree', 'chmod', 'diff', 'wc', 'head', 'tail',
    'grep', 'sort', 'uniq', 'tr', 'cut', 'awk', 'sed', 'rev', 'tee', 'xargs',
    'base64', 'base32', 'xxd', 'hexdump', 'od', 'strings', 'tar', 'gzip', 'bzip2', 'xz', 'unzip', '7z', 'dd',
    'exiftool', 'binwalk', 'steghide', 'zsteg', 'pngcheck', 'sqlite3', 'fls', 'icat', 'pdfinfo', 'pdftotext', 'qpdf',
    'tshark', 'tcpdump', 'curl', 'nc', 'openssl', 'ssh', 'python3', 'john',
    'readelf', 'objdump', 'nm', 'upx', 'ldd',
  ];
  const names = new Set(COMMAND_CATALOG.map((c) => c.name));
  for (const name of required) {
    assert.ok(names.has(name), `Missing catalog command: ${name}`);
  }

  assert.equal(quoteShellArg('test.txt'), 'test.txt');
  assert.equal(quoteShellArg('hello world'), "'hello world'");
  assert.equal(quoteShellArg("it's"), "'it'\\''s'");

  const parsed = parseCommandLineToPipeline(
    "strings test.txt | grep -i 'flag{' | sort -u",
    {},
    'test.txt',
  );
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0]?.command, 'strings');
  assert.equal(parsed[0]?.useGlobalTarget, true);
  assert.equal(parsed[1]?.command, 'grep');
  assert.equal(parsed[1]?.chips[0]?.flag, '-i');
  assert.equal(parsed[1]?.chips[1]?.value, 'flag{');
  assert.equal(parsed[2]?.command, 'sort');
  assert.equal(parsed[2]?.chips[0]?.flag, '-u');

  const roundTrip = serializePipeline(parsed, 'test.txt');
  assert.equal(roundTrip, "strings test.txt | grep -i 'flag{' | sort -u");

  const acFlags = buildAutocompleteSuggestions({
    text: 'grep --reg',
    cursorPos: 'grep --reg'.length,
    liveFlagsByBinary: {
      grep: [{ flag: '-e', long: '--regexp', takesValue: true, argHint: 'PATTERNS', description: 'use PATTERNS' }],
    },
    cachedBinaries: [],
    jobFiles: [],
  });
  assert.ok(acFlags.items.some((i) => i.kind === 'flag' && i.label.includes('-e')));

  const acFiles = buildAutocompleteSuggestions({
    text: 'cat te',
    cursorPos: 'cat te'.length,
    liveFlagsByBinary: {},
    cachedBinaries: [],
    jobFiles: [
      { relativePath: 'input/test.txt', inputCwdPath: 'test.txt', bucket: 'input', name: 'test.txt', sizeBytes: 12 },
      { relativePath: 'extracted/flag.txt', inputCwdPath: '../extracted/flag.txt', bucket: 'extracted', name: 'flag.txt', sizeBytes: 24 },
    ],
  });
  assert.equal(acFiles.items[0]?.kind, 'file');
  assert.equal(acFiles.items[0]?.insertText, 'test.txt');
});

test('POST /api/cmd-builder/help, GET /api/cmd-builder/files/:jobId, and PTY input CWD', async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'anvil-cmdb-'));
  const previousRoot = config.triageRoot;
  config.triageRoot = root;
  clearHelpCache();

  const server = createWorkbenchServer();
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    config.triageRoot = previousRoot;
    clearHelpCache();
    await fs.rm(root, { recursive: true, force: true });
  });

  server.listen(0, config.host);
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (url, init) => fetch(origin + url, init);
  const foreign = { origin: 'https://example.invalid' };
  const { data: session } = await (await request('/api/bootstrap')).json();
  const headers = { 'X-Session-Token': session.sessionToken };

  await t.test('POST /api/cmd-builder/help enforces auth, origin, and binary validation', async () => {
    assert.equal(
      (
        await request('/api/cmd-builder/help', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ binary: 'grep' }),
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await request('/api/cmd-builder/help', {
          method: 'POST',
          headers: { ...headers, ...foreign, 'Content-Type': 'application/json' },
          body: JSON.stringify({ binary: 'grep' }),
        })
      ).status,
      403,
    );

    for (const badBinary of [';id', 'grep;id', '/bin/ls', '../ls', '--help', '.', '..', 'ls -la', '']) {
      const badRes = await request('/api/cmd-builder/help', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ binary: badBinary }),
      });
      assert.equal(badRes.status, 400, `Expected 400 for binary: ${JSON.stringify(badBinary)}`);
    }

    const missingRes = await request('/api/cmd-builder/help', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ binary: 'anvil_nonexistent_bin_999' }),
    });
    assert.equal(missingRes.status, 200);
    const missingData = (await missingRes.json()).data;
    assert.equal(missingData.status, 'not_installed');
    assert.equal(missingData.installed, false);
  });

  await t.test('POST /api/cmd-builder/help parses grep, cut, find and caches results', async () => {
    for (const bin of ['grep', 'cut', 'find']) {
      const res = await request('/api/cmd-builder/help', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ binary: bin }),
      });
      assert.equal(res.status, 200);
      const { data } = await res.json();
      assert.equal(data.binary, bin);
      assert.equal(data.installed, true);
      assert.equal(data.status, 'ok');
      assert.ok(data.flags.length >= 3, `Expected parsed flags for ${bin}`);
      assert.ok(data.rawHelp.length > 0);
    }

    const cachedRes = await request('/api/cmd-builder/help', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ binary: 'grep' }),
    });
    assert.equal(cachedRes.status, 200);
    assert.equal((await cachedRes.json()).data.cached, true);
  });

  const body = new FormData();
  body.set('file', new Blob(['alpha\nflag{cmd_builder_ok}\n']), 'test.txt');
  const upRes = await request('/api/triage/upload', { method: 'POST', headers, body });
  assert.equal(upRes.status, 201);
  const { data: job } = await upRes.json();

  // Add an extracted file + a symlink that must be excluded
  const extractedDir = path.join(root, job.jobId, 'extracted');
  await fs.mkdir(extractedDir, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(extractedDir, 'inner.txt'), 'secret\n', { mode: 0o600 });
  await fs.symlink('../job.json', path.join(root, job.jobId, 'input', 'escape_link'));

  await t.test('GET /api/cmd-builder/files/:jobId lists input/ and extracted/ safely', async () => {
    assert.equal((await request(`/api/cmd-builder/files/${job.jobId}`)).status, 401);
    assert.equal(
      (await request(`/api/cmd-builder/files/${job.jobId}`, { headers: { ...headers, ...foreign } })).status,
      403,
    );
    assert.equal((await request('/api/cmd-builder/files/bad!', { headers })).status, 400);
    assert.equal((await request('/api/cmd-builder/files/deadbeef1234', { headers })).status, 404);

    const res = await request(`/api/cmd-builder/files/${job.jobId}`, { headers });
    assert.equal(res.status, 200);
    const { data } = await res.json();
    assert.equal(data.primaryInputFile, 'test.txt');
    assert.ok(data.files.some((f) => f.relativePath === 'input/test.txt' && f.inputCwdPath === 'test.txt'));
    assert.ok(
      data.files.some(
        (f) => f.relativePath === 'extracted/inner.txt' && f.inputCwdPath === '../extracted/inner.txt',
      ),
    );
    assert.ok(!data.files.some((f) => f.name === 'escape_link' || f.name === 'job.json'));
  });

  await t.test('PTY WebSocket boots directly in <jobDir>/input and supports chdir targets', async () => {
    const wsUrl = `${origin.replace('http:', 'ws:')}/ws/terminal?jobId=${encodeURIComponent(job.jobId)}`;
    const socket = new WebSocket(wsUrl, ['anvil-terminal', session.sessionToken], { origin });
    const [readyFrame] = await once(socket, 'message');
    const ready = JSON.parse(readyFrame.toString('utf8'));
    assert.equal(ready.type, 'ready');
    assert.equal(ready.target, 'input');
    assert.equal(ready.cwd, path.join(root, job.jobId, 'input'));

    const waitForCwd = () =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for cwd message')), 2000);
        const handler = (raw) => {
          const msg = JSON.parse(raw.toString('utf8'));
          if (msg.type === 'cwd') {
            clearTimeout(timer);
            socket.off('message', handler);
            resolve(msg);
          }
        };
        socket.on('message', handler);
      });

    const pExt = waitForCwd();
    socket.send(JSON.stringify({ type: 'chdir', jobId: job.jobId, target: 'extracted' }));
    const extCwd = await pExt;
    assert.equal(extCwd.target, 'extracted');
    assert.equal(extCwd.cwd, path.join(root, job.jobId, 'extracted'));

    const pRoot = waitForCwd();
    socket.send(JSON.stringify({ type: 'chdir', jobId: job.jobId, target: 'root' }));
    const rootCwd = await pRoot;
    assert.equal(rootCwd.target, 'root');
    assert.equal(rootCwd.cwd, path.join(root, job.jobId));

    if (ready.mode === 'pty') {
      const pHome = waitForCwd();
      socket.send(JSON.stringify({ type: 'chdir', jobId: job.jobId, target: 'home' }));
      const homeCwd = await pHome;
      assert.equal(homeCwd.target, 'home');
      assert.equal(homeCwd.cwd, os.homedir());
    }

    socket.close();
    await once(socket, 'close');
  });
});
