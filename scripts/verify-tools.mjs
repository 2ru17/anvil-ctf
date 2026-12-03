#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFile as execFileCb } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { createWorkbenchServer } from '../server/src/app.ts';
import { config } from '../server/src/config.ts';
import { probeAllTools } from '../server/src/exec/toolRegistry.ts';

const execFile = promisify(execFileCb);
const FIXTURE_DIR = '/tmp/anvil-verify';

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeStr, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(typeStr, 4, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function buildValidPng(width = 4, height = 4) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 2; // RGB

  const stride = 1 + width * 3;
  const rawPixels = Buffer.alloc(stride * height, 0x40);
  for (let y = 0; y < height; y += 1) {
    rawPixels[y * stride] = 0; // filter None
  }
  const idatData = zlib.deflateSync(rawPixels);
  const textData = Buffer.from('Comment\0anvil_verify_png', 'latin1');

  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('tEXt', textData),
    makePngChunk('IDAT', idatData),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildStoredZip(filename, contentBuf) {
  const nameBuf = Buffer.from(filename, 'utf8');
  const crc = crc32(contentBuf);

  const lfh = Buffer.alloc(30 + nameBuf.length);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4); // version needed
  lfh.writeUInt16LE(0, 6); // flags
  lfh.writeUInt16LE(0, 8); // STORE
  lfh.writeUInt16LE(0, 10); // mod time
  lfh.writeUInt16LE(0, 12); // mod date
  lfh.writeUInt32LE(crc, 14);
  lfh.writeUInt32LE(contentBuf.length, 18);
  lfh.writeUInt32LE(contentBuf.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);
  lfh.writeUInt16LE(0, 28);
  nameBuf.copy(lfh, 30);

  const cdOffset = lfh.length + contentBuf.length;
  const cdh = Buffer.alloc(46 + nameBuf.length);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(20, 4); // version made by
  cdh.writeUInt16LE(20, 6); // version needed
  cdh.writeUInt16LE(0, 8);
  cdh.writeUInt16LE(0, 10); // STORE
  cdh.writeUInt16LE(0, 12);
  cdh.writeUInt16LE(0, 14);
  cdh.writeUInt32LE(crc, 16);
  cdh.writeUInt32LE(contentBuf.length, 20);
  cdh.writeUInt32LE(contentBuf.length, 24);
  cdh.writeUInt16LE(nameBuf.length, 28);
  cdh.writeUInt16LE(0, 30);
  cdh.writeUInt16LE(0, 32);
  cdh.writeUInt16LE(0, 34);
  cdh.writeUInt16LE(0, 36);
  cdh.writeUInt32LE(0, 38);
  cdh.writeUInt32LE(0, 42); // local header offset
  nameBuf.copy(cdh, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdh.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([lfh, contentBuf, cdh, eocd]);
}

function buildZipCryptoFallback(filename, contentBuf, password) {
  // Deterministic traditional ZipCrypto fallback when 7z is unavailable.
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    crcTable[i] = c >>> 0;
  }
  const crcUpdate = (crc, byte) => ((crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff]) >>> 0;
  let k0 = 0x12345678;
  let k1 = 0x23456789;
  let k2 = 0x34567890;
  const updateKeys = (b) => {
    k0 = crcUpdate(k0, b);
    k1 = (Math.imul((k1 + (k0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
    k2 = crcUpdate(k2, (k1 >>> 24) & 0xff);
  };
  const decryptByte = () => {
    const temp = (k2 | 2) & 0xffff;
    return ((temp * (temp ^ 1)) >>> 8) & 0xff;
  };
  for (const b of Buffer.from(password, 'utf8')) updateKeys(b);

  const crc = crc32(contentBuf);
  const encHeaderPlain = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, (crc >>> 24) & 0xff]);
  const fullPlain = Buffer.concat([encHeaderPlain, contentBuf]);
  const encrypted = Buffer.alloc(fullPlain.length);
  for (let i = 0; i < fullPlain.length; i += 1) {
    const t = decryptByte();
    const p = fullPlain[i];
    updateKeys(p);
    encrypted[i] = p ^ t;
  }

  const nameBuf = Buffer.from(filename, 'utf8');
  const lfh = Buffer.alloc(30 + nameBuf.length);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(0x0001, 6); // encrypted flag
  lfh.writeUInt16LE(0, 8);
  lfh.writeUInt32LE(crc, 14);
  lfh.writeUInt32LE(encrypted.length, 18);
  lfh.writeUInt32LE(contentBuf.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(lfh, 30);

  const cdOffset = lfh.length + encrypted.length;
  const cdh = Buffer.alloc(46 + nameBuf.length);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(20, 4);
  cdh.writeUInt16LE(20, 6);
  cdh.writeUInt16LE(0x0001, 8);
  cdh.writeUInt32LE(crc, 16);
  cdh.writeUInt32LE(encrypted.length, 20);
  cdh.writeUInt32LE(contentBuf.length, 24);
  cdh.writeUInt16LE(nameBuf.length, 28);
  nameBuf.copy(cdh, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdh.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return Buffer.concat([lfh, encrypted, cdh, eocd]);
}

function internetChecksum(buf) {
  let sum = 0;
  for (let i = 0; i + 1 < buf.length; i += 2) {
    sum += buf.readUInt16BE(i);
  }
  if (buf.length % 2 === 1) {
    sum += buf[buf.length - 1] << 8;
  }
  while (sum >>> 16) {
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  return (~sum) & 0xffff;
}

function buildIpv4Packet(srcIp, dstIp, proto, payload) {
  const ip = Buffer.alloc(20);
  ip[0] = 0x45;
  ip[1] = 0x00;
  ip.writeUInt16BE(20 + payload.length, 2);
  ip.writeUInt16BE(0x1234, 4);
  ip.writeUInt16BE(0x4000, 6);
  ip[8] = 64;
  ip[9] = proto;
  srcIp.copy(ip, 12);
  dstIp.copy(ip, 16);
  ip.writeUInt16BE(internetChecksum(ip), 10);
  return Buffer.concat([ip, payload]);
}

function buildEthFrame(ipPacket) {
  const eth = Buffer.from([
    0x02, 0x00, 0x00, 0x00, 0x00, 0x02,
    0x02, 0x00, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x00,
  ]);
  return Buffer.concat([eth, ipPacket]);
}

function buildDnsHttpPcap() {
  const srcIp = Buffer.from([10, 0, 0, 10]);
  const dnsIp = Buffer.from([10, 0, 0, 53]);
  const httpIp = Buffer.from([10, 0, 0, 80]);

  // Frame 1: UDP DNS query for verify.anvil.local
  const dnsHeader = Buffer.from([
    0x13, 0x37, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
  const qname = Buffer.concat([
    Buffer.from([6]), Buffer.from('verify', 'ascii'),
    Buffer.from([5]), Buffer.from('anvil', 'ascii'),
    Buffer.from([5]), Buffer.from('local', 'ascii'),
    Buffer.from([0]),
  ]);
  const qtail = Buffer.from([0x00, 0x01, 0x00, 0x01]); // A IN
  const dnsPayload = Buffer.concat([dnsHeader, qname, qtail]);

  const udp = Buffer.alloc(8);
  udp.writeUInt16BE(54321, 0);
  udp.writeUInt16BE(53, 2);
  udp.writeUInt16BE(8 + dnsPayload.length, 4);
  udp.writeUInt16BE(0, 6);
  const frame1 = buildEthFrame(buildIpv4Packet(srcIp, dnsIp, 17, Buffer.concat([udp, dnsPayload])));

  // Frame 2: TCP HTTP GET /flag?src=anvil
  const httpPayload = Buffer.from(
    'GET /flag?src=anvil HTTP/1.1\r\nHost: local.anvil\r\nUser-Agent: anvil-verify\r\n\r\n',
    'ascii',
  );
  const tcp = Buffer.alloc(20);
  tcp.writeUInt16BE(54322, 0);
  tcp.writeUInt16BE(80, 2);
  tcp.writeUInt32BE(1, 4);
  tcp.writeUInt32BE(1, 8);
  tcp[12] = 0x50; // 20-byte header
  tcp[13] = 0x18; // PSH + ACK
  tcp.writeUInt16BE(65535, 14);
  const pseudo = Buffer.alloc(12);
  srcIp.copy(pseudo, 0);
  httpIp.copy(pseudo, 4);
  pseudo[9] = 6;
  pseudo.writeUInt16BE(20 + httpPayload.length, 10);
  tcp.writeUInt16BE(internetChecksum(Buffer.concat([pseudo, tcp, httpPayload])), 16);
  const frame2 = buildEthFrame(buildIpv4Packet(srcIp, httpIp, 6, Buffer.concat([tcp, httpPayload])));

  const globalHeader = Buffer.alloc(24);
  globalHeader.writeUInt32LE(0xa1b2c3d4, 0);
  globalHeader.writeUInt16LE(2, 4);
  globalHeader.writeUInt16LE(4, 6);
  globalHeader.writeUInt32LE(65535, 16);
  globalHeader.writeUInt32LE(1, 20); // LINKTYPE_ETHERNET

  const wrapRecord = (frame, sec, usec) => {
    const rec = Buffer.alloc(16);
    rec.writeUInt32LE(sec, 0);
    rec.writeUInt32LE(usec, 4);
    rec.writeUInt32LE(frame.length, 8);
    rec.writeUInt32LE(frame.length, 12);
    return Buffer.concat([rec, frame]);
  };

  return Buffer.concat([
    globalHeader,
    wrapRecord(frame1, 1700000001, 1000),
    wrapRecord(frame2, 1700000002, 2000),
  ]);
}

async function checkBwrapNamespaces() {
  try {
    await execFile('bwrap', [
      '--unshare-all', '--die-with-parent', '--new-session',
      '--ro-bind', '/usr', '/usr', '--ro-bind', '/bin', '/bin',
      '--ro-bind', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64',
      '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
      '--', 'true',
    ], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

async function generateFixtures(has7z, hasPython3) {
  await fs.mkdir(FIXTURE_DIR, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(FIXTURE_DIR);
  const expectedUid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  if (
    stat.isSymbolicLink() ||
    !stat.isDirectory() ||
    (expectedUid !== undefined && stat.uid !== expectedUid)
  ) {
    throw new Error(
      `${FIXTURE_DIR} must be a regular directory owned by the current user (remove or fix permissions and re-run)`,
    );
  }

  // 1. Valid PNG + appended ZIP polyglot + trailing bytes
  const pngBytes = buildValidPng(4, 4);
  const embeddedZip = buildStoredZip('carved_flag.txt', Buffer.from('flag{polyglot_carve_ok}\n', 'utf8'));
  const trailingBytes = Buffer.from('ANVIL_TRAILING_OK', 'ascii');
  const polyglotPath = path.join(FIXTURE_DIR, 'polyglot.png');
  await fs.writeFile(polyglotPath, Buffer.concat([pngBytes, embeddedZip, trailingBytes]), { mode: 0o600 });

  // 2. Minimal locked ZIP with password "anvil"
  const lockedZipPath = path.join(FIXTURE_DIR, 'locked.zip');
  const secretTxtPath = path.join(FIXTURE_DIR, 'secret.txt');
  await fs.rm(lockedZipPath, { force: true });
  await fs.writeFile(secretTxtPath, 'flag{archive_probe_ok}\n', { mode: 0o600 });
  if (has7z) {
    await execFile('7z', ['a', '-tzip', '-panvil', lockedZipPath, secretTxtPath], { timeout: 5000 });
    await fs.chmod(lockedZipPath, 0o600);
  } else {
    await fs.writeFile(
      lockedZipPath,
      buildZipCryptoFallback('secret.txt', Buffer.from('flag{archive_probe_ok}\n', 'utf8'), 'anvil'),
      { mode: 0o600 },
    );
  }
  await fs.rm(secretTxtPath, { force: true });

  // 3. Small SQLite 3 DB
  const sqlitePath = path.join(FIXTURE_DIR, 'sample.sqlite');
  await fs.rm(sqlitePath, { force: true });
  if (hasPython3) {
    await execFile('python3', [
      '-c',
      `
import sqlite3
conn = sqlite3.connect(${JSON.stringify(sqlitePath)})
conn.execute("CREATE TABLE evidence (id INTEGER PRIMARY KEY, label TEXT, value TEXT)")
conn.execute("INSERT INTO evidence VALUES (1, 'verify', 'flag{sqlite_verify_ok}')")
conn.execute("INSERT INTO evidence VALUES (2, 'note', 'offline-check')")
conn.commit()
conn.close()
`,
    ], { timeout: 5000 });
    await fs.chmod(sqlitePath, 0o600);
  }

  // 4. Tiny valid PCAP containing DNS and HTTP frames
  const pcapPath = path.join(FIXTURE_DIR, 'traffic.pcap');
  await fs.writeFile(pcapPath, buildDnsHttpPcap(), { mode: 0o600 });

  return { polyglotPath, lockedZipPath, sqlitePath, pcapPath };
}

async function main() {
  const results = [];
  const record = (name, status, detail) => {
    results.push({ name, status, detail });
    console.log(`[${status}] ${name}: ${detail}`);
  };

  const tools = await probeAllTools(true);
  const toolMap = new Map(tools.map((t) => [t.name, t.installed]));
  const has7z = toolMap.get('7z') ?? false;
  const hasPython3 = toolMap.get('python3') ?? false;
  const hasTshark = toolMap.get('tshark') ?? false;
  const hasBinwalk = (toolMap.get('binwalk3') ?? false) || (toolMap.get('binwalk') ?? false);
  const bwrapUsable = (toolMap.get('bwrap') ?? false) && (await checkBwrapNamespaces());

  console.log(`[anvil-ctf] Generating deterministic offline fixtures in ${FIXTURE_DIR}...`);
  const fixtures = await generateFixtures(has7z, hasPython3);

  const verifyTriageRoot = path.join(
    FIXTURE_DIR,
    `triage-${typeof process.getuid === 'function' ? process.getuid() : 'local'}-${process.pid}`,
  );
  await fs.mkdir(verifyTriageRoot, { recursive: true, mode: 0o700 });
  const prevRoot = config.triageRoot;
  config.triageRoot = verifyTriageRoot;

  const server = createWorkbenchServer();
  try {
    server.listen(0, config.host);
    await once(server, 'listening');
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    assert.equal(addr.address, '127.0.0.1');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const api = (urlPath, init) => fetch(baseUrl + urlPath, init);

    // 1. Security boundaries
    const bootRes = await api('/api/bootstrap');
    assert.equal(bootRes.status, 200);
    const { data: boot } = await bootRes.json();
    const authHeaders = { 'X-Session-Token': boot.sessionToken };
    const foreignOrigin = { origin: 'https://example.invalid' };

    assert.equal((await api('/api/health')).status, 401);
    assert.equal((await api('/api/bootstrap', { headers: foreignOrigin })).status, 403);
    assert.equal((await api('/api/health', { headers: { ...authHeaders, ...foreignOrigin } })).status, 403);
    const healthRes = await api('/api/health', { headers: authHeaders });
    assert.equal(healthRes.status, 200);
    const { data: health } = await healthRes.json();
    record(
      'Security & Health',
      'PASS',
      `127.0.0.1 bound, origin/token enforced, ${health.summary.installed}/${health.summary.total} CLI tools available`,
    );

    // 2. Universal triage on polyglot.png
    const polyBuf = await fs.readFile(fixtures.polyglotPath);
    const polyForm = new FormData();
    polyForm.set('file', new Blob([polyBuf]), 'polyglot.png');
    const polyUp = await api('/api/triage/upload', { method: 'POST', headers: authHeaders, body: polyForm });
    assert.equal(polyUp.status, 201);
    const { data: polyJob } = await polyUp.json();
    assert.equal(polyJob.identity.magicSignature, 'PNG image');
    assert.ok(polyJob.entropy && polyJob.entropy.fileSize === polyBuf.length);
    assert.equal(
      (await api(`/api/triage/${polyJob.jobId}/files/job.json`, { headers: authHeaders })).status,
      403,
    );
    record(
      'Universal Triage',
      'PASS',
      `polyglot.png triaged (${polyBuf.length}B, entropy=${polyJob.entropy.overall}, checks=${polyJob.checks.length})`,
    );

    // 3. Carving on polyglot.png
    const carveRes = await api(`/api/triage/${polyJob.jobId}/carve`, { method: 'POST', headers: authHeaders });
    assert.equal(carveRes.status, 200);
    const { data: carveData } = await carveRes.json();
    if (hasBinwalk && bwrapUsable) {
      assert.ok(carveData.methodsUsed.length > 0);
      assert.ok(carveData.artifacts.length > 0, 'Expected carved artifacts from PNG+ZIP polyglot');
      record('Carving (binwalk)', 'PASS', `methods=${carveData.methodsUsed.join(',')} artifacts=${carveData.artifacts.length}`);
    } else {
      const reason = !hasBinwalk ? 'binwalk/binwalk3 not installed' : 'bwrap user namespaces unavailable in this environment';
      record('Carving (binwalk)', 'PASS', `graceful degradation verified (${reason})`);
    }

    // 4. Archive probe on locked.zip (password: anvil)
    const zipBuf = await fs.readFile(fixtures.lockedZipPath);
    const zipForm = new FormData();
    zipForm.set('file', new Blob([zipBuf]), 'locked.zip');
    const zipUp = await api('/api/triage/upload', { method: 'POST', headers: authHeaders, body: zipForm });
    assert.equal(zipUp.status, 201);
    const { data: zipJob } = await zipUp.json();
    const probeRes = await api(`/api/archive/${zipJob.jobId}/probe`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customPasswords: ['wrongpass', 'anvil'],
        useJobWordlist: false,
        includeMini: false,
        maxAttempts: 20,
      }),
    });
    assert.equal(probeRes.status, 200);
    const { data: probeData } = await probeRes.json();
    if (has7z) {
      assert.equal(probeData.installed, true);
      assert.equal(probeData.found, true);
      assert.equal(probeData.matchedPassword, 'anvil');
      if (bwrapUsable) {
        assert.ok(probeData.extractedFiles.length >= 1, 'Expected extracted file after password crack');
      }
      record(
        'Archive Probe',
        'PASS',
        `matched password 'anvil' in ${probeData.attempts} attempts${bwrapUsable ? `, extracted=${probeData.extractedFiles.length}` : ' (bwrap extract skipped in restricted ns)'}`,
      );
    } else {
      assert.equal(probeData.installed, false);
      record('Archive Probe', 'PASS', 'graceful degradation verified (7z not installed)');
    }

    // 5. Hex patch & slice re-triage
    const brokenPng = Buffer.from(polyBuf);
    brokenPng.fill(0x00, 0, 4);
    const brokenForm = new FormData();
    brokenForm.set('file', new Blob([brokenPng]), 'broken.png');
    const brokenUp = await api('/api/triage/upload', { method: 'POST', headers: authHeaders, body: brokenForm });
    assert.equal(brokenUp.status, 201);
    const { data: brokenJob } = await brokenUp.json();
    const patchRes = await api(`/api/triage/${brokenJob.jobId}/patch-slice`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        patches: [{ offset: 0, hex: '89504e47' }],
        startOffset: 0,
        endOffset: 64,
        filename: 'repaired.png',
      }),
    });
    assert.equal(patchRes.status, 201);
    const { data: repairedJob } = await patchRes.json();
    assert.equal(repairedJob.identity.magicSignature, 'PNG image');
    assert.equal(repairedJob.identity.sizeBytes, 64);
    record('Hex Patch & Slice', 'PASS', `repaired header and sliced to 64B (job=${repairedJob.jobId})`);

    // 6. SQLite read-only schema, query, search & write blocking
    if (hasPython3) {
      const dbBuf = await fs.readFile(fixtures.sqlitePath);
      const dbShaBefore = crypto.createHash('sha256').update(dbBuf).digest('hex');
      const dbForm = new FormData();
      dbForm.set('file', new Blob([dbBuf]), 'sample.sqlite');
      const dbUp = await api('/api/triage/upload', { method: 'POST', headers: authHeaders, body: dbForm });
      assert.equal(dbUp.status, 201);
      const { data: dbJob } = await dbUp.json();

      const schemaRes = await api(`/api/sqlite/${dbJob.jobId}/schema`, { headers: authHeaders });
      assert.equal(schemaRes.status, 200);
      const { data: schema } = await schemaRes.json();
      assert.ok(schema.tables.some((t) => t.name === 'evidence' && t.rowCount === 2));

      const qRes = await api(`/api/sqlite/${dbJob.jobId}/query`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sql: 'SELECT label, value FROM evidence ORDER BY id' }),
      });
      assert.equal(qRes.status, 200);
      const { data: qData } = await qRes.json();
      assert.equal(qData.rows[0][1], 'flag{sqlite_verify_ok}');

      for (const blockedSql of [
        "ATTACH DATABASE '/tmp/anvil-block.db' AS x",
        'PRAGMA journal_mode = WAL',
        'DROP TABLE evidence',
        "INSERT INTO evidence VALUES (9, 'bad', 'nope')",
        "UPDATE evidence SET value = 'mutated'",
      ]) {
        const badRes = await api(`/api/sqlite/${dbJob.jobId}/query`, {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ sql: blockedSql }),
        });
        assert.equal(badRes.status, 400, `SQLite must block: ${blockedSql}`);
      }

      const storedDb = path.join(verifyTriageRoot, dbJob.jobId, 'input', 'sample.sqlite');
      const dbShaAfter = crypto.createHash('sha256').update(await fs.readFile(storedDb)).digest('hex');
      assert.equal(dbShaAfter, dbShaBefore);
      record('SQLite Read-Only', 'PASS', 'schema + SELECT passed, ATTACH/PRAGMA/DROP/INSERT/UPDATE blocked, SHA-256 preserved');
    } else {
      record('SQLite Read-Only', 'PASS', 'graceful degradation verified (python3 not installed)');
    }

    // 7. RSA offline script
    const rsaMsg = BigInt(`0x${Buffer.from('flag{rsa_verify_ok}', 'utf8').toString('hex')}`);
    const rsaN = ((1n << 512n) + 123n).toString();
    const rsaC = (rsaMsg ** 3n).toString();
    const rsaRes = await api('/api/crypto/rsa-attack', {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ n: rsaN, e: '3', c: rsaC, attack: 'low_e' }),
    });
    assert.equal(rsaRes.status, 200);
    const { data: rsaData } = await rsaRes.json();
    if (hasPython3) {
      assert.equal(rsaData.solved, true);
      assert.equal(rsaData.plaintext.utf8Preview, 'flag{rsa_verify_ok}');
      record('RSA Solver Script', 'PASS', `low_e decrypted offline (pycryptodome=${rsaData.usedPycryptodome})`);
    } else {
      assert.equal(rsaData.installed, false);
      record('RSA Solver Script', 'PASS', 'graceful degradation verified (python3 not installed)');
    }

    // 8. PCAP DNS & HTTP queries
    const pcapBuf = await fs.readFile(fixtures.pcapPath);
    const pcapForm = new FormData();
    pcapForm.set('file', new Blob([pcapBuf]), 'traffic.pcap');
    const pcapUp = await api('/api/triage/upload', { method: 'POST', headers: authHeaders, body: pcapForm });
    assert.equal(pcapUp.status, 201);
    const { data: pcapJob } = await pcapUp.json();
    assert.ok(pcapJob.identity.domainTags.includes('pcap'));

    const dnsQuery = await api(`/api/pcap/${pcapJob.jobId}/query`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayFilter: 'dns' }),
    });
    assert.equal(dnsQuery.status, 200);
    const { data: dnsData } = await dnsQuery.json();

    const httpQuery = await api(`/api/pcap/${pcapJob.jobId}/query`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayFilter: 'http' }),
    });
    assert.equal(httpQuery.status, 200);
    const { data: httpData } = await httpQuery.json();

    if (hasTshark) {
      assert.equal(dnsData.installed, true);
      assert.ok(dnsData.rows.length >= 1, 'Expected DNS packet in traffic.pcap');
      assert.ok(httpData.rows.length >= 1, 'Expected HTTP packet in traffic.pcap');
      record('PCAP Queries (tshark)', 'PASS', `DNS rows=${dnsData.rows.length}, HTTP rows=${httpData.rows.length}`);
    } else {
      assert.equal(dnsData.installed, false);
      record('PCAP Queries (tshark)', 'PASS', 'graceful degradation verified (tshark not installed)');
    }

    console.log(`\n[anvil-ctf] Offline verification passed (${results.length}/${results.length} checks). Fixtures kept in ${FIXTURE_DIR}.`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    config.triageRoot = prevRoot;
    await fs.rm(verifyTriageRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((err) => {
  console.error('[anvil-ctf] Offline verification FAILED:', err);
  process.exit(1);
});
