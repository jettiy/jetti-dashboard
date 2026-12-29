'use strict';
// Read the public timestamp only. Never evaluate a downloaded script.
const fs = require('node:fs');
const name = 'position-dashboard-data-v3.js';
function timestamp(text) {
  const t = Date.parse(text.match(/"fetchedAt"\s*:\s*"([^"]+)"/)?.[1]);
  if (!Number.isFinite(t)) throw Error('missing market timestamp');
  return t;
}
async function compare(file, request = fetch) {
  const expected = timestamp(fs.readFileSync(file, 'utf8'));
  const res = await request('https://jettiy.github.io/jetti-dashboard/' + name + '?health=' + Date.now(),
    {cache:'no-store', redirect:'error', signal:AbortSignal.timeout(12000)});
  if (!res.ok) throw Error('market check HTTP ' + res.status);
  const live = timestamp(await res.text());
  return {expected, live, behind:live < expected};
}
module.exports = {name, timestamp, compare};
if (require.main === module) {
  compare(process.argv[2]).then(({behind}) => console.log('repair=' + (behind ? 'yes' : 'no')))
    .catch(e => { console.error(e.message); process.exitCode = 1; });
}
