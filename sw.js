/* =====================================================================
   v9: オフライン対応の Service Worker（sw.js として公開フォルダの直下に置く）
   v23: ページ本体は「保存した版をすぐ出し、裏で新しくする」に変えた（開くのを速く）。新しい版が出たら sw.js も変わるので、
        ページの側（v9_offline.js）が controllerchange で「新しい版があります」を出す。Windows 版（app.swissrail.local）は今までどおりネット優先
   - ページ本体：まずネットから取り、取れなければ保存した版を出す（更新がすぐ届くように）
   - 同じサイトの小さなファイル（timelapse.json、アイコン、manifest）：保存した版をすぐ出し、裏で新しくする
   - 地図の画像（swisstopo）・文字（Google Fonts）・3D の部品（unpkg）：一度見たものは保存して使う（上限あり）
   - 時刻表・天気などの API：保存しない（古い発車時刻を出さないため）。ページの側で「電波がありません」と出す
   20261218095547 は build.sh が組み立ての日時に置き換える（中身が変わるたびに古い保存を消すため）
   ===================================================================== */
const VER = '20261218095547';
const CORE = 'srm-core-' + VER, MAPS = 'srm-maps-v1', LIBS = 'srm-libs-v1';
const MAP_MAX = 1500;  // 地図の画像は最大 1500 枚まで（古いものから消す。3D は1回で数百枚使う）
const CORE_FILES = ['./', 'index.html', 'timelapse.json', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CORE).then(c => Promise.allSettled(CORE_FILES.map(u => c.add(new Request(u, {cache: 'reload'}))))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('srm-core-') && k !== CORE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', e => {
  if(e.data === 'clear') e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('srm-')).map(k => caches.delete(k)))));
});

const API = /(^|\.)(transport\.opendata\.ch|api\.open-meteo\.com|api\.frankfurter\.dev|data\.sbb\.ch)$/;
const MAP_HOST = /(^|\.)(wms\.geo\.admin\.ch|wmts\.geo\.admin\.ch|tiles\.mapterhorn\.com|api3\.geo\.admin\.ch)$/;
const LIB_HOST = /^(fonts\.googleapis\.com|fonts\.gstatic\.com|unpkg\.com|cdn\.jsdelivr\.net)$/;   // cdn.jsdelivr.net：PDF と文字の読み取りの部品（版の番号つき）

async function trim(name, max){
  const c = await caches.open(name), ks = await c.keys();
  for(let i = 0; i < ks.length - max; i++) await c.delete(ks[i]);
}
async function networkFirst(req){
  const c = await caches.open(CORE);
  try {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 6000);
    const r = await fetch(req, {signal: ctl.signal}); clearTimeout(t);
    if(r.ok) c.put(req, r.clone());
    return r;
  } catch(_){
    return (await c.match(req, {ignoreSearch: true})) || (await c.match('index.html')) || (await c.match('./')) || Response.error();
  }
}
// v23：ページ本体。保存した版があればすぐ返し（0.1 秒ほどで開く）、裏でネットから取って保存し直す
async function pageFast(e, req){
  const c = await caches.open(CORE), u = new URL(req.url), key = u.origin + u.pathname;
  const hit = (await c.match(key)) || (await c.match(req, {ignoreSearch: true})) || (await c.match('index.html')) || (await c.match('./'));
  const net = fetch(req, {cache: 'no-cache'}).then(r => { if(r.ok) return c.put(key, r.clone()).then(() => r); return r; }).catch(() => null);
  if(hit){ e.waitUntil(net); return hit; }
  return (await net) || Response.error();
}
async function staleWhileRevalidate(req, name){
  const c = await caches.open(name), hit = await c.match(req);
  const net = fetch(req).then(r => { if(r.ok || r.type === 'opaque') c.put(req, r.clone()); return r; }).catch(() => null);
  return hit || (await net) || Response.error();
}
// 外のサイトのものは cors で取り直す（中身の見えない opaque の応答は保存の容量を大きく食うため）
// 保存は裏で行い、画像はすぐ返す（保存を待つと 3D の画像が1枚ずつ遅れる）。古いものを消すのは 20 秒に1回まで
let trimT = 0;
async function cacheFirst(e, req, name, max){
  const c = await caches.open(name), hit = await c.match(req.url);
  if(hit) return hit;
  let r;
  try { r = await fetch(new Request(req.url, {mode: 'cors', credentials: 'omit'})); }
  catch(_){ try { return await fetch(req); } catch(_2){ return Response.error(); } }
  if(r.ok){
    const copy = r.clone();
    e.waitUntil(c.put(req.url, copy).then(() => { if(max && Date.now() - trimT > 20000){ trimT = Date.now(); return trim(name, max); } }).catch(() => { /* 容量がいっぱい */ }));
  }
  return r;
}

self.addEventListener('fetch', e => {
  const req = e.request; if(req.method !== 'GET') return;
  const u = new URL(req.url);
  if(API.test(u.hostname)) return;                                   // 時刻表・天気は保存しない
  if(req.mode === 'navigate'){ e.respondWith(location.hostname === 'app.swissrail.local' ? networkFirst(req) : pageFast(e, req)); return; }
  if(u.origin === location.origin){ e.respondWith(staleWhileRevalidate(req, CORE)); return; }
  if(MAP_HOST.test(u.hostname)){ e.respondWith(cacheFirst(e, req, MAPS, MAP_MAX)); return; }
  if(LIB_HOST.test(u.hostname)){ e.respondWith(cacheFirst(e, req, LIBS, 0)); return; }
});
