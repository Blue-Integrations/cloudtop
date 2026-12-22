'use strict';

/**
 * Agent credential registry: a JSON array of { identity, tokenHash } held in an
 * owner-only file. Updates replace the file atomically; rename is the commit point.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_ENTRIES = 1000;
const MAX_BYTES = 256 * 1024;
const IDENTITY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

class RegistryError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const sha256 = (value) => crypto.createHash('sha256').update(value).digest();

function readRegistryFile(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error('registry file must be a regular file with owner-only permissions');
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new Error('registry file must be owned by the dashboard service account');
    if (stat.size > MAX_BYTES) throw new Error('registry file exceeds 256 KiB');
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`Cannot load agent credential registry: ${err.message}`);
  }
}

function parseRegistry(contents) {
  let records;
  try { records = JSON.parse(contents); } catch (_) { throw new Error('Agent credential registry must contain valid JSON'); }
  if (!Array.isArray(records) || records.length > MAX_ENTRIES) throw new Error('Agent credential registry must be an array with at most 1000 entries');
  assertCanonicalUniqueJsonKeys(contents);
  const byIdentity = new Map();
  const hashes = new Set();
  for (const record of records) {
    if (!record || typeof record !== 'object' || Array.isArray(record) ||
        Object.keys(record).sort().join(',') !== 'identity,tokenHash' ||
        typeof record.identity !== 'string' || !IDENTITY_PATTERN.test(record.identity) ||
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

// Same layout as the documented v1.0.0 format, one entry per line so that a full registry fits the size limit.
function serializeRegistry(byIdentity) {
  const lines = [...byIdentity].map(([identity, hash]) => JSON.stringify({ identity, tokenHash: hash.toString('hex') }));
  return lines.length ? `[\n${lines.join(',\n')}\n]\n` : '[]\n';
}

// Returns the reason updates are unsafe or impossible, or null when the registry can be replaced.
function unwritableReason(file) {
  try {
    const directory = path.dirname(fs.realpathSync(file));
    const stat = fs.statSync(directory);
    if ((stat.mode & 0o022) !== 0) return 'the registry directory is writable by group or others';
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid() && stat.uid !== 0) return 'the registry directory belongs to another user';
    fs.accessSync(directory, fs.constants.W_OK | fs.constants.X_OK);
    return null;
  } catch (_) {
    return 'the registry directory is not writable';
  }
}

// Writes a sibling temporary file and renames it over the registry. Throws only if the old file is still in place.
function replaceFile(target, contents) {
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.tmp-${crypto.randomBytes(8).toString('hex')}`);
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, contents);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temporary, target);
  } catch (err) {
    if (fd !== undefined) try { fs.closeSync(fd); } catch (_) {}
    try { fs.unlinkSync(temporary); } catch (_) {}
    throw err;
  }
}

function syncDirectory(directory) {
  const fd = fs.openSync(directory, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function loadRegistry(file) {
  const initial = readRegistryFile(file);
  let byIdentity = parseRegistry(initial);
  let digest = sha256(initial);

  // Entirely synchronous, so concurrent requests in this process cannot interleave.
  function update(change) {
    const reason = unwritableReason(file);
    if (reason) throw new RegistryError(503, `Registry is read-only: ${reason}`, 'read_only');
    let target;
    let current;
    try {
      target = fs.realpathSync(file);
      current = readRegistryFile(target);
    } catch (_) {
      current = null;
    }
    if (current === null || !sha256(current).equals(digest)) {
      throw new RegistryError(409, 'The registry file changed outside this dashboard. Restart the dashboard to load it, then retry.', 'changed');
    }
    const next = new Map(byIdentity);
    change(next);
    const contents = serializeRegistry(next);
    if (next.size > MAX_ENTRIES || Buffer.byteLength(contents) > MAX_BYTES) {
      throw new RegistryError(409, 'Registry capacity reached', 'capacity');
    }
    try {
      replaceFile(target, contents);
    } catch (err) {
      throw new RegistryError(500, 'The change could not be saved. Existing credentials are unchanged.', err.code || 'write_failed');
    }
    // Committed: the new file is in place, so runtime state must follow it from here on.
    byIdentity = next;
    digest = sha256(contents);
    try {
      syncDirectory(path.dirname(target));
      return { durable: true };
    } catch (err) {
      return { durable: false, code: err.code || 'sync_failed' };
    }
  }

  function requireValidIdentity(identity) {
    if (typeof identity !== 'string' || !IDENTITY_PATTERN.test(identity)) {
      throw new RegistryError(400, 'Identity must be 1-128 letters, digits, dots, underscores or hyphens, starting with a letter or digit', 'invalid_identity');
    }
  }

  function issue(identity, mustExist) {
    requireValidIdentity(identity);
    const token = crypto.randomBytes(32).toString('base64url');
    const result = update((next) => {
      if (mustExist && !next.has(identity)) throw new RegistryError(404, 'Unknown agent identity', 'unknown');
      if (!mustExist && next.has(identity)) throw new RegistryError(409, 'Agent identity already exists', 'exists');
      next.set(identity, sha256(token));
    });
    return { ...result, token };
  }

  return {
    // Returns { identity, tokenHash } for a registered token, otherwise null.
    authenticate(token) {
      const supplied = sha256(token);
      let match = null;
      for (const [identity, tokenHash] of byIdentity) {
        if (crypto.timingSafeEqual(supplied, tokenHash)) match = { identity, tokenHash };
      }
      return match;
    },
    isCurrent(identity, tokenHash) {
      const expected = byIdentity.get(identity);
      return expected !== undefined && crypto.timingSafeEqual(expected, tokenHash);
    },
    list: () => [...byIdentity.keys()].sort((a, b) => a.localeCompare(b)),
    unwritableReason: () => unwritableReason(file),
    register: (identity) => issue(identity, false),
    rotate: (identity) => issue(identity, true),
    revoke: (identity) => {
      requireValidIdentity(identity);
      return update((next) => {
        if (!next.delete(identity)) throw new RegistryError(404, 'Unknown agent identity', 'unknown');
      });
    },
  };
}

module.exports = { loadRegistry, parseRegistry, RegistryError };
