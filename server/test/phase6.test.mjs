import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFile as execFileCb } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { createWorkbenchServer } from '../src/app.ts';
import { config } from '../src/config.ts';
import { probeAllTools } from '../src/exec/toolRegistry.ts';
import { ensureTriageRoot } from '../src/security/pathContainment.ts';
import {
  atbashTransform,
  attackVigenere,
  breakRepeatingKeyXor,
  bruteAffine,
  bruteCaesar,
  bruteRailFence,
  bruteSingleByteXor,
  caesarShift,
  cribDragXor,
  estimateXorKeyLengths,
  vigenereEncrypt,
} from '../../client/src/lib/classicalCrypto.ts';
import { exportHandoffJson, createEmptyHandoffNotes, parseImportedHandoffJson } from '../../client/src/lib/handoffNotes.ts';
import { crackJwtHmac } from '../../client/src/lib/jwtCracker.ts';
import { analyzeLogs } from '../../client/src/lib/logAnalyzer.ts';
import { unwrapOnion } from '../../client/src/lib/onionDecoder.ts';

const execFile = promisify(execFileCb);

function buildBlankBmp(width = 64, height = 64) {
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowStride * height;
  const totalSize = 54 + pixelBytes;
  const buf = Buffer.alloc(totalSize, 0x7f);
  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(totalSize, 2);
  buf.writeUInt32LE(0, 6);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(0, 30);
  buf.writeUInt32LE(pixelBytes, 34);
  return buf;
}

