'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createBridge } = require('./stdio-on-demand.cjs');
const fixture = `
const readline=require('node:readline');
let init,ready=false,calls=0;
readline.createInterface({input:process.stdin}).on('line',line=>{
 const r=JSON.parse(line);
 if(r.method==='initialize'){init=r.params; const reply=JSON.stringify({jsonrpc:'2.0',id:r.id,result:{protocolVersion:init.protocolVersion,serverInfo:{name:'fixture'},identity:init.clientInfo}})+'\\n'; process.stdout.write(reply+reply);}
 else if(r.method==='notifications/initialized'){ready=r.params.marker==='original';}
 else if(r.method==='tools/call'&&r.params.name==='crash'){process.stderr.write('SECRET');process.exit(3);}
 else if(r.method==='tools/call'&&r.params.name==='hang'){}
 else { if(++calls>1)process.exit(8); const result=r.params?.name==='write_document'?{isError:true,content:[{type:'text',text:'external.stale_revision: original'}]}:r.params?.name==='error'?{isError:true,content:[{type:'text',text:'external.unauthorized: original'}]}:{ready,init,pid:process.pid,method:r.method,params:r.params};
 setTimeout(()=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n'),20);}
}).on('close',()=>setTimeout(()=>process.exit(0),30));
`;
function harness(options = {}) {
  const responses = [], children = [];
  let active = 0, peak = 0;
  const bridge = createBridge({
    ...options,
    launch() {
      const child = spawn(process.execPath, ['-e', fixture], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      children.push(child); active++; peak = Math.max(peak, active);
      child.on('close', () => active--);
      return child;
    },
    send(value) { assert.equal(active, 0, 'response waits for backend teardown'); responses.push(value); }
  });
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: { roots: {} }, clientInfo: { name: 'original Gemini', version: '9', extra: 'preserve' }, custom: 'exact' } };
  const ready = { jsonrpc: '2.0', method: 'notifications/initialized', params: { marker: 'original' } };
  const request = (id, name) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: { unique: id } } });
  return { bridge, responses, children, init, ready, request, peak: () => peak };
}
test('replays exact identity, protocol and initialization; fresh backend and serialized teardown', async () => {
  const h = harness();
  await h.bridge.accept(h.init);
  assert.equal(h.responses[0].result.serverInfo.name, 'fixture');
  assert.deepEqual(h.responses[0].result.identity, h.init.params.clientInfo);
  await h.bridge.accept(h.ready);
  await Promise.all([h.bridge.accept(h.request(2, 'one')), h.bridge.accept(h.request(3, 'two')), h.bridge.accept({ jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} })]);
  assert.equal(h.children.length, 4);
  assert.equal(h.peak(), 1);
  assert.deepEqual(h.responses.map(r => r.id), [1, 2, 3, 4]);
  for (const response of h.responses.slice(1)) {
    assert.equal(response.result.ready, true);
    assert.deepEqual(response.result.init, h.init.params);
  }
  assert.equal(new Set(h.responses.slice(1).map(r => r.result.pid)).size, 3);
  assert.deepEqual(h.responses[1].result.params, h.request(2, 'one').params);
});
test('tool error is preserved without retries and child failure is sanitized', async () => {
  const h = harness();
  await h.bridge.accept(h.init); await h.bridge.accept(h.ready);
  await h.bridge.accept(h.request(2, 'error'));
  assert.deepEqual(h.responses.at(-1).result, { isError: true, content: [{ type: 'text', text: 'external.unauthorized: original' }] });
  await h.bridge.accept(h.request(3, 'crash'));
  assert.deepEqual(h.responses.at(-1), { jsonrpc: '2.0', id: 3, error: { code: -32603, message: 'DeepWrite backend unavailable' } });
  assert.equal(h.children.length, 3);
  assert.ok(!JSON.stringify(h.responses).includes('SECRET'));
});
test('initialization sequencing and local ping do not launch unnecessary backends', async () => {
  const h = harness();
  await h.bridge.accept(h.request(0, 'early'));
  assert.equal(h.responses.at(-1).error.code, -32002);
  await h.bridge.accept(h.init);
  await h.bridge.accept(h.request(2, 'before-ready'));
  assert.equal(h.responses.at(-1).error.code, -32002);
  await h.bridge.accept({ jsonrpc: '2.0', id: 3, method: 'ping' });
  assert.deepEqual(h.responses.at(-1).result, {});
  assert.equal(h.children.length, 1);
});
test('stale document write returns recovery guidance without a second write', async () => {
  const h = harness();
  await h.bridge.accept(h.init); await h.bridge.accept(h.ready);
  await h.bridge.accept(h.request(2, 'write_document'));
  const reply = h.responses.at(-1);
  assert.equal(reply.result.isError, true);
  assert.equal(reply.result.content[0].text, 'external.stale_revision: original');
  assert.match(reply.result.content[1].text, /read_document again/);
  assert.equal(h.children.length, 2, 'only initialization and one tool dispatch');
  assert.equal(h.responses.length, 2);
});
test('hung request is bounded and does not retry', async () => {
  const h = harness({ timeoutMs: 300, exitTimeoutMs: 100 });
  await h.bridge.accept(h.init); await h.bridge.accept(h.ready);
  await h.bridge.accept(h.request(2, 'hang'));
  assert.equal(h.responses.at(-1).error.code, -32603);
  assert.equal(h.children.length, 2);
});
test('dual calls preserve identity, use plugin authorization and do not hold an extra native backend', async () => {
  const calls = [];
  const h = harness({ pluginRouting: {
    shouldRoute: name => name === 'list_conversations',
    errorCode: code => code === 'external.unauthorized' ? code : undefined,
    errorMessage: () => 'Unauthorized'
  }, pluginCall: async input => {
    calls.push(input);
    if (input.args.workId === 'denied') throw Object.assign(new Error('Denied'), { code: 'external.unauthorized' });
    return { conversations: [] };
  } });
  await h.bridge.accept(h.init); await h.bridge.accept(h.ready);
  await h.bridge.accept({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'list_conversations', arguments: {} } });
  assert.equal(h.children.length, 1);
  assert.deepEqual(calls[0].client, { name: 'original Gemini', version: '9' });
  assert.equal(calls[0].tool, 'list_conversations');
  assert.equal(h.responses.at(-1).result.isError, undefined);
  await h.bridge.accept({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'list_conversations', arguments: { workId: 'denied' } } });
  assert.equal(calls.length, 2);
  assert.equal(h.responses.at(-1).result.isError, true);
  assert.match(h.responses.at(-1).result.content[0].text, /^external\.unauthorized:/);
});

