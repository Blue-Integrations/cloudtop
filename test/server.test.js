const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const tokenFor = (identity) => `test-agent-${identity}-credential-0123456789`;
const registryFile = path.join(os.tmpdir(), `cloudtop-agent-registry-${process.pid}.json`);
const tempRegistryFiles = [];
const registryIdentities = ['alpha', 'zeta', 'one', 'two', 'three', 'constructor', 'prototype', 'web-01', 'python-01'];
const tokenHash = (token) => crypto.createHash('sha256').update(token).digest('hex');
fs.writeFileSync(registryFile, JSON.stringify(registryIdentities.map((identity) => ({ identity, tokenHash: tokenHash(tokenFor(identity)) }))), { mode: 0o600 });

// Prevent local configuration files from changing the server under test.
process.env.MONITOR_USER = 'test-user';
process.env.MONITOR_PASS = 'test-pass';
process.env.SNMP_TARGETS = 'router:192.0.2.1:161:very-secret-community';
process.env.LOCAL_SERVER_NAME = '';
process.env.MAX_REPORT_IDENTITIES = '2';
process.env.REPORT_EXPIRY_MS = '86400000';
process.env.AGENT_CREDENTIALS_FILE = registryFile;
const app = require('../server');
const { serverStats, expireReports, redactSnmpSecrets, REPORT_EXPIRY_MS, STALE_MS } = app.testHooks;
let server;
let base;
const authorization = 'Basic ' + Buffer.from('test-user:test-pass').toString('base64');

before(async () => {
  server = http.createServer(app);
  // The startup validation test below takes longer than Node's default five second keep-alive timeout.
  server.keepAliveTimeout = 30000;
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server && server.listening) await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  fs.rmSync(registryFile, { force: true });
  for (const file of tempRegistryFiles) fs.rmSync(file, { force: true });
});

function request(path, options = {}) {
  return fetch(base + path, { ...options, headers: { authorization, ...options.headers } });
}

function agentRequest(path, identity, body, token = tokenFor(identity), options = {}) {
  return fetch(base + path, {
    ...options,
    method: options.method || 'POST',
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}), ...options.headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

function writeRegistry(contents, mode = 0o600) {
  const file = path.join(os.tmpdir(), `cloudtop-agent-registry-case-${process.pid}-${tempRegistryFiles.length}.json`);
  fs.writeFileSync(file, contents, { mode });
  fs.chmodSync(file, mode);
  tempRegistryFiles.push(file);
  return file;
}

function startDashboard(registryPath) {
  const child = spawn(process.execPath, ['-e', "const http=require('node:http');const app=require('./server');const s=http.createServer(app);s.listen(0,'127.0.0.1',()=>console.log(s.address().port))"], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, MONITOR_USER: 'restart-test', MONITOR_PASS: 'restart-test-password', ALLOW_UNAUTHENTICATED: '', AGENT_CREDENTIALS_FILE: registryPath, SNMP_TARGETS: '' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  child.stdout.setEncoding('utf8');
  const base = new Promise((resolve, reject) => {
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/^(\d+)\r?\n/);
      if (match) resolve(`http://127.0.0.1:${match[1]}`);
    });
    child.once('error', reject);
    child.once('exit', (code) => { if (!output.includes('\n')) reject(new Error(`Dashboard exited before listen (${code})`)); });
  });
  const close = () => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', resolve);
    child.kill();
  });
  return { child, base, close };
}

