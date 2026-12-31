// SUNGO ERP - Service Worker for PWA
const CACHE_NAME = 'sungo-erp-v99-desktop-sidebar-products-layout-20261231';
let isUserLoggedOut = false;

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'SET_AUTH_STATE') {
    isUserLoggedOut = (event.data.loggedIn === false);
    if (isUserLoggedOut) {
      self.registration.getNotifications().then((list) => {
        list.forEach((n) => n.close());
      }).catch(() => {});
      if (self.registration.pushManager) {
        self.registration.pushManager.getSubscription().then((sub) => {
          if (sub) {
            fetch('/api/workplace/push-unsubscribe', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ endpoint: sub.endpoint })
            }).catch(() => {});
            return sub.unsubscribe().catch(() => {});
          }
        }).catch(() => {});
      }
    }
  }
});
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/dashboard.html',
  '/baohanh.html',
  '/js/ai-assistant.js',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
  '/icons/solar-product-placeholder.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch((err) => {
        console.warn('SW cache.addAll warning:', err);
      });
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // TUYỆT ĐỐI KHÔNG chặn request khác domain (Google Cloud Storage CDN, ảnh/video ngoài),
  // request có header Range (206 streaming video/audio) hoặc media stream để tránh lag/đứng video trên iOS Safari & Chrome!
  if (
    event.request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/v/') ||
    (event.request.headers && event.request.headers.get('range')) ||
    event.request.destination === 'video' ||
    event.request.destination === 'audio'
  ) {
    return;
  }

  // Network-First đối với các trang HTML, JS, CSS (luôn cập nhật code mới nhất từ server)
  if (
    event.request.mode === 'navigate' ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css') ||
    url.pathname === '/'
  ) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => {
          return caches.match(event.request).then((cached) => {
            return cached || caches.match('/dashboard.html') || caches.match('/index.html');
          });
        })
    );
    return;
  }

  // Cache fallback cho icons / static assets
  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      const fetchPromise = fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
            const clone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return networkResponse;
        })
        .catch(() => cachedResponse);

      return cachedResponse || fetchPromise;
    })
  );
});

// =========================================================================
// PWA WEB PUSH NOTIFICATION (Chạy ngầm khi tắt app / màn hình điện thoại)
// =========================================================================
self.addEventListener('push', (event) => {
  let data = {
    title: '💬 SUNGO Workplace',
    body: 'Bạn có tin nhắn hoặc thông báo mới trong hệ thống',
    url: '/dashboard.html#workplace',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png'
  };

  if (event.data) {
    try {
      const json = event.data.json();
      data = Object.assign(data, json);
    } catch (e) {
      data.body = event.data.text() || data.body;
    }
  }

  const isCall = (data.is_call === true || (data.tag && data.tag.startsWith('wp-call-'))) && !data.is_missed_call;

  const options = {
    body: data.body,
    icon: data.icon || '/icons/icon-192.png',
    badge: data.badge || '/icons/icon-192.png',
    // Nhịp rung dồn dập mô phỏng chuông điện thoại nếu là cuộc gọi: rung dài, ngắt ngắn, liên tục
    vibrate: isCall 
      ? [600, 200, 600, 200, 1000, 400, 1000, 400, 1200] 
      : [200, 100, 200, 100, 200],
    tag: data.tag || 'sungo-workplace-msg',
    renotify: true,
    requireInteraction: isCall ? true : false, // Cuộc gọi: Giữ nguyên thông báo trên màn hình khóa không cho tự tắt
    data: {
      url: data.url || '/dashboard.html#workplace',
      is_call: isCall,
      call_id: data.call_id,
      caller_id: data.caller_id,
      caller_name: data.caller_name,
      call_type: data.call_type
    },
    actions: isCall ? [
      { action: 'answer', title: '📞 Trả lời ngay' },
      { action: 'reject', title: '❌ Từ chối' }
    ] : [
      { action: 'open', title: 'Mở xem ngay' },
      { action: 'close', title: 'Đóng' }
    ]
  };

  event.waitUntil(
    (async () => {
      // BẢO MẬT: Nếu người dùng đã đăng xuất hoặc đang ở màn hình đăng nhập (/index.html),
      // tuyệt đối KHÔNG hiển thị thông báo đẩy và tự động hủy đăng ký Push!
      if (isUserLoggedOut) {
        try {
          const sub = await self.registration.pushManager.getSubscription();
          if (sub) {
            fetch('/api/workplace/push-unsubscribe', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ endpoint: sub.endpoint })
            }).catch(() => {});
            await sub.unsubscribe().catch(() => {});
          }
        } catch (e) {}
        return;
      }

      try {
        const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        if (clientList && clientList.length > 0) {
          const hasDashboard = clientList.some((c) => c.url && c.url.includes('/dashboard.html'));
          const hasLoginOrPublicOnly = clientList.some((c) => {
            if (!c.url) return false;
            try {
              const p = new URL(c.url).pathname;
              return p === '/' || p === '/index.html' || p === '/portal.html' || p === '/baohanh.html' || p === '/warranty.html';
            } catch (e) {
              return false;
            }
          });
          if (!hasDashboard && hasLoginOrPublicOnly) {
            isUserLoggedOut = true;
            try {
              const sub = await self.registration.pushManager.getSubscription();
              if (sub) {
                fetch('/api/workplace/push-unsubscribe', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ endpoint: sub.endpoint })
                }).catch(() => {});
                await sub.unsubscribe().catch(() => {});
              }
            } catch (e) {}
            return;
          }
        }
      } catch (e) {}

      try {
        await self.registration.showNotification(data.title, options);
      } catch (err) {
        console.warn('showNotification với options chi tiết không được thiết bị hỗ trợ, chạy fallback đơn giản (iOS Safari):', err);
        await self.registration.showNotification(data.title, {
          body: data.body,
          icon: data.icon || '/icons/icon-192.png',
          badge: data.badge || '/icons/icon-192.png',
          tag: data.tag || 'sungo-wp-call',
          data: {
            url: data.url || '/dashboard.html#workplace',
            is_call: isCall,
            call_id: data.call_id
          }
        });
      }
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const notifData = (event.notification && event.notification.data) || {};

  // Nếu người dùng bấm từ chối cuộc gọi
  if (event.action === 'reject') {
    if (notifData.call_id) {
      event.waitUntil(
        fetch('/api/workplace/calls/respond', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            call_id: notifData.call_id,
            action: 'REJECT',
            caller_id: notifData.caller_id
          })
        }).catch(() => {})
      );
    }
    return;
  }

  if (event.action === 'close') {
    return;
  }

  let targetUrl = notifData.url || '/dashboard.html#workplace';
  const shouldAutoAnswer = event.action === 'answer';
  if (shouldAutoAnswer && !targetUrl.includes('auto_answer=1')) {
    targetUrl += (targetUrl.includes('?') ? '&' : '?') + 'auto_answer=1';
  }

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      // Nếu đã có tab đang mở -> chuyển tới tab đó, post message và điều hướng
      for (const client of clientList) {
        if ('focus' in client) {
          if (client.url.includes('/dashboard.html')) {
            try {
              client.postMessage({
                type: 'CALL_NOTIFICATION_CLICK',
                action: event.action,
                call_id: notifData.call_id,
                auto_answer: shouldAutoAnswer,
                targetUrl
              });
            } catch (postErr) {}
            client.navigate(targetUrl);
            return client.focus();
          }
        }
      }
      // Nếu chưa có tab nào mở -> mở cửa sổ mới
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});

