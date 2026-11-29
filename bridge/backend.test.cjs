'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createBackend } = require('./backend.cjs');

test('native launch handles paths with spaces and does not inherit plugin override', () => {
  const deepwriteExe = path.join('C:', 'Program Files', 'DeepWrite', 'DeepWrite.exe');
  const env = { KEEP: 'fixture', ELECTRON_RUN_AS_NODE: '0', DEEPWRITE_DUAL_NATIVE_BRIDGE: 'untrusted-plugin-entry' };
  let invocation;
  const child = {};
  const launch = createBackend({ deepwriteExe, env, spawnProcess: (...args) => { invocation = args; return child; } });
  assert.equal(launch(), child);
  assert.equal(invocation[0], deepwriteExe);
  assert.deepEqual(invocation[1], [path.join(path.dirname(deepwriteExe), 'resources', 'app.asar', 'out', 'main', 'extras', 'external-control', 'bridge-entry.js')]);
  assert.deepEqual(invocation[2], { env: { KEEP: 'fixture', ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  assert.equal(env.ELECTRON_RUN_AS_NODE, '0');
  assert.equal(env.DEEPWRITE_DUAL_NATIVE_BRIDGE, 'untrusted-plugin-entry');
});

test('explicit plugin launch receives exact native override and plugin entry', () => {
  let invocation;
  const pluginDirectory = path.join('C:', 'Plugin Folder', 'dual-chat');
  const nativeEntry = path.join('C:', 'Native Folder', 'entry.js');
  createBackend({ deepwriteExe: 'fixture.exe', nativeEntry, pluginDirectory,
    env: { DEEPWRITE_DUAL_NATIVE_BRIDGE: 'stale' }, spawnProcess: (...args) => { invocation = args; } })();
  assert.deepEqual(invocation[1], [path.join(pluginDirectory, 'mcp.cjs')]);
  assert.equal(invocation[2].env.DEEPWRITE_DUAL_NATIVE_BRIDGE, nativeEntry);
});

test('backend requires executable configuration without probing an installation', () => {
  assert.throws(() => createBackend(), /deepwriteExe is required/);
  assert.throws(() => createBackend({ deepwriteExe: ' ' }), /deepwriteExe is required/);
  assert.equal(typeof createBackend({ deepwriteExe: 'not-installed.exe' }), 'function');
});

test('bridge can be required with no installed plugin and injected launch needs no executable', () => {
  const { createBridge } = require('./stdio-on-demand.cjs');
  assert.doesNotThrow(() => createBridge({ launch() { throw new Error('unused'); } }));
  assert.throws(() => createBridge(), /deepwriteExe is required/);
});

test('bridge loads modules only from an explicitly selected plugin directory', t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'deepwrite-plugin-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'mcp.cjs'), 'module.exports = { shouldRoute: () => true };');
  fs.writeFileSync(path.join(directory, 'mcp-client.cjs'), 'module.exports = { callPlugin: async () => ({ fixture: true }) };');
  const { createBridge } = require('./stdio-on-demand.cjs');
  assert.doesNotThrow(() => createBridge({ pluginDirectory: directory, launch() { throw new Error('unused'); } }));
  fs.writeFileSync(path.join(directory, 'mcp-client.cjs'), 'throw new Error("unexpected plugin import");');
  delete require.cache[require.resolve(path.join(directory, 'mcp-client.cjs'))];
  assert.doesNotThrow(() => createBridge({ launch() { throw new Error('unused'); } }));
});