test('Phase 6 endpoint security boundaries and graceful degradation', async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'anvil-p6-sec-'));
  const previousRoot = config.triageRoot;
  const previousPath = process.env.PATH;
  config.triageRoot = root;
  process.env.PATH = root;
  await probeAllTools(true);

  const server = createWorkbenchServer();
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    config.triageRoot = previousRoot;
    process.env.PATH = previousPath;
    await probeAllTools(true);
    await fs.rm(root, { recursive: true, force: true });
  });

  server.listen(0, config.host);
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (url, init) => fetch(origin + url, init);
  const foreign = { origin: 'https://example.invalid' };
  const { data: session } = await (await request('/api/bootstrap')).json();
  const headers = { 'X-Session-Token': session.sessionToken };

  const uploadBody = new FormData();
  uploadBody.set('file', new Blob(['# comment token_alpha_seed\nflag{test_seed}']), 'my_challenge_file.txt');
  const uploadRes = await request('/api/triage/upload', {
    method: 'POST',
    headers,
    body: uploadBody,
  });
  assert.equal(uploadRes.status, 201);
  const { data: job } = await uploadRes.json();

  await t.test('RSA endpoint enforces auth/origin/validation and degrades without python3', async () => {
    assert.equal(
      (
        await request('/api/crypto/rsa-attack', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ n: '3233', e: '17', c: '2790' }),
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await request('/api/crypto/rsa-attack', {
          method: 'POST',
          headers: { ...headers, ...foreign, 'Content-Type': 'application/json' },
          body: JSON.stringify({ n: '3233', e: '17', c: '2790' }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await request('/api/crypto/rsa-attack', {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ n: 'bad_int', e: '17', c: '2790' }),
        })
      ).status,
      400,
    );
    const noPyRes = await request('/api/crypto/rsa-attack', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ n: '3233', e: '17', c: '2790' }),
    });
    assert.equal(noPyRes.status, 200);
    const { data } = await noPyRes.json();
    assert.equal(data.installed, false);
  });

  await t.test('Wordlist endpoints enforce auth/origin and harvest job seeds', async () => {
    assert.equal((await request('/api/triage/wordlist/mini')).status, 401);
    assert.equal(
      (await request(`/api/triage/${job.jobId}/wordlist`, { method: 'POST', headers: foreign })).status,
      403,
    );

    const miniRes = await request('/api/triage/wordlist/mini', { headers });
    assert.equal(miniRes.status, 200);
    const { data: miniData } = await miniRes.json();
    assert.ok(miniData.miniCount >= 5000 && miniData.miniCount <= 10000);

    const jobWlRes = await request(`/api/triage/${job.jobId}/wordlist`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ includeMini: true, includePermutations: true }),
    });
    assert.equal(jobWlRes.status, 200);
    const { data: jobWl } = await jobWlRes.json();
    assert.ok(jobWl.jobSeedCount > 0);
    assert.ok(jobWl.candidates.includes('my_challenge_file'));
    assert.ok(jobWl.candidates.includes('test_seed'));
  });

  await t.test('Archive & steghide probe endpoints enforce boundaries and degrade cleanly', async () => {
    assert.equal(
      (await request(`/api/archive/${job.jobId}/probe`, { method: 'POST', headers: foreign, body: '{}' })).status,
      403,
    );
    assert.equal(
      (
        await request(`/api/archive/${job.jobId}/steghide-probe`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ relativePath: '../job.json' }),
        })
      ).status,
      400,
    );
    const probeRes = await request(`/api/archive/${job.jobId}/probe`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(probeRes.status, 200);
    assert.equal((await probeRes.json()).data.installed, false);

    const stegoRes = await request(`/api/archive/${job.jobId}/steghide-probe`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(stegoRes.status, 200);
    assert.equal((await stegoRes.json()).data.installed, false);
  });

  await t.test('SQLite endpoints enforce boundaries and validate SQLite magic bytes', async () => {
    assert.equal((await request(`/api/sqlite/${job.jobId}/schema`)).status, 401);
    assert.equal(
      (await request(`/api/sqlite/${job.jobId}/schema`, { headers: { ...headers, ...foreign } })).status,
      403,
    );
    assert.equal(
      (await request(`/api/sqlite/${job.jobId}/schema?relativePath=job.json`, { headers })).status,
      403,
    );
    assert.equal(
      (await request(`/api/sqlite/${job.jobId}/schema`, { headers })).status,
      400,
    );
  });

  await t.test('Handoff notes endpoints enforce boundaries and stay blocked from /files/*', async () => {
    assert.equal((await request(`/api/triage/${job.jobId}/notes`)).status, 401);
    assert.equal(
      (await request(`/api/triage/${job.jobId}/notes`, { headers: { ...headers, ...foreign } })).status,
      403,
    );
    const emptyGet = await request(`/api/triage/${job.jobId}/notes`, { headers });
    assert.equal(emptyGet.status, 200);
    assert.equal((await emptyGet.json()).data, null);

    const badPut = await request(`/api/triage/${job.jobId}/notes`, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'bogus_status' }),
    });
    assert.equal(badPut.status, 400);

    const okPut = await request(`/api/triage/${job.jobId}/notes`, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'stuck',
        foundFlags: ['flag{partial}'],
        testedPasswords: ['hunter2'],
        deadEnds: ['XOR key 0x42'],
        freeformNotes: 'Check offset 0x200 next.',
      }),
    });
    assert.equal(okPut.status, 200);
    const saved = (await okPut.json()).data;
    assert.equal(saved.status, 'stuck');
    assert.deepEqual(saved.foundFlags, ['flag{partial}']);

    const getBack = await request(`/api/triage/${job.jobId}/notes`, { headers });
    assert.equal(getBack.status, 200);
    assert.equal((await getBack.json()).data.freeformNotes, 'Check offset 0x200 next.');

    // notes.json must never be served through /files/*
    assert.equal(
      (await request(`/api/triage/${job.jobId}/files/notes.json`, { headers })).status,
      403,
    );
  });
});

