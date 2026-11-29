'use strict';
const fs = require('node:fs');
const path = require('node:path');

function summarize(rows, { since = 0, until = Infinity, now = Date.now() } = {}) {
  const requests = new Map();
  let legacyRows = 0;
  for (const row of rows) {
    if (!row.requestId) { legacyRows++; continue; }
    requests.set(row.requestId, { ...requests.get(row.requestId), ...row });
  }
  const counts = {}, pending = [], lastSuccessful = {};
  for (const request of requests.values()) {
    const time = Date.parse(request.at);
    if (!(time >= since && time <= until) || request.rpc !== 'tools/call' || !request.tool) continue;
    const count = counts[request.tool] ||= { success: 0, toolError: 0, rpcError: 0, httpError: 0, disconnected: 0, pending: 0 };
    if (request.event === 'disconnected') { count.disconnected++; continue; }
    if (request.event !== 'completed') {
      count.pending++; pending.push({ tool: request.tool, ageSeconds: Math.max(0, Math.floor((now - time) / 1000)) }); continue;
    }
    if (request.status !== 200) { count.httpError++; continue; }
    if (request.errorCode != null) { count.rpcError++; continue; }
    if (request.toolError || request.toolErrorCode) { count.toolError++; continue; }
    count.success++;
    const completed = request.completedAt || request.at;
    if (!lastSuccessful[request.tool] || Date.parse(completed) > Date.parse(lastSuccessful[request.tool])) lastSuccessful[request.tool] = completed;
  }
  return { counts, lastSuccessful, pending, legacyRowsIgnored: legacyRows,
    note: 'Success means the gateway finished a response without a recorded HTTP/RPC/tool error. Confirm important writes with native audit and document revision/read-back. Local verifier reads also appear in this log.' };
}
function main() {
  const argv = process.argv.slice(2);
  function arg(name, fallback) {
    const i = argv.indexOf(name);
    if (i < 0) return fallback;
    if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('Missing value for ' + name);
    return argv[i + 1];
  }
  const file = arg('--file', path.join(__dirname, '..', 'runtime', 'transport-trace.jsonl'));
  const minutes = Number(arg('--minutes', '10'));
  if (!Number.isFinite(minutes) || minutes <= 0) throw new Error('--minutes must be positive');
  const now = Date.now(), since = arg('--since') ? Date.parse(arg('--since')) : now - minutes * 60000;
  const until = arg('--until') ? Date.parse(arg('--until')) : now;
  if (!Number.isFinite(since) || !Number.isFinite(until) || since > until) throw new Error('Invalid time range; use ISO timestamps with timezone');
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const rows = []; let trailingPartialLine = false;
  for (let index = 0; index < lines.length; index++) {
    if (!lines[index].trim()) continue;
    try { rows.push(JSON.parse(lines[index])); }
    catch {
      if (index === lines.length - 1) trailingPartialLine = true;
      else throw new Error(`Invalid JSON at log line ${index + 1}`);
    }
  }
  console.log(JSON.stringify({ checkedAt: new Date(now).toISOString(), timezone: 'Asia/Shanghai',
    checkedAtBeijing: new Date(now).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }),
    since: new Date(since).toISOString(), until: new Date(until).toISOString(), trailingPartialLine,
    ...summarize(rows, { since, until, now }) }, null, 2));
}
module.exports = { summarize };
if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
