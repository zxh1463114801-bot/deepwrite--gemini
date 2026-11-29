'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBridge } = require('./server.cjs');

async function fixture(t, extra = {}) {
  const state = { adapters: 0, active: 0, maxActive: 0, calls: [] };
  const token = 'http_sessions_fixture_token_1234567890';
  const config = {
    publicUrl: 'https://bridge.example.test', clientId: 'fixture-client',
    clientSecret: 'fixture-secret', approvalKey: 'fixture-approval', staticAccessToken: token,
    rpcTimeoutMs: 2000,
    ...extra,
    sessionFactory({ send }) {
      if (extra.sessionFactory) return extra.sessionFactory({ send });
      state.adapters++;
      let identity, count = 0;
      return {
        async accept(request) {
          if (request.method.startsWith('notifications/')) return;
          let result;
          if (request.method === 'initialize') {
            identity = structuredClone(request.params.clientInfo);
            result = { protocolVersion: '2024-11-05', capabilities: { tools: {} },
              serverInfo: { name: 'fixture-native', version: '1.2.3' }, identity };
          } else if (request.method === 'tools/call') {
            state.active++;
            state.maxActive = Math.max(state.maxActive, state.active);
            try {
              await new Promise(resolve => setTimeout(resolve, 15));
              result = { identity, count: ++count };
              state.calls.push(identity.name);
            } finally { state.active--; }
          } else result = {};
          send({ jsonrpc: '2.0', id: request.id, result });
        }
      };
    }
  };
  const server = createBridge(config);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  config.port = server.address().port;
  t.after(() => server.listening ? new Promise(resolve => {
    server.close(resolve); server.closeAllConnections();
  }) : undefined);
  async function request(message, { session, path = '/mcp/' + token, headers = {}, method = 'POST' } = {}) {
    const raw = message === undefined ? undefined : JSON.stringify(message);
    return new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port: config.port, path, method,
        headers: { 'Content-Type': 'application/json',
          ...(session ? { 'Mcp-Session-Id': session } : {}), ...headers } }, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers,
          body: body ? JSON.parse(body) : null }));
      });
      req.on('error', reject);
      req.end(raw);
    });
  }
  async function initialize(index) {
    const identity = { name: 'client-' + index, version: 'v' + index };
    const response = await request({ jsonrpc: '2.0', id: 'init-' + index, method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: identity } });
    assert.equal(response.status, 200);
    assert.equal(response.body.id, 'init-' + index);
    assert.deepEqual(response.body.result.identity, identity);
    assert.deepEqual(response.body.result.serverInfo, { name: 'fixture-native', version: '1.2.3' });
    const session = response.headers['mcp-session-id'];
    assert.equal(typeof session, 'string');
    const notification = await request({ jsonrpc: '2.0', method: 'notifications/initialized' }, { session });
    assert.equal(notification.status, 202);
    return { session, identity };
  }
  return { state, request, initialize, server };
}
const call = id => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'fixture', arguments: {} } });

test('25 HTTP sessions retain independent client identities and earlier sessions remain usable', async t => {
  const { state, request, initialize } = await fixture(t);
  const sessions = [];
  for (let index = 0; index < 25; index++) {
    const item = await initialize(index);
    sessions.push(item);
    const response = await request(call(index), item);
    assert.equal(response.status, 200);
    assert.equal(response.body.id, index);
    assert.deepEqual(response.body.result, { identity: item.identity, count: 1 });
  }
  assert.equal(new Set(sessions.map(item => item.session)).size, 25);
  assert.equal(state.adapters, 25);
  for (const item of sessions) {
    const response = await request(call('revisit'), item);
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.result, { identity: item.identity, count: 2 });
  }
});

test('native calls serialize globally across independent HTTP session adapters', async t => {
  const { state, request, initialize } = await fixture(t);
  const sessions = [];
  for (let index = 0; index < 4; index++) sessions.push(await initialize(index));
  const responses = await Promise.all(sessions.map((item, index) => request(call(index), item)));
  for (let index = 0; index < responses.length; index++) {
    assert.equal(responses[index].status, 200);
    assert.deepEqual(responses[index].body.result, { identity: sessions[index].identity, count: 1 });
  }
  assert.equal(state.calls.length, 4);
  assert.equal(state.maxActive, 1);
});

test('capability token, origin, host and initialization boundaries remain enforced', async t => {
  const { state, request, initialize } = await fixture(t);
  assert.equal((await request(call(1), { path: '/mcp/invalid-token' })).status, 404);
  assert.equal((await request(call(1), { headers: { Origin: 'https://attacker.example' } })).status, 403);
  assert.equal((await request(call(1), { headers: { Host: 'attacker.example' } })).status, 421);
  assert.equal((await request(call(1), { headers: { 'X-Forwarded-Host': 'attacker.example' } })).status, 421);
  assert.equal(state.adapters, 0);
  const item = await initialize(0);
  const duplicate = await request({ jsonrpc: '2.0', id: 2, method: 'initialize',
    params: { clientInfo: { name: 'replacement', version: '0' } } }, item);
  assert.equal(duplicate.status, 400);
  assert.equal(state.adapters, 1);
  const response = await request(call(3), item);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.result.identity, item.identity);
});
test('restart restores exact initialized identities, without replaying tool calls; DELETE stays deleted', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-session-restart-'));
  const extra = { sessionStateFile: path.join(dir, 'sessions.json') };
  const first = await fixture(t, extra);
  const a = await first.initialize(1), b = await first.initialize(2);
  await first.request(call('before'), a);
  await first.request(undefined, { ...b, method: 'DELETE' });
  await new Promise(resolve => {
    first.server.close(resolve); first.server.closeAllConnections();
  });
  const second = await fixture(t, extra);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(second.state.calls, []);
  const result = await second.request(call('after'), a);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.result, { identity: a.identity, count: 1 });
  assert.equal((await second.request(call('deleted'), b)).status, 404);
  assert.equal((await second.request(call('unknown'), { session: 'unknown-original-id' })).status, 404);
  assert.deepEqual(second.state.calls, ['client-1']);
});

test('trace records incoming and completed failed initialization without leaking credentials', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-trace-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const traceFile = path.join(dir, 'transport.jsonl');
  const { request } = await fixture(t, {
    transportTraceFile: traceFile,
    sessionFactory: ({ send }) => ({
      async accept(request) {
        send({ jsonrpc: '2.0', id: request.id,
          error: { code: -32603, message: 'SECRET internal backend failure' } });
      }
    })
  });
  const result = await request({ jsonrpc: '2.0', id: 17, method: 'initialize', params: {} });
  assert.equal(result.status, 200);
  assert.equal(result.body.error.code, -32603);
  await new Promise(resolve => setTimeout(resolve, 100));
  const text = fs.readFileSync(traceFile, 'utf8');
  const rows = text.trim().split('\n').map(line => JSON.parse(line));
  const complete = rows.find(row => row.event === 'completed');
  assert.equal(complete?.errorCode, -32603);
  assert.equal(typeof complete.durationMs, 'number');
  assert.ok(rows.some(row => row.event === 'received'));
  assert.ok(!text.includes('SECRET') && !text.includes('http_sessions_fixture_token'));
});
