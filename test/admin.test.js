'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const basic = (user, pass) => 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
const adminPass = 'test-admin-password-0123';
const adminAuth = basic('test-admin', adminPass);
const viewerAuth = basic('test-viewer', 'test-viewer-pass');
const seedToken = (identity) => `seed-agent-${identity}-credential-0123456789`;
// The exact layout documented for v1.0.0 registries.
const seedRegistry = `[\n  {"identity":"web-01","tokenHash":"${sha(seedToken('web-01'))}"},\n  {"identity":"firewall-01","tokenHash":"${sha(seedToken('firewall-01'))}"}\n]\n`;

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudtop-admin-'));
const registry = path.join(directory, 'agents.json');
fs.writeFileSync(registry, seedRegistry, { mode: 0o600 });

const baseEnv = {
  MONITOR_USER: 'test-viewer',
  MONITOR_PASS: 'test-viewer-pass',
  MONITOR_ADMIN_USER: 'test-admin',
  MONITOR_ADMIN_PASS: adminPass,
  ALLOW_UNAUTHENTICATED: '',
  SNMP_TARGETS: '',
  LOCAL_SERVER_NAME: '',
  MAX_REPORT_IDENTITIES: '1000',
  REPORT_EXPIRY_MS: '86400000',
};
Object.assign(process.env, baseEnv, { AGENT_CREDENTIALS_FILE: registry });

const logs = [];
const realConsole = { log: console.log, warn: console.warn, error: console.error };
for (const level of Object.keys(realConsole)) console[level] = (...args) => logs.push(args.join(' '));

const app = require('../server');
const { loadRegistry } = require('../registry');
const { serverStats } = app.testHooks;
let server;
let base;
let csrf;

before(async () => {
  server = http.createServer(app);
  server.keepAliveTimeout = 30000;
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  csrf = (await (await admin('/admin/api/session')).json()).csrfToken;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  Object.assign(console, realConsole);
  fs.rmSync(directory, { recursive: true, force: true });
});

beforeEach(() => serverStats.clear());

function admin(route, options = {}) {
  return fetch(base + route, { redirect: 'manual', ...options, headers: { authorization: adminAuth, ...options.headers } });
}

function mutate(route, method = 'POST', body = {}, headers = {}) {
  return admin(route, { method, headers: { 'content-type': 'application/json', 'x-csrf-token': csrf, ...headers }, body: JSON.stringify(body) });
}

const report = (name) => ({
  name,
  cpu: { usagePercent: 1 },
  memory: { usedPercent: 1 },
  disk: { usedPercent: 1 },
  load: { load1: 0, load5: 0, load15: 0 },
  uptime: { seconds: 1 },
  network: { rx_sec: 0, tx_sec: 0, rx_bytes: 0, tx_bytes: 0 },
});

async function post(token, name, target = base) {
  const response = await fetch(target + '/api/report', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(report(name)) });
  return response.status;
}

async function register(identity) {
  const response = await mutate('/admin/api/agents', 'POST', { identity });
  assert.equal(response.status, 201);
  return (await response.json()).token;
}

const onDisk = () => fs.readFileSync(registry, 'utf8');
const identities = async () => (await (await admin('/admin/api/agents')).json()).agents.map((a) => a.identity);

function child(script, env) {
  return spawnSync(process.execPath, ['-e', script], { cwd: root, encoding: 'utf8', timeout: 8000, env: { ...process.env, ...env } });
}

