// الفجر - Dawn.ly : Service Worker
// - الصفحات و CSS و JS: الشبكة أولًا (مهلة 3 ثوانٍ) ثم النسخة المحفوظة، فلا تتأخر الصفحة على شبكة ضعيفة ولا تعلق نسخة قديمة
// - بيانات المصحف والخط والأيقونات: النسخة المحفوظة أولًا (فورية ودون إنترنت)
// - أي طلب لموقع آخر (الصوت، مواقيت الصلاة، ...) لا يتدخل فيه إطلاقًا
const CACHE_NAME = 'alfajr-dawnly-v6';
const CORE_ASSETS = [
  './', './index.html', './quran.html', './mushaf.html', './quran-data.js',
  './hadith.html', './duas.html', './qa.html', './support.html',
  './style.css', './app.js', './manifest.json',
  './icon-180.png', './icon-192.png', './icon-512.png',
  './mushaf-data.json?v=2', './amiri-quran.woff2'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      // كل ملف على حدة: غياب ملف واحد لا يُلغي حفظ البقية
      Promise.all(CORE_ASSETS.map((u) => cache.add(u).catch(() => {})))
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function networkWithTimeout(request, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    fetch(request).then((res) => { clearTimeout(timer); resolve(res); }, (err) => { clearTimeout(timer); reject(err); });
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;          // طلبات المواقع الأخرى تمر مباشرة
  if (req.headers.has('range')) return;                     // لا نعترض طلبات الصوت/الفيديو الجزئية

  const isPage = req.mode === 'navigate' || /\.(html|css|js)$/.test(url.pathname) || url.pathname.endsWith('/');
  if (isPage) {
    event.respondWith(
      networkWithTimeout(req, 3000)
        .then((res) => {
          if (res && res.ok) { const copy = res.clone(); caches.open(CACHE_NAME).then((c) => c.put(req, copy)); }
          return res;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('./index.html')))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res && res.ok) { const copy = res.clone(); caches.open(CACHE_NAME).then((c) => c.put(req, copy)); }
      return res;
    }))
  );
});
