'use strict';

function finiteNonNegative(value) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function normalizeMemory({ total, free, available, buffcache = 0 }) {
  const totalBytes = finiteNonNegative(total);
  const freeBytes = Math.min(totalBytes, finiteNonNegative(free));
  const reportedAvailable = Number.isFinite(available) && available >= 0
    ? available
    : freeBytes + finiteNonNegative(buffcache);
  const availableBytes = Math.min(totalBytes, Math.max(freeBytes, reportedAvailable));
  const usedBytes = Math.max(0, totalBytes - availableBytes);

  return {
    total: totalBytes,
    used: usedBytes,
    free: freeBytes,
    available: availableBytes,
    usedPercent: totalBytes ? Math.round((usedBytes / totalBytes) * 10000) / 100 : 0,
  };
}

module.exports = { normalizeMemory };
