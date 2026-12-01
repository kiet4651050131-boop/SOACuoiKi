const { AsyncLocalStorage } = require('node:async_hooks');
const { randomUUID } = require('node:crypto');

const storage = new AsyncLocalStorage();

function requestId() {
  return storage.getStore() || null;
}

function runWithRequestId(id, callback) {
  return storage.run(id || randomUUID(), callback);
}

module.exports = { requestId, runWithRequestId };
