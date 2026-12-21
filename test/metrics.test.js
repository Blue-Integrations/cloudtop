const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeMemory } = require('../metrics');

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

test('memory usage falls back to free plus cache when available is missing', () => {
  const memory = normalizeMemory({ total: 100, free: 10, buffcache: 60 });
  assert.deepEqual(memory, { total: 100, used: 30, free: 10, available: 70, usedPercent: 30 });
});
