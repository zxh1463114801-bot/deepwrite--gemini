'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionStore } = require('./session-store.cjs');

function fixture(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sessions.json');
  const options = { file, issuer: 'local-issuer', clientId: 'oauth-client', ...extra };
  return { file, dir, store: createSessionStore(options), options };
}
function record(char = 'a', name = 'Original client') {
  const now = Date.now();
  return {
    id: char.repeat(43), clientId: 'oauth-client', createdAt: now, lastUsed: now,
    initialize: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-03-26', capabilities: { experimental: { original: true } },
      clientInfo: { name, version: '1.2', custom: 'preserved' }, arbitrary: [1, 'original'],
    } },
    initializedNotification: { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    initializationResult: { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26', capabilities: {} } },
    initialized: false, notified: false,
  };
}
test('round trips multiple original client identities without upgrading state', t => {
  const { store, dir } = fixture(t);
  const records = [record('a', 'Client A'), record('b', 'Client B')];
  store.save(records);
  assert.deepEqual(store.load(), records);
  assert.equal(fs.readdirSync(dir).length, 1);
  store.save([records[1]]);
  assert.deepEqual(store.load(), [records[1]]);
  store.save([]);
  assert.deepEqual(store.load(), []);
});
test('missing file is empty; invalid and expired records are omitted', t => {
  const { store } = fixture(t, { ttlMs: 10000 });
  assert.deepEqual(store.load(), []);
  const expired = record('b');
  expired.createdAt -= 20000;
  expired.lastUsed -= 20000;
  const tool = record('c');
  tool.initialize.method = 'tools/call';
  const invalidNotification = record('d');
  invalidNotification.initializedNotification.id = 4;
  const wrongClient = record('e');
  wrongClient.clientId = 'other-client';
  store.save([record(), expired, tool, invalidNotification, wrongClient]);
  assert.equal(store.load().length, 1);
});
test('unknown record properties, including tool calls, are never persisted', t => {
  const { store, file } = fixture(t);
  const item = record();
  item.toolCalls = [{ method: 'tools/call', params: { secret: 'not-saved' } }];
  store.save([item]);
  assert.equal(fs.readFileSync(file, 'utf8').includes('not-saved'), false);
  assert.equal(Object.hasOwn(store.load()[0], 'toolCalls'), false);
});
test('corrupt and incompatible envelopes fail closed without rescue', t => {
  const { store, file, options } = fixture(t);
  fs.writeFileSync(file, '{broken');
  assert.throws(() => store.load());
  store.save([record()]);
  assert.throws(() => createSessionStore({ ...options, issuer: 'different' }).load(), /Incompatible/);
  assert.throws(() => createSessionStore({ ...options, clientId: 'different' }).load(), /Incompatible/);
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.schema = 2;
  fs.writeFileSync(file, JSON.stringify(data));
  assert.throws(() => store.load(), /Incompatible/);
});
test('bounds and serialization errors leave previous file intact', t => {
  const { store, file } = fixture(t, { maxSessions: 1 });
  store.save([record()]);
  const before = fs.readFileSync(file, 'utf8');
  assert.throws(() => store.save([record(), record('b')]), /count/);
  const oversized = record();
  oversized.initialize.params.large = 'x'.repeat(8 * 1024 * 1024);
  assert.throws(() => store.save([oversized]), /byte limit/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});
test('load expires records and rejects invalid JSON-RPC fields independently', t => {
  const { store, file } = fixture(t, { ttlMs: 10000 });
  const valid = record();
  store.save([valid]);
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const expired = record('b');
  expired.createdAt -= 20000;
  expired.lastUsed -= 20000;
  const badId = record('c');
  badId.initialize.id = {};
  const badParams = record('d');
  badParams.initialize.params = [];
  const badRpc = record('e');
  badRpc.initialize.jsonrpc = '1.0';
  const badResult = record('f');
  badResult.initializationResult.id = 99;
  data.records.push(expired, badId, badParams, badRpc, badResult);
  fs.writeFileSync(file, JSON.stringify(data));
  assert.deepEqual(store.load(), [valid]);
});