test('native tools are forwarded without implicitly enabling plugin routing', async () => {
  let pluginCalls = 0;
  const h = harness({ pluginCall: async () => { pluginCalls++; } });
  await h.bridge.accept(h.init); await h.bridge.accept(h.ready);
  for (const [id, name] of [[2, 'run_agent'], [3, 'list_conversations']]) {
    await h.bridge.accept(h.request(id, name));
    assert.equal(h.responses.at(-1).result.params.name, name);
  }
  assert.equal(pluginCalls, 0);
  assert.equal(h.children.length, 3);
});

test('a successful reply remains successful when normal teardown crosses the request deadline', async () => {
  const { EventEmitter } = require('node:events');
  const { Writable, PassThrough } = require('node:stream');
  const replies = [];
  const bridge = createBridge({
    timeoutMs: 60, exitTimeoutMs: 500,
    launch() {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.kill = () => { child.emit('exit', 1); child.emit('close'); };
      child.stdin = new Writable({
        write(chunk, encoding, callback) {
          const request = JSON.parse(chunk.toString());
          child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id,
            result: { protocolVersion: '2025-03-26', serverInfo: { name: 'slow-exit-fixture' } } }) + '\n');
          callback();
        },
        final(callback) {
          setTimeout(() => { child.emit('exit', 0); child.emit('close'); callback(); }, 120);
        }
      });
      return child;
    },
    send(reply) { replies.push(reply); }
  });
  await bridge.accept({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(replies[0].error, undefined);
  assert.equal(replies[0].result.serverInfo.name, 'slow-exit-fixture');
});
