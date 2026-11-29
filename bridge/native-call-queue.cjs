'use strict';
function createNativeCallQueue({ maxWaiting = 8, waitMs = 5000 } = {}) {
  let active = false;
  const waiting = [];
  const busy = () => Object.assign(new Error('Native call queue busy'), { status: 429 });
  function advance() {
    if (active || !waiting.length) return;
    const item = waiting.shift();
    clearTimeout(item.timer);
    active = true;
    Promise.resolve().then(item.run).then(item.resolve, item.reject).finally(() => {
      active = false;
      advance();
    });
  }
  return run => new Promise((resolve, reject) => {
    if (active && waiting.length >= maxWaiting) return reject(busy());
    const item = { run, resolve, reject };
    item.timer = setTimeout(() => {
      const index = waiting.indexOf(item);
      if (index < 0) return;
      waiting.splice(index, 1);
      reject(busy());
    }, waitMs);
    waiting.push(item);
    advance();
  });
}
module.exports = { createNativeCallQueue };
