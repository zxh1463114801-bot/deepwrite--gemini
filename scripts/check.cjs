'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
let count = 0;
for (const directory of ['bridge', 'scripts']) {
  for (const name of fs.readdirSync(path.join(root, directory))) {
    if (!name.endsWith('.cjs')) continue;
    const checked = spawnSync(process.execPath, ['--check', path.join(root, directory, name)], { encoding: 'utf8', windowsHide: true });
    if (checked.status !== 0) { process.stderr.write(checked.stderr || 'Syntax check failed\n'); process.exit(1); }
    count++;
  }
}
JSON.parse(fs.readFileSync(path.join(root, 'config.example.json'), 'utf8'));
console.log(`Syntax OK: ${count} JavaScript files and example configuration`);
