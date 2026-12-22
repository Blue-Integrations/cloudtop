'use strict';

/**
 * Administrative page and API for agent credentials, mounted at /admin.
 * Uses Basic credentials that are separate from the dashboard's.
 */

const crypto = require('crypto');
const express = require('express');
const path = require('path');
const { RegistryError } = require('./registry');

const MIN_PASSWORD_LENGTH = 16;
const ASSETS = { '/': 'index.html', '/admin.css': 'admin.css', '/admin.js': 'admin.js' };
const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const digest = (value) => crypto.createHash('sha256').update(value, 'utf8').digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));

// Returns null when administration is not configured; throws on unsafe configuration.
function adminCredentials(env) {
  const user = env.MONITOR_ADMIN_USER || '';
  const pass = env.MONITOR_ADMIN_PASS || '';
  if (!user && !pass) return null;
  if (!user || !pass) throw new Error('MONITOR_ADMIN_USER and MONITOR_ADMIN_PASS must be configured together');
  if (user.includes(':')) throw new Error('MONITOR_ADMIN_USER must not contain a colon');
  if (pass.length < MIN_PASSWORD_LENGTH) throw new Error(`MONITOR_ADMIN_PASS must be at least ${MIN_PASSWORD_LENGTH} characters`);
  if (user === env.MONITOR_USER) throw new Error('MONITOR_ADMIN_USER must differ from MONITOR_USER');
  if (pass === env.MONITOR_PASS) throw new Error('MONITOR_ADMIN_PASS must differ from MONITOR_PASS');
  return { user, pass };
}

function createAdminRouter({ env, registry, onRevoke }) {
  const router = express.Router();
  const admin = adminCredentials(env);
  if (!admin) {
    router.use((_req, res) => res.status(404).send('Not found'));
    return router;
  }

  const csrfToken = crypto.randomBytes(32).toString('base64url');
  const readOnly = registry.unwritableReason();
  if (readOnly) console.warn(`Administrative changes are unavailable: ${readOnly}`);

  router.use((req, res, next) => {
    res.set(SECURITY_HEADERS);
    // Redirect before challenging, so browsers scope these credentials to /admin/ and not to the whole site.
    const pathname = req.originalUrl.split('?')[0];
    if ((req.method === 'GET' || req.method === 'HEAD') && req.path === '/' && !pathname.endsWith('/')) {
      return res.redirect(308, 'admin/');
    }
    next();
  });

  router.use((req, res, next) => {
    const header = req.headers.authorization || '';
    const decoded = header.startsWith('Basic ') ? Buffer.from(header.slice(6), 'base64').toString('utf8') : '';
    const colon = decoded.indexOf(':');
    const userMatches = safeEqual(colon < 0 ? '' : decoded.slice(0, colon), admin.user);
    const passMatches = safeEqual(colon < 0 ? '' : decoded.slice(colon + 1), admin.pass);
    if (userMatches && passMatches) return next();
    // Browsers may first send cached dashboard credentials here; the challenge lets them prompt for these.
    if (!/^Bearer\s/i.test(header)) res.set('WWW-Authenticate', 'Basic realm="Cloudtop Admin", charset="UTF-8"');
    return res.status(401).send('Administrator authentication required');
  });

  router.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const site = req.headers['sec-fetch-site'];
    const supplied = req.headers['x-csrf-token'];
    if ((site !== undefined && site !== 'same-origin' && site !== 'none') ||
        typeof supplied !== 'string' || !safeEqual(supplied, csrfToken)) {
      return res.status(403).json({ error: 'Cross-site request check failed. Reload the page and retry.' });
    }
    if ((req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
      return res.status(415).json({ error: 'Content-Type must be application/json' });
    }
    next();
  });
  router.use(express.json({ limit: '4kb' }));

  router.get(Object.keys(ASSETS), (req, res, next) => {
    res.sendFile(path.join(__dirname, 'admin', ASSETS[req.path.toLowerCase().replace(/\/+$/, '') || '/']), { cacheControl: false }, (err) => { if (err) next(err); });
  });

  router.get('/api/session', (_req, res) => {
    const reason = registry.unwritableReason();
    res.json({ user: admin.user, csrfToken, writable: !reason, ...(reason ? { readOnlyReason: reason } : {}) });
  });

  router.get('/api/agents', (_req, res) => {
    res.json({ agents: registry.list().map((identity) => ({ identity })) });
  });

  // Logs a committed change. Never pass tokens, hashes or request headers here.
  function committed(res, status, operation, identity, result, body = {}) {
    console.log(JSON.stringify({ event: 'agent_credential_change', time: new Date().toISOString(), admin: admin.user, operation, identity, durable: result.durable }));
    if (!result.durable) console.error(`Agent registry replaced, but syncing its directory failed (${result.code})`);
    res.status(status).json({
      identity,
      ...body,
      ...(result.durable ? {} : { warning: 'The change is active, but it could not be confirmed as durable on disk. Check the dashboard host storage.' }),
    });
  }

  router.post('/api/agents', (req, res) => {
    const identity = req.body && req.body.identity;
    const result = registry.register(identity);
    committed(res, 201, 'register', identity, result, { token: result.token });
  });

  router.post('/api/agents/:identity/rotate', (req, res) => {
    const result = registry.rotate(req.params.identity);
    committed(res, 200, 'rotate', req.params.identity, result, { token: result.token });
  });

  router.delete('/api/agents/:identity', (req, res) => {
    const result = registry.revoke(req.params.identity);
    onRevoke(req.params.identity);
    committed(res, 200, 'revoke', req.params.identity, result, { revoked: true });
  });

  // Nothing falls through to the dashboard routes, and errors never echo internal details.
  router.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  router.use((err, _req, res, _next) => {
    if (err instanceof RegistryError) {
      if (err.status >= 500) console.error(`Agent registry update failed (${err.code})`);
      return res.status(err.status).json({ error: err.message });
    }
    const status = err.status === 400 || err.status === 413 ? err.status : 500;
    res.status(status).json({ error: status === 500 ? 'Request failed' : 'Invalid request body' });
  });

  return router;
}

module.exports = { createAdminRouter };
