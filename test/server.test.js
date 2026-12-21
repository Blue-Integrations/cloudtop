const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawnSync } = require('node:child_process');

// Prevent local configuration files from changing the server under test.
process.env.MONITOR_USER = 'test-user';
process.env.MONITOR_PASS = 'test-pass';
process.env.SNMP_TARGETS = 'router:192.0.2.1:161:very-secret-community';
process.env.LOCAL_SERVER_NAME = '';
process.env.MAX_REPORT_IDENTITIES = '2';
process.env.REPORT_EXPIRY_MS = '86400000';
const app = require('../server');
const { serverStats, expireReports, redactSnmpSecrets, REPORT_EXPIRY_MS, STALE_MS } = app.testHooks;
let server;
let base;
const authorization = 'Basic ' + Buffer.from('test-user:test-pass').toString('base64');

before(async () => {
  server = http.createServer(app);
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server && server.listening) await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
});

function request(path, options = {}) {
  return fetch(base + path, { ...options, headers: { authorization, ...options.headers } });
}

function validReport(name) {
  return {
    name,
    cpu: { cores: 4, physicalCores: 2, brand: 'test', speed: 2, usagePercent: 12, userPercent: 8, systemPercent: 4 },
    memory: { total: 1000, used: 500, free: 100, available: 500, usedPercent: 50, swapTotal: 0, swapUsed: 0, swapFree: 0 },
    disk: { total: 1000, used: 500, free: 500, usedPercent: 50, mounts: [], readSec: 0, writeSec: 0 },
    load: { load1: 1, load5: 0.5, load15: 0.25 },
    uptime: { seconds: 100, since: new Date().toISOString() },
    network: { rx_sec: 1, tx_sec: 2, rx_bytes: 3, tx_bytes: 4 },
    timestamp: new Date().toISOString(),
  };
}

test('authentication protects the dashboard and API', async () => {
  const response = await fetch(base + '/api/health');
  assert.equal(response.status, 401);
  assert.equal((await fetch(base + '/api/report', { method: 'POST' })).status, 401);
  assert.match(response.headers.get('www-authenticate'), /^Basic /);
  assert.equal((await request('/api/health', { headers: { authorization: 'Basic bad' } })).status, 401);
  const health = await request('/api/health');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);
  const dashboard = await request('/');
  assert.equal(dashboard.status, 200);
  assert.match(dashboard.headers.get('content-type'), /text\/html/);
  const html = await dashboard.text();
  assert.match(html, /Host and network monitoring/);
  assert.doesNotMatch(html, /cloudtop\.biapps\.dev/);
  assert.match(html, /class="stat-chip network"/);
  assert.match(html, /cpu\.physicalCores/);
});

test('reports use receipt time for freshness and allowlist stored nested fields', async () => {
  serverStats.clear();
  for (const options of [
    { method: 'POST' },
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"  "}' },
  ]) {
    assert.equal((await request('/api/report', options)).status, 400);
  }
  const post = (body) => request('/api/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post(validReport(' zeta '))).status, 200);
  assert.equal((await post(validReport('alpha'))).status, 200);
  const oldAgentTimestamp = '1970-01-01T00:00:00.000Z';
  assert.equal((await post({ ...validReport('zeta'), timestamp: oldAgentTimestamp, cpu: { ...validReport('zeta').cpu, usagePercent: 34 }, disk: { ...validReport('zeta').disk, mounts: [{ fs: 'testfs', mount: '/test', size: 10, used: 4, usePercent: 40, injected: 'drop-me' }] }, secret: 'must-not-store' })).status, 200);
  const { servers } = await (await request('/api/servers')).json();
  assert.deepEqual(servers.map((entry) => entry.name), ['alpha', 'zeta']);
  assert.equal(servers[1].stats.cpu.usagePercent, 34);
  assert.equal('secret' in servers[1].stats, false);
  assert.equal(servers[1].stats.timestamp, oldAgentTimestamp);
  assert.ok(Date.now() - servers[1].lastSeen < 5000);
  assert.equal(servers[1].stale, false);
  assert.equal('injected' in servers[1].stats.disk.mounts[0], false);
  assert.equal(servers[1].stale, false);
  assert.equal((await request('/api/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' })).status, 400);
});

