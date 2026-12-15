// Hosted v4 data builder: runs beside tools/refresh-market.js on GitHub (and on this PC into build/_stage).
// Reads the site's public market data, sealed held market data and sealed record, then writes two files:
//   1. position-dashboard-facts-v3.js      (public):  window.JETTI_V4 = { built, marketFetchedAt, today, macro, benchmarks, indexHistory }
//   2. position-dashboard-facts-held-v3.js (sealed):  window.JETTI_V4_HELD = { ... } (filings, fillCharts, contrib, contribPrev, fillsByMonth, tradeLines)
// No held instrument name, code, fill price or memo text ever enters the public file or stdout logs.
// usage:
//   GitHub:   node tools/v4-hosted.js
//   This PC:  node tools/v4-hosted.js --out build/_stage --site site
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { send, readKey, KEY_FILE: FMP_KEY_FILE } = require('./fmp.js');
const { readSecrets, call: kisCall, token: kisToken } = require('./kis.js');
const { sealWith, keyIn, envelopeOf, openWith } = require('./seal.js');
const { reckon, inStep } = require('./v4-reckoning.js');
const v4 = require('./v4-data.js');
const { feedOf } = require('./feeds.js');

const ROOT = path.resolve(__dirname, '..');
const KIS_KEY_FILE = process.env.KIS_KEY_FILE || FMP_KEY_FILE;
const INDEX_FROM = '2025-10-01';

const DIR_SITE = path.resolve(ROOT, 'site');
const DIR_STAGE = path.resolve(ROOT, 'build', '_stage');
const DIR_OUT = path.resolve(ROOT, 'out');
const DIR_PROPOSALS = path.resolve(ROOT, 'proposals');
const normPath = (p) => String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
const ROOT_NORM = normPath(ROOT);
const SITE_NORM = normPath(DIR_SITE);
const STAGE_NORM = normPath(DIR_STAGE);
const OUT_NORM = normPath(DIR_OUT);
const PROPOSALS_NORM = normPath(DIR_PROPOSALS);

const PUBLIC_KEYS = ['built', 'marketFetchedAt', 'today', 'macro', 'benchmarks', 'indexHistory'];
const FORBIDDEN_KEYS = [
  'filings', 'fillCharts', 'contrib', 'contribPrev', 'fillsByMonth', 'tradeLines',
  'review', 'verify', 'risk', 'fundamentals', 'positions', 'closed', 'trades', 'memo',
];

// Public indices: 10 series for indexHistory (2025-10-01..latest); 6 of them also feed benchmarks (2026-10-20..today)
const PUBLIC_INDICES = [
  ['KOSPI', '코스피', { fmp: '^KS11' }],
  ['KOSDAQ', '코스닥', { kis: '1001' }],
  ['SP500', 'S&P500', { fmp: '^GSPC' }],
  ['NASDAQ', '나스닥', { fmp: '^IXIC' }],
  ['NDX', '나스닥100', { fmp: '^NDX' }],
  ['HSI', '항셍', { fmp: '^HSI' }],
  ['SSE', '상해종합', { fmp: '000001.SS' }],
  ['GOLD', '금', { fmp: 'GCUSD' }],
  ['WTI', 'WTI', { fmp: 'CLUSD' }],
  ['BTC', '비트코인', { fmp: 'BTCUSD' }],
];
const PUBLIC_INDEX_IDS = new Set(PUBLIC_INDICES.map(([id]) => id));
const BENCH_IDS = new Set(v4.BENCHMARKS.map(([id]) => id));

function toDirKey(raw) {
  if (!raw) return 'root';
  const n = normPath(raw);
  if (n === '' || n === '.' || n === ROOT_NORM) return 'root';
  if (n === 'site' || n === SITE_NORM) return 'site';
  if (n === 'build/_stage' || n === STAGE_NORM) return 'stage';
  if (n === 'out' || n === OUT_NORM) return 'out';
  if (n === 'proposals' || n === PROPOSALS_NORM) return 'proposals';
  throw new Error('directory is not on the allowlist');
}

function dirFromKey(key) {
  if (key === 'site') return DIR_SITE;
  if (key === 'stage') return DIR_STAGE;
  if (key === 'out') return DIR_OUT;
  if (key === 'proposals') return DIR_PROPOSALS;
  return ROOT;
}

function writeOutFile(base, which, text) {
  const name = which === 'public' ? 'position-dashboard-facts-v3.js' : which === 'held' ? 'position-dashboard-facts-held-v3.js' : '';
  if (!name) throw new Error('disallowed output target');
  const target = path.resolve(base, name);
  const tmp = path.resolve(base, name + '.tmp');
  if (!target.startsWith(base + path.sep) || !tmp.startsWith(base + path.sep)) {
    throw new Error('output path escapes base directory');
  }
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, target);
}