function postFrom(base, token, body) {
  return fetch(base + '/api/report', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

function runCommand(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const timeout = setTimeout(() => child.kill(), 15000);
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
    child.once('close', (status) => { clearTimeout(timeout); resolve({ status, stdout, stderr }); });
  });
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
  for (const endpoint of ['/api/servers', '/api/stats', '/api/snmp-devices', '/api/snmp-get?name=router', '/api/snmp-walk?name=router', '/api/snmp-debug']) {
    assert.equal((await agentRequest(endpoint, 'web-01', null, tokenFor('web-01'), { method: 'GET' })).status, 401, endpoint);
  }
  assert.equal((await agentRequest('/api/report/', 'web-01', validReport('web-01'))).status, 200);
  assert.equal((await agentRequest('/API/REPORT', 'web-01', validReport('web-01'))).status, 200);
  assert.equal((await request('/api/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(validReport('zeta')) })).status, 401);
});

test('reports use receipt time for freshness and allowlist stored nested fields', async () => {
  serverStats.clear();
  for (const options of [
    { method: 'POST' },
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"  "}' },
  ]) {
    assert.equal((await fetch(base + '/api/report', { ...options, headers: { authorization: `Bearer ${tokenFor('web-01')}`, ...options.headers } })).status, 400);
  }
  const post = (body) => agentRequest('/api/report', body.name.trim(), body);
  assert.equal((await post(validReport(' zeta '))).status, 200);
  assert.equal((await post(validReport('alpha'))).status, 200);
  assert.equal((await post({ ...validReport('alpha'), memory: { ...validReport('alpha').memory, swapTotal: 100, swapUsed: 150, swapFree: 0 } })).status, 200);
  const oldAgentTimestamp = '1970-01-01T00:00:00.000Z';
  assert.equal((await post({ ...validReport('zeta'), timestamp: oldAgentTimestamp, cpu: { ...validReport('zeta').cpu, usagePercent: 34 }, disk: { ...validReport('zeta').disk, mounts: [{ fs: 'testfs', mount: '/test', size: 10, used: 4, usePercent: 40, injected: 'drop-me' }, { fs: 'testfs', mount: '/test', size: 10, used: 4 }, { fs: 'other', mount: '/other', size: 0, used: 0 }] }, secret: 'must-not-store' })).status, 200);
  const { servers } = await (await request('/api/servers')).json();
  assert.deepEqual(servers.map((entry) => entry.name), ['alpha', 'zeta']);
  assert.equal(servers[1].stats.cpu.usagePercent, 34);
  assert.equal('secret' in servers[1].stats, false);
  assert.equal(servers[1].stats.timestamp, oldAgentTimestamp);
  assert.ok(Date.now() - servers[1].lastSeen < 5000);
  assert.equal(servers[1].stale, false);
  assert.equal('injected' in servers[1].stats.disk.mounts[0], false);
  assert.equal(servers[1].stats.disk.mounts.length, 1);
  assert.equal(servers[1].stats.disk.mounts[0].usePercent, 40);
  const alpha = servers.find((entry) => entry.name === 'alpha');
  assert.equal(alpha.stats.memory.swapTotal, 100);
  assert.equal(alpha.stats.memory.swapUsed, 100);
  assert.equal(alpha.stats.memory.swapFree, 0);
  const incompleteSwap = validReport('alpha');
  delete incompleteSwap.memory.swapUsed;
  delete incompleteSwap.memory.swapFree;
  incompleteSwap.memory.swapTotal = 100;
  assert.equal((await post(incompleteSwap)).status, 200);
  const updatedAlpha = (await (await request('/api/servers')).json()).servers.find((entry) => entry.name === 'alpha');
  assert.equal('swapTotal' in updatedAlpha.stats.memory, false);
  assert.equal(servers[1].stale, false);
  assert.equal((await fetch(base + '/api/report', { method: 'POST', headers: { authorization: `Bearer ${tokenFor('zeta')}`, 'content-type': 'application/json' }, body: '{' })).status, 400);
});

test('report validation rejects invalid names, fields, numbers and malformed shapes', async () => {
  for (const name of ['bad name', '../host', 'x'.repeat(129), '', 'host/one', '__proto__']) {
    assert.equal((await agentRequest('/api/report', 'web-01', validReport(name))).status, 400);
  }
  for (const body of [null, [], { ...validReport('web-01'), cpu: [] }, { ...validReport('web-01'), disk: { usedPercent: NaN } }, { ...validReport('web-01'), memory: { ...validReport('web-01').memory, swapUsed: -1 } }, { ...validReport('web-01'), load: { load1: -1, load5: 0, load15: 0 } }, { ...validReport('web-01'), timestamp: 'invalid' }, { ...validReport('web-01'), cpu: { ...validReport('web-01').cpu, brand: 'x'.repeat(257) } }, { ...validReport('web-01'), disk: { ...validReport('web-01').disk, mounts: Array(257).fill({}) } }, { ...validReport('web-01'), disk: { ...validReport('web-01').disk, mounts: [{ mount: 'x'.repeat(1025) }] } }]) {
    assert.equal((await agentRequest('/api/report', 'web-01', body)).status, 400);
  }
});

test('identity capacity permits updates, preserves stale indicators, and expires abandoned identities', async () => {
  serverStats.clear();
  const post = (body) => agentRequest('/api/report', body.name, body);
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

test('credential rotation and revocation take effect on restart without affecting other agents', async () => {
  const oldToken = 'rotation-original-credential-0123456789';
  const newToken = 'rotation-replacement-credential-0123456789';
  const otherToken = 'unrelated-agent-credential-0123456789';
  const registry = (rotatingToken) => JSON.stringify([
    { identity: 'web-01', tokenHash: tokenHash(rotatingToken) },
    { identity: 'python-01', tokenHash: tokenHash(otherToken) },
  ]);
  const file = writeRegistry(registry(oldToken));
  let running = startDashboard(file);
  try {
    let base = await running.base;
    assert.equal((await postFrom(base, oldToken, validReport('web-01'))).status, 200);
    assert.equal((await postFrom(base, otherToken, validReport('python-01'))).status, 200);
    await running.close();

    fs.writeFileSync(file, registry(newToken));
    fs.chmodSync(file, 0o600);
    running = startDashboard(file);
    base = await running.base;
    assert.equal((await postFrom(base, oldToken, validReport('web-01'))).status, 401);
    assert.equal((await postFrom(base, newToken, validReport('web-01'))).status, 200);
    assert.equal((await postFrom(base, otherToken, validReport('python-01'))).status, 200);
    await running.close();

    fs.writeFileSync(file, JSON.stringify([{ identity: 'python-01', tokenHash: tokenHash(otherToken) }]));
    fs.chmodSync(file, 0o600);
    running = startDashboard(file);
    base = await running.base;
    assert.equal((await postFrom(base, newToken, validReport('web-01'))).status, 401);
    assert.equal((await postFrom(base, otherToken, validReport('python-01'))).status, 200);
  } finally {
    await running.close();
  }
});

test('startup rejects missing and incomplete auth and permits explicit unauthenticated operation', () => {
  const run = (env) => spawnSync(process.execPath, ['-e', "require('./server')"], { cwd: require('node:path').join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, MONITOR_USER: '', MONITOR_PASS: '', ALLOW_UNAUTHENTICATED: '', SNMP_TARGETS: '', AGENT_CREDENTIALS_FILE: registryFile, ...env } });
  const missingRegistryEnv = { ...process.env, MONITOR_USER: 'user', MONITOR_PASS: 'pass', ALLOW_UNAUTHENTICATED: '', SNMP_TARGETS: '' };
  delete missingRegistryEnv.AGENT_CREDENTIALS_FILE;
  assert.notEqual(spawnSync(process.execPath, ['-e', "require('./server')"], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: missingRegistryEnv }).status, 0);
  assert.notEqual(run({}).status, 0);
  assert.notEqual(run({ MONITOR_USER: 'user' }).status, 0);
  assert.notEqual(run({ MONITOR_PASS: 'pass' }).status, 0);
  assert.notEqual(run({ MONITOR_USER: 'user', ALLOW_UNAUTHENTICATED: 'true' }).status, 0);
  assert.notEqual(run({ MONITOR_PASS: 'pass', ALLOW_UNAUTHENTICATED: 'true' }).status, 0);
  assert.equal(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass' }).status, 0);
  assert.equal(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', AGENT_CREDENTIALS_FILE: writeRegistry('[]') }).status, 0);
  assert.equal(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', MAX_REPORT_IDENTITIES: '1', REPORT_EXPIRY_MS: '600000' }).status, 0);
  assert.notEqual(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', AGENT_CREDENTIALS_FILE: '' }).status, 0);
  assert.notEqual(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', AGENT_CREDENTIALS_FILE: path.join(os.tmpdir(), 'cloudtop-missing-registry') }).status, 0);
  assert.notEqual(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', AGENT_CREDENTIALS_FILE: writeRegistry('{broken') }).status, 0);
  assert.notEqual(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', AGENT_CREDENTIALS_FILE: writeRegistry('[{"identity":"a","identity":"b","tokenHash":"' + 'a'.repeat(64) + '"}]') }).status, 0);
  assert.notEqual(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', AGENT_CREDENTIALS_FILE: writeRegistry('[{"identity":"a","tokenHash":"' + 'a'.repeat(64) + '","ident\\u0069ty":"b"}]') }).status, 0);
  assert.notEqual(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', AGENT_CREDENTIALS_FILE: writeRegistry(JSON.stringify([{ identity: 'a', tokenHash: 'a'.repeat(64) }, { identity: 'a', tokenHash: 'b'.repeat(64) }])) }).status, 0);
  assert.notEqual(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', AGENT_CREDENTIALS_FILE: writeRegistry(JSON.stringify([{ identity: 'a', tokenHash: 'a'.repeat(64) }, { identity: 'b', tokenHash: 'a'.repeat(64) }])) }).status, 0);
  assert.notEqual(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', AGENT_CREDENTIALS_FILE: writeRegistry('[]', 0o644) }).status, 0);
  assert.notEqual(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', AGENT_CREDENTIALS_FILE: writeRegistry(' '.repeat(256 * 1024 + 1)) }).status, 0);
  const tooManyEntries = Array.from({ length: 1001 }, (_, i) => ({ identity: `host-${i}`, tokenHash: i.toString(16).padStart(64, '0') }));
  assert.notEqual(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', AGENT_CREDENTIALS_FILE: writeRegistry(JSON.stringify(tooManyEntries)) }).status, 0);
  for (const value of ['', '0', '-1', '1.5', 'NaN', 'Infinity', '9007199254740991', '10001']) {
    assert.notEqual(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', MAX_REPORT_IDENTITIES: value }).status, 0, `MAX_REPORT_IDENTITIES=${value}`);
  }
  for (const value of ['0', '-1', '1.5', 'NaN', 'Infinity', '599999', '9007199254740991', '2592000001']) {
    assert.notEqual(run({ MONITOR_USER: 'user', MONITOR_PASS: 'pass', REPORT_EXPIRY_MS: value }).status, 0, `REPORT_EXPIRY_MS=${value}`);
  }
  const open = spawnSync(process.execPath, ['-e', "const http=require('node:http');const s=http.createServer(require('./server'));s.listen(0,'127.0.0.1',async()=>{try{const b='http://127.0.0.1:'+s.address().port;const h=await fetch(b+'/api/health');const r=await fetch(b+'/api/report',{method:'POST'});const t=await fetch(b+'/api/report/',{method:'POST'});const p=await fetch(b+'/api/report',{method:'PUT'});console.log(h.status+','+r.status+','+t.status+','+p.status)}finally{s.close()}})"], {
    cwd: require('node:path').join(__dirname, '..'), encoding: 'utf8', timeout: 5000,
    env: { ...process.env, MONITOR_USER: '', MONITOR_PASS: '', ALLOW_UNAUTHENTICATED: 'true', SNMP_TARGETS: '' },
  });
  assert.equal(open.status, 0, open.stderr);
  assert.match(open.stdout, /200,401,401,404/);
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

test('agent HTTP error messages do not echo response bodies containing credentials', async () => {
  const disposableToken = 'agent-error-token-0123456789-abcdef';
  const fakeDashboard = http.createServer((req, res) => {
    res.writeHead(401, { 'content-type': 'text/plain' });
    res.end(disposableToken);
  });
  await new Promise((resolve, reject) => fakeDashboard.once('error', reject).listen(0, '127.0.0.1', resolve));
  try {
    const agentEnv = { ...process.env, DASHBOARD_URL: `http://127.0.0.1:${fakeDashboard.address().port}/api/report`, SERVER_NAME: 'error-check', DASHBOARD_AGENT_TOKEN: disposableToken, INTERVAL_SEC: '0' };
    const nodeHarness = "require('./agent').postReport({name:'error-check'}).catch(error=>{console.error(error.message);process.exitCode=1})";
    const pythonHarness = "import sys,types\nsys.modules['psutil']=types.ModuleType('psutil')\nimport agent\ntry:\n agent.post_report({'name':'error-check'})\nexcept Exception as error:\n print(str(error),file=sys.stderr)\n sys.exit(1)";
    const commands = [[process.execPath, ['-e', nodeHarness]], ['python3', ['-c', pythonHarness]]];
    for (const command of commands) {
      const result = await runCommand(command[0], command[1], agentEnv);
      assert.notEqual(result.status, 0, command[0]);
      assert.match(result.stderr, /HTTP 401/, command[0]);
      assert.doesNotMatch(result.stdout + result.stderr, new RegExp(disposableToken), command[0]);
    }
  } finally {
    await new Promise((resolve, reject) => fakeDashboard.close((err) => err ? reject(err) : resolve()));
  }
});
