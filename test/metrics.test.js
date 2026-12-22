const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeMemory, normalizeMounts, normalizeDisk, normalizeSwap, isPersistentFilesystem } = require('../metrics');

test('memory usage excludes reclaimable memory while retaining raw free memory', () => {
  const memory = normalizeMemory({
    total: 16 * 1024 ** 3,
    free: 1 * 1024 ** 3,
    available: 11 * 1024 ** 3,
    buffcache: 10 * 1024 ** 3,
  });

  assert.equal(memory.used, 5 * 1024 ** 3);
  assert.equal(memory.free, 1 * 1024 ** 3);
  assert.equal(memory.available, 11 * 1024 ** 3);
  assert.equal(memory.usedPercent, 31.25);
});

test('mount normalization keeps distinct filesystems, removes exact duplicates and clamps values', () => {
  assert.equal(isPersistentFilesystem('ext4'), true);
  assert.equal(isPersistentFilesystem('tmpfs'), false);
  assert.equal(isPersistentFilesystem('EFIVARFS'), false);
  assert.deepEqual(normalizeMounts([
    { fs: 'disk', mount: '/data', size: 100, used: 80 },
    { fs: 'disk', mount: '/data', size: 100, used: 80 },
    { fs: 'disk2', mount: '/data2/long/path', size: 200, used: 500 },
    { fs: 'empty', mount: '/empty', size: 0, used: 0 },
    { mount: '/missing', size: 10 },
  ]), [
    { fs: 'disk', mount: '/data', size: 100, used: 80, usePercent: 80 },
    { fs: 'disk2', mount: '/data2/long/path', size: 200, used: 200, usePercent: 100 },
  ]);
});

test('disk aggregate is calculated from the same normalized mount rows', () => {
  assert.deepEqual(normalizeDisk([
    { fs: 'disk', mount: '/data', size: 100, used: 80 },
    { fs: 'disk', mount: '/data', size: 100, used: 80 },
    { fs: 'disk2', mount: '/archive', size: 200, used: 50 },
    { fs: 'bad', mount: '/zero', size: 0, used: 0 },
  ]), {
    mounts: [
      { fs: 'disk', mount: '/data', size: 100, used: 80, usePercent: 80 },
      { fs: 'disk2', mount: '/archive', size: 200, used: 50, usePercent: 25 },
    ],
    total: 300, used: 130, free: 170, usedPercent: 43.33,
  });
});

test('swap normalization distinguishes disabled swap and rejects missing or malformed metrics', () => {
  assert.equal(normalizeSwap(0, 0, 0).disabled, true);
  assert.equal(normalizeSwap(100, 25, 75).usedPercent, 25);
  assert.equal(normalizeSwap(100, 200, 0).usedPercent, 100);
  assert.equal(normalizeSwap(undefined, 0, 0), null);
  assert.equal(normalizeSwap(100, -1, 10), null);
  assert.equal(normalizeSwap(100, Infinity, 0), null);
});

test('memory usage falls back to free plus cache when available is missing', () => {
  const memory = normalizeMemory({ total: 100, free: 10, buffcache: 60 });
  assert.deepEqual(memory, { total: 100, used: 30, free: 10, available: 70, usedPercent: 30 });
});
