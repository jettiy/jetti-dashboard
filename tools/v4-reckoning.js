// The member page's reckoning of the record — the days, the quantities, the sells, the return curve and the month table —
// for tools/v4-data.js to figure a month's review with, so that the figures it writes are the ones the page itself shows.
// Each piece between a /* name */ … /* /name */ pair is the page's own code (build/v3/app.js) copied word for word on
// 2026-12-01: it is read there, not run from there — nothing here executes text — and inStep() says whether each piece is
// still what the page carries. When the page's reckoning changes, copy it across again; the tool refuses to run on a copy
// that is out of step.
// usage: required by tools/v4-data.js — node -e "console.log(require('./tools/v4-reckoning.js').inStep(require('fs').readFileSync('build/v3/app.js','utf8')))"
const fs = require('fs');

let FMP, TODAY, linked, ASOF;
const dot = ({ m, d }) => `${String(m).padStart(2, '0')}.${String(d).padStart(2, '0')}`;
const PRESETS = { live: {} };
// the page's sample history is for its sample preset alone; a record has none, so the page never calls this for one
const sampleHistory = () => ({ pts: [], open: 100 });

/* GROUPS */
const GROUPS=[['kr','국내주식'],['ov','해외주식'],['etf','ETF'],['fut','선물'],['cash','현금']];
/* /GROUPS */
/* quoteKey */
function quoteKey(code){
  if(!code) return null;
  const c=String(code).trim().toUpperCase(), four=c.padStart(4,'0');
  for(const k of [c,c+'.KS',c+'.KQ',four+'.HK',four+'.T',four+'.SZ',four+'.SH']) if(FMP.quote[k]) return k;
  return null;
}
/* /quoteKey */
/* sellOf */
const sellOf=s=>typeof s==='object'&&s?{px:+s.px||0,w:+s.w||0,share:s.share==null?null:+s.share,step:s.step==null?null:+s.step||null}:{px:+s||0,w:0,share:null,step:null};
/* /sellOf */
/* moneyOf */
const moneyOf=p=>Array.isArray(p.mw)&&p.mw.length===p.fills.length&&p.mw.every(x=>+x>0)?p.mw.map(Number):null;
/* /moneyOf */
/* avgOf */
function avgOf(p){
  const m=moneyOf(p);
  return m?m.reduce((a,b)=>a+b,0)/m.reduce((a,x,k)=>a+x/p.fills[k],0):p.fills.reduce((a,b)=>a+b,0)/p.fills.length;
}
/* /avgOf */
/* UNDATED_DAY */
const UNDATED_DAY='2026-11-19';
/* /UNDATED_DAY */
/* logDays */
function logDays(p,trades,sell){
  const days={};
  // only buys date a fill: a sell of the same name and step number is not when the position was bought
  trades.forEach(t=>{ const r=Array.isArray(t)?{d:t[0],side:t[1],name:t[2],step:t[3]}:t; if(r.name===p.name&&(sell?r.side==='sell':r.side!=='sell')&&/^\d{2}\.\d{2}$/.test(r.d||'')) days[r.step]='2026-'+r.d.replace('.','-'); });
  return days;
}
/* /logDays */
/* fillDays */
const fillDays=(p,trades)=>{ const days=logDays(p,trades,false); return p.fills.map((f,i)=>days[(i+1)+'차']||UNDATED_DAY); };
/* /fillDays */
/* closeAt */
function closeAt(series,d,before){
  let best=null; for(const k in series){ if(before?k<d:k<=d){ if(!best||k>best) best=k; } }
  return best?series[best]:null;
}
/* /closeAt */
/* flowsOf */
function flowsOf(p,trades){
  // each sell under its step number — the one it was entered as, where the record has it, else its place — and so its date
  const dates=logDays(p,trades,true);
  const sells=(Array.isArray(p.sells)?p.sells:[]).map(sellOf).map((s,i)=>{ const no=s.step||i+1; return {...s,step:no+'차',sd:dates[no+'차']||TODAY}; }).filter(s=>s.px>0&&s.w>0).sort((a,b)=>(a.sd<b.sd?-1:a.sd>b.sd?1:0));
  const held=+p.w>0&&+p.cur>0?+p.w/+p.cur:0, whole=held+sells.reduce((a,s)=>a+s.w/s.px,0);
  const m=moneyOf(p), part=m?m.map((x,k)=>x/p.fills[k]):p.fills.map(()=>1), sum=part.reduce((a,b)=>a+b,0)||1, days=fillDays(p,trades);
  // a fill without a date on record may lie anywhere before today, so a sell never comes before it
  const tranches=p.fills.map((f,k)=>({f:+f,fd:days[k],dated:logDays(p,trades,false)[(k+1)+'차']===days[k],q:whole*part[k]/sum,cut:[]}));
  const there=(t,s)=>t.dated?t.fd<=s.sd:true;
  const left=tranches.map(()=>1);
  sells.forEach(s=>{
    const want=s.w/s.px, on=tranches.reduce((a,t,k)=>a+(there(t,s)?t.q*left[k]:0),0), has=on>0;
    const take=has?Math.min(1,want/on):0, avg=has?tranches.reduce((a,t,k)=>a+(there(t,s)?t.q*left[k]*t.f:0),0)/on:0, got=has?Math.min(want,on):0;
    tranches.forEach((t,k)=>{ if(there(t,s)&&take>0){ t.cut.push({d:s.sd,take}); left[k]*=1-take; } });
    // what the sell fixed, in those units, and as a return on what it sold; nothing was on hand, nothing was sold
    s.pl=has?s.w-got*avg:0; s.ret=got>0&&avg>0?(s.px/avg-1)*100:null;
  });
  return {tranches,sells,held,cost:tranches.reduce((a,t,k)=>a+t.q*left[k]*t.f,0)};
}
/* /flowsOf */
/* leftAt */
const leftAt=(t,d)=>t.cut.reduce((a,c)=>a*(c.d<=d?1-c.take:1),1);
/* /leftAt */
/* legValue */
function legValue(l,d){
  let v=-l.sells.reduce((a,s)=>a+(s.sd>d?s.w:0),0);
  l.tranches.forEach(t=>{
    if(t.fd>d){ v+=t.q*t.f; return; }
    let px=t.f;
    // a position added after the snapshot has no price history: it stays at its fill price
    if(d===TODAY&&+l.p.cur>0) px=+l.p.cur;
    else if(t.fd<d) px=(l.live&&d===l.live.d)?l.live.p:(l.us?closeAt(l.series,d,true):closeAt(l.series,d));
    v+=t.q*leftAt(t,d)*(px??t.f);
  });
  return v;
}
/* /legValue */
/* curve */
function curve(legs,cashW,history){
  if(!legs.length) return {pts:[],open:0};
  // the days are Korea's trading days, read off 코스피's closes and its running day — and today, always, so that the
  // curve ends where the page's figures stand: at the latest prices, whatever has closed
  const liveDay=(FMP.live.KOSPI||{}).d||TODAY;
  const days=[...new Set(Object.keys(FMP.closes.KOSPI||{}).concat(liveDay,TODAY))].filter(d=>d<=TODAY).sort();
  const start=legs.reduce((a,l)=>l.tranches.reduce((x,t)=>t.fd<x?t.fd:x,a),TODAY);
  const kospi=d=>(d===liveDay?(FMP.live.KOSPI||{}).p:closeAt(FMP.closes.KOSPI||{},d))||closeAt(FMP.closes.KOSPI||{},d,true);
  const value=d=>cashW+legs.reduce((a,l)=>a+legValue(l,d),0);
  const rows=days.filter(d=>d>=start).map(d=>({d,l:dot({m:+d.slice(5,7),d:+d.slice(8,10)}),pf:value(d),bm:kospi(d),src:'calc'}));
  if(!rows.length) return {pts:[],open:0};
  const base=rows[0].pf, baseBm=rows[0].bm||1;
  const pts=rows.map(r=>({...r,pf:r.pf/base*100,bm:r.bm/baseBm*100}));
  // recorded amounts: the first one fixes how much one index point is worth, later ones replace or extend the reconstructed days
  let scale=0;
  ((history&&history.actual)||[]).filter(a=>a&&a.d&&+(a.total||0)>0).sort((a,b)=>(a.d<b.d?-1:1)).forEach(a=>{
    const d=a.d.replace(/\./g,'-');
    if(!scale){ if(d>pts[pts.length-1].d) return; const m=pts.find(p=>p.d===d)||pts[pts.length-1]; scale=+(a.total||0)/m.pf; }
    // the index level of a recorded day is its amount over the value of one point; KOSPI is rebased the same way
    const raw=closeAt(FMP.closes.KOSPI,d), bm=raw!=null?raw/baseBm*100:pts[pts.length-1].bm;
    const pt={d,l:dot({m:+d.slice(5,7),d:+d.slice(8,10)}),pf:+(a.total||0)/scale,bm,src:'actual'};
    const i=pts.findIndex(p=>p.d===d); if(i>=0) pts[i]=pt; else pts.push(pt);
  });
  return {pts,open:base};
}
/* /curve */
/* monthly */
function monthly(pts){
  const out=[]; let ref=pts.length?pts[0].pf:100;
  for(let i=0;i<pts.length;i++){
    const [y,m]=pts[i].d.split(/[-.]/).map(Number), last=i===pts.length-1||pts[i+1].d.slice(0,7)!==pts[i].d.slice(0,7);
    if(last) out.push({y,m,r:(pts[i].pf/ref-1)*100,ref});
    if(last) ref=pts[i].pf;
  }
  return out;
}
/* /monthly */
/* positionOf */
function positionOf(x,trades,known,total){
  const avg=avgOf(x);
  // the price shown is the latest quote on file; the record's own price stands in only when there is none
  const qt=FMP.quote[x.key];
  const cur=qt&&qt.p>0?qt.p:(+x.cur>0?+x.cur:null), prev=qt&&qt.prev>0?qt.prev:(+x.prev>0?+x.prev:null);
  const flows=flowsOf({...x,cur},trades), live=+x.w>0;
  const real=flows.sells.reduce((a,s)=>a+s.pl,0), paid=flows.sells.reduce((a,s)=>a+(s.w-s.pl),0);
  return {...x,cur,prev,steps:x.steps||x.fills.length,avg,w:+x.w,amt:known&&live?+x.w/100*total:null,pl:live&&cur!=null?(cur/avg-1)*100:null,
    acct:live&&cur!=null?+x.w-flows.cost:0,real,realRet:paid>0?real/paid*100:null,flows};
}
/* /positionOf */
/* build */
function build(name){
  const p=PRESETS[name], live=name==='live'&&linked, map=x=>({...x,g:x.cls||x.g,key:x.key||quoteKey(x.code)}), total=live?+(linked.total||0)/1e4:p.total;
  const known=total>0, trades=live?linked.trades:p.trades;
  // what is held, and what has been sold in full: the latter left the table but stays in the curve and the profit and loss.
  // A record from before there were any has no list of them
  const positions=(live?linked.positions:p.positions).map(x=>positionOf(map(x),trades,known,total));
  // the held by their weight, the largest first (2026-12-01, on the operator's word, corrected the same day from ascending):
  // the order the table lists them in, each asset class under its own head; the record's own order stands for equals
  positions.sort((a,b)=>b.w-a.w);
  const closed=((live?linked.closed:p.closed)||[]).map(x=>positionOf(map({...x,w:0,st:'closed'}),trades,false,0));
  const cashW=100-positions.reduce((a,x)=>a+x.w,0), dayPct=positions.reduce((a,x)=>a+x.w*(x.prev!=null&&x.cur!=null?x.cur/x.prev-1:0),0);
  const groups=GROUPS.map(([key,label])=>{
    const list=positions.filter(x=>x.g===key), w=key==='cash'?cashW:list.reduce((a,x)=>a+x.w,0);
    return {key,label,list,w,amt:known?w/100*total:null};
  });
  const legs=[...positions,...closed].map(x=>({p:x,us:x.ccy==='USD',series:FMP.closes[x.key]||{},live:FMP.live[x.key],tranches:x.flows.tranches,sells:x.flows.sells}));
  const c=p.pf?{pts:sampleHistory(p),open:100}:curve(legs,cashW,live&&linked.history);
  // one unit of the flows is this much of the account's value on the curve's first day
  const scale=c.open>0?100/c.open:0, evalv=positions.reduce((a,x)=>a+x.acct,0), real=[...positions,...closed].reduce((a,x)=>a+x.real,0);
  const pts=c.pts;  // drawdown: the deepest fall from an earlier peak, and where it happened
  let peak=-Infinity,pkI=0, mdd={v:0,from:0,to:0};
  pts.forEach((x,i)=>{ if(x.pf>peak){peak=x.pf;pkI=i;} const d=x.pf/peak-1; if(d<mdd.v-1e-9) mdd={v:d,from:pkI,to:i}; });
  // the snapshot time is the market data's: prices come from the data file, not from the record
  // the two parts of the return go with a curve made from the record; a sample history has none to split
  return {...p,total,asOf:ASOF,positions,closed,cashW,dayPct,groups,pts,mdd,months:monthly(pts),trades,scale,evalPct:p.pf?null:evalv*scale,realPct:p.pf?null:real*scale};
}
/* /build */

