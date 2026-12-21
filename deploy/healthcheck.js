'use strict';
const http = require('http');
const user = process.env.CLOUDTOP_HEALTH_USER;
const pass = process.env.CLOUDTOP_HEALTH_PASS;
if (!user || !pass) process.exit(1);
const req = http.get({ hostname: '127.0.0.1', port: Number(process.env.PORT || 3000), path: '/api/health', timeout: 3000, headers: { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` } }, (res) => {
  res.resume();
  process.exitCode = res.statusCode === 200 ? 0 : 1;
});
req.on('timeout', () => req.destroy());
req.on('error', () => { process.exitCode = 1; });
