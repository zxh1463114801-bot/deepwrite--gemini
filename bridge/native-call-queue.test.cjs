'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createNativeCallQueue } = require('./native-call-queue.cjs');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
test('serializes across sessions and continues after a failed call', async () => {
  const queue = createNativeCallQueue();
  let active = 0, peak = 0;
  const results = await Promise.allSettled([0, 1, 2].map(i => queue(async () => {
    peak = Math.max(peak, ++active);
    await sleep(5);
    active--;
    if (i === 1) throw new Error('fixture failure');
    return i;
  })));
  assert.equal(peak, 1);
  assert.deepEqual(results.map(x => x.status), ['fulfilled', 'rejected', 'fulfilled']);
  assert.equal(results[2].value, 2);
});
test('expired queued operations never execute later', async () => {
  const queue = createNativeCallQueue({ waitMs: 10 });
  let executed = false;
  const first = queue(() => sleep(30));
  await assert.rejects(queue(() => { executed = true; }), { status: 429 });
  await first;
  assert.equal(executed, false);
});
test('caps waiting requests without dispatching rejected work', async () => {
  const queue = createNativeCallQueue({ maxWaiting: 1 });
  const first = queue(() => sleep(10));
  const second = queue(() => 2);
  await assert.rejects(queue(() => assert.fail('must not execute')), { status: 429 });
  await first;
  assert.equal(await second, 2);
});