function checkAborted(signal) {
  if (signal && signal.aborted) {
    const err = new Error('aborted');
    err.name = 'AbortError';
    throw err;
  }
}

function isAbortErr(err) {
  return !!(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'));
}

function waitMs(ms, signal) {
  checkAborted(signal);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(t);
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

// Read-only fallback from local logs/v4-cache when present (never writes, so GitHub stays clean and v4-data.js cache is untouched)
function readLocalCache(name) {
  try {
    return v4.readJSON(v4.cacheFile(name));
  } catch (e) {
    return null;
  }
}

// Fetch fresh first; on failure fall back to local cache (marked stale). If preferCache is true (immutable SEC files), reuse cache first.
async function fetchWithFallback(cacheName, fn, { signal, preferCache = false } = {}) {
  checkAborted(signal);
  const cached = cacheName ? readLocalCache(cacheName) : null;
  if (preferCache && cached && cached.value !== undefined) {
    return { value: cached.value, stale: false, fromCache: true };
  }
  try {
    const value = await fn();
    return { value, stale: false, fromCache: false };
  } catch (e) {
    if (isAbortErr(e)) throw e;
    if (cached && cached.value !== undefined) {
      return { value: cached.value, stale: true, fromCache: true, error: e.message };
    }
    return { value: null, stale: true, fromCache: false, error: e.message };
  }
}

function parseWindowJson(text, varName) {
  const prefix = 'window.' + varName + '=';
  const idx = text.indexOf(prefix);
  if (idx < 0) throw new Error('missing ' + prefix);
  let body = text.slice(idx + prefix.length).trim();
  if (body.endsWith(';')) body = body.slice(0, -1).trim();
  return JSON.parse(body);
}

// FMP daily OHLC from `from` (date ascending: [date, close, open, high, low])
async function fetchFmpDaily(fmpKey, symbol, from, signal) {
  checkAborted(signal);
  const cleanSym = String(symbol || '').trim();
  if (!/^[A-Za-z0-9^._-]{1,16}$/.test(cleanSym)) throw new Error('invalid FMP symbol');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new Error('invalid from date');
  const res = await send(fmpKey, `stable/historical-price-eod/full?symbol=${encodeURIComponent(cleanSym)}&from=${from}`);
  if (res.status !== 200 || !Array.isArray(res.body) || !res.body.length) {
    throw new Error(res.status !== 200 ? 'HTTP ' + res.status : 'empty FMP response');
  }
  const byDay = new Map();
  for (const r of res.body) {
    if (!r || !r.date) continue;
    const d = r.date.slice(0, 10);
    if (d < from) continue;
    byDay.set(d, [d, v4.R(r.close, 4), v4.R(r.open, 4), v4.R(r.high, 4), v4.R(r.low, 4)]);
  }
  const rows = [...byDay.values()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  if (!rows.length) throw new Error('empty FMP response');
  return rows;
}

function fmpRowsToData(rows) {
  const closes = Object.fromEntries(rows.map((r) => [r[0], r[1]]));
  const bars = rows
    .filter((r) => [r[2], r[3], r[4], r[1]].every((v) => typeof v === 'number' && Number.isFinite(v)))
    .map((r) => [r[0], r[2], r[3], r[4], r[1]]);
  return { closes, bars };
}

// KIS index closes, or daily OHLC for a domestic instrument missing from FMP.
async function fetchKisDaily(code, from, today, signal, item = false) {
  checkAborted(signal);
  if (!(item ? /^\d{6}$/ : /^\d{4}$/).test(code)) throw new Error('invalid KIS code');
  const route = item ? '/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice' : v4.KIS_INDEX_REL;
  const secrets = readSecrets(KIS_KEY_FILE);
  const bearer = await kisToken(secrets);
  if (!bearer) throw new Error('KIS access token was not issued');
  const headers = {
    authorization: `Bearer ${bearer}`,
    appkey: secrets.key,
    appsecret: secrets.secret,
    custtype: 'P',
    tr_id: item ? 'FHKST03010100' : v4.KIS_INDEX_TR,
  };
  const byDay = new Map();
  let until = item ? today : v4.shift(today, 1);
  for (let page = 0; page < 10; page++) {
    checkAborted(signal);
    if (page) await waitMs(450, signal);
    let res = null;
    for (let tryNo = 0; tryNo < 4; tryNo++) {
      checkAborted(signal);
      const q = new URLSearchParams({
        fid_cond_mrkt_div_code: item ? 'J' : 'U',
        ...(item ? { fid_org_adj_prc: '0' } : {}),
        fid_input_iscd: code,
        fid_input_date_1: v4.ymd(from),
        fid_input_date_2: v4.ymd(until),
        fid_period_div_code: 'D',
      }).toString();
      res = await kisCall(secrets, route + '?' + q, { headers });
      const d = res.data, msg = d && (d.msg1 || d.message);
      if (d && !(d.rt_cd === '0' || d.rt_code === '0') && /초과/.test(msg || '') && tryNo < 3) {
        await waitMs(1200 * (tryNo + 1), signal);
        continue;
      }
      break;
    }
    const d = res && res.data, ok = !!(d && (d.rt_cd === '0' || d.rt_code === '0'));
    if (!ok) throw new Error((d && (d.msg1 || d.message)) || ('HTTP ' + (res && res.status)));
    const list = Array.isArray(d.output2) ? d.output2 : [];
    const before = byDay.size;
    let earliest = null;
    for (const row of list) {
      const day = v4.isoDay(row && row.stck_bsop_date);
      if (item) {
        if (!day || day > until) continue;
        if (!earliest || day < earliest) earliest = day;
        const bar = [row.stck_oprc, row.stck_hgpr, row.stck_lwpr, row.stck_clpr].map(v => Number(String(v).replace(/,/g, '')));
        const [o, h, l, c] = bar;
        if (day >= from && bar.every(v => Number.isFinite(v) && v > 0) && h >= Math.max(o,c) && l <= Math.min(o,c)) byDay.set(day, bar);
        continue;
      }
      const raw = row && row.bstp_nmix_prpr;
      const c = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw.replace(/,/g, '')) : NaN;
      if (!day || !Number.isFinite(c)) continue;
      if (day >= from) byDay.set(day, v4.R(c, 4));
      if (!earliest || day < earliest) earliest = day;
    }
    if (!earliest || earliest <= from || list.length === 0 || byDay.size === before) break;
    until = v4.shift(earliest, -1);
  }
  const rows = [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (!rows.length) throw new Error('empty KIS daily response');
  return item ? rows.map(([day, bar]) => [day, ...bar]) : rows;
}

// Public macro strip: each source is isolated so one failure leaves only that item empty + stale
async function buildMacro(today, fxCloses, fxStale, fallbackFx, signal) {
  const items = [];
  const year = +today.slice(0, 4);

  // 1. US 10Y Treasury
  const t = await fetchWithFallback('treasury-' + year, () => v4.get(v4.TREASURY(year), { text: true, ms: 75000, signal }), { signal });
  try {
    if (!t.value) throw new Error(t.error || 'empty treasury');
    let rows = v4.treasuryRows(t.value);
    if (rows.length && rows.filter((r) => r.d <= v4.shift(rows[0].d, -28)).length === 0) {
      const p = await fetchWithFallback('treasury-' + (year - 1), () => v4.get(v4.TREASURY(year - 1), { text: true, ms: 75000, signal }), { signal });
      if (p.value) rows = rows.concat(v4.treasuryRows(p.value));
    }
    if (!rows.length) throw new Error('no treasury rows');
    const tl = rows[0], was = (fn) => { const r = rows.find(fn); return r ? r.y10 : tl.y10; };
    items.push({
      id: 'us10y', label: '미 국채 10년', unit: '%', dec: 2, v: tl.y10, d: tl.d,
      d1: v4.R(tl.y10 - was((r) => r.d < tl.d), 2),
      m1: v4.R(tl.y10 - was((r) => r.d <= v4.shift(tl.d, -28)), 2),
      src: '미 재무부', stale: t.stale,
    });
  } catch (e) {
    if (isAbortErr(e)) throw e;
    items.push({ id: 'us10y', label: '미 국채 10년', unit: '%', dec: 2, v: null, d: null, d1: null, m1: null, src: '미 재무부', stale: true });
  }

  // 2. NY Fed EFFR
  const effrRes = await fetchWithFallback('effr', async () => {
    const j = await v4.get(v4.EFFR(v4.shift(today, -45), today), { ms: 30000, signal });
    if (!j || !Array.isArray(j.refRates) || !j.refRates.length) throw new Error('empty EFFR');
    return j.refRates;
  }, { signal });
  if (Array.isArray(effrRes.value) && effrRes.value.length) {
    const el = effrRes.value[0];
    const eWas = (fn) => { const r = effrRes.value.find(fn); return r ? r.percentRate : el.percentRate; };
    items.push({
      id: 'effr', label: '미 기준금리', sub: '유효금리', unit: '%', dec: 2, v: el.percentRate, d: el.effectiveDate,
      d1: v4.R(el.percentRate - eWas((r) => r.effectiveDate < el.effectiveDate), 2),
      m1: v4.R(el.percentRate - eWas((r) => r.effectiveDate <= v4.shift(el.effectiveDate, -28)), 2),
      range: [el.targetRateFrom, el.targetRateTo], src: '뉴욕 Fed', stale: effrRes.stale,
    });
  } else {
    items.push({ id: 'effr', label: '미 기준금리', sub: '유효금리', unit: '%', dec: 2, v: null, d: null, d1: null, m1: null, src: '뉴욕 Fed', stale: true });
  }

  // 3. BLS CPI YoY
  const cpiRes = await fetchWithFallback('cpi', async () => {
    const j = await v4.get(v4.CPI, { ms: 30000, signal });
    const data = j && j.Results && j.Results.series && j.Results.series[0] && j.Results.series[0].data;
    if (!Array.isArray(data) || !data.length) throw new Error('empty CPI');
    return data;
  }, { signal });
  if (Array.isArray(cpiRes.value) && cpiRes.value.length) {
    const idx = {};
    cpiRes.value.forEach((x) => {
      if (/^M\d{2}$/.test(x.period) && /^\d+(\.\d+)?$/.test(x.value)) idx[x.year + '-' + x.period.slice(1)] = +x.value;
    });
    const months = Object.keys(idx).sort();
    let cpi = null;
    for (let i = months.length - 1; i >= 0 && !cpi; i--) {
      const [y, m] = months[i].split('-').map(Number), was = idx[`${y - 1}-${v4.pad2(m)}`];
      if (was) cpi = { v: v4.R((idx[months[i]] / was - 1) * 100, 1), ym: months[i] };
    }
    items.push({ id: 'cpi', label: '미 CPI 전년비', unit: '%', dec: 1, v: cpi && cpi.v, ym: cpi && cpi.ym, latest: months[months.length - 1] || null, src: '미 노동부', stale: cpiRes.stale });
  } else {
    items.push({ id: 'cpi', label: '미 CPI 전년비', unit: '%', dec: 1, v: null, ym: null, latest: null, src: '미 노동부', stale: true });
  }

  // 4. USD/KRW
  const days = Object.keys(fxCloses || {}).sort();
  if (days.length) {
    const last = days[days.length - 1];
    const wasFx = (fn) => { const d = days.filter(fn).at(-1); return d ? fxCloses[d] : fxCloses[last]; };
    items.push({
      id: 'usdkrw', label: '원/달러', unit: '원', dec: 1, v: fxCloses[last], d: last,
      d1: v4.R(fxCloses[last] - wasFx((d) => d < last), 1),
      m1: v4.R(fxCloses[last] - wasFx((d) => d <= v4.shift(last, -28)), 1),
      src: 'FMP', stale: fxStale ? true : null,
    });
  } else {
    items.push({
      id: 'usdkrw', label: '원/달러', unit: '원', dec: 1,
      v: typeof fallbackFx === 'number' && Number.isFinite(fallbackFx) ? fallbackFx : null,
      d: null, d1: null, m1: null, src: 'FMP', stale: true,
    });
  }

  return { items };
}

// SEC EDGAR filings for held US names: per-name and per-6K-exhibit fault tolerance
async function releaseKindHosted(cik, acc, signal) {
  if (!/^\d{10}$/.test(cik) || !/^[0-9-]+$/.test(acc)) return {};
  const tag = crypto.createHash('sha256').update(acc).digest('hex').slice(0, 16);
  const idx = await fetchWithFallback('sec-ix-' + tag, () => v4.get(v4.SEC.folder(cik, acc) + 'index.json', { ms: 25000, signal }), { signal, preferCache: true });
  if (!idx.value) return {};
  const ex = ((idx.value.directory || {}).item || []).find((it) => /ex[-_]?99[-_.]?1/i.test(it.name || ''));
  if (!ex || !/^[A-Za-z0-9._-]+$/.test(ex.name || '')) return {};
  const html = await fetchWithFallback('sec-ex-' + tag, () => v4.get(v4.SEC.folder(cik, acc) + ex.name, { text: true, ms: 25000, signal }), { signal, preferCache: true });
  if (!html.value) return {};
  return v4.releaseWords(html.value);
}

async function buildFilingsHosted(record, today, signal) {
  const us = (record.positions || []).filter((p) => p.mkt === '미국' && /^[A-Z.]+$/.test(p.code || ''));
  if (!us.length) return [];
  const t = await fetchWithFallback('sec-tickers', () => v4.get(v4.SEC.tickers, { ms: 35000, signal }), { signal });
  if (!t.value) {
    return us.map((p) => ({ code: p.code, name: p.name, filings: [], why: 'SEC 종목 목록을 불러오지 못했습니다', stale: true }));
  }
  const cikOf = {};
  Object.values(t.value).forEach((x) => {
    if (x && x.ticker && x.cik_str) {
      const padded = String(x.cik_str).padStart(10, '0');
      if (/^\d{10}$/.test(padded)) cikOf[x.ticker] = padded;
    }
  });
  const since = v4.shift(today, -183), out = [];
  for (const p of us) {
    checkAborted(signal);
    const cik = cikOf[p.code];
    if (!cik) {
      out.push({ code: p.code, name: p.name, filings: [], why: 'SEC 종목 목록에 없는 코드입니다' });
      continue;
    }
    const s = await fetchWithFallback('sec-' + cik, () => v4.get(v4.SEC.submissions(cik), { ms: 35000, signal }), { signal });
    if (!s.value || !s.value.filings || !s.value.filings.recent) {
      out.push({ code: p.code, name: p.name, cik, filings: [], why: 'SEC 공시를 불러오지 못했습니다', stale: true });
      continue;
    }
    const r = s.value.filings.recent, list = [];
    for (let i = 0; i < r.form.length && list.length < 5; i++) {
      const form = r.form[i];
      if (!v4.FORMS[form] || r.filingDate[i] < since || !r.primaryDocument[i]) continue;
      let what = {};
      if (form === '8-K') {
        what = String(r.items[i] || '').split(',').map((x) => x.trim()).includes('2.02') ? { kind: 'results' } : {};
      } else if (form === '6-K') {
        try { what = await releaseKindHosted(cik, r.accessionNumber[i], signal); } catch (e) { if (isAbortErr(e)) throw e; what = {}; }
      }
      list.push({
        form,
        kind: what.kind === 'results' ? '실적 보도자료' : what.kind === 'notice' ? '실적 발표 예고' : v4.FORMS[form],
        due: what.due || '',
        date: r.filingDate[i],
        period: r.reportDate[i] || '',
        url: v4.SEC.filing(cik, r.accessionNumber[i], r.primaryDocument[i]),
      });
    }
    out.push({ code: p.code, name: p.name, cik, entity: s.value.name, filings: list, stale: s.stale });
    await waitMs(150, signal);
  }
  return out;
}

// Guard: public facts file must NEVER contain any sealed-only key, held/closed instrument name/code, or memo title.
function assertPublicClean(publicObj, publicText, record) {
  if (!publicObj || typeof publicObj !== 'object') throw new Error('public facts object is invalid');
  const keys = Object.keys(publicObj);
  for (const k of keys) {
    if (!PUBLIC_KEYS.includes(k) || FORBIDDEN_KEYS.includes(k)) {
      throw new Error('public facts leak check failed: forbidden top-level key "' + k + '"');
    }
  }
  for (const fk of FORBIDDEN_KEYS) {
    if (publicText.includes('"' + fk + '":')) {
      throw new Error('public facts leak check failed: forbidden key "' + fk + '" in output');
    }
  }
  for (const mapName of ['benchmarks', 'indexHistory']) {
    const obj = publicObj[mapName];
    if (obj && typeof obj === 'object') {
      for (const id of Object.keys(obj)) {
        if (!PUBLIC_INDEX_IDS.has(id)) {
          throw new Error('public facts leak check failed: unexpected key in ' + mapName);
        }
      }
    }
  }
  const names = new Set();
  const codes = new Set();
  for (const list of [record.positions || [], record.closed || []]) {
    for (const p of list) {
      if (p && p.name) names.add(String(p.name).trim());
      if (p && p.code) codes.add(String(p.code).trim().toUpperCase());
    }
  }
  for (const t of record.trades || []) {
    const nm = Array.isArray(t) ? t[2] : (t && t.name);
    if (nm) names.add(String(nm).trim());
  }
  for (const name of names) {
    if (name.length >= 2 && publicText.includes(name)) {
      throw new Error('public facts leak check failed: instrument name detected in public output');
    }
  }
  const tokens = new Set(publicText.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean));
  const allowedPublicTokens = new Set([...PUBLIC_INDEX_IDS, 'US10Y', 'EFFR', 'CPI', 'USDKRW', 'FMP', 'KST', 'UTC', 'V4', 'JETTI', 'FED']);
  for (const code of codes) {
    if (code.length >= 2 && !allowedPublicTokens.has(code) && tokens.has(code)) {
      throw new Error('public facts leak check failed: instrument code detected in public output');
    }
  }
  const memoTitle = record.memo && record.memo.title ? String(record.memo.title).trim() : '';
  if (memoTitle.length >= 4 && publicText.includes(memoTitle)) {
    throw new Error('public facts leak check failed: memo title detected in public output');
  }
}

async function runHosted({ siteKey, outKey, siteDir, outDir, signal } = {}) {
  checkAborted(signal);
  const ON_GITHUB = !!process.env.JETTI_MEMBER_KEY;
  const inDir = dirFromKey(siteKey || toDirKey(siteDir));
  const targetDir = dirFromKey(outKey || toDirKey(outDir));

  // Check inStep on this PC only (GitHub has no build/); warn and continue if app.js is being folded concurrently
  if (!ON_GITHUB) {
    const memberApp = path.resolve(ROOT, 'build', 'v3', 'app.js');
    if (fs.existsSync(memberApp)) {
      try {
        const pieces = inStep(fs.readFileSync(memberApp, 'utf8'));
        const outOfStep = pieces.filter((s) => !s.ok);
        if (outOfStep.length) {
          console.warn('warning: v4-reckoning inStep drift (' + outOfStep.map((s) => s.piece).join(', ') + ') - continuing');
        }
      } catch (e) {
        console.warn('warning: v4-reckoning inStep check failed: ' + e.message);
      }
    }
  }

  // Member key: env on GitHub, .member-key in siteDir on this PC (never printed)
  const memberKeyText = process.env.JETTI_MEMBER_KEY || fs.readFileSync(path.resolve(inDir, '.member-key'), 'utf8');
  const memberKeyObj = keyIn(memberKeyText);
  if (!memberKeyObj) throw new Error('invalid member key');

  // Read the three site files: public market data, sealed held market data, sealed record
  const pubFmp = parseWindowJson(fs.readFileSync(path.resolve(inDir, 'position-dashboard-data-v3.js'), 'utf8'), 'FMP');
  const record = await openWith(
    envelopeOf(fs.readFileSync(path.resolve(inDir, 'position-dashboard-record-v3.js'), 'utf8')),
    memberKeyObj,
  );
  if (!record || !Array.isArray(record.positions)) throw new Error('record did not open into a valid structure');

  let heldFmp = {};
  const heldPath = path.resolve(inDir, 'position-dashboard-held-v3.js');
  if (fs.existsSync(heldPath)) {
    try {
      heldFmp = await openWith(envelopeOf(fs.readFileSync(heldPath, 'utf8')), memberKeyObj);
    } catch (e) {
      console.warn('warning: could not open position-dashboard-held-v3.js: ' + e.message);
    }
  }

  const FMP = {
    ...pubFmp,
    quote: { ...(pubFmp.quote || {}), ...(heldFmp.quote || {}) },
    closes: { ...(pubFmp.closes || {}), ...(heldFmp.closes || {}) },
    live: { ...(pubFmp.live || {}), ...(heldFmp.live || {}) },
  };

  const reckoning = reckon(FMP, record);
  const view = reckoning.view;
  const TODAY = reckoning.TODAY;
  const today = v4.iso(new Date());
  const year = String((record.asOf && record.asOf[0]) || today).slice(0, 4);
  const yearFrom = v4.shift(today, -365);

  let fmpKey = null;
  try { fmpKey = readKey(FMP_KEY_FILE); } catch (e) { console.warn('warning: FMP key unavailable: ' + e.message); }

  // 1. Public indices (10 series from 2025-10-01..latest) + USDKRW
  const indexHistory = {};
  const benchmarks = {};
  const staleList = [];

  for (const [id, label, src] of PUBLIC_INDICES) {
    checkAborted(signal);
    let res;
    if (src.kis) {
      res = await fetchWithFallback(
        'kis-index-' + src.kis,
        () => fetchKisDaily(src.kis, INDEX_FROM, today, signal),
        { signal },
      );
      const closes = Array.isArray(res.value) ? Object.fromEntries(res.value) : {};
      indexHistory[id] = v4.sliceCloses(closes, INDEX_FROM, today);
      if (BENCH_IDS.has(id)) {
        benchmarks[id] = { label, closes: v4.sliceCloses(closes, v4.BENCH_FROM, today), stale: !!(res.stale || !Object.keys(closes).length) };
      }
      if (res.stale) staleList.push(id);
    } else {
      const sym = src.fmp;
      const cacheKey = 'fmp-' + sym.replace(/[^a-z0-9]/gi, '_');
      res = await fetchWithFallback(
        cacheKey,
        async () => {
          if (!fmpKey) throw new Error('no FMP key');
          return await fetchFmpDaily(fmpKey, sym, INDEX_FROM, signal);
        },
        { signal },
      );
      const closes = Array.isArray(res.value) ? fmpRowsToData(res.value).closes : {};
      indexHistory[id] = v4.sliceCloses(closes, INDEX_FROM, today);
      if (BENCH_IDS.has(id)) {
        benchmarks[id] = { label, closes: v4.sliceCloses(closes, v4.BENCH_FROM, today), stale: !!(res.stale || !Object.keys(closes).length) };
      }
      if (res.stale) staleList.push(id);
      await waitMs(150, signal);
    }
  }

  // USDKRW daily closes for macro strip
  const fxRes = await fetchWithFallback(
    'fmp-USDKRW',
    async () => {
      if (!fmpKey) throw new Error('no FMP key');
      return await fetchFmpDaily(fmpKey, 'USDKRW', v4.shift(today, -60), signal);
    },
    { signal },
  );
  const fxCloses = Array.isArray(fxRes.value) ? fmpRowsToData(fxRes.value).closes : {};
  if (fxRes.stale) staleList.push('USDKRW');

  const macro = await buildMacro(today, fxCloses, fxRes.stale, FMP.fx, signal);

  // 2. Held & closed stocks: one OHLC fetch per instrument from min(oldest fill - 365d, today - 365d) to today
  const trades = (record.trades || []).map((t) => (Array.isArray(t) ? { d: t[0], side: t[1], name: t[2], step: t[3], px: t[4] } : t));
  const earliestFillFromByName = new Map();
  for (const t of trades) {
    const nm = String((t && t.name) || '').trim();
    const dt = v4.parseTradeDate(t && t.d, year);
    if (!nm || !dt) continue;
    const f = v4.shift(dt, -365);
    const prev = earliestFillFromByName.get(nm);
    if (!prev || f < prev) earliestFillFromByName.set(nm, f);
  }

  const allPositions = [...view.positions, ...view.closed];
  const byName = new Map(allPositions.map((p) => [p.name, p]));
  const stockData = new Map();
  let staleStocks = 0;

  for (const p of allPositions) {
    checkAborted(signal);
    const fillFrom = earliestFillFromByName.get(p.name);
    const needFrom = fillFrom && fillFrom < yearFrom ? fillFrom : yearFrom;
    const cands = [...new Set([p.key, ...v4.fmpCandidates(p)].filter(Boolean))];
    let found = null;

    if (fmpKey) {
      for (const sym of cands) {
        checkAborted(signal);
        try {
          const rows = await fetchFmpDaily(fmpKey, sym, needFrom, signal);
          const d = fmpRowsToData(rows);
          if (d.bars.length) {
            found = { bars: d.bars, stale: false };
            await waitMs(150, signal);
            break;
          }
        } catch (e) {
          if (isAbortErr(e)) throw e;
        }
        await waitMs(150, signal);
      }
    }

    if (!found && /^\d{6}$/.test(p.code) && feedOf(p)?.kind === 'KR') {
      try {
        const bars = await fetchKisDaily(String(p.code), needFrom, today, signal, true);
        found = { bars, stale: false };
      } catch (e) {
        if (isAbortErr(e)) throw e;
      }
    }
    if (!found) {
      for (const sym of cands) {
        const cached = readLocalCache('fmp-' + sym.replace(/[^a-z0-9]/gi, '_'));
        if (cached && Array.isArray(cached.value) && cached.value.length) {
          const d = fmpRowsToData(cached.value);
          if (d.bars.length) {
            found = { bars: d.bars, stale: true };
            break;
          }
        }
      }
    }

    if (!found) {
      found = { bars: [], stale: true };
    }
    if (found.stale) staleStocks++;
    stockData.set(p.name, found);
  }

  // Build fillCharts from the single-fetch stockData (falling back to local fill-charts cache only when empty)
  const localFillCache = readLocalCache('fill-charts') || {};
  const fillCharts = [];
  const seenKey = new Set();
  for (const t of trades) {
    const name = String((t && t.name) || '').trim();
    const side = t && t.side === 'sell' ? 'sell' : 'buy';
    const step = String((t && t.step) || '').trim();
    const key = `${name}|${side}|${step}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    const date = v4.parseTradeDate(t && t.d, year);
    const pos = byName.get(name);
    const price = v4.parseTradePrice(t && t.px);
    if (!date || !pos || !pos.code || price == null) continue;
    const from = v4.shift(date, -365);
    const d = stockData.get(name);
    const slice = d && d.bars.length ? v4.sliceBars(d.bars, from, date) : [];
    if (slice.length) {
      fillCharts.push({
        key, name, code: String(pos.code).trim(), side, step, date, price, ccy: pos.ccy || 'KRW', bars: slice,
        ...(d.stale ? { stale: true } : {}),
      });
    } else if (localFillCache[key] && Array.isArray(localFillCache[key].bars) && localFillCache[key].bars.length) {
      fillCharts.push({ ...localFillCache[key], stale: true });
    }
  }

  // Build fillsByMonth and tradeLines (tradeLines[].bars = 1-year daily OHLC up to today)
  const tradeLog = v4.tradeBook(record, view, fillCharts, year, stockData, yearFrom, today);

  // Build contrib & contribPrev from the member page's own curve reckoning
  const ym = TODAY.slice(0, 7);
  const prevYm = v4.shift(ym + '-01', -1).slice(0, 7);
  const contrib = v4.contribution(reckoning, ym, TODAY);
  const contribPrev = v4.contribution(reckoning, prevYm, TODAY);

  // Build SEC EDGAR filings for held US names
  const heldFilings = await buildFilingsHosted(record, today, signal);

  const at = Date.now();
  const publicFacts = {
    built: v4.kst(at),
    marketFetchedAt: FMP.fetchedAt,
    today: TODAY,
    macro,
    benchmarks,
    indexHistory,
  };
  const publicText = '// Public v4 dashboard data (macro, benchmarks, indexHistory). Built '
    + publicFacts.built + ' by tools/v4-hosted.js.\n'
    + 'window.JETTI_V4=' + JSON.stringify(publicFacts) + ';\n';

  // Fail closed before touching disk if any sealed key, stock name/code, or memo text appears in the public file
  assertPublicClean(publicFacts, publicText, record);

  const heldPayload = {
    ts: at,
    filings: { source: 'SEC EDGAR', items: heldFilings },
    fillCharts,
    contrib,
    contribPrev,
    fillsByMonth: tradeLog.fillsByMonth,
    tradeLines: tradeLog.tradeLines,
  };
  const sealed = await sealWith(heldPayload, memberKeyText);
  if (!sealed) throw new Error('the member key sealed nothing for v4 held data');

  const sealedText = '// Sealed v4 held data for the hosted dashboard, sealed at '
    + new Date(sealed.ts).toISOString() + ' (UTC). Written by tools/v4-hosted.js.\n'
    + 'window.JETTI_V4_HELD=' + JSON.stringify(sealed) + ';\n';

  writeOutFile(targetDir, 'public', publicText);
  writeOutFile(targetDir, 'held', sealedText);

  // Summary contains counts and public index status only — never stock names, codes, or keys
  return {
    built: publicFacts.built,
    today: TODAY,
    publicBytes: Buffer.byteLength(publicText, 'utf8'),
    sealedBytes: Buffer.byteLength(sealedText, 'utf8'),
    macroCount: macro.items.length,
    macroStale: macro.items.filter((i) => i.stale).map((i) => i.id),
    benchmarks: Object.fromEntries(Object.entries(benchmarks).map(([k, v]) => [k, Object.keys(v.closes).length])),
    indexHistory: Object.fromEntries(Object.entries(indexHistory).map(([k, v]) => [k, Object.keys(v).length])),
    filingsNames: heldFilings.length,
    fillChartsCount: fillCharts.length,
    fillsMonths: tradeLog.fillsByMonth.length,
    tradeLinesCount: tradeLog.tradeLines.length,
    stalePublic: [...new Set(staleList)],
    staleStocks,
    hasContrib: !!contrib,
    hasContribPrev: !!contribPrev,
  };
}

function parseCliKeys() {
  const argv = process.argv.slice(2);
  let outKey = 'root', siteKey = 'root';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outKey = toDirKey(argv[++i]);
    else if (argv[i] === '--site' && argv[i + 1]) siteKey = toDirKey(argv[++i]);
  }
  return { outKey, siteKey };
}

module.exports = { runHosted, assertPublicClean, fetchKisDaily, PUBLIC_INDICES, PUBLIC_KEYS, FORBIDDEN_KEYS };

if (require.main === module) {
  const cli = parseCliKeys();
  runHosted({ outKey: cli.outKey, siteKey: cli.siteKey })
    .then((summary) => console.log(JSON.stringify(summary)))
    .catch((e) => { console.error(e && e.message ? e.message : String(e)); process.exit(1); });
}
