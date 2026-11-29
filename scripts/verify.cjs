'use strict';
// Real read-only smoke check; intentionally excluded from npm test.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const argv = process.argv.slice(2);
function argument(name, fallback) {
  const index = argv.indexOf(name);
  if (index < 0) return fallback;
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`Missing value for ${name}`);
  return value;
}
async function main() {
  const configPath = argument('--config', path.join(__dirname, '..', 'runtime', 'config.json'));
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const origin = argv.includes('--public') ? config.publicUrl : `http://127.0.0.1:${config.port}`;
  const endpoint = origin + '/mcp/' + config.staticAccessToken;
  let id = 0, session;
  const checks = [];
  const workId = argument('--work');
  const documentId = argument('--document');
  if (!!workId !== !!documentId) throw new Error('Use --work and --document together.');
  async function rpc(method, params, notification = false) {
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(session ? { 'Mcp-Session-Id': session } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', ...(notification ? {} : { id: ++id }), method, params }),
      signal: AbortSignal.timeout(75000)
    });
    session ||= response.headers.get('mcp-session-id');
    assert.equal(response.status, notification ? 202 : 200, `Unexpected HTTP status ${response.status}`);
    if (notification) return;
    const reply = await response.json();
    if (reply.error) throw new Error(`JSON-RPC error ${reply.error.code}`);
    return reply.result;
  }
  async function readTool(name, args = {}) {
    const result = await rpc('tools/call', { name, arguments: args });
    const text = result.content?.filter(item => item.type === 'text').map(item => item.text).join('\n') || '';
    if (result.isError) {
      const code = text.match(/external\.[a-z_]+/)?.[0] || 'unknown_tool_error';
      throw new Error(`Tool ${name}: ${code}; follow DeepWrite's approval/error instructions.`);
    }
    return JSON.parse(text);
  }
  try {
    for (const route of ['/mcp/wrong', '/mcp', '/authorize', '/register', '/token', '/.well-known/oauth-authorization-server']) {
      assert.equal((await fetch(origin + route, { signal: AbortSignal.timeout(20000) })).status, 404);
      checks.push('blocked ' + route);
    }
    assert.equal((await fetch(endpoint, { headers: { Origin: 'https://invalid.example' }, signal: AbortSignal.timeout(20000) })).status, 403);
    checks.push('foreign Origin rejected');
    assert.equal((await fetch(endpoint, { headers: { 'X-Forwarded-Host': 'invalid.example' }, signal: AbortSignal.timeout(20000) })).status, 421);
    checks.push('invalid forwarded host rejected');
    const initialized = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'deepwrite-gemini-verifier', version: '1.0' } });
    assert.ok(initialized.serverInfo && session); checks.push('initialize/session');
    await rpc('notifications/initialized', {}, true); checks.push('initialized notification');
    const tools = (await rpc('tools/list')).tools;
    assert.ok(tools.some(tool => tool.name === 'read_document') && tools.some(tool => tool.name === 'write_document'));
    checks.push('tools/list exposes document read/write');
    const status = await readTool('get_app_status');
    assert.equal(status.rendererReady, true, 'DeepWrite renderer must be ready');
    checks.push('get_app_status without tool error');
    let document;
    if (workId) {
      let offset = 0, revision, title, total = 0;
      const hash = crypto.createHash('sha256');
      do {
        const page = await readTool('read_document', { workId, documentId, offset, maxCharacters: 12000 });
        assert.equal(typeof page.content, 'string');
        assert.equal(typeof page.revision, 'string');
        assert.ok(page.revision.length > 0);
        if (revision) assert.equal(page.revision, revision, 'Document changed while paginating; inspect again');
        revision = page.revision; title = page.title;
        total += page.content.length; hash.update(page.content);
        assert.ok(total <= 20 * 1024 * 1024, 'Read limit exceeded');
        if (page.nextOffset !== null) assert.ok(Number.isInteger(page.nextOffset) && page.nextOffset > offset, 'Invalid nextOffset');
        offset = page.nextOffset;
      } while (offset !== null);
      document = { title, characters: total, hasRevision: true, complete: true, sha256: hash.digest('hex') };
      checks.push('document fully read; revision stable; text not printed');
    }
    const deleted = await fetch(endpoint, { method: 'DELETE', headers: { 'Mcp-Session-Id': session }, signal: AbortSignal.timeout(20000) });
    assert.equal(deleted.status, 200); session = undefined; checks.push('probe session deleted');
    console.log(JSON.stringify({ at: new Date().toISOString(), mode: 'read-only', public: argv.includes('--public'), passed: checks.length, checks, toolCount: tools.length, status, ...(document ? { document } : {}) }, null, 2));
  } catch (error) {
    throw new Error(String(error.message).replaceAll(config.staticAccessToken, '[REDACTED]'));
  } finally {
    if (session) await fetch(endpoint, { method: 'DELETE', headers: { 'Mcp-Session-Id': session }, signal: AbortSignal.timeout(10000) }).catch(() => {});
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
