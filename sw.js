const CACHE='gemini-home-base-v2-6';
const ASSETS=['./','./index.html','./manifest.webmanifest','./deep-signal.css','./assets/deep-signal.webp','./assets/deep-button.webp','./assets/deep-cartridge.webp','./assets/deep-vents.webp','./assets/deep-eject.webp','./assets/deep-signal-192.png','./assets/deep-signal-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('gemini-home-base-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 const url=new URL(e.request.url),scope=new URL(self.registration.scope);
 if(e.request.method!=='GET'||url.origin!==scope.origin||!url.pathname.startsWith(scope.pathname))return;
 const path=url.pathname.slice(scope.pathname.length);
 if(!['','index.html','manifest.webmanifest','deep-signal.css','assets/deep-signal.webp','assets/deep-button.webp','assets/deep-cartridge.webp','assets/deep-vents.webp','assets/deep-eject.webp','assets/deep-signal-192.png','assets/deep-signal-512.png'].includes(path))return;
 e.respondWith(fetch(e.request).then(r=>{if(r.ok){let copy=r.clone();caches.open(CACHE).then(c=>c.put(e.request,copy)).catch(()=>{})}return r}).catch(()=>caches.match(e.request).then(hit=>hit||(e.request.mode==='navigate'?caches.match('./index.html'):Response.error()))))
});


