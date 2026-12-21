'use strict';
const http = require('http');
const fs = require('fs');
const envFile = '/etc/cloudtop-monitor/env';
let fileEnv = {};
try {
  const text = fs.readFileSync(envFile, 'utf8');
  for (const line of text.split('\n')) {
    const match = line.replace(/#.*/, '').trim().match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (match) fileEnv[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
} catch (_) {}
const user = process.env.MONITOR_USER ?? fileEnv.MONITOR_USER;
const pass = process.env.MONITOR_PASS ?? fileEnv.MONITOR_PASS;
if (!user || !pass) process.exit(1);
const req = http.get({ hostname: '127.0.0.1', port: Number(process.env.PORT || 3000), path: '/api/health', timeout: 3000, headers: { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` } }, (res) => {
  res.resume();
  process.exitCode = res.statusCode === 200 ? 0 : 1;
});
req.on('timeout', () => req.destroy());
req.on('error', () => { process.exitCode = 1; });
