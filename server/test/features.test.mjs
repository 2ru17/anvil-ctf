import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkbenchServer } from '../src/app.ts';
import { config } from '../src/config.ts';
import { decodeUsbHidReports } from '../src/pcap/usbHidDecoder.ts';
import { computeByteEntropy } from '../src/triage/analyzers.ts';
import { parseBinwalk3Json } from '../src/triage/binwalkParser.ts';
import {
  bruteForcePngDimensionsAsync,
  buildRepairedPng,
  crc32,
  parseJpegStructure,
  parsePngStructure,
} from '../../client/src/lib/imageStructure.ts';
import { decodeDtmf, decodeMorse } from '../../client/src/lib/audioDecoders.ts';

function buildMinimalPng(width, height) {
  const magic = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdrData = new Uint8Array(13);
  const view = new DataView(ihdrData.buffer);
  view.setUint32(0, width, false);
  view.setUint32(4, height, false);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB

  const makeChunk = (typeStr, data) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i += 1) out[4 + i] = typeStr.charCodeAt(i);
    out.set(data, 8);
    const c = crc32(out, 4, 8 + data.length);
    dv.setUint32(8 + data.length, c, false);
    return out;
  };

  const ihdrChunk = makeChunk('IHDR', ihdrData);
  const textChunk = makeChunk('tEXt', new TextEncoder().encode('Comment\0anvil-test'));
  const iendChunk = makeChunk('IEND', new Uint8Array(0));

  const combined = new Uint8Array(
    magic.length + ihdrChunk.length + textChunk.length + iendChunk.length,
  );
  let off = 0;
  for (const part of [magic, ihdrChunk, textChunk, iendChunk]) {
    combined.set(part, off);
    off += part.length;
  }
  return combined;
}