test('RSA solver API & Python engine attacks + SQLite read-only + probes', async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'anvil-p6-live-'));
  const previousRoot = config.triageRoot;
  config.triageRoot = root;
  await probeAllTools(true);

  const server = createWorkbenchServer();
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    config.triageRoot = previousRoot;
    await fs.rm(root, { recursive: true, force: true });
  });

  server.listen(0, config.host);
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (url, init) => fetch(origin + url, init);
  const { data: session } = await (await request('/api/bootstrap')).json();
  const headers = { 'X-Session-Token': session.sessionToken };

  const callRsa = async (payload) => {
    const res = await request('/api/crypto/rsa-attack', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(res.status, 200);
    return (await res.json()).data;
  };

  await t.test('RSA attacks: direct (p,q & dp), low-e, Wiener, Fermat, trial, Pollard rho, common modulus', async () => {
    // 1. Direct p, q
    const directRes = await callRsa({
      p: '0x35',
      q: '0x3d',
      e: '17',
      c: '2790',
      attack: 'direct',
    });
    assert.equal(directRes.solved, true);
    assert.equal(directRes.plaintext.mDecimal, '65');

    // 2. Direct dp recovery: n=3233, e=17, d=2753, p=61 -> dp = 2753 mod 60 = 53
    const dpRes = await callRsa({
      n: '3233',
      e: '17',
      c: '2790',
      dp: '53',
      attack: 'direct',
    });
    assert.equal(dpRes.solved, true);
    assert.equal(dpRes.plaintext.mDecimal, '65');

    // 3. Low e (k=0 and k=1 wrap)
    const msgInt = BigInt('0x' + Buffer.from('flag{low_e}').toString('hex'));
    const bigN = (1n << 512n) + 99n;
    const c0 = msgInt ** 3n;
    const lowERes0 = await callRsa({
      n: bigN.toString(),
      e: '3',
      c: c0.toString(),
      attack: 'low_e',
    });
    assert.equal(lowERes0.solved, true);
    assert.equal(lowERes0.plaintext.utf8Preview, 'flag{low_e}');

    // k=1 wrap: small modulus < m^3 < 2*smallMod
    const smallMod = c0 - 17n;
    const c1 = c0 % smallMod;
    const lowERes1 = await callRsa({
      n: smallMod.toString(),
      e: '3',
      c: c1.toString(),
      attack: 'low_e',
    });
    assert.equal(lowERes1.solved, true);
    assert.equal(lowERes1.plaintext.mDecimal, msgInt.toString());

    // 4. Wiener small d (classic textbook parameters p=379, q=239, d=5, e=17993 -> n=90581)
    // phi = 378*238 = 89964; 5 * 17993 = 89965 = 1 mod phi
    const mW = 4242n;
    const cW = mW ** 17993n % 90581n;
    const wienerRes = await callRsa({
      n: '90581',
      e: '17993',
      c: cW.toString(),
      attack: 'wiener',
    });
    assert.equal(wienerRes.solved, true);
    assert.equal(wienerRes.plaintext.mDecimal, '4242');
    assert.equal(wienerRes.recoveredFactors.d, '5');

    // 5. Fermat close primes: p = 1000000007, q = 1000000009
    const pF = 1000000007n;
    const qF = 1000000009n;
    const nF = pF * qF;
    const mF = BigInt('0x' + Buffer.from('flag').toString('hex'));
    let cF = 1n;
    let base = mF % nF;
    let exp = 65537n;
    while (exp > 0n) {
      if (exp & 1n) cF = (cF * base) % nF;
      base = (base * base) % nF;
      exp >>= 1n;
    }
    const fermatRes = await callRsa({
      n: nF.toString(),
      e: '65537',
      c: cF.toString(),
      attack: 'fermat',
    });
    assert.equal(fermatRes.solved, true);
    assert.equal(fermatRes.plaintext.utf8Preview, 'flag');

    // 6. Pollard rho (primes > 100,000 so trial division wouldn't trivially win, tested explicitly)
    const pR = 104729n;
    const qR = 1299709n;
    const nR = pR * qR;
    const mR = 987654321n;
    let cR = 1n;
    let bR = mR % nR;
    let eR = 65537n;
    while (eR > 0n) {
      if (eR & 1n) cR = (cR * bR) % nR;
      bR = (bR * bR) % nR;
      eR >>= 1n;
    }
    const rhoRes = await callRsa({
      n: nR.toString(),
      e: '65537',
      c: cR.toString(),
      attack: 'pollard_rho',
    });
    assert.equal(rhoRes.solved, true);
    assert.equal(rhoRes.plaintext.mDecimal, '987654321');

    // 7. Common modulus (n=3233, e1=17, c1=2790, e2=23, c2=65^23 mod 3233 = 1320)
    const cmRes = await callRsa({
      n: '3233',
      e: '17',
      c: '2790',
      e2: '23',
      c2: '1320',
      attack: 'common_modulus',
    });
    assert.equal(cmRes.solved, true);
    assert.equal(cmRes.plaintext.mDecimal, '65');

    // 8. Pure stdlib fallback when pycryptodome is unavailable
    const { stdout: stdlibOut } = await execFile('python3', [
      '-c',
      [
        'import io, runpy, sys',
        "sys.meta_path.insert(0, type('B', (), {'find_spec': lambda s, n, p, t=None: (_ for _ in ()).throw(ImportError()) if n.startswith('Crypto') else None})())",
        'sys.stdin = io.StringIO(\'{"n":"3233","e":"17","c":"2790"}\')',
        `runpy.run_path(${JSON.stringify(config.rsaScriptPath)}, run_name='__main__')`,
      ].join('; '),
    ]);
    const stdlibParsed = JSON.parse(stdlibOut);
    assert.equal(stdlibParsed.usedPycryptodome, false);
    assert.equal(stdlibParsed.solved, true);
    assert.equal(stdlibParsed.plaintext.mDecimal, '65');
  });

  await t.test('SQLite read-only mode inspects schema, searches flags, and blocks mutations', async () => {
    const dbPath = path.join(root, 'evidence.sqlite');
    await execFile('python3', [
      '-c',
      `
import sqlite3
conn = sqlite3.connect(${JSON.stringify(dbPath)})
conn.execute("CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, note TEXT, raw_blob BLOB)")
conn.execute("INSERT INTO users VALUES (1, 'alice', 'flag{sqlite_readonly_ok}', X'deadbeef')")
conn.execute("INSERT INTO users VALUES (2, 'bob', 'normal row', X'0011')")
conn.execute("CREATE TABLE temp_del (secret TEXT)")
for i in range(40):
    conn.execute("INSERT INTO temp_del VALUES (?)", (f"deleted_freelist_secret_{i}_" + "x"*80,))
conn.commit()
conn.execute("DELETE FROM temp_del")
conn.commit()
conn.close()
`,
    ]);

    const dbBytes = await fs.readFile(dbPath);
    const shaBefore = crypto.createHash('sha256').update(dbBytes).digest('hex');

    const up = new FormData();
    up.set('file', new Blob([dbBytes]), 'evidence.sqlite');
    const upRes = await request('/api/triage/upload', { method: 'POST', headers, body: up });
    assert.equal(upRes.status, 201);
    const { data: dbJob } = await upRes.json();

    assert.ok(dbJob.identity.domainTags.includes('sqlite'));
    assert.ok(dbJob.checks.some((c) => c.id === 'sqlite-schema' && c.status === 'ok'));

    const schemaRes = await request(`/api/sqlite/${dbJob.jobId}/schema`, { headers });
    assert.equal(schemaRes.status, 200);
    const schema = (await schemaRes.json()).data;
    assert.equal(schema.installed, true);
    assert.ok(schema.tables.some((tbl) => tbl.name === 'users' && tbl.rowCount === 2));

    const queryRes = await request(`/api/sqlite/${dbJob.jobId}/query`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql: 'SELECT id, username, raw_blob FROM users ORDER BY id', limit: 1 }),
    });
    assert.equal(queryRes.status, 200);
    const qData = (await queryRes.json()).data;
    assert.equal(qData.rowCount, 1);
    assert.equal(qData.truncated, true);
    assert.equal(qData.rows[0][1], 'alice');
    assert.equal(qData.rows[0][2].__blob, true);
    assert.equal(qData.rows[0][2].hexPreview, 'deadbeef');

    // Reject write/DDL/pragma/attach/stacked statements
    for (const badSql of [
      "ATTACH DATABASE '/tmp/anvil_evil.db' AS evil",
      "/* comment */ ATTACH DATABASE '/tmp/anvil_evil2.db' AS evil2",
      'DELETE FROM users',
      'DROP TABLE users',
      "INSERT INTO users VALUES (9, 'mallory', 'x', NULL)",
      'UPDATE users SET username = "eve"',
      'PRAGMA journal_mode = WAL',
      'PRAGMA writable_schema = ON',
      'SELECT 1; DROP TABLE users',
    ]) {
      const badRes = await request(`/api/sqlite/${dbJob.jobId}/query`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sql: badSql }),
      });
      assert.equal(badRes.status, 400, `Expected 400 for query: ${badSql}`);
    }

    // Valid WITH CTE read-only query succeeds
    const cteRes = await request(`/api/sqlite/${dbJob.jobId}/query`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql: 'WITH names AS (SELECT username FROM users) SELECT * FROM names ORDER BY username' }),
    });
    assert.equal(cteRes.status, 200);
    assert.deepEqual((await cteRes.json()).data.rows, [['alice'], ['bob']]);

    // Verify DB file inside job workspace was never mutated
    const storedDbPath = path.join(root, dbJob.jobId, 'input', 'evidence.sqlite');
    const shaAfter = crypto.createHash('sha256').update(await fs.readFile(storedDbPath)).digest('hex');
    assert.equal(shaAfter, shaBefore);

    const searchRes = await request(`/api/sqlite/${dbJob.jobId}/search`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'flags' }),
    });
    assert.equal(searchRes.status, 200);
    const sData = (await searchRes.json()).data;
    assert.ok(sData.matches.some((m) => m.value === 'flag{sqlite_readonly_ok}'));
  });

  await t.test('Archive probe (7z) & steghide probe crack job-seeded passwords when installed', async () => {
    const tools = await probeAllTools(false);
    const has7z = tools.find((tool) => tool.name === '7z')?.installed ?? false;
    const hasSteghide = tools.find((tool) => tool.name === 'steghide')?.installed ?? false;

    if (has7z) {
      const secretTxt = path.join(root, 'secret.txt');
      const zipPath = path.join(root, 'vault_alpha_case.zip');
      await fs.writeFile(secretTxt, 'flag{zip_probed_ok}');
      await execFile('7z', ['a', '-tzip', '-pvault_alpha_case', zipPath, secretTxt]);

      const up = new FormData();
      up.set('file', new Blob([await fs.readFile(zipPath)]), 'vault_alpha_case.zip');
      const upRes = await request('/api/triage/upload', { method: 'POST', headers, body: up });
      assert.equal(upRes.status, 201);
      const { data: zipJob } = await upRes.json();

      const probeRes = await request(`/api/archive/${zipJob.jobId}/probe`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ useJobWordlist: true, includeMini: false, maxAttempts: 50 }),
      });
      assert.equal(probeRes.status, 200);
      const pData = (await probeRes.json()).data;
      assert.equal(pData.installed, true);
      assert.equal(pData.found, true);
      assert.equal(pData.matchedPassword, 'vault_alpha_case');
    }

    if (hasSteghide) {
      const bmpPath = path.join(root, 'stego_carrier.bmp');
      const embedPath = path.join(root, 'hidden.txt');
      await fs.writeFile(bmpPath, buildBlankBmp(64, 64));
      await fs.writeFile(embedPath, 'flag{steghide_probed_ok}');
      await execFile('steghide', [
        'embed',
        '-cf',
        bmpPath,
        '-ef',
        embedPath,
        '-p',
        'stego_carrier',
        '-f',
        '-q',
      ]);

      const up = new FormData();
      up.set('file', new Blob([await fs.readFile(bmpPath)]), 'stego_carrier.bmp');
      const upRes = await request('/api/triage/upload', { method: 'POST', headers, body: up });
      assert.equal(upRes.status, 201);
      const { data: bmpJob } = await upRes.json();

      const stegoRes = await request(`/api/archive/${bmpJob.jobId}/steghide-probe`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'wordlist',
          useJobWordlist: true,
          includeMini: false,
          maxAttempts: 50,
        }),
      });
      assert.equal(stegoRes.status, 200);
      const sData = (await stegoRes.json()).data;
      assert.equal(sData.installed, true);
      assert.equal(sData.found, true);
      assert.equal(sData.matchedPassword, 'stego_carrier');
      assert.ok(sData.extractedFiles.length >= 1);
    }
  });
});

