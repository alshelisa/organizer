// Organizer web release 1.5
const V='organizer-desktop-release-1.5';
const FILES=['./','index.html','app.js?v=1.5','app.css','account-config.js','account-admin.js','firebase-config.js','firebase-transport.js','vault-crypto.js','snapshot-codec.js','personal-source.js','sync-engine.js','snapshot-sync.js','sync-journal.js','import-plan.js','live-sync.js','live-note-validation.js','private-vault.js','private-vault-ui.js','account-admin.css','desktop.css?v=1.5','desktop-layout.js','manifest.webmanifest','icon-192.png','icon-512.png','apple-touch-icon.png'];
const allowed=new Set(FILES.map(f=>new URL(f,self.registration.scope).href));
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(FILES)));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k.startsWith('organizer-desktop-')&&k!==V).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{if(e.request.method!=='GET'||e.request.headers.has('Authorization')||!allowed.has(e.request.url))return;
 e.respondWith(fetch(e.request).then(r=>{if(r.ok&&r.type==='basic'){const copy=r.clone();e.waitUntil(caches.open(V).then(c=>c.put(e.request,copy)))}return r})
 .catch(()=>caches.open(V).then(c=>c.match(e.request)).then(r=>r||Response.error())))});
