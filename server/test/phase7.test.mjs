import assert from 'node:assert/strict';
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
import { isToolInstalled, probeAllTools } from '../src/exec/toolRegistry.ts';
import { autoParseByteStream } from '../../client/src/lib/byteStreamParser.ts';
import {
  applyByteAdditiveShift,
  atbashTransform,
  reverseString,
  rot47,
  runFinalCipherSweep,
} from '../../client/src/lib/classicalCrypto.ts';
import { ensureCyberChefDarkTheme } from '../../client/src/lib/cyberchefTheme.ts';
import { extractGpsFromExifRows } from '../../client/src/lib/exifGps.ts';
import {
  crackHashesClientSide,
  identifyHashes,
  md5Hex,
  ntlmHex,
  sha1Hex,
  sha256Hex,
} from '../../client/src/lib/hashTools.ts';
import { parseJpegStructure } from '../../client/src/lib/imageStructure.ts';
import { unwrapOnion } from '../../client/src/lib/onionDecoder.ts';
import { deobfuscateScript } from '../../client/src/lib/scriptDeobfuscator.ts';

const execFile = promisify(execFileCb);

function buildBlankBmp(width = 128, height = 128) {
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

function createStoredZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const crc = zlib.crc32(dataBuf) >>> 0;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, dataBuf);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralParts.push(central);

    offset += local.length + dataBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function createSyntheticPdf(flateText, trailingText) {
  const compressed = zlib.deflateSync(Buffer.from(flateText, 'utf8'));
  const obj1 = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  const obj2 = '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n';
  const obj3 = '3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n';
  const obj4Head = Buffer.from(
    `4 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`,
    'ascii',
  );
  const obj4Tail = Buffer.from('\nendstream\nendobj\n', 'ascii');
  const trailer = Buffer.from(
    'xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n' +
      trailingText,
    'utf8',
  );
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n', 'ascii'),
    Buffer.from(obj1, 'ascii'),
    Buffer.from(obj2, 'ascii'),
    Buffer.from(obj3, 'ascii'),
    obj4Head,
    compressed,
    obj4Tail,
    trailer,
  ]);
}

function buildMinimalElf64() {
  const buf = Buffer.alloc(64, 0);
  buf[0] = 0x7f;
  buf[1] = 0x45;
  buf[2] = 0x4c;
  buf[3] = 0x46;
  buf[4] = 2; // 64-bit
  buf[5] = 1; // little endian
  buf[6] = 1; // ELF version
  buf.writeUInt16LE(2, 16); // ET_EXEC
  buf.writeUInt16LE(62, 18); // EM_X86_64
  buf.writeUInt32LE(1, 20);
  buf.writeUInt16LE(64, 52); // ehsize
  return buf;
}