// the page's code each piece is a copy of, found in its script by these
const PIECES = [
  ['GROUPS', /const GROUPS=\[\[[^\n]+\];/],
  ['quoteKey', /function quoteKey\(code\)\{[\s\S]*?\n\}/],
  ['sellOf', /const sellOf=[^\n]+/],
  ['moneyOf', /const moneyOf=[^\n]+/],
  ['avgOf', /function avgOf\(p\)\{[\s\S]*?\n\}/],
  ['UNDATED_DAY', /const UNDATED_DAY='[^']+';/],
  ['logDays', /function logDays\(p,trades,sell\)\{[\s\S]*?\n\}/],
  ['fillDays', /const fillDays=[^\n]+/],
  ['closeAt', /function closeAt\(series,d,before\)\{[\s\S]*?\n\}/],
  ['flowsOf', /function flowsOf\(p,trades\)\{[\s\S]*?\n\}/],
  ['leftAt', /const leftAt=[^\n]+/],
  ['legValue', /function legValue\(l,d\)\{[\s\S]*?\n\}/],
  ['curve', /function curve\(legs,cashW,history\)\{[\s\S]*?\n\}/],
  ['monthly', /function monthly\(pts\)\{[\s\S]*?\n\}/],
  ['positionOf', /function positionOf\(x,trades,known,total\)\{[\s\S]*?\n\}/],
  ['legs', /const legs=\[\.\.\.positions,\.\.\.closed\][^\n]+/],
  ['build', /function build\(name\)\{[\s\S]*?\n\}/],
];
const flat = (s) => s.replace(/\s+/g, ' ').trim();

// Whether every piece here is still the page's own: each is looked for in the page's script, and read back out of this
// file between its marks, and the two are compared word for word (spacing aside)
function inStep(app) {
  const mine = fs.readFileSync(__filename, 'utf8');
  return PIECES.map(([name, re]) => {
    const theirs = (app.match(re) || [])[0];
    const ours = (mine.match(new RegExp('/\\* ' + name + ' \\*/\\n([\\s\\S]*?)\\n\\s*/\\* /' + name + ' \\*/')) || [])[1];
    return { piece: name, ok: !!theirs && !!ours && flat(theirs) === flat(ours) };
  });
}

// The page's view of a record: what its build('live') settles with, and the legs its curve is made of
function reckon(market, record) {
  FMP = market; linked = record;
  // TODAY as the page makes it: the market data's fetch moment in Korean time
  TODAY = new Date(Date.parse(FMP.fetchedAt) + 9 * 3600e3).toISOString().slice(0, 10);
  ASOF = [TODAY.replace(/-/g, '.'), '', ''];
  const view = build('live');
  return { view, legs: legsOf(view), legValue, curve, closeAt, TODAY };
}
// the legs the curve is made of, as build() makes them inside itself (its own line, the piece marked legs below)
function legsOf(view) {
  const positions = view.positions, closed = view.closed;
  /* legs */
const legs=[...positions,...closed].map(x=>({p:x,us:x.ccy==='USD',series:FMP.closes[x.key]||{},live:FMP.live[x.key],tranches:x.flows.tranches,sells:x.flows.sells}));
  /* /legs */
  return legs;
}

module.exports = { reckon, inStep };