test('HTTP security boundaries and feature endpoints', async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'anvil-feat-'));
  const previousRoot = config.triageRoot;
  const previousPath = process.env.PATH;
  config.triageRoot = root;
  process.env.PATH = root;
  const server = createWorkbenchServer();
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    config.triageRoot = previousRoot;
    process.env.PATH = previousPath;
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
  const payload = new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46]);
  uploadBody.set('file', new Blob([payload]), 'broken.png');
  const uploadRes = await request('/api/triage/upload', {
    method: 'POST',
    headers,
    body: uploadBody,
  });
  assert.equal(uploadRes.status, 201);
  const { data: job } = await uploadRes.json();
  assert.ok(job.entropy);
  assert.equal(job.entropy.fileSize, 10);

  await t.test('GET /bytes enforces token, origin, and path containment', async () => {
    assert.equal((await request(`/api/triage/${job.jobId}/bytes`)).status, 401);
    assert.equal(
      (await request(`/api/triage/${job.jobId}/bytes`, { headers: { ...headers, ...foreign } })).status,
      403,
    );
    assert.equal(
      (await request(`/api/triage/${job.jobId}/bytes?relativePath=job.json`, { headers })).status,
      403,
    );
    assert.equal(
      (await request(`/api/triage/${job.jobId}/bytes?relativePath=../job.json`, { headers })).status,
      400,
    );

    await fs.symlink('../job.json', path.join(root, job.jobId, 'input', 'sym'));
    assert.equal(
      (await request(`/api/triage/${job.jobId}/bytes?relativePath=input/sym`, { headers })).status,
      403,
    );

    const okRes = await request(`/api/triage/${job.jobId}/bytes?offset=4&length=4`, { headers });
    assert.equal(okRes.status, 200);
    const { data: bytesData } = await okRes.json();
    assert.equal(bytesData.fileSize, 10);
    assert.equal(bytesData.offset, 4);
    assert.equal(bytesData.length, 4);
    assert.equal(bytesData.hex, '41424344');
  });

  await t.test('POST /patch-slice enforces security and re-triages patched/sliced bytes', async () => {
    const patchBody = JSON.stringify({
      patches: [{ offset: 0, hex: '89504e47' }],
      startOffset: 0,
      endOffset: 8,
      filename: 'repaired.png',
    });

    assert.equal(
      (
        await request(`/api/triage/${job.jobId}/patch-slice`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: patchBody,
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await request(`/api/triage/${job.jobId}/patch-slice`, {
          method: 'POST',
          headers: { ...headers, ...foreign, 'Content-Type': 'application/json' },
          body: patchBody,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await request(`/api/triage/${job.jobId}/patch-slice`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ relativePath: '../job.json', patches: [{ offset: 0, hex: 'ff' }] }),
        })
      ).status,
      400,
    );

    const res = await request(`/api/triage/${job.jobId}/patch-slice`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: patchBody,
    });
    assert.equal(res.status, 201);
    const { data: newJob } = await res.json();
    assert.notEqual(newJob.jobId, job.jobId);
    assert.equal(newJob.identity.sizeBytes, 8);
    assert.equal(newJob.identity.sanitizedName, 'repaired.png');
    assert.ok(newJob.workspacePath.startsWith(root));

    const dl = await request(`/api/triage/${newJob.jobId}/files/${newJob.inputRelativePath}`, {
      headers,
    });
    assert.equal(dl.status, 200);
    const dlBuf = new Uint8Array(await dl.arrayBuffer());
    assert.deepEqual(Array.from(dlBuf), [0x89, 0x50, 0x4e, 0x47, 0x41, 0x42, 0x43, 0x44]);
  });

  await t.test('POST /api/pcap/:jobId/usb-hid enforces boundaries and degrades without tshark', async () => {
    assert.equal(
      (
        await request(`/api/pcap/${job.jobId}/usb-hid`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await request(`/api/pcap/${job.jobId}/usb-hid`, {
          method: 'POST',
          headers: { ...headers, ...foreign, 'Content-Type': 'application/json' },
          body: '{}',
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await request(`/api/pcap/${job.jobId}/usb-hid`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ relativePath: 'job.json' }),
        })
      ).status,
      403,
    );

    const res = await request(`/api/pcap/${job.jobId}/usb-hid`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(res.status, 200);
    const { data } = await res.json();
    assert.equal(data.installed, false);
  });
});

test('binwalk3 JSON parser handles array, object, empty, and invalid inputs', () => {
  const v3Array = JSON.stringify([
    {
      Analysis: {
        file_map: [
          { offset: 128, description: 'Zip archive data', size: 512 },
          { offset: 0, description: 'PNG image, 100 x 100' },
        ],
      },
    },
  ]);
  const parsedA = parseBinwalk3Json(v3Array);
  assert.ok(parsedA);
  assert.equal(parsedA.entries.length, 2);
  assert.equal(parsedA.entries[0]?.offset, 0);
  assert.equal(parsedA.entries[1]?.offset, 128);
  assert.match(parsedA.formatted, /0x80/);

  const v3Obj = JSON.stringify({ file_map: [] });
  const parsedEmpty = parseBinwalk3Json(v3Obj);
  assert.ok(parsedEmpty);
  assert.equal(parsedEmpty.entries.length, 0);

  assert.equal(parseBinwalk3Json('not json output'), null);
});

