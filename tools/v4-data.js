// What the v4 preview pages show beyond the record and the prices. Built on this PC for the mockups beside the proposals
// folder, and written nowhere else — least of all the site folder, which the scheduled publish would carry to the site.
//   the member page (position-dashboard-facts-v4.js — figures only, fit to publish):
//     macro         the strip under the market tiles: 미 국채 10년 · 미 기준금리 · 미 CPI 전년비 · 원/달러, each with the
//                   official source it comes from (미 재무부, 뉴욕 Fed, 미 노동부, FMP) and the day it stands for
//     filings       the latest SEC filings of the US names held, each with a link to the filing itself
//     review        the month's figures as the member page itself reckons them: its return, the same days' KOSPI and 나스닥,
//                   the fall within the month, and what each position added — the words are the administrator's to approve
//     benchmarks    daily closes from 2026-10-20 to today for KOSPI, KOSDAQ (한국투자증권), S&P500, NASDAQ, HSI, BTC
//     fillCharts    1-year daily OHLC snapshot up to each trade's fill date, cached in logs/v4-cache/fill-charts.json
//     contrib       what each name held added to or took from the account's return this month so far — from the previous
//                   month's last trading day (matching the page's monthly table; or the first day of the curve in its
//                   opening month) to today, in points of that return (%p) — and the month's return off the page's own
//                   curve over the same span; contribPrev the same for last month, ended
//     fillsByMonth  the trade log by month — its fills, buys and sells counted, and the fillCharts keys of its fills — the
//                   newest month first; tradeLines the log by name: each held or cleared name's buys and sells in date
//                   order, with the fillCharts key of its latest fill that has a snapshot on file, plus its live 1-year
//                   daily OHLC bars up to the latest trading day (today - 365 .. today, stale flag when cached)
//   the administrator's page (position-dashboard-verify-v4.js — not for members):
//     verify        the memo's figures against the daily closes, and its wording against the page's rules, with a draft
//                   that carries what was found
//     risk          concentration, the correlations among the names held, and their betas
//     fundamentals  Wind's figures for the names held, from the snapshot the operator's ZCode session took
//                   (proposals/v4-data/wind-*.json), and what those match in the site's own sources
// The prices come from the site's own sources (FMP and 한국투자증권), so every figure a member would
// see is the site's to show. Wind's are the operator's to read only.
// The return curve is the member page's own reckoning, copied word for word into tools/v4-reckoning.js and checked there
// to be what the page still carries, so the month's return is the figure in the page's own table.
// Every network read keeps its last good answer under logs\v4-cache. When a source does not answer — or offline is asked —
// that answer serves, marked with when it was really had, rather than the page going without it.
// usage: node v4-data.js [offline]        (the project folder is the one this script sits in)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { send, readKey, KEY_FILE } = require('./fmp.js');
const { readSecrets, call: kisCall, token: kisToken } = require('./kis.js');
const { feedOf } = require('./feeds.js');
const { checkUrl } = require('./safeurl.js');
const { openWith, keyIn, envelopeOf } = require('./seal.js');
const { reckon, inStep } = require('./v4-reckoning.js');

const ROOT = path.join(__dirname, '..'), PROPOSALS = path.join(ROOT, 'proposals'), SITE = path.join(ROOT, 'site');
const KIS_KEY_FILE = process.env.KIS_KEY_FILE || KEY_FILE;
const RECORD_COPY = path.join(ROOT, 'logs', 'record-current.json');
// read only: opened with the key on this PC, and never written back
const RECORD_FILE = path.join(SITE, 'position-dashboard-record-v3.js'), MEMBER_KEY_FILE = path.join(SITE, '.member-key');
const MARKET_FILE = path.join(PROPOSALS, 'position-dashboard-data-v3.js');
const MEMBER_APP = path.join(ROOT, 'build', 'v3', 'app.js');
const SNAPS = path.join(PROPOSALS, 'v4-data'), CACHE_ROOT = path.resolve(ROOT, 'logs', 'v4-cache');
const OUT_FACTS = path.join(PROPOSALS, 'position-dashboard-facts-v4.js'), OUT_VERIFY = path.join(PROPOSALS, 'position-dashboard-verify-v4.js');
const OFFLINE = process.argv.includes('offline');

const PUBLIC_HOSTS = ['home.treasury.gov', 'markets.newyorkfed.org', 'api.bls.gov', 'www.sec.gov', 'data.sec.gov'];
const HEADERS = { 'User-Agent': 'jetti-dashboard-preview/0.1 (operator local preview)', Accept: 'application/json' };
const TREASURY = (year) => `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`;
const EFFR = (from, to) => `https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json?startDate=${from}&endDate=${to}`;
const CPI = 'https://api.bls.gov/publicAPI/v1/timeseries/data/CUUR0000SA0';
const SEC = {
  tickers: 'https://www.sec.gov/files/company_tickers.json',
  submissions: (cik) => `https://data.sec.gov/submissions/CIK${cik}.json`,
  filing: (cik, acc, doc) => `https://www.sec.gov/Archives/edgar/data/${+cik}/${acc.replace(/-/g, '')}/${doc}`,
  folder: (cik, acc) => `https://www.sec.gov/Archives/edgar/data/${+cik}/${acc.replace(/-/g, '')}/`,
};
// the forms a holder reads: the home issuer's 10-K · 10-Q · 8-K, the foreign private issuer's 20-F · 6-K, and the
// prospectus a newly listed name files
const FORMS = { '10-K': '연간 보고서', '10-Q': '분기 보고서', '8-K': '수시 보고서', '20-F': '연간 보고서', '6-K': '수시 보고서', '424B4': '공모 설명서' };
// what a release calls itself when it reports results — the words looked for in the opening of a 6-K's exhibit, which
// has no item code to say so
const RESULTS = /unaudited (?:consolidated )?(?:financial )?results|results announcement|quarterly results|results of operations|(?:first|second|third|fourth|1st|2nd|3rd|4th) quarter (?:\d{4} )?(?:results|financial results|earnings)|financial results for the (?:first|second|third|fourth)|earnings release/i;
// … and when it only says results are coming: the board meeting at which they are discussed, and the day named for them
const NOTICE = /board meeting.{0,260}?(?:discuss|consider|approv)\w*.{0,160}?results/i, DUE = /results announcement on\s+([A-Z][a-z]+ \d{1,2},? \d{4})/i;
function releaseWords(html) {
  const words = html.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').slice(0, 6000), due = words.match(DUE);
  if (NOTICE.test(words)) {
    // the day the notice names, as the page writes days
    const day = due ? new Date(due[1].replace(',', ' ')) : null;
    return { kind: 'notice', due: day && !isNaN(day) ? `${pad2(day.getMonth() + 1)}.${pad2(day.getDate())}` : due ? due[1] : '' };
  }
  return { kind: RESULTS.test(words) ? 'results' : '' };
}
const FROM = '2026-03-25', HELD_FROM = '2026-07-01', BENCH_FROM = '2026-10-20', MIN_N = 20, SHORT_N = 30;
const ASSETS = { KOSPI: '^KS11', NASDAQ: '^IXIC', NDX: '^NDX', HSI: '^HSI', SSE: '000001.SS', GOLD: 'GCUSD', WTI: 'CLUSD', BTC: 'BTCUSD' };
const KOREAN = { KOSPI: '코스피', NASDAQ: '나스닥', HSI: '항셍', SSE: '상해종합', GOLD: '금', WTI: 'WTI', BTC: '비트코인' };
const BENCHMARKS = [
  ['KOSPI', '코스피', { fmp: '^KS11' }],
  ['KOSDAQ', '코스닥', { kis: '1001' }],
  ['SP500', 'S&P500', { fmp: '^GSPC' }],
  ['NASDAQ', '나스닥', { fmp: '^IXIC' }],
  ['HSI', '항셍', { fmp: '^HSI' }],
  ['BTC', '비트코인', { fmp: 'BTCUSD' }],
];
const KIS_INDEX_REL = '/uapi/domestic-stock/v1/quotations/inquire-daily-indexchartprice';
const KIS_INDEX_TR = 'FHKUP03500100';
// what the page's own rules ask of a memo: judgments as probabilities, nothing of orders not yet filled or of prices to
// come, and no urging. Each phrase is looked for as it stands; the sentences it is found in are for the operator to read
const WORDING = {
  strong: [['반드시', '단정'], ['확실한', '단정'], ['확실합니다', '단정'], ['무조건', '단정'], ['틀림없', '단정'], [' 것입니다', '단정 — "~할 가능성이 높습니다"처럼 확률로 적는 규칙']],
  plan: [['예정', '앞날의 매매'], ['계획입니다', '앞날의 매매'], ['목표가', '앞날의 가격'], ['진입가', '앞날의 가격']],
  advice: [['권합니다', '권유'], ['권해 드립니다', '권유'], ['추천', '권유'], ['매수하세요', '권유'], ['매도하세요', '권유']],
};