test('Client byteStreamParser, Onion + Final Cipher Sweep, and Classical helpers', async () => {
  const dec = (bytes) => new TextDecoder().decode(bytes);

  assert.equal(dec(autoParseByteStream(String.raw`b'\x66\x6c\x61\x67\x7b\x68\x65\x78\x7d'`)), 'flag{hex}');
  assert.equal(dec(autoParseByteStream('0x66 0x6c 0x61 0x67')), 'flag');
  assert.equal(dec(autoParseByteStream('flag%7Bpct%7D')), 'flag{pct}');
  assert.equal(dec(autoParseByteStream(String.raw`\u0066\u006c\u0061\u0067`)), 'flag');
  assert.equal(dec(autoParseByteStream('&#102;&#108;&#97;&#103;&amp;')), 'flag&');
  assert.equal(dec(autoParseByteStream('102, 108, 97, 103')), 'flag');
  assert.equal(dec(autoParseByteStream('0146 0154 0141 0147')), 'flag');
  assert.equal(dec(autoParseByteStream('01100110 01101100 01100001 01100111')), 'flag');

  // Shifted newline-separated decimal -> Decimal-to-ASCII -> Final Cipher Sweep recovers flag
  const target = 'flag{decimal_shift_sweep}';
  const shiftedNums = Array.from(target)
    .map((ch) => String(ch.charCodeAt(0) + 5))
    .join('\n');
  const onion = await unwrapOnion(shiftedNums, { runCipherSweep: true });
  assert.ok(onion.steps.some((s) => s.encoding.includes('Decimal')));
  assert.ok(onion.cipherSweep?.some((c) => c.plaintext === target && c.cribHit));

  // ROT47, Atbash, Reversed, Byte Shift, XOR, and custom crib ranking
  assert.equal(rot47(rot47('Hello{47}!')), 'Hello{47}!');
  assert.equal(atbashTransform('flag'), 'uozt');
  assert.equal(reverseString('}zab{ftc'), 'ctf{baz}');

  const xoredBytes = Uint8Array.from(Buffer.from('token_alpha_42', 'utf8'), (b) => b ^ 0x2a);
  const xorSweep = runFinalCipherSweep(xoredBytes, { customCrib: 'token_alpha' });
  assert.equal(xorSweep[0].plaintext, 'token_alpha_42');
  assert.equal(xorSweep[0].cribHit, true);

  const manualShifted = applyByteAdditiveShift(Uint8Array.from([70, 76, 65, 71]), 32);
  assert.equal(dec(manualShifted), 'flag');
});