test('byte-entropy calculator detects low vs high entropy spikes', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'anvil-ent-'));
  try {
    const file = path.join(dir, 'mixed.bin');
    // 1024 zero bytes + 1024 uniform 0..255 bytes (max entropy = 8.0) + 1024 zero bytes
    const buf = Buffer.alloc(3072, 0);
    for (let i = 0; i < 1024; i += 1) {
      buf[1024 + i] = i & 0xff;
    }
    await fs.writeFile(file, buf);

    const profile = await computeByteEntropy(file);
    assert.equal(profile.fileSize, 3072);
    assert.equal(profile.windowSize, 256);
    assert.ok(profile.max >= 7.99);
    assert.equal(profile.min, 0);
    assert.equal(profile.highEntropyCount, 4);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('USB HID decoder reconstructs keyboard text and mouse coordinates', () => {
  const rows = [
    // 'H' (Shift + 0x0b)
    { frameNumber: 1, timeRelative: '0.01', src: '1.1.1', endpoint: '0x81', payloadHex: '02000b0000000000' },
    // release
    { frameNumber: 2, timeRelative: '0.02', src: '1.1.1', endpoint: '0x81', payloadHex: '0000000000000000' },
    // 'i' (0x0c)
    { frameNumber: 3, timeRelative: '0.03', src: '1.1.1', endpoint: '0x81', payloadHex: '00000c0000000000' },
    // 'x' (0x1b) then Backspace (0x2a)
    { frameNumber: 4, timeRelative: '0.04', src: '1.1.1', endpoint: '0x81', payloadHex: '00001b0000000000' },
    { frameNumber: 5, timeRelative: '0.05', src: '1.1.1', endpoint: '0x81', payloadHex: '00002a0000000000' },
    // '!' (Shift + 0x1e)
    { frameNumber: 6, timeRelative: '0.06', src: '1.1.1', endpoint: '0x81', payloadHex: '02001e0000000000' },
    // Mouse move (+10, -5) with left button down (0x01, 0x0a, 0xfb)
    { frameNumber: 7, timeRelative: '0.07', src: '1.2.1', endpoint: '0x82', payloadHex: '010afb' },
    // Mouse move (-4, +8) released (0x00, 0xfc, 0x08)
    { frameNumber: 8, timeRelative: '0.08', src: '1.2.1', endpoint: '0x82', payloadHex: '00fc08' },
  ];

  const decoded = decodeUsbHidReports(rows);
  assert.equal(decoded.keyboard.text, 'Hi!');
  assert.equal(decoded.keyboard.rawText, 'Hix[BS]!');
  assert.equal(decoded.mouse.reportCount, 2);
  assert.equal(decoded.mouse.leftClickCount, 1);
  assert.equal(decoded.mouse.points[0]?.x, 10);
  assert.equal(decoded.mouse.points[0]?.y, -5);
  assert.equal(decoded.mouse.points[1]?.x, 6);
  assert.equal(decoded.mouse.points[1]?.y, 3);
});

test('PNG and JPEG structure parsers, dimension brute-forcer, and trailing detector', async () => {
  const validPng = buildMinimalPng(640, 480);
  const secretTail = new TextEncoder().encode('PK\x03\x04hidden_zip_payload');
  const pngWithTail = new Uint8Array(validPng.length + secretTail.length);
  pngWithTail.set(validPng, 0);
  pngWithTail.set(secretTail, validPng.length);

  // Corrupt height from 480 to 120 without updating CRC
  const brokenPng = new Uint8Array(pngWithTail);
  new DataView(brokenPng.buffer).setUint32(8 + 8 + 4, 120, false);

  const parsedPng = parsePngStructure(brokenPng);
  assert.ok(parsedPng);
  assert.ok(parsedPng.ihdr);
  assert.equal(parsedPng.ihdr.crcValid, false);
  assert.equal(parsedPng.ihdr.width, 640);
  assert.equal(parsedPng.ihdr.height, 120);
  assert.ok(parsedPng.trailingData);
  assert.equal(parsedPng.trailingData.magic, 'ZIP archive');
  assert.equal(parsedPng.trailingData.length, secretTail.length);

  const candidates = await bruteForcePngDimensionsAsync({
    tail5Bytes: parsedPng.ihdr.tail5Bytes,
    storedCrc: parsedPng.ihdr.storedCrc,
    currentWidth: parsedPng.ihdr.width,
    currentHeight: parsedPng.ihdr.height,
    maxWidth: 1024,
    maxHeight: 1024,
  });
  assert.ok(candidates.some((c) => c.width === 640 && c.height === 480));

  const repaired = buildRepairedPng(brokenPng, parsedPng.ihdr.dataOffset, 640, 480);
  const reParsed = parsePngStructure(repaired);
  assert.ok(reParsed?.ihdr?.crcValid);

  // Synthetic JPEG with SOI, SOF0 (320x240), SOS with stuffed FF 00, EOI, and trailing bytes
  const jpegBytes = Uint8Array.from([
    0xff, 0xd8, // SOI
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0xf0, 0x01, 0x40, 0x03, 0x01, 0x11, 0x00, // SOF0 320x240
    0xff, 0xfe, 0x00, 0x07, 0x48, 0x65, 0x6c, 0x6c, 0x6f, // COM "Hello"
    0xff, 0xda, 0x00, 0x04, 0x01, 0x00, // SOS
    0x12, 0xff, 0x00, 0x34, // entropy stream with stuffed FF 00
    0xff, 0xd9, // EOI
    0x41, 0x42, 0x43, 0x44, // trailing ASCII
  ]);
  const parsedJpeg = parseJpegStructure(jpegBytes);
  assert.ok(parsedJpeg);
  assert.equal(parsedJpeg.width, 320);
  assert.equal(parsedJpeg.height, 240);
  assert.deepEqual(parsedJpeg.comments, ['Hello']);
  assert.ok(parsedJpeg.trailingData);
  assert.equal(parsedJpeg.trailingData.length, 4);
  assert.equal(parsedJpeg.trailingData.asciiPreview, 'ABCD');
});

test('DTMF and Morse client decoders extract synthetic test signals', () => {
  const sr = 8000;

  // Synthetic DTMF: "123#" (100ms tone, 60ms silence)
  const pairs = [
    [697, 1209], // 1
    [697, 1336], // 2
    [697, 1477], // 3
    [941, 1477], // #
  ];
  const dtmfBuf = new Float32Array(Math.round(sr * 0.8));
  let cursor = Math.round(sr * 0.04);
  const toneSamples = Math.round(sr * 0.1);
  const gapSamples = Math.round(sr * 0.06);
  for (const [rHz, cHz] of pairs) {
    for (let i = 0; i < toneSamples; i += 1) {
      const t = i / sr;
      dtmfBuf[cursor + i] =
        0.5 * Math.sin(2 * Math.PI * rHz * t) + 0.5 * Math.sin(2 * Math.PI * cHz * t);
    }
    cursor += toneSamples + gapSamples;
  }
  const dtmf = decodeDtmf(dtmfBuf, sr);
  assert.equal(dtmf.sequence, '123#');

  // Synthetic Morse: "SOS" (... --- ...) at 20 WPM (dot = 60ms)
  const dot = 0.06;
  const dash = dot * 3;
  const intra = dot;
  const letterGap = dot * 3;
  const timeline = [
    [true, dot], [false, intra], [true, dot], [false, intra], [true, dot],
    [false, letterGap],
    [true, dash], [false, intra], [true, dash], [false, intra], [true, dash],
    [false, letterGap],
    [true, dot], [false, intra], [true, dot], [false, intra], [true, dot],
    [false, dot * 2],
  ];
  const totalSec = timeline.reduce((s, [, d]) => s + d, 0) + 0.1;
  const morseBuf = new Float32Array(Math.ceil(totalSec * sr));
  let mCursor = Math.round(0.05 * sr);
  for (const [on, dur] of timeline) {
    const len = Math.round(dur * sr);
    if (on) {
      for (let i = 0; i < len; i += 1) {
        morseBuf[mCursor + i] = Math.sin((2 * Math.PI * 700 * i) / sr);
      }
    }
    mCursor += len;
  }
  const morse = decodeMorse(morseBuf, sr, { wpm: 'auto', threshold: 0.35 });
  assert.equal(morse.morse, '... --- ...');
  assert.equal(morse.text, 'SOS');
});