test('dashboard and agent credentials cannot administer, and administrators cannot read the dashboard', async () => {
  const routes = [['GET', '/admin/'], ['GET', '/admin/admin.js'], ['GET', '/admin/api/session'], ['GET', '/admin/api/agents'], ['GET', '/ADMIN/API/AGENTS'],
    ['POST', '/admin/api/agents'], ['POST', '/admin/api/agents/web-01/rotate'], ['DELETE', '/admin/api/agents/web-01']];
  const before = onDisk();
  for (const authorization of [undefined, viewerAuth, `Bearer ${seedToken('web-01')}`, basic('test-admin', 'wrong'), basic('test-viewer', adminPass)]) {
    for (const [method, route] of routes) {
      const response = await fetch(base + route, { method, headers: { ...(authorization ? { authorization } : {}), 'x-csrf-token': csrf, 'content-type': 'application/json' } });
      assert.equal(response.status, 401, `${method} ${route} ${authorization}`);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
  }
  assert.equal(onDisk(), before);
  for (const route of ['/', '/api/servers', '/api/health']) assert.equal((await admin(route)).status, 401, route);
  assert.equal(await post(adminPass, 'web-01'), 401);
});

test('administration is absent when unconfigured and is never opened by ALLOW_UNAUTHENTICATED', () => {
  const probe = "const http=require('node:http');const s=http.createServer(require('./server'));s.listen(0,'127.0.0.1',async()=>{const b='http://127.0.0.1:'+s.address().port;const out=[];for(const p of ['/admin','/admin/','/admin/api/agents','/api/health'])out.push((await fetch(b+p,{redirect:'manual'})).status);console.log('RESULT '+out.join(','));s.closeAllConnections();s.close()})";
  const open = { MONITOR_USER: '', MONITOR_PASS: '', ALLOW_UNAUTHENTICATED: 'true' };
  assert.match(child(probe, open).stdout, /RESULT 308,401,401,200/);
  assert.match(child(probe, { ...open, MONITOR_ADMIN_USER: '', MONITOR_ADMIN_PASS: '' }).stdout, /RESULT 404,404,404,200/);
  assert.match(child(probe, { MONITOR_ADMIN_USER: '', MONITOR_ADMIN_PASS: '' }).stdout, /RESULT 404,404,404,401/);
});

test('startup rejects partial, weak or dashboard-shared administrator credentials', () => {
  const run = (env) => child("require('./server')", env).status;
  assert.equal(run({}), 0);
  for (const env of [
    { MONITOR_ADMIN_USER: '' }, { MONITOR_ADMIN_PASS: '' }, { MONITOR_ADMIN_PASS: 'fifteen-chars-x' }, { MONITOR_ADMIN_USER: 'a:b' },
    { MONITOR_ADMIN_USER: 'test-viewer' }, { MONITOR_PASS: adminPass },
  ]) assert.notEqual(run(env), 0, JSON.stringify(env));
});

test('the admin page is served with restrictive headers', async () => {
  const redirect = await fetch(base + '/admin', { redirect: 'manual' });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get('location'), 'admin/');
  for (const [route, type] of [['/admin/', /html/], ['/admin/admin.js', /javascript/], ['/admin/admin.css', /css/], ['/ADMIN/Admin.js', /javascript/]]) {
    const response = await admin(route);
    assert.equal(response.status, 200, route);
    assert.match(response.headers.get('content-type'), type);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    assert.doesNotMatch(await response.text(), /localStorage|sessionStorage/);
  }
  const missing = await admin('/admin/nothing');
  assert.equal(missing.status, 404);
});

test('mutations require the CSRF token, a same-origin fetch and a JSON body', async () => {
  const before = onDisk();
  const attempts = [
    [{ 'x-csrf-token': '' }, 403],
    [{ 'x-csrf-token': 'x'.repeat(43) }, 403],
    [{ 'sec-fetch-site': 'cross-site' }, 403],
    [{ 'sec-fetch-site': 'same-site' }, 403],
    [{ 'content-type': 'text/plain' }, 415],
    [{ 'content-type': 'application/x-www-form-urlencoded' }, 415],
  ];
  for (const [headers, status] of attempts) {
    for (const [method, route] of [['POST', '/admin/api/agents'], ['POST', '/admin/api/agents/web-01/rotate'], ['DELETE', '/admin/api/agents/web-01']]) {
      assert.equal((await mutate(route, method, { identity: 'intruder' }, headers)).status, status, `${method} ${route} ${JSON.stringify(headers)}`);
    }
  }
  const noToken = await admin('/admin/api/agents/web-01', { method: 'DELETE' });
  assert.equal(noToken.status, 403);
  const malformed = await admin('/admin/api/agents', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: '{"identity":' });
  assert.equal(malformed.status, 400);
  assert.equal(onDisk(), before);
});

test('register, report, rotate and revoke take effect immediately and leave other agents alone', async () => {
  const created = await mutate('/admin/api/agents', 'POST', { identity: 'db-01' }, { 'sec-fetch-site': 'same-origin' });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('cache-control'), 'no-store');
  const { token } = await created.json();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(await post(token, 'db-01'), 200);
  assert.equal(await post(token, 'web-01'), 403);

  const rotated = await mutate('/admin/api/agents/db-01/rotate');
  assert.equal(rotated.status, 200);
  assert.equal(rotated.headers.get('cache-control'), 'no-store');
  const next = (await rotated.json()).token;
  assert.equal(await post(token, 'db-01'), 401);
  assert.equal(await post(next, 'db-01'), 200);

  assert.equal(serverStats.has('db-01'), true);
  assert.equal((await mutate('/admin/api/agents/db-01', 'DELETE')).status, 200);
  assert.equal(serverStats.has('db-01'), false);
  assert.equal(await post(next, 'db-01'), 401);
  assert.equal(await post(seedToken('web-01'), 'web-01'), 200);
  assert.equal(await post(seedToken('firewall-01'), 'firewall-01'), 200);
  assert.equal(fs.statSync(registry).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(directory), ['agents.json']);
});

