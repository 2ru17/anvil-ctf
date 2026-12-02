import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createWorkbenchServer } from '../src/app.ts';
import { config } from '../src/config.ts';

test('loopback workbench with no optional tools installed', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'anvil-test-'));
  const previousRoot = config.triageRoot;
  const previousPath = process.env.PATH;
  config.triageRoot = root;
  process.env.PATH = root;
  const server = createWorkbenchServer();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    config.triageRoot = previousRoot;
    process.env.PATH = previousPath;
    await fs.rm(root, { recursive: true, force: true });
  });
  server.listen(0, config.host);
  await once(server, 'listening');
  assert.equal(server.address().address, '127.0.0.1');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (url, init) => fetch(origin + url, init);
  const foreign = { origin: 'https://example.invalid' };
  const { data: session } = await (await request('/api/bootstrap')).json();
  const headers = { 'X-Session-Token': session.sessionToken };

  await t.test('protect bootstrap by origin and all other API routes by token', async () => {
    assert.equal((await request('/api/bootstrap', { headers: foreign })).status, 403);
    assert.equal((await request('/api/health')).status, 401);
    assert.equal((await request('/api/triage/upload', { method: 'POST', headers: { 'X-Session-Token': 'invalid' } })).status, 401);
    assert.equal((await request('/api/health', { headers: { ...headers, ...foreign } })).status, 403);
    const { data: health } = await (await request('/api/health', { headers })).json();
    assert.ok(health.tools.length > 0);
    assert.ok(health.tools.every(tool => !tool.installed));
  });

  await t.test('protect terminal upgrades and support browser authentication', async () => {
    const url = origin.replace('http:', 'ws:') + '/ws/terminal';
    for (const [handshake, expected] of [[foreign, 403], [{}, 401], [{ 'X-Session-Token': 'invalid' }, 401]]) {
      const socket = new WebSocket(url, { headers: handshake });
      const [, response] = await once(socket, 'unexpected-response');
      assert.equal(response.statusCode, expected);
      response.resume();
    }
    const socket = new WebSocket(url, ['anvil-terminal', session.sessionToken], { origin });
    const [frame] = await once(socket, 'message');
    assert.equal(JSON.parse(frame).type, 'ready');
    assert.equal(socket.protocol, 'anvil-terminal');
    socket.close();
    await once(socket, 'close');
  });

  await t.test('store uploads with missing tools and restrict artifact downloads', async () => {
    const body = new FormData();
    body.set('file', new Blob(['sample']), 'sample.txt');
    const response = await request('/api/triage/upload', { method: 'POST', headers, body });
    assert.equal(response.status, 201);
    const { data: job } = await response.json();
    assert.ok(job.checks.some(check => check.status === 'not_installed'));
    const files = `/api/triage/${job.jobId}/files/`;
    assert.equal((await request(files + job.inputRelativePath)).status, 401);
    const file = await request(files + job.inputRelativePath, { headers });
    assert.equal(file.status, 200);
    assert.equal(await file.text(), 'sample');
    assert.equal((await request(files + 'job.json', { headers })).status, 403);
    assert.equal((await request(files + 'input%2F..%2Fjob.json', { headers })).status, 400);
    await fs.symlink('../job.json', path.join(root, job.jobId, 'input', 'link'));
    assert.equal((await request(files + 'input/link', { headers })).status, 403);
  });
});
