'use strict';
// Notification-only service worker. It never intercepts requests or caches dashboard data.
const api='https://jetti-dashboard-notices.wnstjr3570.workers.dev/receipt';
const admin=new URL(self.registration.scope).pathname.endsWith('/admin/');
const receipt=(id,kind)=>fetch(api,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({receipt:id,kind}),credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'}).catch(()=>{});
self.addEventListener('install',e=>e.waitUntil(self.skipWaiting()));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('push',e=>e.waitUntil((async()=>{
  let d;try{d=e.data.json()}catch{return}
  if(!/^[0-9a-f]{48}$/.test(d.receipt))return;
  await self.registration.showNotification('여의도제티',{
    body:d.test?'테스트 알림이 도착했습니다.':'대시보드에 새 소식이 있습니다.',
    tag:'jetti-'+d.receipt,data:{receipt:d.receipt},lang:'ko'
  });
  await receipt(d.receipt,'show');
})()));
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  e.waitUntil(Promise.all([receipt(e.notification.data.receipt,'click'),(async()=>{
    const dest=new URL(self.registration.scope);
    const win=(await self.clients.matchAll({type:'window',includeUncontrolled:true})).find(c=>{
      const u=new URL(c.url);return u.origin===dest.origin&&(u.pathname===dest.pathname||u.pathname===dest.pathname+'index.html');
    });
    if(win){await win.focus();win.postMessage({openNotices:true,admin});return}
    dest.search='?notifications=1';await self.clients.openWindow(dest.href);
  })()]));
});
