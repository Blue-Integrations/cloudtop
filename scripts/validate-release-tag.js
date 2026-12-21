'use strict';

const fs = require('fs');
const tag = process.argv[2] || '';
const packageVersion = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const match = tag.match(/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.([1-9]\d*))?$/);

if (!match) {
  console.error('Release tag must be vX.Y.Z or vX.Y.Z-rc.N using stable SemVer numbers.');
  process.exit(1);
}

const version = tag.slice(1);
const stableVersion = `${match[1]}.${match[2]}.${match[3]}`;
if (packageVersion !== stableVersion) {
  console.error(`Release tag core version does not match package.json version ${packageVersion}.`);
  process.exit(1);
}

const prerelease = match[4] !== undefined;
console.log(`version=${version}`);
console.log(`stable=${prerelease ? 'false' : 'true'}`);
console.log(`major=${match[1]}`);
console.log(`minor=${match[1]}.${match[2]}`);
