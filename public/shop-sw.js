// SUNGO Shop (shop.sungo.vn) - Dedicated Web App Service Worker
const SHOP_CACHE_NAME = 'sungo-shop-pwa-v2-contractor-hub-20261221';
const SHOP_STATIC_ASSETS = [
    '/shop-manifest.json',
    '/icons/shop-icon-192.png',
    '/icons/shop-icon-512.png',
    '/icons/shop-icon-maskable-512.png',
    '/icons/shop-apple-touch-icon.png',
    '/icons/shop-logo-horizontal.png',
    '/icons/shop-favicon-64.png'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(SHOP_CACHE_NAME).then((cache) =>
            Promise.allSettled(SHOP_STATIC_ASSETS.map((url) => cache.add(url)))
        )
    );
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(
                keys
                    .filter((k) => k.startsWith('sungo-shop-pwa-') && k !== SHOP_CACHE_NAME)
                    .map((k) => caches.delete(k))
            )
        )
    );
    self.clients.claim();
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;

    // 1. Không bao giờ cache API để giá sỉ, tồn kho, đơn hàng & VietQR luôn chuẩn thời gian thực 100%
    if (url.pathname.startsWith('/api/')) return;

    // 2. Icon & Manifest của App: Stale-While-Revalidate (mở tức thì)
    if (url.pathname.startsWith('/icons/shop-') || url.pathname === '/shop-manifest.json') {
        event.respondWith(
            caches.open(SHOP_CACHE_NAME).then(async (cache) => {
                const cached = await cache.match(req);
                const netPromise = fetch(req)
                    .then((res) => {
                        if (res && res.ok) cache.put(req, res.clone());
                        return res;
                    })
                    .catch(() => cached);
                return cached || netPromise;
            })
        );
        return;
    }

    // 3. Trang điều hướng chính (Network-First + màn hình chờ Offline mượt mà khi mất sóng)
    if (req.mode === 'navigate') {
        event.respondWith(
            fetch(req).catch(async () => {
                return new Response(
                    `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SUNGO Shop</title>
                    <style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;text-align:center}
                    .card{background:#fff;border-radius:24px;padding:32px 24px;max-width:360px;width:100%;box-shadow:0 12px 32px rgba(15,23,42,.08);border:1px solid #e2e8f0}
                    img{height:58px;object-fit:contain;margin-bottom:16px}
                    h2{font-size:18px;margin:0 0 8px}p{font-size:13.5px;color:#64748b;line-height:1.5;margin:0 0 20px}
                    button{background:#059669;color:#fff;border:0;border-radius:14px;padding:13px 22px;font-weight:800;font-size:14px;width:100%;cursor:pointer}</style></head>
                    <body><div class="card"><img src="/icons/shop-logo-horizontal.png" alt="SUNGO"><h2>Chưa có kết nối Internet</h2>
                    <p>Vui lòng kiểm tra kết nối Wi-Fi hoặc 4G/5G để tiếp tục xem giá sỉ và đặt hàng trên SUNGO Shop.</p>
                    <button onclick="location.reload()">Thử kết nối lại</button></div></body></html>`,
                    { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
                );
            })
        );
    }
});
