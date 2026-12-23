const express = require('express');
const router = express.Router();
const notificationService = require('../services/notification.service');
const pushService = require('../services/push.service');

/**
 * 1. GET /api/notifications/stream
 * Server-Sent Events (SSE) stream kết nối thời gian thực
 */
router.get('/stream', (req, res) => {
    if (!req.user || !req.user.id) {
        return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
    }

    // Thiết lập headers chuẩn cho Server-Sent Events
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
    });

    res.write(': connected\n\n');

    // Đăng ký client vào service
    notificationService.registerSSEClient(req.user, res);
});

/**
 * 2. GET /api/notifications
 * Lấy danh sách thông báo của người dùng hiện tại
 */
router.get('/', async (req, res) => {
    try {
        if (!req.user || !req.user.id) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }

        const { limit = 50 } = req.query;
        // Chi nhánh (không phải Admin Hội sở) chỉ nhận thông báo gửi trực tiếp cho user_id của mình, không nhận nhầm chuông role-broadcast của Hội sở
        const activeCode = String((req.user && req.user.active_company_code) || (req.company && req.company.code) || 'HQ').toUpperCase().trim();
        const isBranchNonHqAdmin = !Boolean(req.user && req.user.is_holding_admin) && activeCode !== 'HQ';
        const effectiveNotifRole = isBranchNonHqAdmin ? '__BRANCH_DIRECT_ONLY__' : req.user.role;
        const [notifications, unreadCount] = await Promise.all([
            notificationService.getNotificationsForUser(req.user.id, effectiveNotifRole, limit),
            notificationService.getUnreadCount(req.user.id, effectiveNotifRole)
        ]);

        res.json({
            success: true,
            data: notifications,
            unread_count: unreadCount
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 3. GET /api/notifications/unread-count
 * Lấy nhanh số lượng thông báo chưa đọc
 */
router.get('/unread-count', async (req, res) => {
    try {
        if (!req.user || !req.user.id) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }

        const count = await notificationService.getUnreadCount(req.user.id, req.user.role);
        res.json({ success: true, unread_count: count });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 4. POST /api/notifications/:id/read
 * Đánh dấu 1 thông báo là đã đọc
 */
router.post('/:id/read', async (req, res) => {
    try {
        if (!req.user || !req.user.id) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }

        const success = await notificationService.markAsRead(req.user.id, req.params.id);
        const unreadCount = await notificationService.getUnreadCount(req.user.id, req.user.role);

        res.json({ success, unread_count: unreadCount });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 5. POST /api/notifications/read-all
 * Đánh dấu toàn bộ thông báo là đã đọc
 */
router.post('/read-all', async (req, res) => {
    try {
        if (!req.user || !req.user.id) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }

        const success = await notificationService.markAllAsRead(req.user.id, req.user.role);
        res.json({ success, unread_count: 0 });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 6. POST /api/notifications/test
 * Gửi thông báo thử nghiệm
 */
router.post('/test', async (req, res) => {
    try {
        const { type = 'MESSAGE', title = 'Thông báo thử nghiệm', body = 'Đây là nội dung thử nghiệm hệ thống thông báo', link = '#workplace' } = req.body;
        const notif = await notificationService.createNotification({
            type,
            title,
            body,
            link,
            sender_id: req.user ? req.user.id : null,
            sender_name: req.user ? (req.user.full_name || req.user.username) : 'Hệ Thống',
            target_roles: [],
            data: { is_test: true }
        });

        res.json({ success: true, data: notif });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 7. POST /api/notifications/apns-register
 * Đăng ký thiết bị Apple APNs (iPhone / iPad App Store)
 */
router.post('/apns-register', async (req, res) => {
    try {
        if (!req.user || !req.user.id) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }
        const { token, platform, bundle_id, environment } = req.body || {};
        if (!token) {
            return res.status(400).json({ success: false, error: 'Thiếu APNs device token!' });
        }
        await pushService.saveApnsToken(req.user.id, { token, platform, bundle_id, environment });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 8. POST /api/notifications/apns-unregister
 * Gỡ đăng ký APNs token khi người dùng đăng xuất trên thiết bị iOS
 */
router.post('/apns-unregister', async (req, res) => {
    try {
        const { token } = req.body || {};
        if (token) {
            await pushService.removeApnsToken(token);
        }
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 9. POST /api/notifications/fcm-register
 * Đăng ký thiết bị Android Native FCM (Google Play Store) kèm cờ bật/tắt Zalo trên máy
 */
router.post('/fcm-register', async (req, res) => {
    try {
        if (!req.user || !req.user.id) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }
        const { token, platform, device_name, zalo_push_enabled } = req.body || {};
        if (!token) {
            return res.status(400).json({ success: false, error: 'Thiếu FCM registration token!' });
        }
        const row = await pushService.saveFcmToken(req.user.id, {
            token,
            platform: platform || 'android',
            device_name: device_name || 'Android Native',
            zalo_push_enabled: typeof zalo_push_enabled === 'boolean' ? zalo_push_enabled : undefined
        });
        res.json({
            success: true,
            zalo_push_enabled: row ? row.zalo_push_enabled !== false : true
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 10. POST /api/notifications/fcm-unregister
 * Gỡ đăng ký FCM token khi đăng xuất trên thiết bị Android
 */
router.post('/fcm-unregister', async (req, res) => {
    try {
        const { token } = req.body || {};
        if (token) {
            await pushService.removeFcmToken(token);
        }
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 11. POST /api/notifications/zalo-preference
 * Bật / Tắt Thông báo & Chuông cuộc gọi Zalo CRM trên thiết bị hiện tại (tránh xung đột app Zalo gốc)
 */
router.post('/zalo-preference', async (req, res) => {
    try {
        if (!req.user || !req.user.id) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }
        const { enabled, fcm_token, apns_token, endpoint, platform, all_devices } = req.body || {};
        const result = await pushService.setZaloPushPreference(req.user.id, {
            enabled: Boolean(enabled),
            fcm_token,
            apns_token,
            endpoint,
            platform,
            all_devices: Boolean(all_devices)
        });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 12. GET /api/notifications/zalo-preference
 * Đọc trạng thái Bật / Tắt Thông báo Zalo CRM của thiết bị hiện tại
 */
router.get('/zalo-preference', async (req, res) => {
    try {
        if (!req.user || !req.user.id) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }
        const { fcm_token, apns_token, endpoint, platform } = req.query || {};
        const result = await pushService.getZaloPushPreference(req.user.id, {
            fcm_token,
            apns_token,
            endpoint,
            platform
        });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