test('a report that was authenticated before rotation or revocation is not stored', async () => {
  for (const action of ['rotate', 'revoke']) {
    const identity = `slow-${action}`;
    const token = await register(identity);
    const body = JSON.stringify(report(identity));
    const request = http.request(base + '/api/report', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), expect: '100-continue' } });
    const status = new Promise((resolve, reject) => request.on('error', reject).on('response', (response) => { response.resume(); resolve(response.statusCode); }));
    // The server sends 100 Continue in the same tick in which it authenticates the headers.
    await new Promise((resolve) => { request.once('continue', resolve); request.flushHeaders(); });
    const change = action === 'rotate' ? await mutate(`/admin/api/agents/${identity}/rotate`) : await mutate(`/admin/api/agents/${identity}`, 'DELETE');
    assert.equal(change.status, 200);
    request.end(body);
    assert.equal(await status, 401, action);
    assert.equal(serverStats.has(identity), false);
  }
});

test('identity input, duplicates and unknown identities are rejected', async () => {
  const before = onDisk();
  for (const identity of [undefined, '', 5, ['a'], '-x', '../x', 'a b', 'x'.repeat(129), '__proto__']) {
    assert.equal((await mutate('/admin/api/agents', 'POST', { identity })).status, 400, String(identity));
  }
  assert.equal((await mutate('/admin/api/agents', 'POST', { identity: 'web-01' })).status, 409);
  assert.equal((await mutate('/admin/api/agents/nobody/rotate')).status, 404);
  assert.equal((await mutate('/admin/api/agents/nobody', 'DELETE')).status, 404);
  assert.equal((await mutate('/admin/api/agents/%2e%2e%2fx', 'DELETE')).status, 400);
  assert.equal(onDisk(), before);
});

test('concurrent updates do not lose credentials', async () => {
  const names = Array.from({ length: 25 }, (_, i) => `parallel-${i}`);
  const tokens = await Promise.all(names.map(register));
  await Promise.all(names.slice(0, 5).map((name) => mutate(`/admin/api/agents/${name}`, 'DELETE')));
  const reloaded = loadRegistry(registry);
  for (let i = 0; i < names.length; i += 1) {
    assert.equal(reloaded.authenticate(tokens[i])?.identity, i < 5 ? undefined : names[i]);
  }
  for (const name of names.slice(5)) await mutate(`/admin/api/agents/${name}`, 'DELETE');
});

test('a failure before the atomic rename leaves disk and runtime credentials unchanged', async () => {
  const token = await register('pre-rename');
  const before = onDisk();
  for (const method of ['renameSync', 'fsyncSync', 'writeFileSync', 'openSync']) {
    const real = fs[method];
    fs[method] = (...args) => {
      // Reads keep working; only the replacement fails.
      if (method === 'openSync' && args[1] !== 'wx') return real(...args);
      throw Object.assign(new Error('injected'), { code: 'EIO' });
    };
    let responses;
    try {
      responses = [await mutate('/admin/api/agents/pre-rename/rotate'), await mutate('/admin/api/agents/pre-rename', 'DELETE'), await mutate('/admin/api/agents', 'POST', { identity: 'never' })];
    } finally {
      fs[method] = real;
    }
    for (const response of responses) {
      assert.equal(response.status, 500, method);
      assert.equal('token' in (await response.json()), false);
    }
    assert.equal(onDisk(), before);
    assert.deepEqual(fs.readdirSync(directory), ['agents.json']);
    assert.equal(await post(token, 'pre-rename'), 200);
    assert.equal((await identities()).includes('never'), false);
  }
  assert.equal((await mutate('/admin/api/agents/pre-rename', 'DELETE')).status, 200);
});

test('a durability failure after the rename keeps runtime credentials in step with disk', async () => {
  const token = await register('post-rename');
  const real = fs.fsyncSync;
  fs.fsyncSync = (fd) => {
    if (fs.fstatSync(fd).isDirectory()) throw Object.assign(new Error('injected'), { code: 'EIO' });
    return real(fd);
  };
  let body;
  try {
    const response = await mutate('/admin/api/agents/post-rename/rotate');
    assert.equal(response.status, 200);
    body = await response.json();
  } finally {
    fs.fsyncSync = real;
  }
  assert.match(body.warning, /durable/);
  assert.equal(await post(token, 'post-rename'), 401);
  assert.equal(await post(body.token, 'post-rename'), 200);
  assert.equal(loadRegistry(registry).authenticate(body.token).identity, 'post-rename');
  // The next update is not mistaken for an outside edit.
  assert.equal((await mutate('/admin/api/agents/post-rename', 'DELETE')).status, 200);
});

