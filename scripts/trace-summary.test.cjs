'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { summarize } = require('./trace-summary.cjs');
const at = '2026-11-29T03:00:00.000Z';
const row = (id, extra = {}) => ({ requestId: id, at, rpc: 'tools/call', tool: 'write_document', event: 'completed', status: 200, ...extra });
test('pairs request stages once and excludes tool/RPC/HTTP errors from successful writes', () => {
  const result = summarize([
    row('a', { event: 'received', tool: undefined, rpc: undefined }), row('a', { event: 'parsed' }), row('a'),
    row('b', { toolError: true, toolErrorCode: 'external.stale_revision' }),
    row('c', { status: 429 }), row('d', { errorCode: -32603 })
  ]);
  assert.deepEqual(result.counts.write_document, { success: 1, toolError: 1, rpcError: 1, httpError: 1, disconnected: 0, pending: 0 });
});
test('a disconnected request is not an indefinitely pending tool call', () => {
  const result = summarize([row('a', { event: 'disconnected' }), row('b', { event: 'parsed' })], { now: Date.parse(at) + 120000 });
  assert.equal(result.counts.write_document.disconnected, 1);
  assert.equal(result.counts.write_document.pending, 1);
  assert.deepEqual(result.pending, [{ tool: 'write_document', ageSeconds: 120 }]);
});
test('time boundaries and missing legacy request ids cannot inflate verified counts', () => {
  const result = summarize([row('a'), row('b', { at: '2026-11-29T04:00:00Z' }), { ...row('c'), requestId: undefined }], { since: Date.parse(at), until: Date.parse(at) });
  assert.equal(result.counts.write_document.success, 1);
  assert.equal(result.legacyRowsIgnored, 1);
  assert.ok(!JSON.stringify(result).includes('requestId'));
});
