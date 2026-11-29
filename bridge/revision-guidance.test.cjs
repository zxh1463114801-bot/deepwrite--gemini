'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { addRevisionGuidance, toolErrorCode } = require('./revision-guidance.cjs');

test('stale writes remain errors with original details and explicit safe recovery', () => {
  const request = { method: 'tools/call', params: { name: 'write_document' } };
  const reply = { id: 4, result: { isError: true, content: [
    { type: 'text', text: 'external.stale_revision: original error' }
  ] } };
  const original = structuredClone(reply);
  const result = addRevisionGuidance(request, reply);
  assert.equal(result.id, 4);
  assert.equal(result.result.isError, true);
  assert.deepEqual(result.result.content[0], reply.result.content[0]);
  assert.match(result.result.content[1].text, /read_document again/);
  assert.match(result.result.content[1].text, /Never reuse an old baseRevision/);
  assert.deepEqual(reply, original);
  assert.equal(toolErrorCode(result), 'external.stale_revision');
});

test('successes and unrelated errors or tools remain unchanged', () => {
  for (const reply of [
    { result: { content: [{ type: 'text', text: 'external.stale_revision: quoted document' }] } },
    { result: { isError: true, content: [{ type: 'text', text: 'external.unauthorized: denied' }] } },
    { error: { code: -32603, message: 'failure' } }
  ]) assert.equal(addRevisionGuidance({ method: 'tools/call', params: { name: 'write_document' } }, reply), reply);
  const reply = { result: { isError: true, content: [{ type: 'text', text: 'external.stale_revision: conflict' }] } };
  assert.equal(addRevisionGuidance({ method: 'tools/call', params: { name: 'other' } }, reply), reply);
});

test('tool discovery teaches recovery without changing tool schemas', () => {
  const other = { name: 'read_document', description: 'Read.' };
  const schema = { type: 'object', required: ['baseRevision'] };
  const reply = { result: { tools: [other, { name: 'write_document', description: 'Write.', inputSchema: schema }] } };
  const result = addRevisionGuidance({ method: 'tools/list' }, reply);
  assert.equal(result.result.tools[0], other);
  assert.equal(result.result.tools[1].inputSchema, schema);
  assert.match(result.result.tools[1].description, /latest text/);
});
