'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const aliasScript = path.join(root, 'scripts', 'release-alias-policy.js');
const indexScript = path.join(root, 'scripts', 'inspect-release-index.js');
const tagScript = path.join(root, 'scripts', 'validate-release-tag.js');
const source = 'https://github.com/Blue-Integrations/cloudtop';
const version = '1.0.0';
const { version: packageVersion } = require('../package.json');
const revision = '0123456789abcdef';

function alias(tags, tag, channel) {
  return spawnSync(process.execPath, [aliasScript, tag, channel, tags.join('\n')], {
    cwd: root,
    encoding: 'utf8',
  });
}

function assertAlias(tags, tag, channel, expected) {
  const result = alias(tags, tag, channel);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), String(expected));
}

function withIndex(index, callback) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudtop-release-index-'));
  const file = path.join(dir, 'index.json');
  fs.writeFileSync(file, JSON.stringify(index));
  try { return callback(file); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function validIndex() {
  return {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.index.v1+json',
    manifests: [{
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      digest: `sha256:${'a'.repeat(64)}`,
      size: 1024,
      platform: { os: 'linux', architecture: 'amd64' },
    }],
    annotations: {
      'org.opencontainers.image.source': source,
      'org.opencontainers.image.version': version,
      'org.opencontainers.image.revision': revision,
    },
  };
}

function inspect(index, expectedSource = source, expectedVersion = version, expectedRevision = revision) {
  return withIndex(index, (file) => spawnSync(process.execPath, [
    indexScript, file, expectedSource, expectedVersion, expectedRevision,
  ], { cwd: root, encoding: 'utf8' }));
}

test('release tag validation accepts stable and RC tags matching package.json', () => {
  for (const tag of [`v${packageVersion}`, `v${packageVersion}-rc.1`]) {
    const result = spawnSync(process.execPath, [tagScript, tag], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
});

test('release tag validation rejects unsupported SemVer forms and mismatched versions', () => {
  const [major, minor, patch] = packageVersion.split('.').map(Number);
  for (const tag of [`v${major}.${minor}.${patch + 1}`, `v${major}.0${minor}.${patch}`, `v${packageVersion}-rc.0`, `v${packageVersion}-beta.1`]) {
    const result = spawnSync(process.execPath, [tagScript, tag], { cwd: root, encoding: 'utf8' });
    assert.notEqual(result.status, 0, tag);
  }
});

test('older releases cannot move any stable alias backwards', () => {
  const tags = ['v1.2.1', 'v1.3.0', 'v2.0.0'];
  for (const channel of ['latest', 'major', 'minor']) assertAlias(tags, 'v1.2.0', channel, false);
});

test('maintenance releases can advance only the matching minor alias', () => {
  const tags = ['v1.4.1', 'v1.5.0', 'v2.0.0'];
  assertAlias(tags, 'v1.4.2', 'latest', false);
  assertAlias(tags, 'v1.4.2', 'major', false);
  assertAlias(tags, 'v1.4.2', 'minor', true);
});

test('a newer major-series version advances that major and minor without moving global latest', () => {
  const tags = ['v1.10.0', 'v2.0.0'];
  assertAlias(tags, 'v1.11.0', 'latest', false);
  assertAlias(tags, 'v1.11.0', 'major', true);
  assertAlias(tags, 'v1.11.0', 'minor', true);
});

test('rerunning the highest stable version is idempotently eligible for its aliases', () => {
  const tags = ['v1.4.1', 'v1.4.2'];
  for (const channel of ['latest', 'major', 'minor']) assertAlias(tags, 'v1.4.2', channel, true);
});

test('release candidate tags cannot enter stable alias policy', () => {
  const result = alias(['v1.0.0'], 'v1.1.0-rc.1', 'latest');
  assert.notEqual(result.status, 0);
});

test('existing image reuse returns the same AMD64 digest on rerun when OCI metadata matches', () => {
  const index = validIndex();
  const first = inspect(index);
  const rerun = inspect(index);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(rerun.status, 0, rerun.stderr);
  assert.match(first.stdout, /^digest=sha256:[a-f0-9]{64}\n$/);
  assert.equal(rerun.stdout, first.stdout);
});

test('existing image reuse rejects an index without Linux AMD64', () => {
  const index = validIndex();
  index.manifests[0].platform.architecture = 'arm64';
  const result = inspect(index);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must contain linux\/amd64/);
});

test('existing image reuse fails closed on source, version, or revision mismatch', () => {
  for (const [key, expected, message] of [
    ['source', 'https://example.invalid/cloudtop', 'source'],
    ['version', '1.0.1', 'version'],
    ['revision', 'fedcba9876543210', 'revision'],
  ]) {
    const result = inspect(validIndex(), key === 'source' ? expected : source, key === 'version' ? expected : version, key === 'revision' ? expected : revision);
    assert.notEqual(result.status, 0, message);
    assert.match(result.stderr, new RegExp(`mismatched org\\.opencontainers\\.image\\.${message}`));
  }
});
