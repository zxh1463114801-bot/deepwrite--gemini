'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_BYTES = 8 * 1024 * 1024;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const rpcId = value => value === null || typeof value === 'string' ||
  (typeof value === 'number' && Number.isFinite(value));
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

function createSessionStore({ file, issuer, clientId, ttlMs = 86400000, maxSessions = 2048 }) {
  if (typeof file !== 'string' || !file || typeof issuer !== 'string' || !issuer ||
      typeof clientId !== 'string' || !clientId || !Number.isFinite(ttlMs) || ttlMs <= 0 ||
      !Number.isSafeInteger(maxSessions) || maxSessions <= 0) {
    throw new TypeError('Invalid session store configuration');
  }

  function clean(record, now) {
    if (!object(record) || typeof record.id !== 'string' ||
        !/^[A-Za-z0-9_-]{43,}$/.test(record.id) || record.clientId !== clientId ||
        typeof record.initialized !== 'boolean' || typeof record.notified !== 'boolean' ||
        !Number.isFinite(record.createdAt) || !Number.isFinite(record.lastUsed) ||
        record.createdAt < 0 || record.lastUsed < record.createdAt ||
        now - record.lastUsed >= ttlMs) return null;
    const request = record.initialize;
    if (!object(request) || request.jsonrpc !== '2.0' || request.method !== 'initialize' ||
        !own(request, 'id') || !rpcId(request.id) || !object(request.params) ||
        !object(request.params.clientInfo) || typeof request.params.clientInfo.name !== 'string' ||
        typeof request.params.clientInfo.version !== 'string') return null;
    const notification = record.initializedNotification;
    if (notification !== undefined && (!object(notification) || notification.jsonrpc !== '2.0' ||
        notification.method !== 'notifications/initialized' || own(notification, 'id') ||
        (own(notification, 'params') && !object(notification.params)))) return null;
    const result = record.initializationResult;
    if (result !== undefined && (!object(result) || result.jsonrpc !== '2.0' ||
        !own(result, 'id') || !rpcId(result.id) || result.id !== request.id ||
        !object(result.result) || typeof result.result.protocolVersion !== 'string' ||
        own(result, 'method') || own(result, 'error'))) return null;
    const cleaned = {
      id: record.id, clientId: record.clientId, initialize: request,
      initialized: record.initialized, notified: record.notified,
      lastUsed: record.lastUsed, createdAt: record.createdAt,
    };
    if (notification !== undefined) cleaned.initializedNotification = notification;
    if (result !== undefined) cleaned.initializationResult = result;
    return cleaned;
  }

  function normalize(records) {
    if (!Array.isArray(records) || records.length > maxSessions) {
      throw new Error('Session record count exceeds limit or is invalid');
    }
    const now = Date.now();
    const seen = new Set();
    return records.map(record => clean(record, now)).filter(record => {
      if (!record) return false;
      if (seen.has(record.id)) throw new Error('Duplicate session identifier');
      seen.add(record.id);
      return true;
    });
  }

  return {
    load() {
      let bytes;
      try {
        const fd = fs.openSync(file, 'r');
        try {
          if (fs.fstatSync(fd).size > MAX_BYTES) throw new Error('Session store exceeds byte limit');
          bytes = fs.readFileSync(fd);
        } finally { fs.closeSync(fd); }
      } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
      }
      if (bytes.length > MAX_BYTES) throw new Error('Session store exceeds byte limit');
      const data = JSON.parse(bytes.toString('utf8'));
      if (!object(data) || data.schema !== 1 || data.issuer !== issuer || data.clientId !== clientId) {
        throw new Error('Incompatible session store');
      }
      return normalize(data.records);
    },
    save(records) {
      const data = JSON.stringify({ schema: 1, issuer, clientId, records: normalize(records) });
      if (Buffer.byteLength(data) > MAX_BYTES) throw new Error('Session store exceeds byte limit');
      const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
      let fd;
      try {
        fd = fs.openSync(temp, 'wx', 0o600);
        fs.writeFileSync(fd, data, 'utf8');
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = undefined;
        fs.renameSync(temp, file);
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
        try { fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    },
  };
}

module.exports = { createSessionStore };
