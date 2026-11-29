'use strict';
const { StringDecoder } = require('node:string_decoder');
const path = require('node:path');
const os = require('node:os');
const { createBackend } = require('./backend.cjs');
const { addRevisionGuidance } = require('./revision-guidance.cjs');

const MAX = 20 * 1024 * 1024;
function createBridge({
  deepwriteExe,
  nativeEntry,
  pluginDirectory,
  launch,
  send = value => process.stdout.write(JSON.stringify(value) + '\n'),
  pluginCall,
  pluginRouting,
  timeoutMs = 60000,
  exitTimeoutMs = 5000
} = {}) {
  launch ||= createBackend({ deepwriteExe, nativeEntry, pluginDirectory });
  // Plugin loading and routing are opt-in. A native bridge never imports it.
  const routing = pluginRouting || (pluginDirectory ? require(path.join(pluginDirectory, 'mcp.cjs')) : undefined);
  const callPlugin = pluginCall || (pluginDirectory ? require(path.join(pluginDirectory, 'mcp-client.cjs')).callPlugin : undefined);
  if (routing && (typeof routing.shouldRoute !== 'function' || typeof callPlugin !== 'function')) {
    throw new Error('Plugin routing requires shouldRoute and callPlugin');
  }
  let initialize, initialized, queue = Promise.resolve(), sequence = 0, queued = 0;
  function backend(request, initialOnly = false) {
    return new Promise((resolve, reject) => {
      let child, buffer = '', response, failed = false, settled = false, closing = false, dispatched = false;
      const decoder = new StringDecoder('utf8');
      const initId = `ondemand_init_${++sequence}`, callId = `ondemand_call_${sequence}`;
      const fail = () => {
        if (failed || settled) return;
        failed = true;
        close();
      };
      const hardTimer = setTimeout(fail, timeoutMs);
      let exitTimer, killTimer;
      function close() {
        if (closing) return;
        closing = true;
        // The request deadline ends when its reply arrives. Process teardown has
        // a separate bound and must not turn an on-time reply into a timeout.
        clearTimeout(hardTimer);
        child?.stdin.end();
        exitTimer = setTimeout(() => {
          failed = true;
          child?.kill();
          killTimer = setTimeout(() => child?.kill('SIGKILL'), exitTimeoutMs);
        }, exitTimeoutMs);
      }
      function finish() {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer); clearTimeout(exitTimer); clearTimeout(killTimer);
        if (failed || !response) reject(new Error('Backend unavailable'));
        else resolve({ ...response, id: request.id });
      }
      function write(value) {
        const line = JSON.stringify(value) + '\n';
        if (Buffer.byteLength(line) > MAX) return fail();
        child.stdin.write(line);
      }
      try {
        child = launch();
        child.stderr.resume();
        child.on('error', () => { failed = true; finish(); });
        child.on('exit', code => { if (code !== 0) failed = true; });
        child.on('close', () => { if (!closing) failed = true; finish(); });
        child.stdin.on('error', fail);
        child.stdout.on('data', chunk => {
          buffer += decoder.write(chunk);
          if (Buffer.byteLength(buffer) > MAX) return fail();
          let index;
          while ((index = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
            if (!line.trim()) continue;
            let value;
            try { value = JSON.parse(line); } catch { return fail(); }
            if (closing) continue;
            if (value.id === initId && !dispatched) {
              dispatched = true;
              if (initialOnly || value.error) {
                response = value;
                close();
              } else {
                write(initialized);
                write({ ...request, id: callId });
              }
            } else if (value.id === callId) {
              response = value;
              close();
            }
          }
        });
        write({ ...initialize, id: initId });
      } catch { failed = true; if (child) close(); else finish(); }
    });
  }
  async function handle(request) {
    const hasId = Object.hasOwn(request, 'id');
    if (!hasId) {
      if (request.method === 'notifications/initialized' && initialize) initialized = structuredClone(request);
      return;
    }
    let result;
    try {
      if (request.method === 'initialize') {
        if (initialize) return send({ jsonrpc: '2.0', id: request.id, error: { code: -32600, message: 'Already initialized' } });
        initialize = structuredClone(request);
        result = await backend(request, true);
        if (result.error) initialize = undefined;
      } else if (request.method === 'ping') {
        result = { jsonrpc: '2.0', id: request.id, result: {} };
      } else if (!initialize || !initialized) {
        result = { jsonrpc: '2.0', id: request.id, error: { code: -32002, message: 'Initialization required' } };
      } else if (request.method === 'tools/list' || request.method === 'tools/call') {
        const name = request.params?.name, args = request.params?.arguments || {};
        if (request.method === 'tools/call' && routing?.shouldRoute(name, args)) {
          // The plugin authenticates this exact client through the native server,
          // checks status during hello and rechecks before each call. Avoid holding
          // a second native connection for a redundant outer status preflight.
          const identity = initialize.params.clientInfo;
          const client = {
            name: typeof identity?.name === 'string' && identity.name.trim() || 'unknown',
            ...(typeof identity?.version === 'string' && identity.version.trim() ? { version: identity.version.trim() } : {})
          };
          try {
            const payload = await callPlugin({
              directory: path.join(os.homedir(), '.deepwrite', 'control'),
              client, tool: name, args
            });
            result = { jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } };
          } catch (error) {
            const code = routing.errorCode?.(error?.code) || 'external.not_ready';
            result = { jsonrpc: '2.0', id: request.id, result: { isError: true, content: [{ type: 'text', text: `${code}: ${routing.errorMessage?.(code) || 'Plugin unavailable'}` }] } };
          }
        } else result = await backend(request);
      } else {
        result = { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } };
      }
    } catch {
      if (request.method === 'initialize') initialize = undefined;
      result = { jsonrpc: '2.0', id: request.id, error: { code: -32603, message: 'DeepWrite backend unavailable' } };
    }
    send(addRevisionGuidance(request, result));
  }
  return {
    accept(request) {
      if (queued >= 64) {
        if (Object.hasOwn(request, 'id')) send({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'Request queue full' } });
        return Promise.resolve();
      }
      queued++;
      queue = queue.then(() => handle(request)).finally(() => { queued--; });
      return queue;
    },
    drain: () => queue
  };
}
function main() {
  const bridge = createBridge();
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  process.stdin.on('data', chunk => {
    buffer += decoder.write(chunk);
    if (Buffer.byteLength(buffer) > MAX) { process.stdin.destroy(); process.exitCode = 1; return; }
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
      try {
        const request = JSON.parse(line);
        if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') throw new Error();
        void bridge.accept(request);
      } catch {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON-RPC request' } }) + '\n');
      }
    }
  });
}
module.exports = { createBridge };
if (require.main === module) main();
