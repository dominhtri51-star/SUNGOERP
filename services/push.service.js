const http2 = require('http2');
const jwt = require('jsonwebtoken');
const webpush = require('web-push');
const pool = require('../config/database');

const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || 'BPlD-xB7amdWZ6CmMdmy0rPG6-YSe7MBibWaXu4l-KM95OYrjGmufKT8TIC04nobqwBvH89aq9kiUJ3UXztC2os';
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || 'VpEZsOFt8FWxvx6HtbfBUmzT5PaoqEDFwzUAn-r_wTI';
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@sungo.vn';

try {
    webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
} catch (e) {
    console.warn('[PushService] Khởi tạo VAPID warning:', e.message);
}

// Khởi tạo tự động bảng lưu thiết bị Apple APNs (iOS / iPadOS App Store)
let apnsSchemaReady = null;
function ensureApnsSchema() {
    if (!apnsSchemaReady && pool && typeof pool.query === 'function') {
        apnsSchemaReady = pool.query(`
            CREATE TABLE IF NOT EXISTS user_apns_tokens (
                id SERIAL PRIMARY KEY,
                user_id INTEGER NOT NULL,
                token VARCHAR(255) UNIQUE NOT NULL,
                platform VARCHAR(20) DEFAULT 'ios',
                bundle_id VARCHAR(120) DEFAULT 'vn.sungo.erp',
                environment VARCHAR(20) DEFAULT 'production',
                updated_at TIMESTAMPTZ DEFAULT NOW()
            );
            CREATE INDEX IF NOT EXISTS idx_user_apns_tokens_uid ON user_apns_tokens (user_id);
        `).catch(err => {
            apnsSchemaReady = null;
            console.warn('[PushService] ensureApnsSchema warning:', err.message);
        });
    }
    return apnsSchemaReady;
}
ensureApnsSchema();

// Bộ đệm JWT ES256 xác thực với máy chủ Apple APNs (hiệu lực 50 phút theo khuyến nghị của Apple)
let cachedApnsJwt = { token: null, expiresAt: 0 };

function normalizeP8PrivateKey(raw) {
    if (!raw) return null;
    let str = String(raw).trim();
    if (!str.includes('BEGIN PRIVATE KEY')) {
        try {
            const decoded = Buffer.from(str, 'base64').toString('utf8');
            if (decoded.includes('BEGIN PRIVATE KEY')) str = decoded.trim();
        } catch (_) {}
    }
    return str.replace(/\\n/g, '\n');
}

function getApnsAuthToken() {
    const keyId = process.env.APNS_KEY_ID;
    const teamId = process.env.APNS_TEAM_ID;
    const privateKey = normalizeP8PrivateKey(process.env.APNS_KEY_CONTENT);
    if (!keyId || !teamId || !privateKey) return null;

    const now = Math.floor(Date.now() / 1000);
    if (cachedApnsJwt.token && cachedApnsJwt.expiresAt > now) {
        return cachedApnsJwt.token;
    }
    try {
        const signed = jwt.sign({ iss: teamId, iat: now }, privateKey, {
            algorithm: 'ES256',
            header: { alg: 'ES256', kid: keyId }
        });
        cachedApnsJwt = { token: signed, expiresAt: now + 50 * 60 };
        return signed;
    } catch (err) {
        console.warn('[PushService] Lỗi ký JWT APNs (.p8):', err.message);
        return null;
    }
}