const R = (n, d) => (typeof n === 'number' && Number.isFinite(n) ? +n.toFixed(d) : n);
// to two places, and never a negative zero
const R2 = (n) => { const v = R(n, 2); return v === 0 ? 0 : v; };
const pad2 = (n) => String(n).padStart(2, '0');
const dot = (d) => d.slice(5).replace('-', '.');
const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
const shift = (date, days) => { const t = new Date(date + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + days); return t.toISOString().slice(0, 10); };
const kst = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') + ' KST';
const signed = (n, d) => (n > 0 ? '+' : n < 0 ? '\u2212' : '') + Math.abs(n).toFixed(d) + '%';
const readJSON = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function write(file, text) { fs.writeFileSync(file + '.tmp', text); fs.renameSync(file + '.tmp', file); }

// A network read with a memory: what came back is kept under logs\v4-cache, and when the read fails — or offline is asked —
// the kept answer serves, with the time it was really had
async function kept(name, read) {
  const file = cacheFile(name), old = readJSON(file);
  if (!OFFLINE) {
    try { const good = { at: new Date().toISOString(), value: await read() }; fs.mkdirSync(CACHE_ROOT, { recursive: true }); fs.writeFileSync(file, JSON.stringify(good)); return { ...good, stale: false }; }
    catch (e) { if (!old) throw new Error(name + ': ' + e.message); }
  } else if (!old) throw new Error(name + ': nothing is kept, and offline was asked');
  return { ...old, stale: true };
}
// A cache file is named by letters, digits, dash and underscore alone, and lies inside the cache folder and nowhere else
function cacheFile(name) {
  if (!/^[a-z0-9_-]+$/i.test(name)) throw new Error('not a name a cache file can have: ' + name);
  const file = path.resolve(CACHE_ROOT, name + '.json');
  if (!file.startsWith(CACHE_ROOT + path.sep)) throw new Error('the name leaves the cache folder: ' + name);
  return file;
}
async function get(url, opts = {}) {
  const href = await checkUrl(url, PUBLIC_HOSTS);
  const timeout = AbortSignal.timeout(opts.ms || 25000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const r = await fetch(href, { headers: HEADERS, redirect: 'error', signal });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return opts.text ? await r.text() : await r.json();
}

// The record as the site holds it: the sealed file, opened with the member key on this PC — the newest there is — and, when
// the key or the file is not there, the copy in the clear that trade-add.js keeps
async function loadRecord() {
  try {
    const rec = await openWith(envelopeOf(fs.readFileSync(RECORD_FILE, 'utf8')), keyIn(fs.readFileSync(MEMBER_KEY_FILE, 'utf8')));
    if (rec && rec.v === 2 && Array.isArray(rec.positions)) return { rec, from: 'the sealed record in the site folder, opened with the member key' };
  } catch (e) {}
  const rec = readJSON(RECORD_COPY);
  if (!rec) throw new Error('no record to read: neither the sealed file nor the copy in the clear');
  return { rec, from: 'the copy in the clear at logs\\record-current.json' };
}
// the market data the mockups load, as the page reads it
function loadMarket() {
  const m = fs.readFileSync(MARKET_FILE, 'utf8').match(/window\.FMP=(\{[\s\S]*\});\s*$/);
  if (!m) throw new Error('the market data file beside the mockups does not parse');
  return JSON.parse(m[1]);
}
// daily OHLC since `from` (default FROM), from the site's own source, keyed by day
async function daily(symbol, from = FROM) {
  const got = await kept('fmp-' + symbol.replace(/[^a-z0-9]/gi, '_'), async () => {
    const res = await send(readKey(KEY_FILE), `stable/historical-price-eod/full?symbol=${encodeURIComponent(symbol)}&from=${from}`);
    if (res.status !== 200 || !Array.isArray(res.body) || !res.body.length) throw new Error(res.status !== 200 ? 'HTTP ' + res.status : 'empty FMP response');
    const byDay = new Map();
    for (const r of res.body) {
      if (!r || !r.date) continue;
      const d = r.date.slice(0, 10);
      byDay.set(d, [d, R(r.close, 4), R(r.open, 4), R(r.high, 4), R(r.low, 4)]);
    }
    const rows = [...byDay.values()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    if (!rows.length) throw new Error('empty FMP response');
    return rows;
  });
  const bars = got.value
    .filter((r) => [r[2], r[3], r[4], r[1]].every((v) => typeof v === 'number' && Number.isFinite(v)))
    .map((r) => [r[0], r[2], r[3], r[4], r[1]]);
  return { ...got, closes: Object.fromEntries(got.value.map((r) => [r[0], r[1]])), opens: Object.fromEntries(got.value.filter((r) => typeof r[2] === 'number').map((r) => [r[0], r[2]])), bars };
}
// the latest close on or before a day
function closeOn(series, date) { let best = null; for (const k in series) if (k <= date && (!best || k > best)) best = k; return best ? { d: best, c: series[best] } : null; }
// the first opening price after a day
function firstOpen(opens, after) { for (const k of Object.keys(opens).sort()) if (k > after) return { d: k, c: opens[k], b: '분기 첫 거래일 시가' }; return null; }

/* macro: each figure with its source and the day it stands for; its changes are against the day before and a month before */
function treasuryRows(csv) {
  const lines = csv.trim().split(/\r?\n/), head = lines[0].split(',').map((s) => s.replace(/"/g, '').trim()), at = head.indexOf('10 Yr');
  if (at < 0) throw new Error('no 10-year column in the Treasury table');
  return lines.slice(1).map((l) => { const c = l.split(','), [mo, d, y] = c[0].split('/'); return { d: `${y}-${pad2(+mo)}-${pad2(+d)}`, y10: +c[at] }; })
    .filter((r) => Number.isFinite(r.y10)).sort((a, b) => (a.d < b.d ? 1 : -1));
}
async function macro(today, fx) {
  const items = [], year = +today.slice(0, 4);
  const t = await kept('treasury-' + year, () => get(TREASURY(year), { text: true, ms: 90000 }));
  let rows = treasuryRows(t.value);
  // in the first weeks of a year the table of the year before still holds the month-ago day
  if (rows.filter((r) => r.d <= shift(rows[0].d, -28)).length === 0) {
    const p = await kept('treasury-' + (year - 1), () => get(TREASURY(year - 1), { text: true, ms: 90000 }));
    rows = rows.concat(treasuryRows(p.value));
  }
  const tl = rows[0], was = (fn) => { const r = rows.find(fn); return r ? r.y10 : tl.y10; };
  items.push({ id: 'us10y', label: '미 국채 10년', unit: '%', dec: 2, v: tl.y10, d: tl.d, d1: R(tl.y10 - was((r) => r.d < tl.d), 2), m1: R(tl.y10 - was((r) => r.d <= shift(tl.d, -28)), 2), src: '미 재무부', stale: t.stale });

  // the effective federal funds rate, and the target range the Fed holds it in
  const e = await kept('effr', async () => (await get(EFFR(shift(today, -45), today))).refRates);
  const el = e.value[0], eWas = (fn) => { const r = e.value.find(fn); return r ? r.percentRate : el.percentRate; };
  items.push({ id: 'effr', label: '미 기준금리', sub: '유효금리', unit: '%', dec: 2, v: el.percentRate, d: el.effectiveDate, d1: R(el.percentRate - eWas((r) => r.effectiveDate < el.effectiveDate), 2), m1: R(el.percentRate - eWas((r) => r.effectiveDate <= shift(el.effectiveDate, -28)), 2), range: [el.targetRateFrom, el.targetRateTo], src: '뉴욕 Fed', stale: e.stale });

  // the index, for the latest month whose year-before month is published: a year-on-year figure is the two of them
  const b = await kept('cpi', async () => (await get(CPI)).Results.series[0].data);
  const idx = {};
  b.value.forEach((x) => { if (/^M\d{2}$/.test(x.period) && /^\d+(\.\d+)?$/.test(x.value)) idx[x.year + '-' + x.period.slice(1)] = +x.value; });
  const months = Object.keys(idx).sort();
  let cpi = null;
  for (let i = months.length - 1; i >= 0 && !cpi; i--) { const [y, m] = months[i].split('-').map(Number), was = idx[`${y - 1}-${pad2(m)}`]; if (was) cpi = { v: R((idx[months[i]] / was - 1) * 100, 1), ym: months[i] }; }
  items.push({ id: 'cpi', label: '미 CPI 전년비', unit: '%', dec: 1, v: cpi && cpi.v, ym: cpi && cpi.ym, latest: months[months.length - 1], src: '미 노동부', stale: b.stale });

  const days = Object.keys(fx).sort(), last = days[days.length - 1], wasFx = (fn) => { const d = days.filter(fn).at(-1); return d ? fx[d] : fx[last]; };
  items.push({ id: 'usdkrw', label: '원/달러', unit: '원', dec: 1, v: fx[last], d: last, d1: R(fx[last] - wasFx((d) => d < last), 1), m1: R(fx[last] - wasFx((d) => d <= shift(last, -28)), 1), src: 'FMP', stale: null });
  return items;
}

/* filings: the latest of each US name held, from the SEC's own public files */
// what a 6-K's exhibit 99.1 is: its folder lists what it holds, and the exhibit's opening words say (releaseWords)
async function releaseKind(cik, acc) {
  const tag = crypto.createHash('sha256').update(acc).digest('hex').slice(0, 16);
  const idx = await kept('sec-ix-' + tag, () => get(SEC.folder(cik, acc) + 'index.json', { ms: 30000 }));
  const ex = ((idx.value.directory || {}).item || []).find((it) => /ex[-_]?99[-_.]?1/i.test(it.name || ''));
  if (!ex) return {};
  const html = await kept('sec-ex-' + tag, () => get(SEC.folder(cik, acc) + ex.name, { text: true, ms: 30000 }));
  return releaseWords(html.value);
}
async function filings(record, today) {
  const us = record.positions.filter((p) => p.mkt === '미국' && /^[A-Z.]+$/.test(p.code || ''));
  const t = await kept('sec-tickers', () => get(SEC.tickers, { ms: 40000 }));
  const cikOf = {};
  Object.values(t.value).forEach((x) => { if (x && x.ticker && x.cik_str) cikOf[x.ticker] = String(x.cik_str).padStart(10, '0'); });
  const since = shift(today, -183), out = [];
  for (const p of us) {
    const cik = cikOf[p.code];
    if (!cik) { out.push({ code: p.code, name: p.name, filings: [], why: 'SEC 종목 목록에 없는 코드입니다' }); continue; }
    const s = await kept('sec-' + cik, () => get(SEC.submissions(cik), { ms: 40000 }));
    const r = s.value.filings.recent, list = [];
    for (let i = 0; i < r.form.length && list.length < 5; i++) {
      const form = r.form[i];
      if (!FORMS[form] || r.filingDate[i] < since || !r.primaryDocument[i]) continue;
      // an 8-K that reports results (its item 2.02) carries the earnings release; a 6-K is asked of its exhibit
      const what = form === '8-K' ? (String(r.items[i] || '').split(',').map((x) => x.trim()).includes('2.02') ? { kind: 'results' } : {}) : form === '6-K' ? await releaseKind(cik, r.accessionNumber[i]) : {};
      list.push({ form, kind: what.kind === 'results' ? '실적 보도자료' : what.kind === 'notice' ? '실적 발표 예고' : FORMS[form], due: what.due || '', date: r.filingDate[i], period: r.reportDate[i] || '', url: SEC.filing(cik, r.accessionNumber[i], r.primaryDocument[i]) });
    }
    out.push({ code: p.code, name: p.name, cik, entity: s.value.name, filings: list, stale: s.stale });
    await sleep(150);
  }
  return out;
}

/* risk: concentration off the weights; correlations and betas off daily returns since July */
function returns(closes) {
  const ds = Object.keys(closes).filter((d) => d >= HELD_FROM).sort();
  return ds.slice(1).map((d, i) => [d, Math.log(closes[d] / closes[ds[i]])]).filter((x) => Number.isFinite(x[1]));
}
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
// of one series against another, over the days they share: how they move together, and how much of the second the first is
function stats(a, b) {
  const mb = new Map(b), both = a.filter(([d]) => mb.has(d)), n = both.length;
  if (n < MIN_N) return { n };
  const x = both.map(([d]) => mb.get(d)), y = both.map(([, r]) => r), mx = mean(x), my = mean(y);
  const cov = x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0), vx = x.reduce((s, v) => s + (v - mx) ** 2, 0), vy = y.reduce((s, v) => s + (v - my) ** 2, 0);
  return { n, corr: vx > 0 && vy > 0 ? R(cov / Math.sqrt(vx * vy), 2) : null, beta: vx > 0 ? R(cov / vx, 2) : null };
}
function risk(view, series) {
  const pos = view.positions, cashW = view.cashW;
  const ws = [...pos.map((p) => p.w), cashW].filter((w) => w > 0), hhi = ws.reduce((a, w) => a + (w / 100) ** 2, 0) * 1e4;
  const by = [...pos].sort((a, b) => b.w - a.w);
  const rets = {}, bench = { nasdaq: returns(series['^IXIC'] || {}), kospi: returns(series['^KS11'] || {}) };
  const rows = by.map((p) => {
    const r = rets[p.key] = returns(series[p.key] || {}), n = r.length, m = n ? mean(r.map((x) => x[1])) : 0;
    const vol = n > 1 ? Math.sqrt(r.reduce((s, [, x]) => s + (x - m) ** 2, 0) / (n - 1)) * Math.sqrt(252) * 100 : null;
    return { key: p.key, name: p.name, w: p.w, n, from: r[0] ? r[0][0] : null, vol: R(vol, 1), betaNasdaq: (stats(r, bench.nasdaq).beta ?? null), betaKospi: (stats(r, bench.kospi).beta ?? null), short: n < SHORT_N };
  });
  const matrix = rows.map((a) => rows.map((b) => (a === b ? { n: a.n, corr: 1 } : stats(rets[a.key], rets[b.key]))));
  // the book's beta as the account holds it: the names' betas by their weights, cash with none — and how much of the
  // account the names it could be read for make up, as one listed too recently to read leaves its share out
  const betaOf = (k) => { const known = rows.filter((r) => r[k] != null), w = known.reduce((a, r) => a + r.w, 0); return w > 0 ? { v: R(known.reduce((a, r) => a + r.w * r[k], 0) / 100, 2), covered: R(w, 1) } : null; };
  return { hhi: Math.round(hhi), effective: R(1e4 / hhi, 1), cashW, top1: by[0] ? { name: by[0].name, w: by[0].w } : null, top2: by[1] ? R(by[0].w + by[1].w, 1) : null,
    groups: view.groups.filter((g) => g.w > 0).map((g) => ({ label: g.label, w: R(g.w, 1), n: g.list.length })), rows, matrix, betaNasdaq: betaOf('betaNasdaq'), betaKospi: betaOf('betaKospi'), from: HELD_FROM };
}

/* verify: the memo's figures against the closes, its wording against the rules, and a draft carrying what was found */
const sentences = (text) => text.split(/\n+/).flatMap((l) => l.split(/(?<=[다요니])\.\s*/)).map((s) => s.trim()).filter(Boolean);
const PROBABLE = /가능성|예상|할 듯|일 수 있|로 보습니다|다고 봅니다/g;
// an asset's figures in one sentence of the memo, each with the quarter it speaks for. The quarter is the one said just
// before the figure; where the sentence speaks of both quarters and gives an asset's two figures one after the other
// without saying so again, the first is the second quarter's and the next the fourth's; elsewhere it is the quarter the
// sentence last spoke of
function memoFigures(sentence) {
  const found = [];
  for (const m of sentence.matchAll(/([+-]?\d+(?:\.\d+)?)%/g)) {
    const before = sentence.slice(Math.max(0, m.index - 30), m.index);
    let asset = null, at = -1;
    for (const [k, ko] of Object.entries(KOREAN)) { const i = before.lastIndexOf(ko); if (i > at) { at = i; asset = k; } }
    // the quarter said between the asset's name and the figure: what lies before the name is another figure's
    if (asset) found.push({ asset, said: parseFloat(m[1]), index: m.index, near: ([...before.slice(at + KOREAN[asset].length).matchAll(/([24])분기/g)].at(-1) || [])[1] || null });
  }
  const count = {}; found.forEach((f) => { count[f.asset] = (count[f.asset] || 0) + 1; });
  const both = /2분기/.test(sentence) && /4분기/.test(sentence), seen = {};
  found.forEach((f) => {
    const no = seen[f.asset] = (seen[f.asset] || 0) + 1;
    f.quarter = f.near || (both && count[f.asset] === 2 ? (no === 1 ? '2' : '4') : ([...sentence.slice(0, f.index).matchAll(/([24])분기/g)].at(-1) || [])[1] || null);
  });
  return found.filter((f) => f.quarter);
}
function claims(memo, series, opens, memoDate, today) {
  const out = [];
  for (const field of ['view', 'rule', 'risk']) for (const sentence of sentences((memo[field] || '').replace(/\u2212/g, '-'))) for (const f of memoFigures(sentence)) {
    // the quarter's return: from the close before its first day, and — for the second quarter — from its first day's
    // opening price too, as a figure may have been taken that way. The second quarter ends at its last day, the fourth at
    // each of the days about the memo's own, as a figure may have been taken before the quarter's last; 나스닥 is read
    // as its composite and as its 100
    const start = f.quarter === '2' ? '2026-03-31' : '2026-09-30';
    let best = null;
    for (const c of f.asset === 'NASDAQ' ? ['NASDAQ', 'NDX'] : [f.asset]) {
      const s = series[ASSETS[c]] || {};
      const starts = [closeOn(s, start), ...(f.quarter === '2' ? [firstOpen(opens[ASSETS[c]] || {}, start)] : [])].filter(Boolean);
      const ends = f.quarter === '2' ? [closeOn(s, '2026-06-30')] : Object.keys(s).filter((d) => d >= shift(memoDate, -12) && d <= memoDate).map((d) => ({ d, c: s[d] }));
      for (const a of starts) for (const e of ends) {
        if (!e) continue;
        const v = (e.c / a.c - 1) * 100, diff = v - f.said;
        if (!best || Math.abs(diff) < Math.abs(best.diff)) best = { used: c, basis: a.b || '종가', start: a.d, from: a.c, end: e.d, v: R(v, 2), diff: R(diff, 2) };
      }
    }
    if (!best) continue;
    // the same figure on the memo's own day and on the latest close, off the series the best fit was read from — for the
    // fourth quarter alone, as the second ended with June
    const s = series[ASSETS[best.used]] || {}, at = (e) => (e ? { d: e.d, v: R((e.c / best.from - 1) * 100, 2) } : null);
    out.push({ field, asset: f.asset, name: best.used === 'NDX' ? '나스닥100' : KOREAN[f.asset], quarter: f.quarter, said: f.said, best, atMemo: f.quarter === '4' ? at(closeOn(s, memoDate)) : null, now: f.quarter === '4' ? at(closeOn(s, today)) : null, verdict: Math.abs(best.diff) <= 0.15 ? 'match' : Math.abs(best.diff) <= 0.75 ? 'near' : 'gap' });
  }
  return out;
}
function verifyMemo(record, series, opens, view, today) {
  const memo = record.memo || {};
  const stamp = String(memo.stamp || '').match(/(\d{2})\.(\d{2})/);
  const memoDate = stamp ? `${String(record.asOf && record.asOf[0] || '').split('.')[0]}-${stamp[1]}-${stamp[2]}` : today;
  const found = claims(memo, series, opens, memoDate, today);
  // the words: every sentence a rule's phrase is in, by rule; and how many judgments are put as probabilities
  const wording = [];
  for (const field of ['title', 'view', 'rule', 'risk', 'next']) for (const s of sentences(memo[field] || '')) {
    for (const [rule, phrases] of Object.entries(WORDING)) for (const [phrase, kind] of phrases) if (s.includes(phrase)) wording.push({ rule, kind, field, text: s, phrase });
  }
  const probable = ['view', 'rule', 'risk'].reduce((a, f) => a + ((memo[f] || '').match(PROBABLE) || []).length, 0);
  // the fills of the memo's day and since: what its plans may already have come to
  const dateOf = (d) => (/^\d{2}\.\d{2}$/.test(d || '') ? `2026-${d.replace('.', '-')}` : null);
  const since = record.trades.filter((t) => dateOf(t.d) && dateOf(t.d) >= memoDate).map((t) => {
    const p = [...view.positions, ...view.closed].find((x) => x.name === t.name), s = p && p.flows.sells.find((x) => x.step === t.step);
    return { d: t.d, side: t.side, name: t.name, step: t.step, px: t.px, share: s && s.share != null ? s.share : null };
  });
  // the draft: the operator's own words, with one sentence of basis added where the figures were taken on another day
  // than the quarter's last — the day most of them fit says which
  const earlier = found.filter((c) => c.verdict !== 'gap' && c.best.end < memoDate), onTime = found.filter((c) => c.best.end === memoDate);
  const counts = {};
  earlier.forEach((c) => { counts[c.best.end] = (counts[c.best.end] || 0) + 1; });
  const basisDay = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  let basis = '';
  if (basisDay && counts[basisDay] >= 2) {
    const names = ['KOSPI', 'NASDAQ', 'HSI', 'SSE', 'GOLD', 'BTC'].filter((k) => found.some((c) => c.asset === k && c.quarter === '4' && c.atMemo));
    basis = `(위 분기 수치는 ${dot(basisDay)} 종가 기준입니다. ${dot(memoDate)} 종가 기준으로는 ${names.map((k) => { const c = found.find((x) => x.asset === k && x.quarter === '4' && x.atMemo); return `${c.name} ${signed(c.atMemo.v, 1)}`; }).join(' · ')}입니다.)`;
  } else if (found.length && onTime.length === found.length) {
    basis = `(위 분기 수치는 ${dot(memoDate)} 종가 기준으로 확인했습니다.)`;
  }
  const draft = { title: memo.title, view: basis ? `${memo.view.trim()}\n${basis}` : memo.view, rule: memo.rule, risk: memo.risk, next: memo.next };
  const summary = { claims: found.length, match: found.filter((c) => c.verdict === 'match').length, near: found.filter((c) => c.verdict === 'near').length, gap: found.filter((c) => c.verdict === 'gap').length,
    strong: wording.filter((w) => w.rule === 'strong').length, plan: wording.filter((w) => w.rule === 'plan').length, advice: wording.filter((w) => w.rule === 'advice').length, probable, basisAdded: !!basis };
  return { memoDate, memoStamp: memo.stamp, claims: found, wording, since, draft, changes: basis ? [{ field: 'view', kind: '기준일 문장', after: basis }] : [], summary };
}

/* review: the month's figures, off the page's own curve and the legs it is made of */
function monthReview({ view, legs, legValue, today }, record, series) {
  // the last month that has closed; while the first is still running, that one
  const closed = (m) => `${m.y}-${pad2(m.m)}` < today.slice(0, 7);
  const last = [...view.months].reverse().find(closed) || view.months[view.months.length - 1];
  if (!last) return null;
  const ym = `${last.y}-${pad2(last.m)}`, inMonth = (d) => d.slice(0, 7) === ym;
  const pts = view.pts.filter((p) => inMonth(p.d)), start = pts[0], end = pts[pts.length - 1];
  // the account's value on a day as the curve adds it up: the positions, and cash — the same on every day
  const value = (d) => view.cashW + legs.reduce((a, l) => a + legValue(l, d), 0);
  const v0 = value(start.d), v1 = value(end.d);
  const parts = legs.map((l) => ({ name: l.p.name, code: l.p.code, held: +l.p.w > 0, c: R((legValue(l, end.d) - legValue(l, start.d)) / v0 * 100, 2) }));
  let peak = -Infinity, peakDay = start.d, mdd = { v: 0, from: start.d, to: start.d };
  pts.forEach((p) => { if (p.pf > peak) { peak = p.pf; peakDay = p.d; } const d = p.pf / peak - 1; if (d < mdd.v) mdd = { v: d, from: peakDay, to: p.d }; });
  const nq = series['^IXIC'] || {}, a = closeOn(nq, start.d), b = closeOn(nq, end.d);
  const trades = record.trades.filter((t) => /^\d{2}\.\d{2}$/.test(t.d || '') && +t.d.slice(0, 2) === last.m).map((t) => {
    const p = [...view.positions, ...view.closed].find((x) => x.name === t.name), s = p && p.flows.sells.find((x) => x.step === t.step);
    return { d: t.d, side: t.side, name: t.name, step: t.step, px: t.px, share: s && s.share != null ? s.share : null };
  });
  const soldOut = view.closed.filter((c) => { const s = c.flows.sells[c.flows.sells.length - 1]; return s && s.share >= 1 && +s.sd.slice(5, 7) === last.m; }).map((c) => c.name);
  return { ym, label: `${last.y}년 ${last.m}월`, range: `${dot(start.d)} – ${dot(end.d)}`, complete: ym < today.slice(0, 7), days: pts.length,
    ret: R((end.pf / start.pf - 1) * 100, 2), kospi: R((end.bm / start.bm - 1) * 100, 2), nasdaq: a && b ? R((b.c / a.c - 1) * 100, 2) : null,
    mdd: { v: R(mdd.v * 100, 2), from: dot(mdd.from), to: dot(mdd.to) }, parts, sum: R(parts.reduce((s, p) => s + p.c, 0), 2), reconstructed: R((v1 / v0 - 1) * 100, 2), trades, soldOut };
}
// the month in words, as a record of what happened — gains and losses alike — for the operator to approve, change or drop
function reviewText(x) {
  const s = (n, d) => (n > 0 ? '+' : n < 0 ? '\u2212' : '') + Math.abs(n).toFixed(d) + '%', pp = (p) => `${p.name} ${s(p.c, 1).slice(0, -1)}%p`;
  const plus = x.parts.filter((p) => p.c > 0.005).sort((a, b) => b.c - a.c), minus = x.parts.filter((p) => p.c < -0.005).sort((a, b) => a.c - b.c);
  const out = [`${x.label} 수익률은 ${s(x.ret, 2)}였습니다. 같은 기간 KOSPI는 ${s(x.kospi, 2)}${x.nasdaq != null ? `, 나스닥은 ${s(x.nasdaq, 2)}` : ''}였습니다.`];
  out.push(plus.length && minus.length ? `종목별로는 수익률을 높인 것이 ${plus.map(pp).join(' · ')}이고, 낮춘 것이 ${minus.map(pp).join(' · ')}입니다.`
    : plus.length ? `종목별로는 ${plus.map(pp).join(' · ')}이 수익률을 높였습니다.`
    : minus.length ? `종목별로는 ${minus.map(pp).join(' · ')}이 수익률을 낮췄습니다.` : '종목별로 계좌 수익률에 더하거나 뺀 것이 없었습니다.');
  out.push(x.mdd.v < -0.005 ? `월중 최대 낙폭은 ${s(x.mdd.v, 2)}(${x.mdd.from} 고점 → ${x.mdd.to} 저점)였습니다.` : '월중 고점 대비 1% 넘게 빠진 구간은 없었습니다.');
  if (x.trades.length) {
    const buys = x.trades.filter((t) => t.side !== 'sell').length;
    out.push(`이 달의 체결은 ${x.trades.length}건(매수 ${buys} · 매도 ${x.trades.length - buys})이었습니다${x.soldOut.length ? `. 전량 매도로 정리한 종목은 ${x.soldOut.join(', ')}입니다` : ''}.`);
  }
  return out.join('\n');
}

/* contrib: what each name held added to or took from the account's return over a month, in points of that return (%p) —
   measured from the previous month's last trading day when one exists on the curve (or the month's first trading day in
   the curve's opening month), matching the page's own monthly(pts) baseline, to the month's last trading day (today, in
   the month still running). parts are the names held now, in the page's order, and nothing sold in full: in a month with
   such a selling their sum differs from ret by what that name's leaving added or took */
function contribution({ view, legs, legValue }, ym, today) {
  const firstIdx = view.pts.findIndex((p) => p.d.slice(0, 7) === ym);
  if (firstIdx < 0) return null;
  const pts = view.pts.filter((p) => p.d.slice(0, 7) === ym);
  const base = firstIdx > 0 ? view.pts[firstIdx - 1] : pts[0];
  const first = pts[0], end = pts[pts.length - 1];
  // the account's value on a day as the curve adds it up: the positions, and cash — the same on every day
  const v0 = view.cashW + legs.reduce((a, l) => a + legValue(l, base.d), 0), legOf = new Map(legs.map((l) => [l.p, l]));
  const parts = view.positions.map((p) => { const l = legOf.get(p); return { name: p.name, code: p.code, w: R(p.w, 2), c: v0 > 0 ? R2((legValue(l, end.d) - legValue(l, base.d)) / v0 * 100) : 0 }; });
  return { ym, label: `${+ym.slice(5)}월`, range: `${dot(first.d)} – ${dot(end.d)}`, base: base.d, complete: ym < today.slice(0, 7), ret: base.pf > 0 ? R2((end.pf / base.pf - 1) * 100) : 0, parts };
}

/* fillsByMonth and tradeLines: the trade log (record.trades) as the fills' month views and the names' timelines read it.
   A fill's month and day are its date's, read as buildFillCharts reads them; one without a date on record is in neither
   and is counted (undated). Its price is a number where the log has one (noPrice counts the others). A month's keys are
   the fillCharts keys of its fills that are on file there, so each one resolves; a name's chartKey is the key of its
   latest fill — by date, then by step number — or null when it has no chart on file. A sell carries the share of the
   position it took where the record has it, as the page's own list reads it (soldOf). The names follow the page's order:
   the held by weight, then the cleared */
function sliceBars(bars, from, to) {
  return (bars || []).filter((b) => b[0] >= from && b[0] <= to);
}
function tradeBook(record, view, charts, year, stockData, yearFrom, today) {
  const rows = (record.trades || []).map((t) => (Array.isArray(t) ? { d: t[0], side: t[1], name: t[2], step: t[3], px: t[4] } : t))
    .map((t, i) => { const name = String((t && t.name) || '').trim(), side = t && t.side === 'sell' ? 'sell' : 'buy', step = String((t && t.step) || '').trim();
      return { i, name, side, step, date: parseTradeDate(t && t.d, year), price: parseTradePrice(t && t.px) }; });
  const dated = rows.filter((r) => r.date), keyOf = (r) => `${r.name}|${r.side}|${r.step}`, onFile = new Set(charts.map((c) => c.key));
  const byMonth = new Map();
  for (const r of dated) { const ym = r.date.slice(0, 7); if (!byMonth.has(ym)) byMonth.set(ym, []); byMonth.get(ym).push(r); }
  const fillsByMonth = [...byMonth.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([ym, list]) => {
    const keys = [];
    for (const r of list) { const k = keyOf(r); if (onFile.has(k) && !keys.includes(k)) keys.push(k); }
    return { ym, label: `${+ym.slice(5)}월`, count: list.length, buys: list.filter((r) => r.side !== 'sell').length, sells: list.filter((r) => r.side === 'sell').length, keys };
  });
  // by date; on one day by step number; the log's own order last
  const no = (step) => { const m = step.match(/^(\d+)차$/); return m ? +m[1] : 0; };
  const chrono = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : no(a.step) - no(b.step) || a.i - b.i);
  const latest = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : no(b.step) - no(a.step) || b.i - a.i);
  const tradeLines = [...view.positions, ...view.closed].map((p) => {
    const mine = dated.filter((r) => r.name === p.name).sort(chrono), withChart = [...mine].sort(latest).find((r) => onFile.has(keyOf(r))), sells = p.flows.sells || [];
    const chartKey = withChart ? keyOf(withChart) : null;
    const d = stockData && stockData.get(p.name);
    const bars = d ? (yearFrom && today ? sliceBars(d.bars, yearFrom, today) : d.bars || []) : [];
    return { name: p.name, code: String(p.code || '').trim(), ccy: p.ccy || 'KRW', chartKey, bars, stale: !!(d && d.stale),
      buys: mine.filter((r) => r.side !== 'sell').map((r) => ({ date: r.date, step: r.step, price: r.price })),
      sells: mine.filter((r) => r.side === 'sell').map((r) => { const s = sells.find((x) => x.step === r.step); return { date: r.date, step: r.step, price: r.price, share: s && s.share != null ? s.share : null }; }) };
  });
  return { fillsByMonth, tradeLines, undated: rows.length - dated.length, noPrice: dated.filter((r) => r.price == null).length };
}

/* benchmarks: daily closes from 2026-10-20 to today for the six comparison indices; KOSDAQ comes from 한국투자증권 Open API */
const ymd = (d) => d.replace(/-/g, '');
const isoDay = (s) => (typeof s === 'string' && /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null);
function sliceCloses(closes, from, to) {
  const out = {};
  for (const d of Object.keys(closes || {}).sort()) if (d >= from && d <= to) out[d] = closes[d];
  return out;
}
async function kisIndex(code, from, today) {
  const got = await kept('kis-index-' + code, async () => {
    const secrets = readSecrets(KIS_KEY_FILE);
    const bearer = await kisToken(secrets);
    if (!bearer) throw new Error('KIS access token was not issued');
    const headers = { authorization: `Bearer ${bearer}`, appkey: secrets.key, appsecret: secrets.secret, custtype: 'P', tr_id: KIS_INDEX_TR };
    const byDay = new Map();
    let until = shift(today, 1);
    for (let page = 0; page < 6; page++) {
      if (page) await sleep(450);
      let res = null;
      for (let tryNo = 0; tryNo < 4; tryNo++) {
        const q = new URLSearchParams({ fid_cond_mrkt_div_code: 'U', fid_input_iscd: code, fid_input_date_1: ymd(from), fid_input_date_2: ymd(until), fid_period_div_code: 'D' }).toString();
        res = await kisCall(secrets, KIS_INDEX_REL + '?' + q, { headers });
        const d = res.data, msg = d && (d.msg1 || d.message);
        if (d && !(d.rt_cd === '0' || d.rt_code === '0') && /초과/.test(msg || '') && tryNo < 3) { await sleep(1200 * (tryNo + 1)); continue; }
        break;
      }
      const d = res && res.data, ok = !!(d && (d.rt_cd === '0' || d.rt_code === '0'));
      if (!ok) throw new Error((d && (d.msg1 || d.message)) || ('HTTP ' + (res && res.status)));
      const list = Array.isArray(d.output2) ? d.output2 : [];
      let earliest = null;
      for (const row of list) {
        const day = isoDay(row && row.stck_bsop_date);
        const raw = row && row.bstp_nmix_prpr;
        const c = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw.replace(/,/g, '')) : NaN;
        if (!day || !Number.isFinite(c)) continue;
        byDay.set(day, R(c, 4));
        if (!earliest || day < earliest) earliest = day;
      }
      if (!earliest || earliest <= from || list.length < 100) break;
      until = shift(earliest, -1);
    }
    const rows = [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    if (!rows.length) throw new Error('empty KIS index response');
    return rows;
  });
  return { ...got, closes: Object.fromEntries(got.value) };
}
async function buildBenchmarks(got, today) {
  const out = {}, stale = [];
  for (const [id, label, src] of BENCHMARKS) {
    const data = src.kis ? await kisIndex(src.kis, BENCH_FROM, today) : got[src.fmp];
    out[id] = { label, closes: sliceCloses(data.closes, BENCH_FROM, today), stale: !!data.stale };
    if (data.stale) stale.push(id);
  }
  return { benchmarks: out, stale };
}

/* fillCharts: 1-year daily OHLC snapshot up to each trade's fill date, kept by key in logs/v4-cache/fill-charts.json */
function parseTradeDate(raw, year) {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}\.\d{2}\.\d{2}$/.test(s)) return s.replace(/\./g, '-');
  if (/^\d{2}\.\d{2}$/.test(s)) return `${year}-${s.replace('.', '-')}`;
  return null;
}
function parseTradePrice(raw) {
  const s = String(raw ?? '').replace(/[^0-9.-]/g, '');
  const n = s ? Number(s) : NaN;
  return Number.isFinite(n) && n > 0 ? R(n, 4) : null;
}
function fmpCandidates(pos) {
  const f = feedOf(pos);
  if (f && f.symbols && f.symbols.length) return f.symbols;
  const code = String((pos && pos.code) || '').trim().toUpperCase();
  if (/^\d{6}$/.test(code)) return [code + '.KS', code + '.KQ'];
  if (/^[A-Z][A-Z0-9.-]{0,9}$/.test(code)) return [code];
  return [];
}
async function fetchOhlc(symbol, from) {
  const res = await send(readKey(KEY_FILE), `stable/historical-price-eod/full?symbol=${encodeURIComponent(symbol)}&from=${from}`);
  if (res.status !== 200 || !Array.isArray(res.body)) throw new Error('HTTP ' + res.status);
  return res.body
    .filter((r) => r && r.date && [r.open, r.high, r.low, r.close].every((v) => typeof v === 'number' && Number.isFinite(v)))
    .map((r) => [r.date.slice(0, 10), R(r.open, 4), R(r.high, 4), R(r.low, 4), R(r.close, 4)])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
async function buildFillCharts(record, today) {
  const file = cacheFile('fill-charts');
  const cached = readJSON(file) || {};
  const year = String((record.asOf && record.asOf[0]) || today).slice(0, 4);
  const byName = new Map([...(record.positions || []), ...(record.closed || [])].map((p) => [p.name, p]));
  const trades = (record.trades || []).map((t) => (Array.isArray(t) ? { d: t[0], side: t[1], name: t[2], step: t[3], px: t[4] } : t));
  const skipped = [], pending = [], order = [], seenKey = new Set();
  for (const t of trades) {
    const name = String((t && t.name) || '').trim(), side = t && t.side === 'sell' ? 'sell' : 'buy', step = String((t && t.step) || '').trim();
    const key = `${name}|${side}|${step}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    if (cached[key] && Array.isArray(cached[key].bars) && cached[key].bars.length) { order.push(key); continue; }
    const date = parseTradeDate(t && t.d, year);
    if (!date) { skipped.push({ key, why: '체결일 없음' }); continue; }
    const pos = byName.get(name);
    if (!pos || !pos.code) { skipped.push({ key, why: '종목 코드 없음' }); continue; }
    const price = parseTradePrice(t && t.px);
    if (price == null) { skipped.push({ key, why: '체결가 없음' }); continue; }
    const symbols = fmpCandidates(pos);
    if (!symbols.length) { skipped.push({ key, why: 'FMP 심볼 없음' }); continue; }
    order.push(key);
    pending.push({ key, name, code: String(pos.code).trim(), side, step, date, price, ccy: pos.ccy || 'KRW', symbols, from: shift(date, -365) });
  }
  let added = 0;
  if (pending.length) {
    const groups = new Map();
    for (const p of pending) {
      const g = groups.get(p.code) || { symbols: p.symbols, from: p.from, list: [] };
      if (p.from < g.from) g.from = p.from;
      g.list.push(p);
      groups.set(p.code, g);
    }
    for (const [code, g] of groups) {
      let bars = null, err = null;
      if (OFFLINE) { err = 'offline 모드이며 캐시에 없음'; }
      else {
        for (const sym of g.symbols) {
          try {
            const got = await fetchOhlc(sym, g.from);
            if (got.length) { bars = got; break; }
          } catch (e) { err = e.message; }
          await sleep(200);
        }
      }
      for (const item of g.list) {
        const slice = bars ? bars.filter((b) => b[0] >= item.from && b[0] <= item.date) : [];
        if (!slice.length) { skipped.push({ key: item.key, why: err ? `시세 조회 실패 (${err})` : `일봉 없음 (${code})` }); continue; }
        cached[item.key] = { key: item.key, name: item.name, code: item.code, side: item.side, step: item.step, date: item.date, price: item.price, ccy: item.ccy, bars: slice };
        added++;
      }
    }
    if (added) { fs.mkdirSync(CACHE_ROOT, { recursive: true }); write(file, JSON.stringify(cached)); }
  }
  return { items: order.filter((k) => cached[k]).map((k) => cached[k]), added, skipped };
}

async function main() {
  const pieces = inStep(fs.readFileSync(MEMBER_APP, 'utf8')), outOfStep = pieces.filter((s) => !s.ok);
  if (outOfStep.length) throw new Error('the reckoning copy is out of step with the page — ' + outOfStep.map((s) => s.piece).join(', ') + ' — copy it across again (tools/v4-reckoning.js)');
  const { rec: record, from } = await loadRecord();
  const FMP = loadMarket(), today = iso(new Date());
  const reckoning = reckon(FMP, record), view = reckoning.view, TODAY = reckoning.TODAY;

  const yearFrom = shift(today, -365), stockFrom = yearFrom < FROM ? yearFrom : FROM;
  const benchFmp = BENCHMARKS.map(([, , s]) => s.fmp).filter(Boolean);
  const want = [...new Set([...Object.values(ASSETS), ...benchFmp, 'USDKRW'])], got = {}, stockData = new Map();
  // live 1-year OHLC for every held and cleared name (refreshed each run, falling back to kept() cache with stale flag)
  for (const p of [...view.positions, ...view.closed]) {
    const cands = [...new Set([p.key, ...fmpCandidates(p)].filter(Boolean))];
    let found = null, lastErr = null;
    for (const sym of cands) {
      if (got[sym]) { found = got[sym]; break; }
      try {
        got[sym] = await daily(sym, stockFrom);
        found = got[sym];
        await sleep(200);
        break;
      } catch (e) {
        lastErr = e;
        await sleep(200);
      }
    }
    if (!found && lastErr) throw lastErr;
    if (found) stockData.set(p.name, found);
  }
  for (const sym of want) { if (!got[sym]) { got[sym] = await daily(sym); await sleep(200); } }
  const series = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.closes])), opens = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.opens || {}]));

  const items = await macro(today, got.USDKRW.closes);
  const held = await filings(record, today);
  const review = monthReview({ ...reckoning, today: TODAY }, record, series);
  const { benchmarks, stale: benchStale } = await buildBenchmarks(got, today);
  const fills = await buildFillCharts(record, today);
  // this month's contribution and last month's, off the page's own curve; the trade log by month and by name, against the charts on file
  const ym = TODAY.slice(0, 7), prevYm = shift(ym + '-01', -1).slice(0, 7);
  const contrib = contribution(reckoning, ym, TODAY), contribPrev = contribution(reckoning, prevYm, TODAY);
  const tradeLog = tradeBook(record, view, fills.items, String((record.asOf && record.asOf[0]) || today).slice(0, 4), stockData, yearFrom, today);
  const memo = verifyMemo(record, series, opens, view, TODAY);
  const book = risk(view, series);

  // what the site's sources say beside Wind's, where the operator's ZCode session took a figure from it
  const wind = readJSON(path.join(SNAPS, 'wind-crosscheck.json')), fundamentals = readJSON(path.join(SNAPS, 'wind-fundamentals.json'));
  const us10y = items.find((i) => i.id === 'us10y'), cpi = items.find((i) => i.id === 'cpi');
  const closeCross = wind ? Object.entries(wind.closes).flatMap(([sym, x]) => Object.keys(x).filter((d) => /^\d{4}-/.test(d)).map((d) => ({ what: `${x.name} ${dot(d)} 종가`, wind: x[d], site: series[sym] ? series[sym][d] : null }))) : [];
  const macroCross = wind ? [
    { what: `미 국채 10년 ${dot(us10y.d)}`, wind: wind.macro.us10y.daily[us10y.d], site: us10y.v },
    cpi && cpi.ym ? { what: `미 CPI 전년비 ${cpi.ym.slice(5)}월`, wind: wind.macro.usCpiYoy.monthly[cpi.ym], site: cpi.v } : null,
  ].filter(Boolean) : [];
  const cross = [...closeCross, ...macroCross].map((c) => ({ ...c, same: c.site === c.wind }));

  const at = Date.now();
  const facts = { built: kst(at), marketFetchedAt: FMP.fetchedAt, today: TODAY, macro: { items }, filings: { source: 'SEC EDGAR', items: held }, review, benchmarks, fillCharts: fills.items,
    contrib, contribPrev, fillsByMonth: tradeLog.fillsByMonth, tradeLines: tradeLog.tradeLines };
  const verify = { at, model: 'GLM', stamp: kst(at).slice(5).replace('-', '.'), record: { from, ts: record.ts, asOf: record.asOf },
    basis: [`가격: FMP 일봉 · ${FROM}~${TODAY} · 사이트가 쓰는 소스`, `곡선·월별 수익률: 회원 페이지의 계산 그대로 — tools/v4-reckoning.js, ${pieces.length}개 조각 글자 대조 통과`],
    verify: memo, risk: book, fundamentals, cross: { items: cross, allSame: cross.every((c) => c.same), n: cross.length }, review: review ? { ...review, text: reviewText(review) } : null };
  write(OUT_FACTS, `// What the v4 preview's member page shows beyond the record and the prices: figures only, from sources the site already\n// shows or may show (FMP, 한국투자증권, SEC EDGAR, 미 재무부, 뉴욕 Fed, 미 노동부). Built ${facts.built} by tools/v4-data.js.\nwindow.JETTI_V4=${JSON.stringify(facts)};\n`);
  write(OUT_VERIFY, `// The v4 preview's administrator page alone reads this: the memo checked, the book's risk, Wind's figures — none of it for\n// members. Built ${verify.stamp} by tools/v4-data.js.\nwindow.JETTI_VERIFY=${JSON.stringify(verify)};\n`);
  const stale = items.filter((i) => i.stale).map((i) => i.id).concat(held.filter((h) => h.stale).map((h) => h.code), Object.entries(got).filter(([, v]) => v.stale).map(([k]) => k), benchStale);
  console.log(JSON.stringify({
    record: { from, ts: record.ts, trades: record.trades.length }, today: TODAY,
    macro: items.map((i) => `${i.id} ${i.v} (${i.d || i.ym})`), filings: held.map((h) => `${h.code} ${h.filings.length}${h.why ? ' ' + h.why : ''}: ` + h.filings.map((f) => `${f.date.slice(5)}/${f.kind}`).join(' ')),
    benchmarks: Object.fromEntries(Object.entries(benchmarks).map(([k, v]) => { const ds = Object.keys(v.closes); return [k, `${ds.length}d ${ds[0] || ''}..${ds[ds.length - 1] || ''}${v.stale ? ' stale' : ''}`]; })),
    fillCharts: { count: fills.items.length, added: fills.added, skipped: fills.skipped },
    contrib: contrib && { ym: contrib.ym, range: contrib.range, ret: contrib.ret, sum: R2(contrib.parts.reduce((s, p) => s + p.c, 0)), parts: contrib.parts.map((p) => `${p.name} ${p.c}`) },
    contribPrev: contribPrev && { ym: contribPrev.ym, range: contribPrev.range, ret: contribPrev.ret, sum: R2(contribPrev.parts.reduce((s, p) => s + p.c, 0)), parts: contribPrev.parts.map((p) => `${p.name} ${p.c}`) },
    fillsByMonth: tradeLog.fillsByMonth.map((m) => `${m.ym} ${m.count} (buys ${m.buys} sells ${m.sells}) keys ${m.keys.length}`),
    tradeLines: tradeLog.tradeLines.map((t) => `${t.code} ${t.bars.length}d ${t.bars[0] ? t.bars[0][0] : ''}..${t.bars.length ? t.bars[t.bars.length - 1][0] : ''} buys ${t.buys.length} sells ${t.sells.length}${t.stale ? ' stale' : ''}${t.chartKey ? '' : ' no chart'}`), undated: tradeLog.undated, noPrice: tradeLog.noPrice,
    review: review && { ym: review.ym, ret: review.ret, kospi: review.kospi, nasdaq: review.nasdaq, mdd: review.mdd.v, sum: review.sum, reconstructed: review.reconstructed, parts: review.parts.map((p) => `${p.name} ${p.c}`) },
    verify: memo.summary, claims: memo.claims.map((c) => `${c.asset} Q${c.quarter} ${c.said} → ${c.best.v} (${c.best.end}${c.best.basis === '종가' ? '' : ' ' + c.best.basis}${c.best.used !== c.asset ? ' ' + c.best.used : ''}) ${c.verdict}`), basis: memo.changes.map((c) => c.after), wording: memo.wording.map((w) => `${w.rule}: ${w.phrase}`), since: memo.since.map((t) => `${t.d} ${t.side} ${t.name} ${t.step}`),
    risk: { hhi: book.hhi, effective: book.effective, top2: book.top2, betaNasdaq: book.betaNasdaq && `${book.betaNasdaq.v} (${book.betaNasdaq.covered}%)`, betaKospi: book.betaKospi && `${book.betaKospi.v} (${book.betaKospi.covered}%)`, rows: book.rows.map((r) => `${r.name} n${r.n} vol${r.vol} βN${r.betaNasdaq} βK${r.betaKospi}${r.short ? ' short' : ''}`) },
    cross: { n: verify.cross.n, allSame: verify.cross.allSame }, stale: [...new Set(stale)],
  }));
}

module.exports = {
  main, stats, returns, treasuryRows, claims, memoFigures, sentences, reviewText, contribution, tradeBook,
  cacheFile, sliceCloses, sliceBars, parseTradeDate, parseTradePrice, fmpCandidates, releaseWords, closeOn,
  get, kept, daily, fetchOhlc, kisIndex, macro, filings, buildBenchmarks, buildFillCharts,
  R, R2, pad2, dot, iso, shift, kst, ymd, isoDay, readJSON, sleep,
  PUBLIC_HOSTS, HEADERS, TREASURY, EFFR, CPI, SEC, FORMS, ASSETS, BENCHMARKS, BENCH_FROM, KIS_INDEX_REL, KIS_INDEX_TR,
};

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
