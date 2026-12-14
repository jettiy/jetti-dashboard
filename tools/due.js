// Says whether a scheduled refresh is due: whether a moment on the schedule has come that the site's prices were not
// fetched after. GitHub does not always start a scheduled run on time — on 2026-11-30 one was never started, and from
// 2026-12-09 to 12-12 it started them eight to nineteen hours late, four of a moment arriving together and each
// refreshing in turn — so each moment has a schedule of its own and three more after it, and a run goes by the clock and
// not by the schedule that fired it: the newest moment up to now is the one it is there for. The site's public data file
// says when its prices were fetched; a fetch at or after the moment means done, and the run stands down, fetching nothing
// and deploying nothing. So schedules that arrive together refresh once, and one that arrives after a moment was missed
// makes it good.
// The moments are in Korea's time. A weekday — Monday to Friday — has three: 01:00, 08:00 and 18:00. Saturday keeps the
// first two, for Friday's trading day: its night, and the morning New York closes in (06:00 in winter, 05:00 in summer).
// Sunday has none. A schedule fires three minutes ahead of its moment, so that the prices are on the site at the moment
// itself, and a fetch in the five minutes before it counts for the moment — one pressed from the admin page just before,
// as well. A weekday that is a holiday is not told apart: the American and the Hong Kong markets are open on most of
// Korea's, and a fetch that finds nothing moved changes nothing.
// usage: node due.js <the site's public data file>        prints run=yes or run=no, as a workflow output
//        JETTI_NOW=<an instant, as ISO> stands in for the clock, in a test
const fs = require('fs');

const MIN = 60e3, DAY = 24 * 60 * MIN;
// Korea is nine hours ahead of UTC: a Korean day starts at 15:00 UTC the day before
const NIGHT = 15 * 60 * MIN;
// the moments of a Korean day, in minutes past its midnight, by its day of the week (0 is Sunday)
const MOMENTS = [[], [60, 480, 1080], [60, 480, 1080], [60, 480, 1080], [60, 480, 1080], [60, 480, 1080], [60, 480]];
// a moment opens this much ahead of its clock time; a fetch from then on is the moment's
const AHEAD = 5 * MIN;

// the newest moment up to a time, as the instant it opened — or null before the first there ever was
function moment(time) {
  const today = Math.floor((time - NIGHT) / DAY) * DAY + NIGHT;
  for (let back = 0; back < 8; back++) {
    const start = today - back * DAY, dow = new Date(start + 12 * 60 * MIN).getUTCDay();
    const newest = MOMENTS[dow].map((m) => start + m * MIN - AHEAD).filter((at) => at <= time).pop();
    if (newest !== undefined) return newest;
  }
  return null;
}

module.exports = { moment };

if (require.main === module) {
  const [file] = process.argv.slice(2);
  if (!file) throw new Error('usage: node due.js <the site\'s public data file>');
  const now = process.env.JETTI_NOW ? Date.parse(process.env.JETTI_NOW) : Date.now();
  let at = null;
  try { at = (fs.readFileSync(file, 'utf8').match(/"fetchedAt":"([^"]+)"/) || [])[1] || null; } catch (e) { at = null; }
  const due = moment(now), fetched = at ? Date.parse(at) : NaN;
  // no file, no readable moment: a refresh is due rather than not
  const run = !(due !== null && fetched >= due);
  console.log('run=' + (run ? 'yes' : 'no'));
  console.error((run ? 'due: the site was last fetched ' : 'not due: the site was fetched ') + (at || 'never') + ', the moment opened at ' + (due === null ? 'never' : new Date(due).toISOString()) + ', and it is ' + new Date(now).toISOString());
}