function sendSingleApnsHttp2({ deviceToken, topic, pushType = 'alert', priority = '10', expiration = 0, environment = 'production', bodyJson }) {
    return new Promise((resolve) => {
        const bearer = getApnsAuthToken();
        if (!bearer) return resolve({ ok: false, skipped: true, reason: 'missing_apns_credentials' });

        const host = environment === 'sandbox'
            ? 'https://api.sandbox.push.apple.com'
            : 'https://api.push.apple.com';

        let client;
        try {
            client = http2.connect(host);
        } catch (err) {
            return resolve({ ok: false, error: err.message });
        }

        const timer = setTimeout(() => {
            try { client.close(); } catch (_) {}
            resolve({ ok: false, error: 'timeout' });
        }, 8000);

        client.on('error', (err) => {
            clearTimeout(timer);
            try { client.close(); } catch (_) {}
            resolve({ ok: false, error: err.message });
        });

        const reqHeaders = {
            ':method': 'POST',
            ':path': `/3/device/${deviceToken}`,
            'authorization': `bearer ${bearer}`,
            'apns-topic': topic,
            'apns-push-type': pushType,
            'apns-priority': String(priority),
            'apns-expiration': String(expiration),
            'content-type': 'application/json'
        };

        const req = client.request(reqHeaders);
        let status = 0;
        let respData = '';

        req.setEncoding('utf8');
        req.on('response', (headers) => {
            status = Number(headers[':status'] || 0);
        });
        req.on('data', (chunk) => { respData += chunk; });
        req.on('end', () => {
            clearTimeout(timer);
            try { client.close(); } catch (_) {}
            let reason = '';
            try { reason = JSON.parse(respData || '{}').reason || ''; } catch (_) {}
            resolve({ ok: status === 200, status, reason });
        });
        req.on('error', (err) => {
            clearTimeout(timer);
            try { client.close(); } catch (_) {}
            resolve({ ok: false, error: err.message });
        });

        req.end(bodyJson);
    });
}

/**
 * Lấy VAPID Public Key để trình duyệt đăng ký PushManager
 */
function getPublicKey() {
    return VAPID_PUBLIC_KEY;
}

/**
 * Lưu đăng ký Web Push từ trình duyệt (Bắt buộc phải có userId đã xác thực)
 */
async function saveSubscription(userId, subscription, userAgent = '') {
    const uid = parseInt(userId, 10);
    if (!uid || uid <= 0 || !subscription || !subscription.endpoint) return null;
    const endpoint = subscription.endpoint;
    const p256dh = subscription.keys ? subscription.keys.p256dh : '';
    const auth = subscription.keys ? subscription.keys.auth : '';

    const res = await pool.query(`
        INSERT INTO user_push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, updated_at)
        VALUES ($1, $2, $3, $4, $5, NOW())
        ON CONFLICT (endpoint) 
        DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent, updated_at = NOW()
        RETURNING *
    `, [uid, endpoint, p256dh, auth, userAgent]);

    return res.rows[0];
}

/**
 * Xóa đăng ký Web Push khi người dùng đăng xuất hoặc ở màn hình đăng nhập
 */
async function removeSubscription(endpoint, userId = null) {
    try {
        if (endpoint && typeof endpoint === 'string') {
            await pool.query(`DELETE FROM user_push_subscriptions WHERE endpoint = $1`, [endpoint]);
        } else if (userId) {
            const uid = parseInt(userId, 10);
            if (uid > 0) {
                await pool.query(`DELETE FROM user_push_subscriptions WHERE user_id = $1`, [uid]);
            }
        }
        return true;
    } catch (e) {
        console.warn('[PushService] removeSubscription warning:', e.message);
        return false;
    }
}

/**
 * Lưu APNs Device Token từ ứng dụng iOS / iPadOS SUNGO ERP
 */
async function saveApnsToken(userId, { token, platform = 'ios', bundle_id = 'vn.sungo.erp', environment = 'production' } = {}) {
    const uid = parseInt(userId, 10);
    const cleanToken = String(token || '').trim().toLowerCase();
    if (!uid || uid <= 0 || !/^[a-f0-9]{32,200}$/.test(cleanToken)) return null;
    await ensureApnsSchema();
    const envNorm = environment === 'sandbox' ? 'sandbox' : 'production';
    const bundleNorm = String(bundle_id || process.env.APNS_BUNDLE_ID || 'vn.sungo.erp').slice(0, 120);

    const res = await pool.query(`
        INSERT INTO user_apns_tokens (user_id, token, platform, bundle_id, environment, updated_at)
        VALUES ($1, $2, $3, $4, $5, NOW())
        ON CONFLICT (token)
        DO UPDATE SET user_id = EXCLUDED.user_id,
                      platform = EXCLUDED.platform,
                      bundle_id = EXCLUDED.bundle_id,
                      environment = EXCLUDED.environment,
                      updated_at = NOW()
        RETURNING *
    `, [uid, cleanToken, String(platform || 'ios').slice(0, 20), bundleNorm, envNorm]);
    return res.rows[0];
}

/**
 * Xóa APNs Device Token khi đăng xuất hoặc vô hiệu hóa tài khoản
 */
