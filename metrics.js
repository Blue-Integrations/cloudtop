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

function normalizeMounts(rows) {
  if (!Array.isArray(rows)) return [];
  const seen = new Set();
  return rows.filter((row) => {
    if (!row || typeof row !== 'object' || typeof row.mount !== 'string' ||
        !Number.isFinite(row.size) || row.size <= 0 || !Number.isFinite(row.used) || row.used < 0) return false;
    const key = `${row.fs || ''}\0${row.mount}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((row) => ({ fs: typeof row.fs === 'string' ? row.fs : '', mount: row.mount,
    size: row.size, used: Math.min(row.size, row.used), usePercent: Math.round(Math.min(100, row.used / row.size * 100) * 100) / 100 }));
}

function normalizeDisk(rows) {
  const mounts = normalizeMounts(rows);
  const total = mounts.reduce((sum, mount) => sum + mount.size, 0);
  const used = mounts.reduce((sum, mount) => sum + mount.used, 0);
  return { total, used, free: total - used, usedPercent: total ? Math.round(used / total * 10000) / 100 : 0, mounts };
}

const PSEUDO_FILESYSTEMS = new Set(['tmpfs', 'devtmpfs', 'proc', 'sysfs', 'efivarfs', 'cgroup', 'cgroup2', 'debugfs', 'tracefs', 'securityfs', 'pstore', 'configfs']);

function isPersistentFilesystem(type) {
  return typeof type !== 'string' || !PSEUDO_FILESYSTEMS.has(type.toLowerCase());
}

function normalizeSwap(total, used, available) {
  if (![total, used, available].every((v) => Number.isFinite(v) && v >= 0)) return null;
  if (total === 0) return { total: 0, used: 0, available: 0, usedPercent: null, disabled: true };
  const usedBytes = Math.min(total, used);
  return { total, used: usedBytes, available: Math.min(total, available), usedPercent: Math.round(usedBytes / total * 10000) / 100, disabled: false };
}

module.exports = { normalizeMemory, normalizeMounts, normalizeDisk, normalizeSwap, isPersistentFilesystem };
