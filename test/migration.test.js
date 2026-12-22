'use strict';

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { loadRegistry } = require('../registry');
const { migrate } = require('../scripts/migrate-registry');

const token = 'migration-seed-credential-0123456789abcdef';
const original = `[{"identity":"web-01","tokenHash":"${crypto.createHash('sha256').update(token).digest('hex')}"}]\n`;
let deploy;
let old;
let target;
let backup;

beforeEach(() => {
  deploy = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudtop-migrate-'));
  fs.mkdirSync(path.join(deploy, 'config'));
  old = path.join(deploy, 'config', 'agents.json');
  target = path.join(deploy, 'data', 'agents.json');
  backup = `${old}.pre-admin`;
  fs.writeFileSync(old, original, { mode: 0o600 });
});
afterEach(() => fs.rmSync(deploy, { recursive: true, force: true }));

const run = () => migrate(deploy, process.getuid(), process.getgid());
const read = (file) => fs.readFileSync(file, 'utf8');

test('migration copies, backs up and retires the old registry, so revoked tokens stay revoked without the override', () => {
  run();
  assert.equal(read(target), original);
  assert.equal(read(backup), original);
  assert.equal(read(old), '[]\n');
  for (const file of [target, backup, old]) assert.equal(fs.statSync(file).mode & 0o777, 0o600, file);
  assert.equal(fs.statSync(path.dirname(target)).mode & 0o777, 0o700);

  const live = loadRegistry(target);
  assert.equal(live.authenticate(token).identity, 'web-01');
  live.revoke('web-01');
  // Omitting compose.admin.yaml makes the dashboard load the old path.
  assert.equal(loadRegistry(old).authenticate(token), null);
});

test('repeating the migration never overwrites the administrative registry', () => {
  run();
  for (const change of [() => {}, () => loadRegistry(target).rotate('web-01'), () => loadRegistry(target).revoke('web-01')]) {
    change();
    const before = [read(target), read(backup), read(old)];
    assert.throws(run, /Nothing was changed/);
    assert.deepEqual([read(target), read(backup), read(old)], before);
  }
});

test('an interrupted migration resumes, and a differing destination is left alone', () => {
  fs.mkdirSync(path.dirname(target), { mode: 0o700 });
  fs.writeFileSync(target, original, { mode: 0o600 });
  fs.writeFileSync(backup, original, { mode: 0o600 });
  run();
  assert.equal(read(old), '[]\n');

  fs.writeFileSync(old, original);
  fs.writeFileSync(target, '[]\n');
  assert.throws(run, /differs/);
  assert.equal(read(old), original);
  assert.equal(read(target), '[]\n');
});

test('an invalid old registry changes nothing', () => {
  fs.writeFileSync(old, '{broken');
  assert.throws(run, /valid JSON/);
  assert.equal(fs.existsSync(target), false);
  assert.equal(fs.existsSync(backup), false);
});

test('a registry owned by another account is refused at load and before an update', () => {
  const registry = loadRegistry(old);
  const real = process.getuid;
  const uid = real();
  process.getuid = () => uid + 1;
  try {
    assert.throws(() => loadRegistry(old), /owned by the dashboard service account/);
    assert.throws(() => registry.rotate('web-01'), (err) => err.status === 409 || err.status === 503);
  } finally {
    process.getuid = real;
  }
  // Root does not get an exception for a file that belongs to another account.
  process.getuid = () => 0;
  try {
    if (uid !== 0) assert.throws(() => loadRegistry(old), /owned by/);
  } finally {
    process.getuid = real;
  }
  assert.equal(read(old), original);
});