async function removeApnsToken(token = null, userId = null) {
    try {
        await ensureApnsSchema();
        if (token && typeof token === 'string') {
            await pool.query(`DELETE FROM user_apns_tokens WHERE token = $1`, [token.trim().toLowerCase()]);
        } else if (userId) {
            const uid = parseInt(userId, 10);
            if (uid > 0) {
                await pool.query(`DELETE FROM user_apns_tokens WHERE user_id = $1`, [uid]);
            }
        }
        return true;
    } catch (e) {
        console.warn('[PushService] removeApnsToken warning:', e.message);
        return false;
    }
}

/**
 * Gửi thông báo đẩy qua Apple APNs HTTP/2 tới thiết bị iOS / iPadOS
 */
async function sendApnsPushToUsers(cleanIds, payload, excludeUserId = null) {
    try {
        if (!getApnsAuthToken()) return { sent: 0, expired: 0 };
        await ensureApnsSchema();

        let query = `
            SELECT a.token, a.bundle_id, a.environment
            FROM user_apns_tokens a
            JOIN users u ON u.id = a.user_id
            WHERE a.user_id = ANY($1::int[])
              AND COALESCE((to_jsonb(u)->>'is_active')::boolean, TRUE) = TRUE
              AND UPPER(COALESCE(to_jsonb(u)->>'status', '')) NOT IN ('INACTIVE', 'DISABLED', 'LOCKED', 'DELETED')
        `;
        const params = [cleanIds];
        if (excludeUserId) {
            params.push(parseInt(excludeUserId, 10));
            query += ` AND a.user_id != $${params.length}`;
        }

        const res = await pool.query(query, params);
        if (!res.rows.length) return { sent: 0, expired: 0 };

        const ttlSec = payload.is_call ? 60 : (payload.ttl || 86400);
        const expiration = Math.floor(Date.now() / 1000) + ttlSec;
        const apnsBody = JSON.stringify({
            aps: {
                alert: {
                    title: payload.title || 'SUNGO ERP',
                    body: payload.body || 'Bạn có thông báo công việc mới'
                },
                sound: 'default',
                'mutable-content': 1
            },
            url: payload.url || '/dashboard.html#workplace',
            tag: payload.tag || 'sungo-erp'
        });

        let sent = 0;
        const deadTokens = [];

        for (const row of res.rows) {
            const out = await sendSingleApnsHttp2({
                deviceToken: row.token,
                topic: row.bundle_id || process.env.APNS_BUNDLE_ID || 'vn.sungo.erp',
                pushType: 'alert',
                priority: '10',
                expiration,
                environment: row.environment || 'production',
                bodyJson: apnsBody
            });
            if (out.ok) {
                sent++;
            } else if (out.status === 410 || out.reason === 'BadDeviceToken' || out.reason === 'Unregistered') {
                deadTokens.push(row.token);
            }
        }

        if (deadTokens.length > 0) {
            await pool.query(`DELETE FROM user_apns_tokens WHERE token = ANY($1)`, [deadTokens]);
        }
        return { sent, expired: deadTokens.length };
    } catch (e) {
        console.warn('[PushService] sendApnsPushToUsers warning:', e.message);
        return { sent: 0, expired: 0 };
    }
}

/**
 * Gửi thông báo đẩy ngầm tới danh sách người dùng (Web Push + iOS Native APNs song song)
 * BẢO MẬT: Bắt buộc phải có targetUserIds cụ thể (mảng không rỗng). Tuyệt đối không gửi đại trà.
 */