test('Client hashTools RFC vectors, identification, and client-side cracker', async () => {
  assert.equal(md5Hex(''), 'd41d8cd98f00b204e9800998ecf8427e');
  assert.equal(md5Hex('abc'), '900150983cd24fb0d6963f7d28e17f72');
  assert.equal(sha1Hex('abc'), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  assert.equal(
    sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(ntlmHex(''), '31d6cfe0d16ae931b73c59d7e0c089c0');
  assert.equal(ntlmHex('password'), '8846f7eaee8fb117ad06bdd830b7586c');

  const ids = identifyHashes([
    md5Hex('letmein'),
    sha1Hex('letmein'),
    sha256Hex('letmein'),
    'a'.repeat(128),
    'aad3b435b51404eeaad3b435b51404ee:8846f7eaee8fb117ad06bdd830b7586c',
    '$2b$12$R9h/cIPz0gi.URNNX3kh2OPST9/PgBkqquzi.Ss7KIUgO2t0jWMUW',
    '$1$saltsalt$1234567890123456789012',
    '$5$saltsalt$1234567890123456789012345678901234567890123',
    `$6$saltsalt$${'A'.repeat(86)}`,
    `$y$j9T$saltsalt$${'B'.repeat(24)}`,
  ].join('\n'));

  assert.equal(ids.length, 10);
  assert.ok(ids[0].formats.includes('MD5'));
  assert.ok(ids[1].formats.includes('SHA-1'));
  assert.ok(ids[2].formats.includes('SHA-256'));
  assert.ok(ids[3].formats.includes('SHA-512'));
  assert.ok(ids[4].formats.includes('NTLM (LM:NT)'));
  assert.ok(ids[5].formats.includes('bcrypt'));
  assert.ok(ids[6].formats[0].includes('$1$'));
  assert.ok(ids[7].formats[0].includes('$5$'));
  assert.ok(ids[8].formats[0].includes('$6$'));
  assert.ok(ids[9].formats[0].includes('$y$'));

  const crackRes = await crackHashesClientSide({
    hashes: ids,
    candidates: ['wrong', 'password', 'letmein'],
  });
  assert.equal(crackRes.hits.length, 4);
  assert.ok(crackRes.hits.some((h) => h.format === 'MD5' && h.plaintext === 'letmein'));
  assert.ok(crackRes.hits.some((h) => h.format === 'SHA-1' && h.plaintext === 'letmein'));
  assert.ok(crackRes.hits.some((h) => h.format === 'SHA-256' && h.plaintext === 'letmein'));
  assert.ok(crackRes.hits.some((h) => h.format === 'NTLM' && h.plaintext === 'password'));
});

test('Client scriptDeobfuscator, exifGps, JPEG DQT parser, and CyberChef dark theme preset', () => {
  const psPlain = 'Write-Host "flag{ps_utf16_ok}"';
  const psB64 = Buffer.from(psPlain, 'utf16le').toString('base64');
  const psRes = deobfuscateScript(`powershell -nop -enc ${psB64} ; [char]97 + [char]98`);
  assert.equal(psRes.languageDetected, 'powershell');
  assert.ok(psRes.output.includes('flag{ps_utf16_ok}'));
  assert.ok(psRes.extractedHits.includes('flag{ps_utf16_ok}'));

  const jsRes = deobfuscateScript(
    String.raw`const a = String.fromCharCode(102,108,97,103) + "\x7b\u006a\u0073\x7d";`,
    'javascript',
  );
  assert.equal(jsRes.languageDetected, 'javascript');
  assert.ok(jsRes.output.includes('flag'));
  assert.ok(jsRes.output.includes('{js}'));

  const gps = extractGpsFromExifRows([
    { group: 'GPS', tag: 'GPSLatitude', value: `37 deg 46' 29.99" N` },
    { group: 'GPS', tag: 'GPSLongitude', value: `122 deg 25' 9.84" W` },
    { group: 'GPS', tag: 'GPSAltitude', value: '18 m' },
  ]);
  assert.ok(gps);
  assert.ok(Math.abs(gps.lat - 37.775) < 0.01);
  assert.ok(Math.abs(gps.lon - -122.419) < 0.01);
  assert.ok(gps.svgX > 100 && gps.svgX < 200);
  assert.ok(gps.svgY > 80 && gps.svgY < 130);

  // Build synthetic JPEG with two DQT tables (table ID 2 encoding 'flag{dq}' in LSBs)
  const secretBits = [];
  for (const ch of 'flag{dq}') {
    const code = ch.charCodeAt(0);
    for (let b = 7; b >= 0; b -= 1) secretBits.push(10 + ((code >> b) & 1));
  }
  const jpg = Buffer.concat([
    Buffer.from([0xff, 0xd8]), // SOI
    Buffer.from([0xff, 0xdb, 0x00, 67, 0x00]),
    Buffer.alloc(64, 16),
    Buffer.from([0xff, 0xdb, 0x00, 67, 0x02]), // Table ID 2 (unused candidate)
    Buffer.from(secretBits),
    Buffer.from([0xff, 0xfe, 0x00, 6, 0x74, 0x65, 0x73, 0x74]), // COM "test"
    Buffer.from([0xff, 0xd9]), // EOI
  ]);
  const parsedJpg = parseJpegStructure(new Uint8Array(jpg));
  assert.ok(parsedJpg);
  assert.equal(parsedJpg.dqtTables.length, 2);
  assert.equal(parsedJpg.dqtTables[1].id, 2);
  assert.equal(parsedJpg.dqtTables[1].isUnusedCandidate, true);
  assert.equal(parsedJpg.dqtTables[1].lsbAscii, 'flag{dq}');
  assert.ok(parsedJpg.markerSummary.some((m) => m.name === 'DQT' && m.count === 2));

  // Mock Storage for ensureCyberChefDarkTheme
  const store = new Map();
  const mockStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  assert.equal(ensureCyberChefDarkTheme(mockStorage), true);
  assert.equal(JSON.parse(store.get('options')).theme, 'dark');
  assert.equal(store.get('anvil.cyberchef.themeInit'), '1');

  // Subsequent user change to solarizedDark must be preserved
  store.set('options', JSON.stringify({ theme: 'solarizedDark', autoMagic: true }));
  assert.equal(ensureCyberChefDarkTheme(mockStorage), false);
  assert.equal(JSON.parse(store.get('options')).theme, 'solarizedDark');
});

test('Phase 7 HTTP routes, security boundaries, tools, and steghide triage', async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'anvil-p7-live-'));
  const previousRoot = config.triageRoot;
  config.triageRoot = root;
  await probeAllTools(true);

  const server = createWorkbenchServer();
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    config.triageRoot = previousRoot;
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

  const uploadBlob = async (buf, name) => {
    const fd = new FormData();
    fd.set('file', new Blob([buf]), name);
    const res = await request('/api/triage/upload', { method: 'POST', headers, body: fd });
    assert.equal(res.status, 201);
    return (await res.json()).data;
  };

  await t.test('/api/health includes new optional forensics and cracker tools', async () => {
    const res = await request('/api/health', { headers });
    assert.equal(res.status, 200);
    const { data } = await res.json();
    const names = new Set(data.tools.map((tool) => tool.name));
    for (const expected of [
      'fls',
      'icat',
      'pdfinfo',
      'pdftotext',
      'qpdf',
      'pdfdetach',
      'readelf',
      'nm',
      'objdump',
      'upx',
      'pngcheck',
      'john',
      'hashcat',
    ]) {
      assert.ok(names.has(expected), `Missing tool probe entry: ${expected}`);
    }
  });

  await t.test('Auth, Origin, and path-traversal enforcement on new endpoints', async () => {
    const sampleJob = await uploadBlob(Buffer.from('hello world'), 'sample.txt');

    for (const ep of [
      '/api/crypto/hash-crack',
      `/api/disk/${sampleJob.jobId}/inspect`,
      `/api/document/${sampleJob.jobId}/pdf`,
      `/api/binary/${sampleJob.jobId}/inspect`,
    ]) {
      assert.equal(
        (
          await request(ep, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          })
        ).status,
        401,
      );
      assert.equal(
        (
          await request(ep, {
            method: 'POST',
            headers: { ...headers, ...foreign, 'Content-Type': 'application/json' },
            body: '{}',
          })
        ).status,
        403,
      );
    }

    for (const ep of [
      `/api/disk/${sampleJob.jobId}/inspect`,
      `/api/document/${sampleJob.jobId}/office`,
      `/api/binary/${sampleJob.jobId}/inspect`,
    ]) {
      const travRes = await request(ep, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ relativePath: '../escape.bin' }),
      });
      assert.ok([400, 403].includes(travRes.status), `Expected 400 or 403, got ${travRes.status}`);
    }
  });

  await t.test('/api/crypto/hash-crack validates input, sanitizes logs, and handles availability', async () => {
    const badRes = await request('/api/crypto/hash-crack', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ hash: 'short' }),
    });
    assert.equal(badRes.status, 400);

    const targetMd5 = md5Hex('hunter2');
    const res = await request('/api/crypto/hash-crack', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hash: targetMd5,
        format: 'raw-md5',
        includeMini: false,
        customWords: ['alpha', 'hunter2', 'beta'],
      }),
    });
    assert.equal(res.status, 200);
    const { data } = await res.json();
    assert.equal(typeof data.installed, 'boolean');
    assert.ok(!String(data.log || '').includes('/home/'));
    assert.ok(!String(data.log || '').includes('/Users/'));
    if (data.installed) {
      if (String(data.log || '').includes('read-only environment')) {
        assert.equal(data.cracked, false);
      } else {
        assert.equal(data.cracked, true);
        assert.equal(data.plaintext, 'hunter2');
      }
    }
  });

  await t.test('/api/disk/:jobId inspect & gzip .bkp decompress into new triage job', async () => {
    const gzBlob = zlib.gzipSync(Buffer.from('flag{disk_bkp_ok}\n', 'utf8'));
    const job = await uploadBlob(gzBlob, 'secret.bkp');

    const inspRes = await request(`/api/disk/${job.jobId}/inspect`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(inspRes.status, 200);
    const insp = (await inspRes.json()).data;
    assert.equal(insp.compressedType, 'gzip');

    const extRes = await request(`/api/disk/${job.jobId}/extract`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'decompress', compression: 'gzip', outputName: 'restored.txt' }),
    });
    assert.equal(extRes.status, 201);
    const ext = (await extRes.json()).data;
    assert.ok(ext.job.indicators.flags.includes('flag{disk_bkp_ok}'));

    if (!(await isToolInstalled('icat'))) {
      const noIcatRes = await request(`/api/disk/${job.jobId}/extract`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'fls-icat', inode: '12' }),
      });
      assert.equal(noIcatRes.status, 200);
      assert.equal((await noIcatRes.json()).data.installed, false);
    }
  });

  await t.test('/api/document/:jobId/office parses metadata/comments/changes/macros and strips XXE safely', async () => {
    const docxBuf = createStoredZip([
      {
        name: 'docProps/core.xml',
        data: '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>ctf_author</dc:creator></cp:coreProperties>',
      },
      {
        name: 'word/comments.xml',
        data: '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:author="reviewer" w:date="2026-01-01"><w:p><w:r><w:t>flag{office_comment}</w:t></w:r></w:p></w:comment></w:comments>',
      },
      {
        name: 'word/document.xml',
        data:
          '<?xml version="1.0"?>' +
          '<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>' +
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
          '<w:body><w:p><w:ins w:author="editor"><w:r><w:t>inserted_flag_part &xxe;</w:t></w:r></w:ins></w:p></w:body></w:document>',
      },
      {
        name: 'word/media/pic.bin',
        data: Buffer.from('flag{office_media_blob}', 'utf8'),
      },
      {
        name: 'word/vbaProject.bin',
        data: Buffer.from('Sub AutoOpen()\nShell "PowerShell -enc ..."\nEnd Sub', 'utf8'),
      },
    ]);

    const docJob = await uploadBlob(docxBuf, 'report.docx');
    const inspRes = await request(`/api/document/${docJob.jobId}/office`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(inspRes.status, 200);
    const data = (await inspRes.json()).data;
    assert.equal(data.installed, true);
    assert.equal(data.format, 'docx');
    assert.equal(data.metadata.creator, 'ctf_author');
    assert.ok(data.comments.some((c) => c.text.includes('flag{office_comment}')));
    assert.ok(data.trackedChanges.some((c) => c.type === 'insert' && c.text.includes('inserted_flag_part')));
    assert.ok(!data.textPreview.includes('root:x:0:0:'));
    assert.equal(data.media.length, 1);
    assert.ok(data.macros[0].suspiciousKeywords.includes('AutoOpen'));
    assert.ok(data.macros[0].suspiciousKeywords.includes('PowerShell'));

    const viewRes = await request(`/api/document/${docJob.jobId}/office-entry`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ entryPath: 'word/document.xml', mode: 'view' }),
    });
    assert.equal(viewRes.status, 200);
    const viewData = (await viewRes.json()).data;
    assert.ok(!viewData.content.includes('root:x:0:0:'));

    const extRes = await request(`/api/document/${docJob.jobId}/office-entry`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ entryPath: 'word/media/pic.bin', mode: 'extract' }),
    });
    assert.equal(extRes.status, 201);
    const extData = (await extRes.json()).data;
    assert.ok(extData.job.indicators.flags.includes('flag{office_media_blob}'));
  });

  await t.test('/api/document/:jobId/pdf inflates /FlateDecode stream and detects trailing EOF data', async () => {
    const pdfBuf = createSyntheticPdf('BT (flag{pdf_flate_ok}) Tj ET', 'EXTRA_TRAILING_BYTES');
    const pdfJob = await uploadBlob(pdfBuf, 'challenge.pdf');

    const res = await request(`/api/document/${pdfJob.jobId}/pdf`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 200);
    const { data } = await res.json();
    assert.ok(data.streams.flateStreams.length >= 1);
    assert.ok(
      data.streams.flateStreams.some((s) => s.preview.includes('flag{pdf_flate_ok}')),
    );
    assert.ok(data.streams.trailingAfterEofBytes > 0);
    assert.ok(data.streams.trailingPreview.includes('EXTRA_TRAILING_BYTES'));
  });

  await t.test('/api/binary/:jobId/inspect disassembles .pyc without execution and handles ELF/UPX', async () => {
    const hasPy3 = await isToolInstalled('python3');
    if (hasPy3) {
      const pyDir = await fs.mkdtemp(path.join(root, 'py-src-'));
      const trapPath = path.join(pyDir, 'MUST_NOT_EXIST.txt');
      const pyFile = path.join(pyDir, 'chal.py');
      const pycFile = path.join(pyDir, 'chal.pyc');
      await fs.writeFile(
        pyFile,
        `open(${JSON.stringify(trapPath)}, 'w').write('EXECUTED')\nFLAG = "flag{pyc_static_only}"\ndef check(x):\n    return x == FLAG\n`,
        'utf8',
      );
      await execFile('python3', ['-m', 'py_compile', pyFile]);
      // Locate compiled .pyc (python3 -m py_compile puts it in __pycache__ unless cfile used; use script inline)
      await execFile('python3', [
        '-c',
        `import py_compile; py_compile.compile(${JSON.stringify(pyFile)}, cfile=${JSON.stringify(pycFile)})`,
      ]);
      const pycBuf = await fs.readFile(pycFile);
      const pycJob = await uploadBlob(pycBuf, 'chal.pyc');

      const inspRes = await request(`/api/binary/${pycJob.jobId}/inspect`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(inspRes.status, 200);
      const { data } = await inspRes.json();
      assert.equal(data.kind, 'pyc');
      assert.equal(data.pyc.disassembled, true);
      assert.ok(
        data.pyc.constants.includes('flag{pyc_static_only}') ||
          data.pyc.disassembly.includes('flag{pyc_static_only}'),
      );
      // Verify side-effect trap NEVER executed
      await assert.rejects(() => fs.stat(trapPath));
    }

    let elfBuf;
    try {
      elfBuf = await fs.readFile('/bin/true');
    } catch {
      elfBuf = buildMinimalElf64();
    }
    const elfJob = await uploadBlob(elfBuf, 'target.elf');
    const elfRes = await request(`/api/binary/${elfJob.jobId}/inspect`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(elfRes.status, 200);
    const elfData = (await elfRes.json()).data;
    assert.equal(elfData.kind, 'elf');
    if (elfData.tools.readelf) {
      assert.ok(elfData.headers.includes('ELF Header'));
    }

    if (!(await isToolInstalled('upx'))) {
      const upxRes = await request(`/api/binary/${elfJob.jobId}/upx-unpack`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(upxRes.status, 200);
      assert.equal((await upxRes.json()).data.installed, false);
    }
  });

  if (await isToolInstalled('steghide')) {
    await t.test('Triage auto-runs empty-passphrase steghide extract on BMP carrier', async () => {
      const stegDir = await fs.mkdtemp(path.join(root, 'steg-'));
      const bmpPath = path.join(stegDir, 'cover.bmp');
      const secretPath = path.join(stegDir, 'hidden.txt');
      await fs.writeFile(bmpPath, buildBlankBmp(128, 128));
      await fs.writeFile(secretPath, 'flag{auto_steghide_ok}\n', 'utf8');
      await execFile('steghide', ['embed', '-cf', bmpPath, '-ef', secretPath, '-p', '', '-f', '-q']);

      const stegoBytes = await fs.readFile(bmpPath);
      const stegJob = await uploadBlob(stegoBytes, 'cover.bmp');
      assert.ok(stegJob.indicators.flags.includes('flag{auto_steghide_ok}'));
      assert.ok(stegJob.artifacts.some((a) => a.relativePath.includes('steghide-auto')));
      const stegCheck = stegJob.checks.find((c) => c.id === 'steghide');
      assert.ok(stegCheck?.summary?.includes('auto-extracted'));
    });
  }
});
