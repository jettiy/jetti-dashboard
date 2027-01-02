'use strict';
// GitHub only, after Pages deployment. The encrypted record and its key never go to the Worker.
const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const {keyIn,envelopeOf,openWith}=require(path.join(root,'tools/seal.js'));
const API='https://jetti-dashboard-notices.wnstjr3570.workers.dev',base='https://jettiy.github.io/jetti-dashboard/';
const hash=x=>crypto.createHash('sha256').update(x).digest('base64url');
const read=n=>fs.readFileSync(path.join(root,n),'utf8').replaceAll('\r','').trim();
function publicKey(raw,role){
  const e=crypto.createECDH('prime256v1');
  e.setPrivateKey(crypto.createHash('sha256').update('jetti-notice-sign/'+role+'/v1:').update(raw).digest());
  return e.getPublicKey().toString('base64url');
}
async function describe(key){
  const record='position-dashboard-record-v3.js',data='position-dashboard-data-v3.js',adm='position-dashboard-admin-v3.js';
  const f=read(record),a=envelopeOf(read(adm)),e=envelopeOf(f),r=await openWith(e,key);
  const raw=Buffer.from(key.key,'base64url'),finger=x=>crypto.createHmac('sha256',raw).update('jetti-notice-event/v1:'+JSON.stringify(x)).digest('base64url');
  let admin=null;
  if(fs.existsSync(path.join(root,'admin/notice-public.json'))){
    const paired=JSON.parse(read('admin/notice-public.json'));
    if(paired.salt===a.salt&&/^B[\w-]{86}$/.test(paired.publicKey))admin=paired.publicKey;
  }
  const d=r.disclosure||{},show=d.show||{};
  return {files:[record,adm,data,...(admin?['admin/notice-public.json']:[])],body:{
    version:hash(f),visible:!d.emergency,member:publicKey(raw,'member'),admin,
    trade:finger([r.positions,r.closed,show.trades===false?[]:r.trades]),
    memo:show.memo===false?null:finger(r.memo||{}),
    price:show.mkt===false?null:hash(read(data).match(/"fetchedAt"\s*:\s*"([^"]+)"/)?.[1]||'')
  }};
}
async function published(files){
  for(let attempt=0;attempt<7;attempt++){
    try{
      if((await Promise.all(files.map(async n=>{
        const r=await fetch(base+n+'?notices='+Date.now(),{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000)});
        return r.ok&&hash((await r.text()).replaceAll('\r','').trim())===hash(read(n));
      }))).every(Boolean))return;
    }catch{}
    await new Promise(resolve=>setTimeout(resolve,7000));
  }
  throw Error('Pages version mismatch');
}
async function main(){
  const {body,files}=await describe(keyIn(process.env.JETTI_MEMBER_KEY));
  await published(files);
  const msg=JSON.stringify({...body,seq:Date.now()});
  const url=new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set('audience',API+'/deploy/'+hash(msg));
  const r=await fetch(url,{headers:{Authorization:'Bearer '+process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN},redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw Error('OIDC');
  const jwt=(await r.json()).value;
  for(let i=0;i<=400;i++){
    const result=await fetch(API+'/deploy',{method:'POST',headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json'},body:msg,redirect:'error',signal:AbortSignal.timeout(18000)});
    if(!result.ok)throw Error('Worker returned '+result.status);
    if(!(await result.json()).more)break;
    if(i===400)throw Error('Dispatch not finished');
  }
  console.log('Verified Pages deployment and synchronized notification settings.');
}
// Publish just the same public verification point used by the notification service.
function memberPublic(key){
 if(!key)throw Error('Member signing identity unavailable');
 const point=publicKey(Buffer.from(key.key,'base64url'),'member');
 if(!/^B[\w-]{86}$/.test(point))throw Error('Invalid signing identity');
 return {publicKey:point};
}
module.exports={describe,publicKey,memberPublic};
// Publish only the issuer's public verification material with this Pages artifact.
// Cloudflare may not have a working network path to GitHub's OIDC endpoint.
async function certificates(){
 const res=await fetch('https://token.actions.githubusercontent.com/.well-known/jwks',{redirect:'error',signal:AbortSignal.timeout(12000)});
 if(!res.ok)throw Error('GitHub discovery failed');
 const keys=(await res.json()).keys.filter(k=>k.kty==='RSA'&&k.use==='sig').map(({kty,kid,n,e})=>({kty,kid,n,e}));
 if(!keys.length)throw Error('No issuer public keys');
 fs.writeFileSync(path.join(root,'admin/issuer.json'),JSON.stringify({at:Date.now(),keys}));
}
if(require.main===module&&process.argv[2]==='--member-public'){
 const data=memberPublic(keyIn(process.env.JETTI_MEMBER_KEY));
 fs.writeFileSync(path.join(root,'member-notice-public.json'),JSON.stringify(data));
}
else if(require.main===module&&process.argv[2]==='--issuer')certificates().catch(()=>{console.warn('GitHub discovery unavailable before deployment.')});
else if(require.main===module)main().catch(e=>{console.error('Notification sync held.',/^Worker returned \d+$/.test(e.message)?e.message:'Check deployment, identity and key version.');process.exitCode=1});
