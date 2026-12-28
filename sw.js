// Killer Kern County service worker. Each installation has its own cache. The page, map and sound index list its resources.
//  - The page and the world manifest come from the network first, so a new version is used the moment there is a connection.
//  - Files in assets/ carry a hash in their name and are kept for good (until nothing refers to them).
//  - Everything else (map blocks, icons, audio) is kept, and refreshed whenever the page or the manifest has changed.
const HOME = new URL('./', self.location).href, CACHE = 'kkc-1:' + HOME, MAP = new URL('world/manifest.json', HOME).href, RECORD = new URL('__kept', HOME).href, DAY = 864e5;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => { await self.clients.claim(); })()));

const open = () => caches.open(CACHE);
// Storage can be full or refused. The game then simply plays from the network.
const keep = async (url, res) => { try { await (await open()).put(url, res); return true; } catch { return false; } };
const record = async () => { try { return (await (await (await open()).match(RECORD))?.json()) ?? {}; } catch { return {}; } };
const note = async (r) => keep(RECORD, new Response(JSON.stringify(r), { headers: { 'content-type': 'application/json' } }));
const within = (p, ms) => new Promise((ok, no) => { const t = setTimeout(() => no(new Error('slow')), ms); p.then((v) => { clearTimeout(t); ok(v); }, (x) => { clearTimeout(t); no(x); }); });
const good = (r) => r && r.ok && r.status === 200 && r.type !== 'opaque';

/** Network first. If the text differs from the kept copy, the loose files are due for a refresh. */
async function newest(url) {
  // 'no-cache' asks the server even when the host lets browsers reuse the page for a few minutes.
  const old = await open().then((c) => c.match(url)).catch(() => undefined), net = fetch(url, { cache: 'no-cache' });
  try {
    const res = await (old ? within(net, 6000) : net); if (!good(res)) return res.status >= 500 && old ? old : res;
    const copy = res.clone(), text = await res.clone().text(); if (old && (await old.clone().text()) !== text) await note({ ...(await record()), due: true }); await keep(url, copy); return res;
  } catch (x) { if (old) return old; throw x; }
}
async function kept(url, req) {
  const c = await open().catch(() => null), loose = !url.includes('/assets/'), hit = await c?.match(url).catch(() => undefined);
  const due = loose && !!(await record()).due; if (hit && !due) return hit;
  try { const res = await (due ? fetch(url, { cache: 'no-cache' }) : fetch(req)); if (good(res)) await keep(url, res.clone()); else if (hit && res.status >= 500) return hit; return res; } catch (x) { if (hit) return hit; throw x; }
}