test('report validation rejects invalid names, fields, numbers and malformed shapes', async () => {
  const post = (body) => request('/api/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  for (const name of ['bad name', '../host', 'x'.repeat(129), '', 'host/one', '__proto__']) assert.equal((await post(validReport(name))).status, 400);
  for (const body of [null, [], { ...validReport('bad'), cpu: [] }, { ...validReport('bad'), disk: { usedPercent: NaN } }, { ...validReport('bad'), load: { load1: -1, load5: 0, load15: 0 } }, { ...validReport('bad'), timestamp: 'invalid' }, { ...validReport('bad'), cpu: { ...validReport('bad').cpu, brand: 'x'.repeat(257) } }, { ...validReport('bad'), disk: { ...validReport('bad').disk, mounts: Array(257).fill({}) } }, { ...validReport('bad'), disk: { ...validReport('bad').disk, mounts: [{ mount: 'x'.repeat(1025) }] } }]) {
    assert.equal((await post(body)).status, 400);
  }
});

test('identity capacity permits updates, preserves stale indicators, and expires abandoned identities', async () => {
  serverStats.clear();
  const post = (body) => request('/api/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post(validReport('one'))).status, 200);
  assert.equal((await post(validReport('two'))).status, 200);
  assert.equal((await post(validReport('one'))).status, 200);
  assert.equal((await post(validReport('three'))).status, 503);
  const record = serverStats.get('one');
  serverStats.set('one', { ...record, lastSeen: Date.now() - STALE_MS - 1 });
  assert.equal((await (await request('/api/servers')).json()).servers.find((s) => s.name === 'one').stale, true);
  serverStats.set('one', { ...record, lastSeen: Date.now() - REPORT_EXPIRY_MS - 1 });
  expireReports(Date.now());
  assert.equal(serverStats.has('one'), false);
  serverStats.clear();
  assert.equal((await post(validReport('constructor'))).status, 200);
  assert.equal((await post(validReport('prototype'))).status, 200);
  assert.equal((await (await request('/api/servers')).json()).servers.length, 2);
  serverStats.clear();
});

test('startup rejects missing and incomplete auth and permits explicit unauthenticated operation', () => {
  const run = (env) => spawnSync(process.execPath, ['-e', "require('./server')"], { cwd: require('node:path').join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, MONITOR_USER: '', MONITOR_PASS: '', ALLOW_UNAUTHENTICATED: '', SNMP_TARGETS: '', ...env } });
  assert.notEqual(run({}).status, 0);
  assert.notEqual(run({ MONITOR_USER: 'user' }).status, 0);
  assert.notEqual(run({ MONITOR_PASS: 'pass' }).status, 0);
  assert.notEqual(run({ MONITOR_USER: 'user', ALLOW_UNAUTHENTICATED: 'true' }).status, 0);
  assert.notEqual(run({ MONITOR_PASS: 'pass', ALLOW_UNAUTHENTICATED: 'true' }).status, 0);
  assert.equal(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass' }).status, 0);
  assert.equal(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', MAX_REPORT_IDENTITIES: '1', REPORT_EXPIRY_MS: '600000' }).status, 0);
  for (const value of ['', '0', '-1', '1.5', 'NaN', 'Infinity', '9007199254740991', '10001']) {
    assert.notEqual(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', MAX_REPORT_IDENTITIES: value }).status, 0, `MAX_REPORT_IDENTITIES=${value}`);
  }
  for (const value of ['0', '-1', '1.5', 'NaN', 'Infinity', '599999', '9007199254740991', '2592000001']) {
    assert.notEqual(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', REPORT_EXPIRY_MS: value }).status, 0, `REPORT_EXPIRY_MS=${value}`);
  }
  const open = spawnSync(process.execPath, ['-e', "const http=require('node:http');const s=http.createServer(require('./server'));s.listen(0,'127.0.0.1',async()=>{try{const r=await fetch('http://127.0.0.1:'+s.address().port+'/api/health');console.log(r.status)}finally{s.close()}})"], {
    cwd: require('node:path').join(__dirname, '..'), encoding: 'utf8', timeout: 5000,
    env: { ...process.env, MONITOR_USER: '', MONITOR_PASS: '', ALLOW_UNAUTHENTICATED: 'true', SNMP_TARGETS: '' },
  });
  assert.equal(open.status, 0, open.stderr);
  assert.match(open.stdout, /200/);
});

test('stats and SNMP endpoints respond without disclosing configured community', async () => {
  const response = await request('/api/stats');
  assert.equal(response.status, 200);
  const stats = await response.json();
  for (const key of ['cpu', 'memory', 'disk', 'load', 'uptime', 'network', 'timestamp']) assert.ok(stats[key], key);
  assert.equal(stats.memory.used, stats.memory.total - stats.memory.available);
  assert.ok(stats.memory.available >= stats.memory.free);
  assert.ok(stats.cpu.cores >= stats.cpu.physicalCores);
  const snmp = await (await request('/api/snmp-devices')).text();
  assert.doesNotMatch(snmp, /very-secret-community/);
  assert.match(snmp, /router/);
  const debug = await (await request('/api/snmp-debug')).text();
  assert.doesNotMatch(debug, /very-secret-community/);
  assert.equal(redactSnmpSecrets('one-secret two-secret', [{ community: 'one-secret' }, { community: 'two-secret' }]), '[redacted] [redacted]');
  assert.equal((await fetch(base + '/api/stats')).status, 401);
  assert.equal((await fetch(base + '/')).status, 401);
  assert.equal((await request('/api/snmp-get?name=missing')).status, 400);
  assert.equal((await request('/api/snmp-walk?name=missing')).status, 400);
});
