'use strict';

const proposedTag = process.argv[2] || '';
const alias = process.argv[3] || '';
const stableTags = process.argv[4] || '';
const proposed = parse(proposedTag);
if (!proposed || !['latest', 'major', 'minor'].includes(alias)) {
  console.error('Expected a stable vX.Y.Z tag and alias latest, major, or minor.');
  process.exit(2);
}

const tags = stableTags.split(/\r?\n/).map(parse).filter(Boolean).filter((item) => {
  if (alias === 'major') return item[0] === proposed[0];
  if (alias === 'minor') return item[0] === proposed[0] && item[1] === proposed[1];
  return true;
});
const newest = tags.reduce((best, item) => !best || compare(item, best) > 0 ? item : best, null);
console.log(!newest || compare(proposed, newest) >= 0 ? 'true' : 'false');

function parse(tag) {
  const match = tag.match(/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  return match ? match.slice(1).map(BigInt) : null;
}

function compare(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return 0;
}