self.addEventListener('fetch', (e) => {
  const q = e.request; if (q.method !== 'GET' || q.headers.has('range')) return; const u = new URL(q.url); if (!u.href.startsWith(HOME)) return; const rest = u.pathname.slice(new URL(HOME).pathname.length);
  if (q.mode === 'navigate') { if (rest === '' || rest === 'index.html') e.respondWith(newest(HOME)); return; }
  if (rest === 'sw.js') return; if (u.origin + u.pathname === MAP) { e.respondWith(newest(MAP)); return; }
  if (/^(assets|world|icons|audio|fox)\//.test(rest) || rest === 'manifest.webmanifest') e.respondWith(kept(u.origin + u.pathname, q));
});

/** Bring every file of the current version into the cache, so the whole city works with no connection. */
let busy = null;
async function keepAll() {
  const c = await open(), rec = await record(), page = await fetch(HOME, { cache: 'no-cache' }), map = await fetch(MAP, { cache: 'no-cache' }); if (!good(page) || !good(map)) return { ok: false };
  const html = await page.clone().text(), plan = await map.clone().text(), id = [...html, ...plan].reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 16777619), 2166136261) >>> 0;
  if (rec.id === id && !rec.due && Date.now() - rec.at < DAY) return { ok: true, id };
  const seen = new Set(), list = []; let ok = true;
  const take = async (url, fresh) => {
    if (seen.has(url)) return null; seen.add(url); const had = fresh ? null : await c.match(url); if (had) { list.push(url); return had; }
    try { const r = await fetch(url, { cache: fresh ? 'no-cache' : 'default' }); if (!good(r)) return null; list.push(url); if (!(await keep(url, r.clone()))) ok = false; return r; } catch { ok = false; return null; }
  };
  // Scripts name the other scripts, styles and workers they load.
  const crawl = async (text, base) => { const found = [...text.matchAll(/["'`(]([\w./-]*?[\w.-]+-[\w-]{8}\.(?:js|css|wasm|json|gz|bin|png|jpg|webp|avif|ktx2|woff2|mp3|ogg|webm))["'`)]/g)].map((m) => new URL(m[1].startsWith('assets/') ? HOME + m[1] : m[1], base).href).filter((u) => u.startsWith(HOME + 'assets/')); for (const u of new Set(found)) { if (seen.has(u)) continue; const r = await take(u, false); if (r && /\.(js|css)$/.test(u)) await crawl(await r.clone().text(), u); } };
  await crawl(html, HOME);
  const m = JSON.parse(plan), files = [m.terrain?.file, m.cover?.file, m.roads, ...(m.chunks ?? []).map((k) => k.file), ...(m.extra ?? [])].filter(Boolean).map((f) => new URL('world/' + f, HOME).href); files.push(new URL('manifest.webmanifest', HOME).href, ...['icon-192','icon-512','icon-maskable-512','apple-touch-icon','favicon-48'].map(id => new URL('icons/'+id+'.png',HOME).href));
  for (const art of ['part-one','shooting-reelz','kimble-deval','dj-kev-king']) files.push(new URL('fox/'+art+'.webp',HOME).href);
  const work = [...files]; await Promise.all(Array.from({ length: 4 }, async () => { for (let f = work.shift(); f; f = work.shift()) await take(f, true); }));
  if (list.length < seen.size || !ok) return { ok: false };
  await keep(HOME, page); await keep(MAP, map);
  // The version before this one stays, in case another tab is still playing it.
  const live = new Set([...list, ...(rec.id === id ? rec.before ?? [] : rec.list ?? [])]); for (const k of await c.keys()) if (k.url.includes('/assets/') && !live.has(k.url)) await c.delete(k);
  await note({ id, at: Date.now(), due: false, list, before: rec.id === id ? rec.before : rec.list }); return { ok: true, id };
}
// Extra audio is only cached in full at the player's request. Limit concurrent downloads on phones.
let soundJob = null;
async function saveSound() {
  const c = await open();
  const res = await newest(new URL('offline-audio.json', HOME).href);
  if (!good(res)) return false;
  const files = await res.json();
  if (!Array.isArray(files) || !files.length || !files.every(name=>/^audio\/(say\/)?[\w.-]+\.(mp3|json)$/.test(name))) return false;
  const urls = files.map(name=>new URL(name, HOME).href);
  const work = [...urls];
  let ok = true;
  await Promise.all(Array.from({length:3}, async () => {
    while (ok && work.length) {
      const url = work.pop();
      const r = await fetch(url, {cache:'no-cache'}).catch(()=>null);
      if (!good(r) && !await c.match(url)) ok = false;
      if (good(r) && !await keep(url,r)) ok = false;
    }
  }));
  const keys = new Set((await c.keys()).map(request=>request.url));
  return ok && urls.every(url=>keys.has(url));
}
self.addEventListener('message', (e) => {
  if (e.data !== 'save-sound') return;
  soundJob ??= saveSound().catch(()=>false).finally(()=>{ soundJob=null; });
  e.waitUntil(soundJob.then(ok=>e.ports[0]?.postMessage(ok)));
});
self.addEventListener('message', (e) => { if (e.data !== 'keep') return; busy ??= keepAll().catch(() => ({ ok: false })).finally(() => { busy = null; }); e.waitUntil(busy.then((r) => e.source?.postMessage({ kkc: 'kept', ...r }))); });