test('an outside edit to the registry blocks updates instead of being overwritten', async () => {
  const before = onDisk();
  const edited = before.replace('web-01', 'web-02');
  fs.writeFileSync(registry, edited);
  try {
    assert.equal((await mutate('/admin/api/agents', 'POST', { identity: 'late' })).status, 409);
    assert.equal(onDisk(), edited);
  } finally {
    fs.writeFileSync(registry, before);
  }
});

test('an unprotected registry directory is list-only and reporting continues', async () => {
  fs.chmodSync(directory, 0o777);
  try {
    assert.equal((await (await admin('/admin/api/session')).json()).writable, false);
    assert.equal((await mutate('/admin/api/agents/web-01/rotate')).status, 503);
    assert.ok((await identities()).includes('web-01'));
    assert.equal(await post(seedToken('web-01'), 'web-01'), 200);
  } finally {
    fs.chmodSync(directory, 0o700);
  }
});

test('a v1.0.0 registry and its changes survive a dashboard restart', async () => {
  const token = await register('restart-01');
  const rotated = (await (await mutate('/admin/api/agents/firewall-01/rotate')).json()).token;
  const script = "const http=require('node:http');const s=http.createServer(require('./server'));s.listen(0,'127.0.0.1',()=>console.log('PORT '+s.address().port))";
  const restarted = spawn(process.execPath, ['-e', script], { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const target = await new Promise((resolve, reject) => {
      let output = '';
      restarted.stdout.on('data', (chunk) => { output += chunk; const match = output.match(/PORT (\d+)\n/); if (match) resolve(`http://127.0.0.1:${match[1]}`); });
      restarted.once('exit', () => reject(new Error('dashboard exited')));
    });
    assert.equal(await post(token, 'restart-01', target), 200);
    assert.equal(await post(seedToken('web-01'), 'web-01', target), 200);
    assert.equal(await post(rotated, 'firewall-01', target), 200);
    assert.equal(await post(seedToken('firewall-01'), 'firewall-01', target), 401);
  } finally {
    restarted.kill();
  }
});

test('registry entry and size bounds hold for the longest identities', () => {
  const file = path.join(directory, 'full.json');
  const entries = Array.from({ length: 999 }, (_, i) => ({ identity: `h${i}`.padEnd(128, 'x'), tokenHash: i.toString(16).padStart(64, '0') }));
  fs.writeFileSync(file, JSON.stringify(entries), { mode: 0o600 });
  try {
    const full = loadRegistry(file);
    const last = 'z'.repeat(128);
    full.register(last);
    assert.throws(() => full.register('one-more'), (err) => err.status === 409);
    full.rotate(last);
    assert.ok(fs.statSync(file).size <= 256 * 1024);
    assert.equal(loadRegistry(file).list().length, 1000);
  } finally {
    fs.rmSync(file);
  }
});

test('a symlinked registry stays a symlink', () => {
  const target = path.join(directory, 'real.json');
  const link = path.join(directory, 'link.json');
  fs.writeFileSync(target, '[]\n', { mode: 0o600 });
  fs.symlinkSync(target, link);
  try {
    loadRegistry(link).register('linked');
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
    assert.match(fs.readFileSync(target, 'utf8'), /"linked"/);
  } finally {
    fs.rmSync(link);
    fs.rmSync(target);
  }
});

test('responses and audit logs never expose stored secrets', async () => {
  logs.length = 0;
  const token = await register('audit-01');
  const rotated = (await (await mutate('/admin/api/agents/audit-01/rotate')).json()).token;
  const listing = await (await admin('/admin/api/agents')).text();
  const session = await (await admin('/admin/api/session')).text();
  const revoked = await (await mutate('/admin/api/agents/audit-01', 'DELETE')).text();
  const events = logs.map((line) => JSON.parse(line));
  assert.deepEqual(events.map((e) => [e.operation, e.identity, e.admin]), [['register', 'audit-01', 'test-admin'], ['rotate', 'audit-01', 'test-admin'], ['revoke', 'audit-01', 'test-admin']]);
  assert.ok(events.every((e) => Number.isFinite(Date.parse(e.time))));
  const exposed = listing + session + revoked + logs.join('\n');
  for (const secret of [token, rotated, sha(token), sha(rotated), sha(seedToken('web-01')), adminPass, adminAuth, seedToken('web-01')]) assert.equal(exposed.includes(secret), false);
  assert.equal(logs.join('\n').includes(csrf), false);
});
