const V='organizer-desktop-1.1';
const FILES=['./','index.html','app.js','app.js?v=1.1','app.css','desktop.css','desktop-layout.js','manifest.webmanifest','icon-192.png','icon-512.png','apple-touch-icon.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(FILES)));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k.startsWith('organizer-desktop-')&&k!==V).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{if(e.request.method!=='GET'||!e.request.url.startsWith(self.registration.scope))return;e.respondWith(fetch(e.request).then(r=>{if(r.ok&&r.type==='basic'){const copy=r.clone();e.waitUntil(caches.open(V).then(c=>c.put(e.request,copy)))}return r}).catch(()=>caches.open(V).then(c=>c.match(e.request)).then(r=>r||Response.error())))});
