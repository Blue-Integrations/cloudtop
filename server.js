#!/usr/bin/env node
/**
 * Cloudtop server monitor – exposes system stats API and serves dashboard.
 * Host at https://cloudtop.biapps.dev (use reverse proxy + HTTPS in production).
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const si = require('systeminformation');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileP = promisify(execFile);
const { normalizeMemory, normalizeDisk, normalizeSwap, isPersistentFilesystem } = require('./metrics');

// Load env from config file if not set (so you don't need to put secrets in systemd).
// Check: ./config/env, ./config/snmp.env, /etc/cloudtop-monitor/env
function loadEnvFile() {
  const dir = __dirname;
  const candidates = [
    path.join(dir, 'config', 'env'),
    path.join(dir, 'config', 'snmp.env'),
    '/etc/cloudtop-monitor/env',
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const buf = fs.readFileSync(p, 'utf8');
        for (const line of buf.split('\n')) {
          const trimmed = line.replace(/#.*/, '').trim();
          const m = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
          if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
        }
        break;
      }
    } catch (_) {}
  }
}
loadEnvFile();

const app = express();
const PORT = process.env.PORT || 3000;

// Authentication is mandatory unless the operator explicitly opts out.
const AUTH_USER = process.env.MONITOR_USER;
const AUTH_PASS = process.env.MONITOR_PASS;
const ALLOW_UNAUTHENTICATED = process.env.ALLOW_UNAUTHENTICATED === 'true';
if ((!AUTH_USER || !AUTH_PASS) && !ALLOW_UNAUTHENTICATED) {
  throw new Error('Set both MONITOR_USER and MONITOR_PASS, or explicitly set ALLOW_UNAUTHENTICATED=true');
}
if ((AUTH_USER && !AUTH_PASS) || (!AUTH_USER && AUTH_PASS)) {
  throw new Error('MONITOR_USER and MONITOR_PASS must be configured together');
}

function dashboardAuth(req, res, next) {
  if (typeof req.headers.authorization === 'string' && /^Bearer\s/i.test(req.headers.authorization)) {
    return res.status(401).send('Agent credentials cannot access dashboard routes');
  }
  if (ALLOW_UNAUTHENTICATED) return next();
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Basic ')) {
    res.setHeader('WWW-Authenticate', 'Basic realm="Cloudtop Monitor"');
    return res.status(401).send('Authentication required');
  }
  let decoded;
  try { decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8'); } catch (_) { decoded = ''; }
  const colon = decoded.indexOf(':');
  const user = colon < 0 ? '' : decoded.slice(0, colon);
  const pass = colon < 0 ? '' : decoded.slice(colon + 1);
  const safeEqual = (a, b) => {
    const left = crypto.createHash('sha256').update(a, 'utf8').digest();
    const right = crypto.createHash('sha256').update(b, 'utf8').digest();
    return crypto.timingSafeEqual(left, right);
  };
  const userMatches = safeEqual(user, AUTH_USER);
  const passMatches = safeEqual(pass, AUTH_PASS);
  if (!userMatches || !passMatches) {
    return res.status(401).send('Invalid credentials');
  }
  next();
}

