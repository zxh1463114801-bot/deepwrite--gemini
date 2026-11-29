'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createBridge: createStdioSession } = require('./stdio-on-demand.cjs');
const { createNativeCallQueue } = require('./native-call-queue.cjs');
const { createSessionStore } = require('./session-store.cjs');
const { toolErrorCode } = require('./revision-guidance.cjs');

const random = () => crypto.randomBytes(32).toString('base64url');
const digest = value => crypto.createHash('sha256').update(value).digest('base64url');
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const escapeHtml = value => String(value).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function createBridge(config) {
  const backendTimeoutMs = config.backendTimeoutMs || 60000;
  const backendExitTimeoutMs = config.backendExitTimeoutMs || 5000;
  const rpcTimeoutMs = config.rpcTimeoutMs || backendTimeoutMs + 2 * backendExitTimeoutMs + 5000;
  const writeTrace = value => {
    if (config.transportTraceFile) fs.appendFile(config.transportTraceFile,
      JSON.stringify(value) + '\n', () => {});
  };
  const nativeCall = createNativeCallQueue();
  const publicUrl = new URL(config.publicUrl);
  if (publicUrl.protocol !== 'https:' && !(publicUrl.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(publicUrl.hostname))) {
    throw new Error('publicUrl must be HTTPS or loopback HTTP');
  }
  if (!config.clientId || !config.clientSecret || !config.approvalKey) throw new Error('Missing credentials');
  const issuer = publicUrl.origin;
  const resource = issuer + '/mcp';
  const clients = new Map([[config.clientId, { secret: config.clientSecret, redirects: new Set(config.redirectUris || []) }]]);
  const pending = new Map(), codes = new Map(), tokens = new Map(), refresh = new Map(), sessions = new Map();
  if (!/^[A-Za-z0-9_-]{32,}$/.test(config.staticAccessToken || '')) throw new Error('Missing static access token');
  tokens.set(config.staticAccessToken, { clientId: config.clientId, expires: Number.POSITIVE_INFINITY });
  const sessionStore = config.sessionStateFile ? createSessionStore({
    file: config.sessionStateFile, issuer, clientId: config.clientId
  }) : null;
  function saveSessions() {
    sessionStore?.save([...sessions.values()].filter(s => s.initialized && !s.disposed).map(s => ({
      id: s.id, clientId: s.clientId, initialize: s.initialize,
      initializationResult: s.initializationResult,
      initializedNotification: s.initializedNotification,
      initialized: s.initialized, notified: s.notified,
      createdAt: s.createdAt, lastUsed: s.lastUsed
    })));
  }
  const consentTtl = Math.min(config.consentTtlSeconds || 1800, 3600) * 1000;
  const consentFile = config.consentStateFile;
  if (consentFile && fs.existsSync(consentFile)) {
    const saved = JSON.parse(fs.readFileSync(consentFile, 'utf8'));
    if (saved.issuer === issuer && saved.clientId === config.clientId) {
      for (const [key, value] of saved.pending || []) {
        if (value.expires > Date.now() && value.client_id === config.clientId) pending.set(key, value);
      }
    }
  }
  function saveConsents() {
    if (!consentFile) return;
    const temporary = consentFile + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify({ issuer, clientId: config.clientId,
      pending: [...pending].filter(([, value]) => value.expires > Date.now()) }), { mode: 0o600 });
    fs.renameSync(temporary, consentFile);
  }
  const loginAttempts = new Map();
  const ttl = Math.min(config.tokenTtlSeconds || 900, 3600) * 1000;
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    'Referrer-Policy': 'no-referrer' };
  const send = (res, status, value, extra = {}) => {
    if (res.writableEnded) return;
    if (res.trace) {
      if (value && typeof value === 'object') {
        res.trace.errorCode = value.error?.code;
        res.trace.toolError = value.result?.isError || undefined;
        res.trace.toolErrorCode = toolErrorCode(value);
      }
    }
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json', ...extra });
    res.end(typeof value === 'string' ? value : JSON.stringify(value));
  };
  const oauthError = (res, error, status = 400) => send(res, status, { error });
  const safeRedirect = raw => {
    try {
      const u = new URL(raw);
      return !u.username && !u.password && !u.hash && (u.protocol === 'https:' ||
        (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)));
    } catch { return false; }
  };
  async function body(req) {
    let size = 0, parts = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1024 * 1024) throw Object.assign(new Error('Request too large'), { status: 413 });
      parts.push(chunk);
    }
    const raw = Buffer.concat(parts).toString('utf8');
    if ((req.headers['content-type'] || '').split(';')[0] === 'application/x-www-form-urlencoded') {
      return Object.fromEntries(new URLSearchParams(raw));
    }
    return raw ? JSON.parse(raw) : {};
  }
  function issue(clientId) {
    const accessToken = random(), refreshToken = random();
    tokens.set(accessToken, { clientId, expires: Date.now() + ttl });
    refresh.set(refreshToken, { clientId, expires: Date.now() + 86400000 });
    return { access_token: accessToken, token_type: 'Bearer', expires_in: ttl / 1000,
      refresh_token: refreshToken, scope: 'mcp', resource };
  }
  function authenticateClient(req, form) {
    let id = form.client_id, secret = form.client_secret;
    if (req.headers.authorization?.startsWith('Basic ')) {
      const basic = Buffer.from(req.headers.authorization.slice(6), 'base64').toString();
      const split = basic.indexOf(':');
      try { id = decodeURIComponent(basic.slice(0, split)); secret = decodeURIComponent(basic.slice(split + 1)); } catch { return null; }
    }
    const client = clients.get(id);
    return client && equal(client.secret, secret) ? id : null;
  }
  function startSession(clientId, saved) {
    const session = { id: random(), clientId, pending: new Map(), nextId: 1,
      initialized: false, notified: false, createdAt: Date.now(), lastUsed: Date.now(), disposed: false,
      ...saved, restoreNeeded: !!saved };
    session.adapter = (config.sessionFactory || createStdioSession)({
      deepwriteExe: config.deepwriteExe, nativeEntry: config.nativeEntry,
      pluginDirectory: config.pluginDirectory,
      timeoutMs: backendTimeoutMs, exitTimeoutMs: backendExitTimeoutMs,
      send(msg) {
      const entry = session.pending.get(msg.id);
      if (!entry) return;
      session.pending.delete(msg.id);
      clearTimeout(entry.timer);
      entry.resolve(msg);
    } });
    sessions.set(session.id, session);
    return session;
  }
  function disposeSession(session) {
    session.disposed = true;
    sessions.delete(session.id);
    saveSessions();
  }
  async function rpc(session, msg) {
    if (session.restoreNeeded) {
      session.restoring ||= (async () => {
        const restored = await rawRpc(session, session.initialize);
        if (restored.error ||
            restored.result?.protocolVersion !== session.initializationResult?.result?.protocolVersion) {
          throw new Error('Session protocol changed');
        }
        if (session.notified) await rawRpc(session, session.initializedNotification);
        session.restoreNeeded = false;
      })();
      try { await session.restoring; } catch (error) { disposeSession(session); throw error; }
    }
    return rawRpc(session, msg);
  }
  function rawRpc(session, msg) {
    session.lastUsed = Date.now();
    if (session.disposed) return Promise.reject(new Error('Session closed'));
    if (msg.id === undefined) return session.adapter.accept(msg).then(() => null);
    const localId = session.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(localId);
        reject(new Error('MCP request timed out'));
      }, rpcTimeoutMs);
      session.pending.set(localId, { resolve: result => resolve({ ...result, id: msg.id }), reject, timer });
      session.adapter.accept({ ...msg, id: localId }).catch(() => {
        const entry = session.pending.get(localId);
        if (!entry) return;
        clearTimeout(entry.timer);
        session.pending.delete(localId);
        entry.reject(new Error('MCP request failed'));
      });
    });
  }
  for (const saved of sessionStore?.load() || []) startSession(saved.clientId, saved);
  const server = http.createServer(async (req, res) => {
    const trace = { at: new Date().toISOString(), method: req.method,
      requestId: crypto.randomBytes(6).toString('hex'),
      session: req.headers['mcp-session-id'] ? digest(req.headers['mcp-session-id']).slice(0, 12) : null };
    const startedAt = Date.now();
    res.trace = trace;
    writeTrace({ ...trace, event: 'received' });
    res.once('finish', () => writeTrace({ ...trace, event: 'completed',
      completedAt: new Date().toISOString(), status: res.statusCode, durationMs: Date.now() - startedAt }));
    res.once('close', () => {
      if (!res.writableFinished) writeTrace({ ...trace, event: 'disconnected',
        completedAt: new Date().toISOString(), durationMs: Date.now() - startedAt });
    });
    try {
      // Dedicated capability URL gateway: the copied OAuth routes remain unreachable.
      if (!equal(req.url, '/mcp/' + config.staticAccessToken)) return send(res, 404, { error: 'Not found' });
      if (!['GET', 'POST', 'DELETE', 'OPTIONS'].includes(req.method)) return send(res, 405, { error: 'Method not allowed' });
      req.url = '/mcp';
      req.headers.authorization = 'Bearer ' + config.staticAccessToken;
      const allowedHosts = new Set([publicUrl.host, `127.0.0.1:${config.port || 18743}`, `localhost:${config.port || 18743}`]);
      if (!allowedHosts.has(req.headers.host)) return send(res, 421, { error: 'Invalid host' });
      if (req.headers['x-forwarded-host'] && !allowedHosts.has(req.headers['x-forwarded-host'])) return send(res, 421, { error: 'Invalid forwarded host' });
      const url = new URL(req.url, issuer);
      const pathname = url.pathname;
      // Privacy-preserving browser redirects can produce an opaque Origin on the
      // consent form. This endpoint also requires an unguessable, expiring nonce
      // and the local approval password. Keep opaque origins blocked for MCP.
      const opaqueConsentOrigin = req.headers.origin === 'null' && pathname === '/authorize' &&
        ['GET', 'POST'].includes(req.method);
      if (req.headers.origin && req.headers.origin !== issuer && !opaqueConsentOrigin) {
        console.warn(JSON.stringify({ event: 'origin_rejected', method: req.method,
          path: pathname, origin: req.headers.origin }));
        return send(res, 403, { error: 'Invalid origin' });
      }
      if (req.method === 'OPTIONS') return send(res, 204, '', { Allow: 'GET, POST, DELETE, OPTIONS' });
      if (req.method === 'GET' && (pathname === '/.well-known/oauth-authorization-server' ||
          pathname === '/.well-known/oauth-authorization-server/mcp' ||
          pathname === '/mcp/.well-known/oauth-authorization-server')) {
        return send(res, 200, { issuer, authorization_endpoint: issuer + '/authorize',
          token_endpoint: issuer + '/token', registration_endpoint: issuer + '/register',
          response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
          scopes_supported: ['mcp'] });
      }
      if (req.method === 'GET' && (pathname === '/.well-known/oauth-protected-resource' ||
          pathname === '/.well-known/oauth-protected-resource/mcp' ||
          pathname === '/mcp/.well-known/oauth-protected-resource')) {
        return send(res, 200, { resource, authorization_servers: [issuer], scopes_supported: ['mcp'],
          bearer_methods_supported: ['header'] });
      }
      if (pathname === '/register' && req.method === 'POST') {
        if (!config.enableDynamicRegistration) return oauthError(res, 'registration_not_supported', 403);
        const form = await body(req);
        if (!Array.isArray(form.redirect_uris) || !form.redirect_uris.length ||
            form.redirect_uris.length > 10 || !form.redirect_uris.every(safeRedirect) ||
            clients.size >= 100) return oauthError(res, 'invalid_redirect_uri');
        const clientId = random(), secret = random();
        clients.set(clientId, { secret, redirects: new Set(form.redirect_uris) });
        return send(res, 201, { client_id: clientId, client_secret: secret,
          client_id_issued_at: Math.floor(Date.now() / 1000), client_secret_expires_at: 0,
          redirect_uris: form.redirect_uris, grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'], token_endpoint_auth_method: 'client_secret_post' });
      }
      if (pathname === '/authorize' && req.method === 'GET') {
        const p = Object.fromEntries(url.searchParams), client = clients.get(p.client_id);
        if (!client || !safeRedirect(p.redirect_uri)) return oauthError(res, 'invalid_request');
        // A fixed client can have an explicit allowlist. Without one, its first consent-approved
        // URI is pinned below; the password holder sees and approves that exact destination.
        if (client.redirects.size && !client.redirects.has(p.redirect_uri)) return oauthError(res, 'invalid_redirect_uri');
        if (p.response_type !== 'code' || p.code_challenge_method !== 'S256' ||
            !/^[A-Za-z0-9_-]{43}$/.test(p.code_challenge || '') ||
            (p.resource && p.resource !== resource) ||
            (p.scope && p.scope.split(' ').some(s => s !== 'mcp'))) return oauthError(res, 'invalid_request');
        if (pending.size > 1000) return oauthError(res, 'temporarily_unavailable', 429);
        const consent = random();
        pending.set(consent, { ...p, expires: Date.now() + consentTtl });
        saveConsents();
        console.warn(JSON.stringify({ event: 'consent_created', reference: digest(consent).slice(0, 12),
          pendingCount: pending.size, expiresAt: new Date(Date.now() + consentTtl).toISOString() }));
        return send(res, 200, `<!doctype html><meta charset="utf-8"><title>DeepWrite MCP access</title>
<style>body{font:16px system-ui;max-width:620px;margin:60px auto;padding:20px}input,button{font:inherit;padding:10px}code{overflow-wrap:anywhere}</style>
<h1>Authorize DeepWrite access</h1><p>This client can read and change all content exposed by your DeepWrite MCP tools.</p>
<p>Client: <code>${escapeHtml(p.client_id)}</code></p><p>Return address: <code>${escapeHtml(p.redirect_uri)}</code></p>
<form method="post" action="/authorize"><input type="hidden" name="consent" value="${consent}">
<label>Local approval password <input type="password" name="approval_key" required autocomplete="off"></label>
<p><button name="decision" value="approve">Approve access</button> <button name="decision" value="deny">Deny</button></p></form>`,
        { 'Content-Type': 'text/html; charset=utf-8' });
      }
      if (pathname === '/authorize' && req.method === 'POST') {
        const form = await body(req), item = pending.get(form.consent);
        if (!item || item.expires < Date.now()) {
          console.warn(JSON.stringify({ event: 'consent_unavailable', reason: item ? 'expired' : 'missing',
            consentPresent: typeof form.consent === 'string', consentLength: form.consent?.length || 0,
            reference: typeof form.consent === 'string' ? digest(form.consent).slice(0, 12) : null,
            pendingCount: pending.size, contentType: req.headers['content-type'] || null }));
          return send(res, 400, { error: 'invalid_request',
            error_description: 'This authorization page expired or was opened before the bridge update. Return to Gemini and start Connect again; do not refresh this error page.',
            reason: item ? 'authorization_form_expired' : 'authorization_form_missing' });
        }
        const attemptKey = req.socket.remoteAddress;
        let attempts = loginAttempts.get(attemptKey);
        if (!attempts || attempts.until < Date.now()) { attempts = { count: 0, until: Date.now() + 60000 }; loginAttempts.set(attemptKey, attempts); }
        if (++attempts.count > 10) return oauthError(res, 'slow_down', 429);
        if (!equal(form.approval_key, config.approvalKey)) return oauthError(res, 'access_denied', 403);
        pending.delete(form.consent);
        saveConsents();
        const destination = new URL(item.redirect_uri);
        if (item.state) destination.searchParams.set('state', item.state);
        if (form.decision !== 'approve') destination.searchParams.set('error', 'access_denied');
        else {
          const client = clients.get(item.client_id);
          if (client.redirects.size && !client.redirects.has(item.redirect_uri)) return oauthError(res, 'invalid_redirect_uri');
          client.redirects.add(item.redirect_uri);
          const code = random();
          codes.set(code, { ...item, expires: Date.now() + 60000 });
          destination.searchParams.set('code', code);
        }
        return send(res, 302, '', { Location: destination.href });
      }
      if (pathname === '/token' && req.method === 'POST') {
        const form = await body(req), clientId = authenticateClient(req, form);
        if (!clientId) return oauthError(res, 'invalid_client', 401);
        if (form.resource && form.resource !== resource) return oauthError(res, 'invalid_target');
        if (form.grant_type === 'authorization_code') {
          const item = codes.get(form.code);
          if (!item || item.expires < Date.now() || item.client_id !== clientId ||
              item.redirect_uri !== form.redirect_uri || !/^[A-Za-z0-9._~-]{43,128}$/.test(form.code_verifier || '') ||
              !equal(digest(form.code_verifier), item.code_challenge)) return oauthError(res, 'invalid_grant');
          codes.delete(form.code);
          return send(res, 200, issue(clientId));
        }
        if (form.grant_type === 'refresh_token') {
          const item = refresh.get(form.refresh_token);
          if (!item || item.expires < Date.now() || item.clientId !== clientId) return oauthError(res, 'invalid_grant');
          refresh.delete(form.refresh_token);
          return send(res, 200, issue(clientId));
        }
        return oauthError(res, 'unsupported_grant_type');
      }
      if (pathname === '/mcp') {
        const token = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1];
        const auth = tokens.get(token);
        if (!auth || auth.expires <= Date.now()) return send(res, 401, { error: 'invalid_token' },
          { 'WWW-Authenticate': `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource", error="invalid_token"` });
        if (req.method === 'GET') return send(res, 405, { error: 'SSE is not available' }, { Allow: 'POST, DELETE' });
        let session = sessions.get(req.headers['mcp-session-id']);
        if (session && session.clientId !== auth.clientId) return send(res, 403, { error: 'Session belongs to another client' });
        if (req.method === 'DELETE') {
          if (!session) return send(res, 404, { error: 'Session not found' });
          disposeSession(session);
          return send(res, 200, {});
        }
        if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
        if (!(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'Expected application/json' });
        const msg = await body(req);
        trace.rpc = msg?.method;
        trace.tool = msg?.method === 'tools/call' ? msg.params?.name : undefined;
        writeTrace({ ...trace, event: 'parsed' });
        if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || Array.isArray(msg) ||
            (msg.id !== undefined && typeof msg.id !== 'string' && typeof msg.id !== 'number')) {
          return send(res, 400, { error: 'Invalid JSON-RPC message' });
        }
        if (msg.method === 'initialize') {
          if (session || req.headers['mcp-session-id'] || msg.id === undefined) return send(res, 400, { error: 'Invalid initialize' });
          if (sessions.size >= 2048) return send(res, 429, { error: 'Too many sessions' });
          session = startSession(auth.clientId);
          try {
            const reply = await rpc(session, msg);
            if (reply.error) { disposeSession(session); return send(res, 200, reply); }
            session.initialized = true;
            session.initialize = structuredClone(msg);
            session.initializationResult = structuredClone(reply);
            saveSessions();
            trace.created = digest(session.id).slice(0, 12);
            return send(res, 200, reply, { 'Mcp-Session-Id': session.id });
          } catch (error) { disposeSession(session); throw error; }
        }
        if (!session) return send(res, req.headers['mcp-session-id'] ? 404 : 400, { error: 'Initialize a session first' });
        if (!session.initialized) return send(res, 400, { error: 'Session initialization pending' });
        if (msg.method === 'notifications/initialized') {
          await rpc(session, msg);
          session.notified = true;
          session.initializedNotification = structuredClone(msg);
          saveSessions();
          return send(res, 202, '');
        }
        if (!session.notified) return send(res, 400, { error: 'Send notifications/initialized first' });
        if (!['tools/list', 'tools/call', 'ping'].includes(msg.method) && !msg.method.startsWith('notifications/')) {
          return send(res, 200, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not supported' } });
        }
        const reply = msg.method === 'tools/call'
          ? await nativeCall(() => rpc(session, msg))
          : await rpc(session, msg);
        trace.errorCode = reply?.error?.code;
        trace.toolError = reply?.result?.isError || undefined;
        trace.toolErrorCode = toolErrorCode(reply);
        saveSessions();
        return send(res, reply ? 200 : 202, reply || '');
      }
      return send(res, 404, { error: 'Not found' });
    } catch (error) {
      trace.failure = error.status === 429 ? 'queue_busy' :
        error.message === 'MCP request timed out' ? 'rpc_timeout' : 'upstream_error';
      send(res, error.status || (error instanceof SyntaxError ? 400 : 502),
        { error: error.status === 413 ? 'Request too large' : error.status === 429 ? 'Tool queue busy; retry later' : error instanceof SyntaxError ? 'Invalid JSON' : 'Upstream request failed' });
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const store of [pending, codes, tokens, refresh]) for (const [key, value] of store) if (value.expires <= now) store.delete(key);
    for (const [key, value] of sessions) if (!value.pending.size && now - value.lastUsed > 86400000) disposeSession(value);
    for (const [key, value] of loginAttempts) if (value.until <= now) loginAttempts.delete(key);
  }, 30000);
  sweep.unref();
  server.on('close', () => { clearInterval(sweep); saveSessions(); });
  return server;
}
module.exports = { createBridge };
if (require.main === module) {
  const configPath = process.argv[2] || process.env.DEEPWRITE_BRIDGE_CONFIG || path.join(__dirname, '..', 'runtime', 'config.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  config.consentStateFile ||= path.join(path.dirname(configPath), 'oauth-consents.json');
  const server = createBridge(config);
  server.listen(config.port || 18743, '127.0.0.1', () => console.log('DeepWrite MCP bridge listening on loopback port ' + (config.port || 18743)));
  server.on('error', error => { console.error('Bridge failed: ' + error.code); process.exitCode = 1; });
}
