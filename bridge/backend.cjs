'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');

function createBackend({ deepwriteExe, nativeEntry, pluginDirectory, spawnProcess = spawn, env = process.env } = {}) {
  if (typeof deepwriteExe !== 'string' || !deepwriteExe.trim()) throw new Error('deepwriteExe is required');
  const entry = nativeEntry || path.join(path.dirname(deepwriteExe), 'resources', 'app.asar', 'out', 'main', 'extras', 'external-control', 'bridge-entry.js');
  return () => {
    const childEnv = { ...env, ELECTRON_RUN_AS_NODE: '1' };
    // Do not inherit a plugin bridge override into a native-only launch.
    delete childEnv.DEEPWRITE_DUAL_NATIVE_BRIDGE;
    if (pluginDirectory) childEnv.DEEPWRITE_DUAL_NATIVE_BRIDGE = entry;
    return spawnProcess(deepwriteExe, [pluginDirectory ? path.join(pluginDirectory, 'mcp.cjs') : entry], {
      env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
    });
  };
}

module.exports = { createBackend };
