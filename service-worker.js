/* Change VERSION whenever you upload new app files. */
const VERSION='fs-store-v4';
const SHELL=['./','index.html','sync.js','manifest.json','icon-192.png','icon-512.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(VERSION).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(n=>n.startsWith('fs-store-')&&n!==VERSION).map(n=>caches.delete(n)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET')return;
  /* GitHub data and user list are never cached here */
  if(u.hostname==='api.github.com'||u.pathname.endsWith('users.json'))return;
  const keep=r=>{if(r.ok){const copy=r.clone();caches.open(VERSION).then(c=>c.put(e.request,copy))}return r};
  if(u.origin===location.origin)e.respondWith(fetch(e.request,{cache:'no-cache'}).then(keep).catch(()=>caches.match(e.request,{ignoreSearch:true})));
  else if(u.hostname==='cdn.jsdelivr.net')e.respondWith(caches.match(e.request).then(m=>m||fetch(e.request).then(keep)));
});
