// Says whether a scheduled refresh is due: whether the window the firing schedule belongs to has been refreshed already.
// GitHub does not always start a scheduled run on time — on 2026-11-30 the 18:30 one was never started — so each window
// has a schedule of its own and three more after it, and a later one finds the window already refreshed and stands down.
// The site's public data file says when its prices were fetched; a fetch at or after the window's moment means done.
// usage: node due.js "<the schedule that fired>" <the site's public data file>
//        prints run=yes or run=no, as a workflow output
const fs = require('fs');

const [cron, file] = process.argv.slice(2);
if (!cron || !file) throw new Error('usage: node due.js "<the schedule that fired>" <the site\'s public data file>');
const now = new Date();
// the window's moment today in UTC: a schedule in the evening hours belongs to the one after New York's close (21:30 UTC,
// 06:30 in Korea from Tuesday to Saturday), one in the morning hours to the one after the Asian closes (09:30 UTC, 18:30
// in Korea from Monday to Friday). A schedule past midnight belongs to the evening before, and finds that one done
const hour = parseInt(String(cron).trim().split(/\s+/)[1], 10);
if (!(hour >= 0 && hour <= 23)) throw new Error('not a schedule: ' + cron);
const evening = hour >= 12, day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
const due = new Date(day.getTime() + (evening ? 21 * 60 + 30 : 9 * 60 + 30) * 60e3);
let at = null;
try { at = (fs.readFileSync(file, 'utf8').match(/"fetchedAt":"([^"]+)"/) || [])[1] || null; } catch (e) { at = null; }
const fetched = at ? Date.parse(at) : NaN;
// no file or no readable moment: a refresh is due rather than not
const run = !(fetched >= due.getTime());
console.log('run=' + (run ? 'yes' : 'no'));
console.error((run ? 'due: the site was last fetched ' : 'not due: the site was fetched ') + (at || 'never') + ', the window opened at ' + due.toISOString());