test('Client-side Onion decoder, classical crypto, JWT cracker, log analyzer, and handoff notes', async () => {
  // 1. Onion decoder: Base64URL(Gzip(Base64(Hex(URL("flag{onion_layers}")))))
  const urlEnc = encodeURIComponent('flag{onion_layers}');
  const hexEnc = Buffer.from(urlEnc, 'utf8').toString('hex');
  const b64Enc = Buffer.from(hexEnc, 'utf8').toString('base64');
  const gzBytes = zlib.gzipSync(Buffer.from(b64Enc, 'utf8'));
  const b64Url = gzBytes
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  const onionRes = await unwrapOnion(b64Url, { maxDepth: 20 });
  assert.equal(onionRes.finalText, 'flag{onion_layers}');
  assert.ok(onionRes.steps.length >= 4);

  // Zlib + Binary + Octal + Base32 + ASCII85 + Base85(RFC1924) + PNG magic-byte stop
  const zlibWrapped = zlib.deflateSync(Buffer.from('flag{zlib_ok}', 'utf8'));
  const zlibRes = await unwrapOnion(new Uint8Array(zlibWrapped), { maxDepth: 10 });
  assert.equal(zlibRes.finalText, 'flag{zlib_ok}');

  const binText = Array.from(Buffer.from('flag{bin_ok}'), (b) => b.toString(2).padStart(8, '0')).join(' ');
  assert.equal((await unwrapOnion(binText)).finalText, 'flag{bin_ok}');

  const octText = Array.from(Buffer.from('flag{oct_ok}'), (b) => b.toString(8).padStart(3, '0')).join(' ');
  assert.equal((await unwrapOnion(octText)).finalText, 'flag{oct_ok}');

  const encodeBase32 = (buf) => {
    const alph = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = 0;
    let val = 0;
    let out = '';
    for (const byte of buf) {
      val = (val << 8) | byte;
      bits += 8;
      while (bits >= 5) {
        out += alph[(val >>> (bits - 5)) & 31];
        bits -= 5;
      }
    }
    if (bits > 0) out += alph[(val << (5 - bits)) & 31];
    while (out.length % 8 !== 0) out += '=';
    return out;
  };
  const b32Text = encodeBase32(Buffer.from('flag{b32_ok}', 'utf8'));
  assert.equal((await unwrapOnion(b32Text)).finalText, 'flag{b32_ok}');

  const encode85 = (buf, alphabet, wrapAdobe) => {
    let out = wrapAdobe ? '<~' : '';
    for (let i = 0; i < buf.length; i += 4) {
      const chunk = buf.subarray(i, Math.min(i + 4, buf.length));
      const pad = 4 - chunk.length;
      let val = 0;
      for (let j = 0; j < 4; j += 1) {
        val = val * 256 + (j < chunk.length ? chunk[j] : 0);
      }
      const digits = [];
      for (let d = 0; d < 5; d += 1) {
        digits.unshift(alphabet[val % 85]);
        val = Math.floor(val / 85);
      }
      out += digits.slice(0, 5 - pad).join('');
    }
    return wrapAdobe ? `${out}~>` : out;
  };
  const ascii85Alph = Array.from({ length: 85 }, (_, i) => String.fromCharCode(33 + i)).join('');
  const rfc1924Alph = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;<=>?@^_`{|}~';
  const a85Text = encode85(Buffer.from('flag{a85_ok}', 'utf8'), ascii85Alph, true);
  assert.equal((await unwrapOnion(a85Text)).finalText, 'flag{a85_ok}');
  const b85Text = encode85(Buffer.from('flag{b85_ok}', 'utf8'), rfc1924Alph, false);
  assert.equal((await unwrapOnion(b85Text)).finalText, 'flag{b85_ok}');

  const pngMagicB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]).toString('base64');
  const pngOnion = await unwrapOnion(pngMagicB64);
  assert.equal(pngOnion.stoppedReason, 'magic_detected');
  assert.equal(pngOnion.finalMagic?.extension, 'png');

  // 2. XOR (single-byte, repeating-key, crib-drag)
  const sampleMsg = 'The quick brown fox jumps over the lazy dog and finds flag{xor_cracked}!';
  const sbCipher = Uint8Array.from(Buffer.from(sampleMsg), (b) => b ^ 0x5a);
  const sbTop = bruteSingleByteXor(sbCipher)[0];
  assert.equal(sbTop?.key, 0x5a);
  assert.equal(sbTop?.plaintext, sampleMsg);

  const repKey = Buffer.from('KEY');
  const repCipher = Uint8Array.from(
    Buffer.from(sampleMsg + ' ' + sampleMsg),
    (b, idx) => b ^ repKey[idx % repKey.length],
  );
  const kLens = estimateXorKeyLengths(repCipher, 2, 12);
  assert.ok(kLens.slice(0, 3).some((k) => k.keyLength === 3));
  const repBreak = breakRepeatingKeyXor(repCipher, 3);
  assert.equal(repBreak.keyAscii, 'KEY');

  const cribHits = cribDragXor(repCipher, 'flag{', 3);
  assert.ok(cribHits.some((h) => h.inferredFullKeyAscii === 'KEY'));

  // 3. Caesar, Vigenere, Atbash, Rail Fence, Affine
  const plainEng = 'attack at dawn and meet near the old lighthouse tower by midnight';
  const caesarCt = caesarShift(plainEng, 7);
  const caesarTop = bruteCaesar(caesarCt)[0];
  assert.equal(caesarTop?.plaintext, plainEng);

  const vigCt = vigenereEncrypt(plainEng + ' ' + plainEng, 'CTF');
  const vigTop = attackVigenere(vigCt, 3)[0];
  assert.equal(vigTop?.key, 'CTF');

  assert.equal(atbashTransform(atbashTransform('Hello Flag 123!')), 'Hello Flag 123!');

  // 3-rail fence encrypt helper for roundtrip test
  const rfPlain = 'WEAREDISCOVEREDFLEEATONCE';
  const rails = [[], [], []];
  let r = 0;
  let dir = 1;
  for (const ch of rfPlain) {
    rails[r].push(ch);
    if (r === 0) dir = 1;
    else if (r === 2) dir = -1;
    r += dir;
  }
  const rfCipher = rails.flat().join('');
  assert.ok(bruteRailFence(rfCipher, 2, 10).some((c) => c.rails === 3 && c.plaintext === rfPlain));

  const affPlain = 'this is an affine cipher test message';
  const affCipher = affPlain.replace(/[a-z]/g, (ch) =>
    String.fromCharCode(((5 * (ch.charCodeAt(0) - 97) + 8) % 26) + 97),
  );
  const affTop = bruteAffine(affCipher)[0];
  assert.equal(affTop?.a, 5);
  assert.equal(affTop?.b, 8);
  assert.equal(affTop?.plaintext, affPlain);

  // 4. WebCrypto HS256 JWT cracker
  const hdrB64 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payB64 = Buffer.from(JSON.stringify({ sub: '1337', role: 'admin' })).toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', 'supersecret')
    .update(`${hdrB64}.${payB64}`)
    .digest('base64url');
  const jwt = `${hdrB64}.${payB64}.${sigB64}`;
  const jwtRes = await crackJwtHmac(jwt, ['wrong1', 'wrong2', 'supersecret', 'wrong3']);
  assert.equal(jwtRes.found, true);
  assert.equal(jwtRes.secret, 'supersecret');

  // 5. Log analyzer
  const sampleLogs = [
    '10.0.0.5 - - [03/Dec/2026:10:00:01 +0000] "GET /login?user=admin\'%20OR%201=1-- HTTP/1.1" 200 512 "-" "sqlmap/1.8"',
    '10.0.0.5 - - [03/Dec/2026:10:00:02 +0000] "GET /download?file=../../etc/passwd HTTP/1.1" 403 128 "-" "curl/8.0"',
    '10.0.0.5 - - [03/Dec/2026:10:00:03 +0000] "GET /render?name={{7*7}} HTTP/1.1" 403 128 "-" "curl/8.0"',
    '10.0.0.5 - - [03/Dec/2026:10:00:03 +0000] "GET /ping?host=127.0.0.1;cat%20/etc/passwd HTTP/1.1" 403 128 "-" "curl/8.0"',
    '10.0.0.5 - - [03/Dec/2026:10:00:04 +0000] "GET /secret HTTP/1.1" 401 64 "-" "curl/8.0"',
    '10.0.0.5 - - [03/Dec/2026:10:00:05 +0000] "GET /secret HTTP/1.1" 401 64 "-" "curl/8.0"',
    '10.0.0.5 - - [03/Dec/2026:10:00:06 +0000] "GET /secret?p=ZmxhZ3tsb2dfb2t9 HTTP/1.1" 401 64 "-" "curl/8.0"',
    'Dec  3 10:01:01 host sshd[101]: Failed password for invalid user admin from 192.168.1.99 port 2222 ssh2',
    'Dec  3 10:01:02 host sshd[101]: Failed password for invalid user admin from 192.168.1.99 port 2223 ssh2',
    'Dec  3 10:01:03 host sshd[101]: Failed password for invalid user admin from 192.168.1.99 port 2224 ssh2',
    'Dec  3 10:01:04 host sshd[101]: Failed password for invalid user admin from 192.168.1.99 port 2225 ssh2',
    'Dec  3 10:01:05 host sshd[101]: Failed password for invalid user admin from 192.168.1.99 port 2226 ssh2',
  ].join('\n');
  const logReport = analyzeLogs(sampleLogs);
  assert.ok(logReport.anomalyCounts.sqli >= 1);
  assert.ok(logReport.anomalyCounts.lfi >= 1);
  assert.ok(logReport.anomalyCounts.ssti >= 1);
  assert.ok(logReport.anomalyCounts.cmdi >= 1);
  assert.ok(logReport.anomalyCounts.base64_payload >= 1);
  assert.ok(logReport.anomalyCounts.flag_hit >= 1);
  assert.ok(logReport.spikeAlerts.some((a) => a.kind === 'status_spike' && a.ip === '10.0.0.5'));
  assert.ok(logReport.spikeAlerts.some((a) => a.kind === 'auth_bruteforce' && a.ip === '192.168.1.99'));

  // 6. Handoff JSON export / import
  const notes = createEmptyHandoffNotes('abcdef1234567890', 'chall.bin');
  notes.status = 'in_progress';
  notes.foundFlags.push('flag{abc}');
  const exported = exportHandoffJson(notes);
  const reimported = parseImportedHandoffJson(exported, 'newjob1234567890', 'chall.bin');
  assert.equal(reimported.status, 'in_progress');
  assert.deepEqual(reimported.foundFlags, ['flag{abc}']);
  assert.equal(reimported.jobId, 'newjob1234567890');
  assert.throws(() => parseImportedHandoffJson('{"status":"invalid"}', 'newjob1234567890'));
});

test('Per-UID triage root default and permission fix hint', async () => {
  if (typeof process.getuid === 'function') {
    assert.equal(config.triageRoot, `/tmp/anvil-triage-${process.getuid()}`);
  }
  const badRoot = await fs.mkdtemp(path.join(tmpdir(), 'anvil-perm-'));
  const prevRoot = config.triageRoot;
  try {
    await fs.chmod(badRoot, 0o755);
    config.triageRoot = badRoot;
    await assert.rejects(
      () => ensureTriageRoot(),
      (err) =>
        err instanceof Error &&
        err.message.includes(badRoot) &&
        err.message.includes('chmod 700'),
    );
  } finally {
    config.triageRoot = prevRoot;
    await fs.rm(badRoot, { recursive: true, force: true });
  }
});