function loadAgentCredentials() {
  const file = process.env.AGENT_CREDENTIALS_FILE;
  if (file === undefined) throw new Error('Set AGENT_CREDENTIALS_FILE to a protected registry file; use an empty JSON array to disable agent reporting');
  if (!file.trim()) throw new Error('AGENT_CREDENTIALS_FILE must name a protected JSON registry file');
  let stat;
  let contents;
  try {
    stat = fs.statSync(file);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error('registry file must be a regular file with owner-only permissions');
    if (stat.size > 256 * 1024) throw new Error('registry file exceeds 256 KiB');
    contents = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`Cannot load agent credential registry: ${err.message}`);
  }
  let records;
  try { records = JSON.parse(contents); } catch (_) { throw new Error('Agent credential registry must contain valid JSON'); }
  if (!Array.isArray(records) || records.length > 1000) throw new Error('Agent credential registry must be an array with at most 1000 entries');
  assertCanonicalUniqueJsonKeys(contents);
  const byIdentity = new Map();
  const hashes = new Set();
  for (const record of records) {
    if (!record || typeof record !== 'object' || Array.isArray(record) ||
        Object.keys(record).sort().join(',') !== 'identity,tokenHash' ||
        typeof record.identity !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(record.identity) ||
        typeof record.tokenHash !== 'string' || !/^[a-f0-9]{64}$/.test(record.tokenHash)) {
      throw new Error('Each agent registry entry must contain only a valid identity and 64-character lowercase tokenHash');
    }
    if (byIdentity.has(record.identity) || hashes.has(record.tokenHash)) {
      throw new Error('Agent credential registry contains duplicate identities or token hashes');
    }
    byIdentity.set(record.identity, Buffer.from(record.tokenHash, 'hex'));
    hashes.add(record.tokenHash);
  }
  return byIdentity;
}

function assertCanonicalUniqueJsonKeys(text) {
  const keysByObject = [];
  for (let i = 0; i < text.length;) {
    if (text[i] === '"') {
      const start = i;
      i += 1;
      while (i < text.length) {
        if (text[i] === '\\') { i += 2; continue; }
        if (text[i] === '"') break;
        i += 1;
      }
      const raw = text.slice(start, i + 1);
      i += 1;
      let after = i;
      while (/\s/.test(text[after] || '')) after += 1;
      if (text[after] === ':') {
        const key = JSON.parse(raw);
        if (raw !== JSON.stringify(key)) throw new Error('Agent registry property names must not use JSON escapes');
        const current = keysByObject[keysByObject.length - 1];
        if (!current || current.has(key)) throw new Error('Agent credential registry contains duplicate or ambiguous fields');
        current.add(key);
      }
      continue;
    }
    if (text[i] === '{') keysByObject.push(new Set());
    else if (text[i] === '}') keysByObject.pop();
    i += 1;
  }
}

const agentCredentials = loadAgentCredentials();

function agentAuth(req, res, next) {
  const match = typeof req.headers.authorization === 'string'
    ? req.headers.authorization.match(/^Bearer ([A-Za-z0-9._~-]{32,256})$/)
    : null;
  if (!match) return res.status(401).json({ error: 'Agent bearer credential required' });
  const suppliedHash = crypto.createHash('sha256').update(match[1], 'utf8').digest();
  let identity = null;
  for (const [allowedIdentity, expectedHash] of agentCredentials) {
    if (crypto.timingSafeEqual(suppliedHash, expectedHash)) identity = allowedIdentity;
  }
  if (!identity) return res.status(401).json({ error: 'Invalid agent credential' });
  req.agentIdentity = identity;
  next();
}

