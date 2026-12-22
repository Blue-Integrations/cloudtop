'use strict';

/**
 * Moves the container agent registry to the writable administrative directory and retires the old one,
 * so that starting without compose.admin.yaml cannot revive revoked or rotated credentials.
 *
 * Usage (as root, with the deploy directory as argument): node migrate-registry.js <DEPLOY_DIR> [uid gid]
 * See docs/admin.md. Refuses rather than overwrite a registry that differs from the old one.
 */

const fs = require('fs');
const path = require('path');
const { parseRegistry } = require('../registry');

function readIfPresent(file) {
  try {
    if (!fs.lstatSync(file).isFile()) throw new Error(`${file} is not a regular file`);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  return fs.readFileSync(file, 'utf8');
}

function sync(target) {
  const fd = fs.openSync(target, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

// Creates a complete file or nothing, and never replaces an existing one.
function createFile(file, contents, uid, gid) {
  const temporary = `${file}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(temporary, contents, { flag: 'wx', mode: 0o600 });
    fs.chmodSync(temporary, 0o600);
    if (uid !== undefined) fs.chownSync(temporary, uid, gid);
    sync(temporary);
    fs.linkSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  sync(path.dirname(file));
}

function migrate(deploy, uid = 10001, gid = 10001) {
  const old = path.join(deploy, 'config', 'agents.json');
  const backup = path.join(deploy, 'config', 'agents.json.pre-admin');
  const directory = path.join(deploy, 'data');
  const target = path.join(directory, 'agents.json');

  const source = readIfPresent(old);
  if (source === null) throw new Error(`${old} does not exist`);
  parseRegistry(source);
  const saved = readIfPresent(backup);
  if (saved !== null && saved !== source) {
    throw new Error(`${backup} already exists and differs from ${old}: a migration has already happened. Nothing was changed.`);
  }
  const existing = readIfPresent(target);
  if (existing !== null && existing !== source) {
    throw new Error(`${target} already exists and differs from ${old}. Nothing was changed. Review both before retiring the old registry.`);
  }

  if (saved === null) createFile(backup, source);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chownSync(directory, uid, gid);
  fs.chmodSync(directory, 0o700);
  if (existing === null) createFile(target, source, uid, gid);

  // Verify the copy the dashboard will use before retiring the original.
  const stat = fs.statSync(target);
  const copy = fs.readFileSync(target, 'utf8');
  if (copy !== source || stat.uid !== uid || (stat.mode & 0o777) !== 0o600) {
    throw new Error(`Verification of ${target} failed. The old registry is unchanged.`);
  }
  const agents = parseRegistry(copy).size;

  // Written in place to keep its owner and mode. An empty registry accepts no agents.
  fs.writeFileSync(old, '[]\n');
  sync(old);
  return { agents, target, backup, retired: old };
}

if (require.main === module) {
  const [deploy, uid, gid] = process.argv.slice(2);
  try {
    if (!deploy) throw new Error('Usage: node migrate-registry.js <DEPLOY_DIR> [uid gid]');
    const result = migrate(deploy, uid === undefined ? undefined : Number(uid), gid === undefined ? undefined : Number(gid));
    console.log(`Migrated ${result.agents} agent(s) to ${result.target}; backup at ${result.backup}; ${result.retired} is now empty.`);
  } catch (err) {
    console.error(`Migration failed: ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = { migrate };