async function sendPushToUsers(targetUserIds, payload, excludeUserId = null) {
    try {
        if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) {
            return { sent: 0, failed: 0 };
        }
        const cleanIds = targetUserIds.map(id => parseInt(id, 10)).filter(id => Number.isFinite(id) && id > 0);
        if (cleanIds.length === 0) {
            return { sent: 0, failed: 0 };
        }

        // Gửi song song tới cả Web Push (trình duyệt/Android) và Apple APNs (iPhone/iPad App Store)
        const apnsPromise = sendApnsPushToUsers(cleanIds, payload, excludeUserId);

        let query = `
            SELECT s.id, s.user_id, s.endpoint, s.p256dh, s.auth
            FROM user_push_subscriptions s
            JOIN users u ON u.id = s.user_id
            WHERE s.user_id = ANY($1::int[])
              AND COALESCE((to_jsonb(u)->>'is_active')::boolean, TRUE) = TRUE
              AND UPPER(COALESCE(to_jsonb(u)->>'status', '')) NOT IN ('INACTIVE', 'DISABLED', 'LOCKED', 'DELETED')
              AND COALESCE(u.custom_modules::text, '') NOT LIKE '%"workplace:NONE"%'
        `;
        const params = [cleanIds];

        if (excludeUserId) {
            params.push(parseInt(excludeUserId, 10));
            query += ` AND s.user_id != $${params.length}`;
        }

        const subsRes = await pool.query(query, params);
        let sentCount = 0;
        let expiredEndpoints = [];

        if (subsRes.rows.length > 0) {
            const stringPayload = JSON.stringify({
                title: payload.title || '💬 SUNGO Workplace',
                body: payload.body || 'Bạn có tin nhắn mới',
                url: payload.url || '/dashboard.html#workplace',
                icon: payload.icon || '/icons/icon-192.png',
                badge: payload.badge || '/icons/icon-192.png',
                tag: payload.tag || 'sungo-wp-msg',
                ...payload
            });

            const ttl = payload.is_call ? 60 : (payload.ttl || 86400);

            for (const sub of subsRes.rows) {
                const pushConfig = {
                    endpoint: sub.endpoint,
                    keys: {
                        p256dh: sub.p256dh,
                        auth: sub.auth
                    }
                };

                try {
                    await webpush.sendNotification(pushConfig, stringPayload, {
                        TTL: ttl,
                        urgency: 'high'
                    });
                    sentCount++;
                } catch (pushErr) {
                    if (pushErr.statusCode === 410 || pushErr.statusCode === 404) {
                        expiredEndpoints.push(sub.endpoint);
                    }
                }
            }

            if (expiredEndpoints.length > 0) {
                await pool.query(`DELETE FROM user_push_subscriptions WHERE endpoint = ANY($1)`, [expiredEndpoints]);
            }
        }

        const apnsRes = await apnsPromise;
        return {
            sent: sentCount + (apnsRes.sent || 0),
            apns_sent: apnsRes.sent || 0,
            expired: expiredEndpoints.length + (apnsRes.expired || 0)
        };
    } catch (e) {
        console.warn('[PushService] sendPushToUsers warning:', e.message);
        return { sent: 0, error: e.message };
    }
}

/**
 * Lưu VoIP Device Token từ iOS Native App (dự phòng cho v1.1 CallKit)
 */
async function saveVoipToken(userId, token, platform = 'ios') {
    const uid = parseInt(userId, 10);
    if (!uid || uid <= 0 || !token) return null;
    const res = await pool.query(`
        INSERT INTO user_voip_tokens (user_id, token, platform, updated_at)
        VALUES ($1, $2, $3, NOW())
        ON CONFLICT (token)
        DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform, updated_at = NOW()
        RETURNING *
    `, [uid, token, platform]);
    return res.rows[0];
}

/**
 * Gửi Apple VoIP Push (APNs HTTP/2) khi bật CallKit ở v1.1, hoặc fallback sang thông báo APNs chuẩn ở v1.0
 */
async function sendVoipPushToUsers(targetUserIds, callData, excludeUserId = null) {
    try {
        if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) {
            return { sent: 0 };
        }
        const cleanIds = targetUserIds.map(id => parseInt(id, 10)).filter(id => Number.isFinite(id) && id > 0);
        if (cleanIds.length === 0) {
            return { sent: 0 };
        }

        // Gửi thông báo cuộc gọi đến qua APNs chuẩn cho phiên bản v1.0 trên App Store
        const callerName = callData?.caller_name || callData?.caller?.full_name || 'Đồng nghiệp SUNGO';
        const apnsAlert = await sendApnsPushToUsers(cleanIds, {
            title: `📞 Cuộc gọi đến từ ${callerName}`,
            body: 'Chạm để mở SUNGO ERP và trả lời cuộc gọi ngay',
            url: `/dashboard.html#workplace?incoming_call_id=${encodeURIComponent(callData?.call_id || '')}`,
            is_call: true
        }, excludeUserId);

        return { sent: apnsAlert.sent || 0 };
    } catch (e) {
        console.warn('[PushService] sendVoipPushToUsers warning:', e.message);
        return { sent: 0, error: e.message };
    }
}

module.exports = {
    getPublicKey,
    saveSubscription,
    removeSubscription,
    saveApnsToken,
    removeApnsToken,
    sendApnsPushToUsers,
    sendPushToUsers,
    saveVoipToken,
    sendVoipPushToUsers
};