app.use((req, res, next) => {
  const isReportRoute = req.path.toLowerCase().replace(/\/+$/, '') === '/api/report';
  if (req.method === 'POST' && isReportRoute) return agentAuth(req, res, next);
  return dashboardAuth(req, res, next);
});
app.use(express.json({ limit: '256kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// In-memory store: server name -> { lastSeen (ms), stats }
const serverStats = new Map();
const STALE_MS = 10 * 60 * 1000; // consider stale after 10 min
const MAX_REPORT_IDENTITIES = boundedPositiveInt('MAX_REPORT_IDENTITIES', process.env.MAX_REPORT_IDENTITIES, 1000, 1, 10000);
const REPORT_EXPIRY_MS = boundedPositiveInt('REPORT_EXPIRY_MS', process.env.REPORT_EXPIRY_MS, 24 * 60 * 60 * 1000, STALE_MS, 30 * 24 * 60 * 60 * 1000);

function boundedPositiveInt(name, value, fallback, min, max) {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be an integer from ${min} to ${max}`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  return parsed;
}

function redactSnmpSecrets(text, targets = snmpTargets) {
  let safe = String(text || '');
  for (const target of targets) {
    if (target.community) safe = safe.split(target.community).join('[redacted]');
  }
  return safe;
}

function expireReports(now = Date.now()) {
  for (const [name, record] of serverStats) {
    if (now - record.lastSeen > REPORT_EXPIRY_MS) serverStats.delete(name);
  }
}

function normalizeReport(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const name = typeof body.name === 'string' ? body.name.trim() : null;
  if (!name || name.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return null;
  const object = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const finite = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const percent = (v) => finite(v) && v <= 100;
  if (!object(body.cpu) || !percent(body.cpu.usagePercent) ||
      !object(body.memory) || !percent(body.memory.usedPercent) ||
      !object(body.disk) || !percent(body.disk.usedPercent) ||
      !object(body.load) || !finite(body.load.load1) || !finite(body.load.load5) || !finite(body.load.load15) ||
      !object(body.uptime) || !finite(body.uptime.seconds) ||
      !object(body.network) || !['rx_sec', 'tx_sec', 'rx_bytes', 'tx_bytes'].every((k) => finite(body.network[k]))) return null;
  const numericFields = [
    [body.cpu, ['cores', 'physicalCores', 'speed', 'userPercent', 'systemPercent']],
    [body.memory, ['total', 'used', 'free', 'available', 'swapTotal', 'swapUsed', 'swapFree']],
    [body.disk, ['total', 'used', 'free', 'readSec', 'writeSec']],
  ];
  if (numericFields.some(([source, keys]) => keys.some((key) => source[key] !== undefined && !finite(source[key])))) return null;
  if (body.cpu.brand !== undefined && (typeof body.cpu.brand !== 'string' || body.cpu.brand.length > 256)) return null;
  if ((body.cpu.userPercent !== undefined && !percent(body.cpu.userPercent)) || (body.cpu.systemPercent !== undefined && !percent(body.cpu.systemPercent))) return null;
  if (body.uptime.since !== undefined && (typeof body.uptime.since !== 'string' || body.uptime.since.length > 64 || !Number.isFinite(Date.parse(body.uptime.since)))) return null;
  if (body.timestamp !== undefined && (typeof body.timestamp !== 'string' || body.timestamp.length > 64 || !Number.isFinite(Date.parse(body.timestamp)))) return null;
  if (body.disk.mounts !== undefined && (!Array.isArray(body.disk.mounts) || body.disk.mounts.length > 256 || body.disk.mounts.some((m) => !object(m) || ['fs', 'mount'].some((k) => m[k] !== undefined && (typeof m[k] !== 'string' || m[k].length > (k === 'fs' ? 128 : 1024))) || ['size', 'used'].some((k) => m[k] !== undefined && !finite(m[k])) || (m.usePercent !== undefined && !percent(m.usePercent))))) return null;
  const report = {
    name,
    cpu: pick(body.cpu, ['cores', 'physicalCores', 'brand', 'speed', 'usagePercent', 'userPercent', 'systemPercent']),
    memory: pick(body.memory, ['total', 'used', 'free', 'available', 'usedPercent', 'swapTotal', 'swapUsed', 'swapFree']),
    disk: pick(body.disk, ['total', 'used', 'free', 'usedPercent', 'readSec', 'writeSec']),
    load: pick(body.load, ['load1', 'load5', 'load15']),
    uptime: pick(body.uptime, ['seconds', 'since']),
    network: pick(body.network, ['rx_sec', 'tx_sec', 'rx_bytes', 'tx_bytes']),
    timestamp: body.timestamp || new Date().toISOString(),
  };
  const swap = normalizeSwap(body.memory.swapTotal, body.memory.swapUsed, body.memory.swapFree);
  for (const key of ['swapTotal', 'swapUsed', 'swapFree']) delete report.memory[key];
  if (swap) Object.assign(report.memory, { swapTotal: swap.total, swapUsed: swap.used, swapFree: swap.available });
  if (Array.isArray(body.disk.mounts)) report.disk.mounts = normalizeDisk(body.disk.mounts).mounts;
  return report;
}

function pick(source, keys) {
  return Object.fromEntries(keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));
}

/**
 * POST /api/report – receive stats from a monitored system (body: { name, cpu, memory, disk, load, uptime, network, timestamp }).
 */
app.post('/api/report', (req, res) => {
  const report = normalizeReport(req.body);
  if (!report) {
    return res.status(400).json({ error: 'Invalid report: "name" and stats (cpu.usagePercent, memory.usedPercent, etc.) required' });
  }
  if (report.name !== req.agentIdentity) {
    return res.status(403).json({ error: 'Agent credential is not authorized for this reporting identity' });
  }
  expireReports();
  if (!serverStats.has(report.name) && serverStats.size >= MAX_REPORT_IDENTITIES) {
    return res.status(503).json({ error: 'Report identity capacity reached' });
  }
  serverStats.set(report.name, { lastSeen: Date.now(), stats: report });
  res.json({ ok: true, name: report.name });
});

/**
 * GET /api/servers – list all servers with latest stats (for dashboard).
 */
app.get('/api/servers', (_req, res) => {
  const now = Date.now();
  expireReports(now);
  const servers = Array.from(serverStats.entries()).map(([name, { lastSeen, stats }]) => ({
    name,
    lastSeen,
    stale: now - lastSeen > STALE_MS,
    stats: {
      cpu: stats.cpu,
      memory: stats.memory,
      disk: stats.disk,
      load: stats.load,
      uptime: stats.uptime,
      network: stats.network,
      timestamp: stats.timestamp,
    },
  }));
  res.json({ servers: servers.sort((a, b) => a.name.localeCompare(b.name)) });
});

async function getLocalStats() {
  const [
    cpu,
    currentLoad,
    mem,
    fsSize,
    time,
    networkStats,
    diskIO,
  ] = await Promise.all([
    si.cpu(),
    si.currentLoad(),
    si.mem(),
    si.fsSize(),
    si.time(),
    si.networkStats(),
    si.disksIO().catch(() => ({ rIO_sec: 0, wIO_sec: 0 })),
  ]);
  const [load1, load5, load15] = os.loadavg();
  const disk = normalizeDisk(fsSize.filter((f) => isPersistentFilesystem(f.type)).map((f) => ({ fs: f.fs, mount: f.mount, size: f.size, used: f.used })));
  const net = networkStats[0] || {};
  const diskIo = Array.isArray(diskIO) ? diskIO[0] : diskIO;
  const memory = normalizeMemory(mem);
  const swap = normalizeSwap(mem.swaptotal, mem.swapused, mem.swapfree);
  return {
    cpu: {
      cores: cpu.cores,
      physicalCores: cpu.physicalCores,
      brand: cpu.brand,
      speed: cpu.speed,
      usagePercent: Math.round(currentLoad.currentLoad * 100) / 100,
      userPercent: Math.round(currentLoad.currentLoadUser * 100) / 100,
      systemPercent: Math.round(currentLoad.currentLoadSystem * 100) / 100,
    },
    memory: {
      ...memory,
      ...(swap ? { swapTotal: swap.total, swapUsed: swap.used, swapFree: swap.available } : {}),
    },
    disk: {
      ...disk,
      readSec: (diskIo && diskIo.rIO_sec) || 0,
      writeSec: (diskIo && diskIo.wIO_sec) || 0,
    },
    load: { load1, load5, load15 },
    uptime: { seconds: time.uptime, since: new Date(Date.now() - time.uptime * 1000).toISOString() },
    network: { rx_sec: net.rx_sec ?? 0, tx_sec: net.tx_sec ?? 0, rx_bytes: net.rx_bytes ?? 0, tx_bytes: net.tx_bytes ?? 0 },
    timestamp: new Date().toISOString(),
  };
}

/**
 * GET /api/stats – current system statistics (single-host; used by agent to get payload shape).
 */
app.get('/api/stats', async (_req, res) => {
  try {
    const stats = await getLocalStats();
    res.json(stats);
  } catch (err) {
    console.error('Stats error:', err);
    res.status(500).json({ error: 'Failed to collect system stats', message: err.message });
  }
});

/**
 * GET /api/health – minimal health check for load balancers.
 */
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

// --- SNMP devices (optional): SNMP_TARGETS="name:host:port:community,name2:host2:port:community" ---
const SNMP_HISTORY_LEN = 60;
const SNMP_POLL_INTERVAL_MS = 60000;

function parseSnmpTargets(envVal) {
  if (!envVal || typeof envVal !== 'string') return [];
  return envVal.split(',').map((s) => {
    const parts = s.trim().split(':');
    // name:host:port:community[:ifindex][:use32]  use32 = prefer 32-bit counters (helps when 64-bit is cached, e.g. FreeBSD)
    const use32 = parts.length >= 6 && /^(1|true|yes|use32)$/i.test(String(parts[5]).trim());
    if (parts.length >= 5) return { name: parts[0], host: parts[1], port: parts[2], community: parts[3], ifIndex: parseInt(parts[4], 10) || 1, use32 };
    if (parts.length === 4) return { name: parts[0], host: parts[1], port: parts[2], community: parts[3], ifIndex: 1, use32: false };
    if (parts.length === 3) return { name: parts[0], host: parts[0], port: parts[1], community: parts[2], ifIndex: 1, use32: false };
    return null;
  }).filter(Boolean);
}

function oidWithIndex(base, ifIndex) {
  return base + '.' + ifIndex;
}

const snmpTargets = parseSnmpTargets(process.env.SNMP_TARGETS);
const snmpDeviceData = new Map(); // name -> { lastSeen, up, sysUpTime, historyIn, historyOut, inRate, outRate, lastSample1, lastSample2 }

// Traffic OIDs (append .<ifIndex>). We use 64-bit first, fallback to 32-bit.
// In:  1.3.6.1.2.1.31.1.1.1.6.<i>  (ifHCInOctets)  or  1.3.6.1.2.1.2.2.1.10.<i>  (ifInOctets)
// Out: 1.3.6.1.2.1.31.1.1.1.10.<i> (ifHCOutOctets) or  1.3.6.1.2.1.2.2.1.16.<i> (ifOutOctets)
// Interfaces (names): 1.3.6.1.2.1.2.2.1.2 (ifDescr)
const SNMP_OID_BASES = {
  sysUpTime: '1.3.6.1.2.1.1.3.0',
  ifInOctets: '1.3.6.1.2.1.2.2.1.10',
  ifOutOctets: '1.3.6.1.2.1.2.2.1.16',
  ifHCInOctets: '1.3.6.1.2.1.31.1.1.1.6',
  ifHCOutOctets: '1.3.6.1.2.1.31.1.1.1.10',
};

function parseSnmpValue(line) {
  if (!line) return null;
  // snmpget: "OID = Counter64: 123" or "OID = Timeticks: (123) 1 day, 2:30:00"
  let m = line.match(/(?:Counter32|Counter64|INTEGER|Gauge32|Unsigned32):\s*(\d+)/i);
  if (!m) m = line.match(/Timeticks:\s*\((\d+)\)/i);
  return m ? parseInt(m[1], 10) : null;
}

async function snmpGet(host, port, community, oid) {
  try {
    const { stdout } = await execFileP('snmpget', ['-v2c', '-c', community, '-t', '3', '-r', '1', `${host}:${port}`, oid], { timeout: 8000 });
    const line = (stdout && stdout.split('\n')[0]) || '';
    return parseSnmpValue(line);
  } catch {
    return null;
  }
}

const SNMP_SAMPLE_INTERVAL_MS = 10000; // 10s between two samples to compute rate (works when 60s counter doesn't move, e.g. FreeBSD)

function counterDelta(b, a) {
  if (b >= a) return b - a;
  if (a <= 0xffffffff && b <= 0xffffffff) return (b - a + 0x100000000) >>> 0;
  return b - a; // 64-bit wrap: assume no wrap over 10s
}

async function pollSnmpDevice(target) {
  const { name, host, port, community, ifIndex = 1, use32 = false } = target;
  const prev = snmpDeviceData.get(name) || { historyIn: [], historyOut: [], inRate: 0, outRate: 0 };
  const sysUpTime = await snmpGet(host, port, community, SNMP_OID_BASES.sysUpTime);
  const oidInH = oidWithIndex(SNMP_OID_BASES.ifHCInOctets, ifIndex);
  const oidOutH = oidWithIndex(SNMP_OID_BASES.ifHCOutOctets, ifIndex);
  const oidIn = oidWithIndex(SNMP_OID_BASES.ifInOctets, ifIndex);
  const oidOut = oidWithIndex(SNMP_OID_BASES.ifOutOctets, ifIndex);

  const getInOut = async () => {
    let inO, outO;
    if (use32) {
      inO = await snmpGet(host, port, community, oidIn);
      outO = await snmpGet(host, port, community, oidOut);
    } else {
      inO = await snmpGet(host, port, community, oidInH);
      if (inO == null) inO = await snmpGet(host, port, community, oidIn);
      outO = await snmpGet(host, port, community, oidOutH);
      if (outO == null) outO = await snmpGet(host, port, community, oidOut);
    }
    return { inO, outO };
  };

  const sample1 = await getInOut();
  await new Promise((r) => setTimeout(r, SNMP_SAMPLE_INTERVAL_MS));
  const sample2 = await getInOut();
  const intervalSec = SNMP_SAMPLE_INTERVAL_MS / 1000;

  let inRate = 0;
  let outRate = 0;
  if (sample1.inO != null && sample2.inO != null) {
    inRate = counterDelta(sample2.inO, sample1.inO) / intervalSec;
  }
  if (sample1.outO != null && sample2.outO != null) {
    outRate = counterDelta(sample2.outO, sample1.outO) / intervalSec;
  }

  const now = Date.now();
  const up = sysUpTime != null;
  const historyIn = [...(prev.historyIn || [])];
  const historyOut = [...(prev.historyOut || [])];
  historyIn.push({ t: now, v: inRate });
  if (historyIn.length > SNMP_HISTORY_LEN) historyIn.shift();
  historyOut.push({ t: now, v: outRate });
  if (historyOut.length > SNMP_HISTORY_LEN) historyOut.shift();

  snmpDeviceData.set(name, {
    lastSeen: now,
    up,
    sysUpTime: sysUpTime != null ? sysUpTime / 100 : null,
    historyIn,
    historyOut,
    inRate,
    outRate,
    lastSample1: sample1,
    lastSample2: sample2,
  });
}

async function pollAllSnmp() {
  for (const target of snmpTargets) {
    try {
      await pollSnmpDevice(target);
    } catch (err) {
      console.error('SNMP poll failed for target', target.name);
    }
  }
}

/**
 * GET /api/snmp-walk – run snmpwalk for a configured target (debug). Query: name=<targetName>&oid=<optional OID>
 */
app.get('/api/snmp-walk', async (req, res) => {
  const name = req.query.name;
  const oid = req.query.oid || '1.3.6.1.2.1.2.2.1';
  const target = snmpTargets.find((t) => t.name === name);
  if (!target) {
    return res.status(400).json({ error: 'Unknown target name. Use one of: ' + snmpTargets.map((t) => t.name).join(', ') });
  }
  try {
    const { stdout, stderr } = await execFileP(
      'snmpwalk',
      ['-v2c', '-c', target.community, '-t', '5', '-r', '1', `${target.host}:${target.port}`, oid],
      { timeout: 15000, maxBuffer: 1024 * 1024 }
    );
    res.type('text/plain').send(redactSnmpSecrets(stdout));
  } catch (err) {
    // Net-SNMP diagnostics can include the command line, including its community.
    res.status(500).type('text/plain').send('SNMP walk failed. Check target connectivity and protected server logs.');
  }
});

/**
 * GET /api/snmp-get – run snmpget for the OIDs we use (debug). Query: name=<targetName>
 */
app.get('/api/snmp-get', async (req, res) => {
  const name = req.query.name;
  const target = snmpTargets.find((t) => t.name === name);
  if (!target) {
    return res.status(400).json({ error: 'Unknown target name. Use one of: ' + snmpTargets.map((t) => t.name).join(', ') });
  }
  const { host, port, community, ifIndex = 1 } = target;
  const oids = [
    [SNMP_OID_BASES.sysUpTime, 'sysUpTime'],
    [oidWithIndex(SNMP_OID_BASES.ifHCInOctets, ifIndex), 'ifHCInOctets.' + ifIndex],
    [oidWithIndex(SNMP_OID_BASES.ifHCOutOctets, ifIndex), 'ifHCOutOctets.' + ifIndex],
    [oidWithIndex(SNMP_OID_BASES.ifInOctets, ifIndex), 'ifInOctets.' + ifIndex],
    [oidWithIndex(SNMP_OID_BASES.ifOutOctets, ifIndex), 'ifOutOctets.' + ifIndex],
  ];
  const lines = [];
  for (const [oid, label] of oids) {
    try {
      const v = await snmpGet(host, port, community, oid);
      lines.push(label + ' (' + oid + '): ' + (v != null ? v : 'FAIL'));
    } catch (e) {
      lines.push(label + ' (' + oid + '): ERROR ' + e.message);
    }
  }
  res.type('text/plain').send(lines.join('\n'));
});

/**
 * GET /api/snmp-devices – list SNMP devices with history for graphs.
 */
app.get('/api/snmp-devices', (_req, res) => {
  const now = Date.now();
  const STALE_MS = 5 * 60 * 1000;
  const devices = snmpTargets.map((t) => {
    const d = snmpDeviceData.get(t.name);
    if (!d) return { name: t.name, host: t.host, port: t.port, ifIndex: t.ifIndex, use32: t.use32, lastSeen: 0, up: false, sysUpTime: null, historyIn: [], historyOut: [], inRate: 0, outRate: 0, stale: true };
    return {
      name: t.name,
      host: t.host,
      port: t.port,
      lastSeen: d.lastSeen,
      up: d.up,
      sysUpTime: d.sysUpTime,
      historyIn: d.historyIn || [],
      historyOut: d.historyOut || [],
      inRate: d.inRate,
      outRate: d.outRate,
      stale: now - d.lastSeen > STALE_MS,
    };
  });
  res.json({ devices });
});

/**
 * GET /api/snmp-debug – plain text dump of what we have per device + live snmpget from this host.
 */
app.get('/api/snmp-debug', async (_req, res) => {
  const lines = [];
  for (const t of snmpTargets) {
    const d = snmpDeviceData.get(t.name);
    lines.push('--- ' + t.name + ' (' + t.host + ':' + t.port + ' ifIndex=' + (t.ifIndex || 1) + (t.use32 ? ' use32' : '') + ') ---');
    if (!d) {
      lines.push('  No data yet (poll may have failed or not run).');
    } else {
      const nin = (d.historyIn && d.historyIn.length) || 0;
      const nout = (d.historyOut && d.historyOut.length) || 0;
      lines.push('  lastSeen: ' + new Date(d.lastSeen).toISOString());
      lines.push('  up: ' + d.up + ', sysUpTime: ' + d.sysUpTime);
      lines.push('  historyIn: ' + nin + ' points, historyOut: ' + nout + ' points (each point = rate B/s from 10s sample)');
      lines.push('  inRate: ' + d.inRate + ' B/s, outRate: ' + d.outRate + ' B/s');
      if (d.lastSample1 && d.lastSample2) {
        const s1 = d.lastSample1, s2 = d.lastSample2;
        lines.push('  10s sample in:  ' + (s1.inO != null ? s1.inO : 'null') + ' -> ' + (s2.inO != null ? s2.inO : 'null'));
        lines.push('  10s sample out: ' + (s1.outO != null ? s1.outO : 'null') + ' -> ' + (s2.outO != null ? s2.outO : 'null'));
        if (s1.inO != null && s2.inO != null && s1.inO === s2.inO && s1.outO != null && s2.outO != null && s1.outO === s2.outO) {
          lines.push('  -> Counter unchanged in 10s. Try adding :use32 to this target (32-bit counters), or another ifIndex.');
        }
      }
      if (nin >= 1) {
        const last = d.historyIn[d.historyIn.length - 1];
        lines.push('  last in rate: ' + last.v + ' B/s at ' + new Date(last.t).toISOString());
      }
      if (nout >= 1) {
        const last = d.historyOut[d.historyOut.length - 1];
        lines.push('  last out rate: ' + last.v + ' B/s at ' + new Date(last.t).toISOString());
      }
    }
    lines.push('  Live snmpget from this host (right now):');
    const ifIndex = t.ifIndex || 1;
    const oidIn = oidWithIndex(SNMP_OID_BASES.ifHCInOctets, ifIndex);
    try {
      const { stdout, stderr } = await execFileP('snmpget', ['-v2c', '-c', t.community, '-t', '5', '-r', '1', `${t.host}:${t.port}`, oidIn], { timeout: 8000 });
      const line = (stdout && stdout.split('\n')[0]) || '';
      const parsed = parseSnmpValue(line);
      lines.push('    stdout: ' + line);
      lines.push('    parsed: ' + (parsed != null ? parsed : 'NULL'));
    } catch (err) {
      lines.push('    error: SNMP query failed');
    }
    lines.push('');
  }
  res.type('text/plain').send(redactSnmpSecrets(lines.length ? lines.join('\n') : 'No SNMP targets configured.\n'));
});

// Return a fixed parse error without echoing request bodies or parser diagnostics.
app.use((err, _req, res, _next) => {
  if (err && err.status === 400) return res.status(400).json({ error: 'Malformed JSON request body' });
  if (err && err.status === 413) return res.status(413).json({ error: 'Request body too large' });
  return res.status(500).json({ error: 'Request failed' });
});

const LOCAL_SERVER_NAME = process.env.LOCAL_SERVER_NAME || '';

if (require.main === module) app.listen(PORT, '0.0.0.0', () => {
  console.log(`Cloudtop monitor listening on 0.0.0.0:${PORT}`);
  if (!ALLOW_UNAUTHENTICATED) console.log('Basic auth enabled');
  if (LOCAL_SERVER_NAME) {
    const pushLocal = () => {
      getLocalStats()
        .then((stats) => {
          const report = { name: LOCAL_SERVER_NAME, ...stats };
          expireReports();
          if (serverStats.has(LOCAL_SERVER_NAME) || serverStats.size < MAX_REPORT_IDENTITIES) {
            serverStats.set(LOCAL_SERVER_NAME, { lastSeen: Date.now(), stats: report });
          }
        })
        .catch((err) => console.error('Local report error:', err));
    };
    pushLocal();
    setInterval(pushLocal, 60000); // every 60s
  }
  if (snmpTargets.length > 0) {
    setTimeout(() => pollAllSnmp(), 2000);
    setInterval(pollAllSnmp, SNMP_POLL_INTERVAL_MS);
    console.log(`SNMP targets: ${snmpTargets.length} (poll every ${SNMP_POLL_INTERVAL_MS / 1000}s)`);
  }
});

module.exports = app;
module.exports.testHooks = { serverStats, expireReports, redactSnmpSecrets, STALE_MS, REPORT_EXPIRY_MS, MAX_REPORT_IDENTITIES };
