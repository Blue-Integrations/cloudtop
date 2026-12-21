'use strict';

const crypto = require('crypto');
const fs = require('fs');
const file = process.argv[2];
const expected = {
  'org.opencontainers.image.source': process.argv[3],
  'org.opencontainers.image.version': process.argv[4],
  'org.opencontainers.image.revision': process.argv[5],
};
if (!file || Object.values(expected).some((value) => !value)) {
  console.error('Pass a raw manifest index path and expected OCI source, version, and revision.');
  process.exit(2);
}

const bytes = fs.readFileSync(file);
let index;
try { index = JSON.parse(bytes.toString('utf8')); } catch (_) {
  console.error('Existing release tag is not a readable manifest index.');
  process.exit(1);
}
const indexMediaTypes = new Set([
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
]);
if (!index || index.schemaVersion !== 2 || !indexMediaTypes.has(index.mediaType)) {
  console.error('Existing release image must be an OCI image index or Docker manifest list.');
  process.exit(1);
}

const hasAmd64 = (Array.isArray(index.manifests) ? index.manifests : [])
  .map((descriptor) => descriptor.platform)
  .some((platform) => platform && platform.os === 'linux' && platform.architecture === 'amd64');
if (!hasAmd64) {
  console.error('Existing release image index must contain linux/amd64.');
  process.exit(1);
}

for (const [key, value] of Object.entries(expected)) {
  if (index.annotations?.[key] !== value) {
    console.error(`Existing release image has mismatched ${key} annotation.`);
    process.exit(1);
  }
}

console.log(`digest=sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`);
