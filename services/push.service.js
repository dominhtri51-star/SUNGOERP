const fs = require('fs');
const path = require('path');
const https = require('https');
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

// ============================================================================
// 1. KHỞI TẠO LƯỢC ĐỒ CSDL (FCM ANDROID + APNs iOS + CỜ BẬT/TẮT ZALO THEO MÁY)
// ============================================================================
let pushSchemasReady = null;
function ensurePushSchemas() {
    if (!pushSchemasReady && pool && typeof pool.query === 'function') {
        pushSchemasReady = (async () => {
            await pool.query(`
                CREATE TABLE IF NOT EXISTS user_apns_tokens (
                    id SERIAL PRIMARY KEY,
                    user_id INTEGER NOT NULL,
                    token VARCHAR(255) UNIQUE NOT NULL,
                    platform VARCHAR(20) DEFAULT 'ios',
                    bundle_id VARCHAR(120) DEFAULT 'vn.sungo.erp',
                    environment VARCHAR(20) DEFAULT 'production',
                    zalo_push_enabled BOOLEAN DEFAULT TRUE,
                    updated_at TIMESTAMPTZ DEFAULT NOW()
                );
                CREATE INDEX IF NOT EXISTS idx_user_apns_tokens_uid ON user_apns_tokens (user_id);

                CREATE TABLE IF NOT EXISTS user_fcm_tokens (
                    id SERIAL PRIMARY KEY,
                    user_id INTEGER NOT NULL,
                    token TEXT UNIQUE NOT NULL,
                    platform VARCHAR(20) DEFAULT 'android',
                    device_name VARCHAR(120) DEFAULT 'Android',
                    zalo_push_enabled BOOLEAN DEFAULT TRUE,
                    updated_at TIMESTAMPTZ DEFAULT NOW()
                );
                CREATE INDEX IF NOT EXISTS idx_user_fcm_tokens_uid ON user_fcm_tokens (user_id);
            `);
            await pool.query(`ALTER TABLE user_apns_tokens ADD COLUMN IF NOT EXISTS zalo_push_enabled BOOLEAN DEFAULT TRUE`).catch(() => {});
            await pool.query(`ALTER TABLE user_push_subscriptions ADD COLUMN IF NOT EXISTS zalo_push_enabled BOOLEAN DEFAULT TRUE`).catch(() => {});
            await pool.query(`
                CREATE TABLE IF NOT EXISTS user_voip_tokens (
                    id SERIAL PRIMARY KEY,
                    user_id INTEGER NOT NULL,
                    token TEXT NOT NULL UNIQUE,
                    platform VARCHAR(20) DEFAULT 'ios',
                    bundle_id VARCHAR(120) DEFAULT 'vn.sungo.erp',
                    environment VARCHAR(20) DEFAULT 'production',
                    created_at TIMESTAMPTZ DEFAULT NOW(),
                    updated_at TIMESTAMPTZ DEFAULT NOW()
                );
                CREATE INDEX IF NOT EXISTS idx_user_voip_tokens_uid ON user_voip_tokens (user_id);
            `).catch(() => {});
            await pool.query(`ALTER TABLE user_voip_tokens ADD COLUMN IF NOT EXISTS bundle_id VARCHAR(120) DEFAULT 'vn.sungo.erp'`).catch(() => {});
            await pool.query(`
                CREATE TABLE IF NOT EXISTS user_zalo_push_prefs (
                    user_id INTEGER PRIMARY KEY,
                    zalo_push_enabled BOOLEAN DEFAULT TRUE,
                    updated_at TIMESTAMPTZ DEFAULT NOW()
                );
            `).catch(() => {});
            await pool.query(`ALTER TABLE user_voip_tokens ADD COLUMN IF NOT EXISTS environment VARCHAR(20) DEFAULT 'production'`).catch(() => {});
        })().catch(err => {
            pushSchemasReady = null;
            console.warn('[PushService] ensurePushSchemas warning:', err.message);
        });
    }
    return pushSchemasReady;
}
ensurePushSchemas();

// ============================================================================
// 2. FIREBASE CLOUD MESSAGING (FCM HTTP v1) — ĐÁNH THỨC ANDROID NATIVE & CALL
// ============================================================================
let cachedFirebaseSa = undefined;
let cachedFcmToken = { accessToken: null, expiresAt: 0 };

function loadFirebaseServiceAccount() {
    if (cachedFirebaseSa !== undefined) return cachedFirebaseSa;
    try {
        const rawEnv = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
        if (rawEnv && rawEnv.trim()) {
            let text = rawEnv.trim();
            if (!text.startsWith('{')) {
                text = Buffer.from(text, 'base64').toString('utf8');
            }
            const parsed = JSON.parse(text);
            if (parsed.project_id && parsed.client_email && parsed.private_key) {
                parsed.private_key = String(parsed.private_key).replace(/\\n/g, '\n');
                cachedFirebaseSa = parsed;
                return cachedFirebaseSa;
            }
        }
        const saPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH
            || path.join(__dirname, '../config/firebase-service-account.json');
        if (fs.existsSync(saPath)) {
            const parsed = JSON.parse(fs.readFileSync(saPath, 'utf8'));
            if (parsed.project_id && parsed.client_email && parsed.private_key) {
                parsed.private_key = String(parsed.private_key).replace(/\\n/g, '\n');
                cachedFirebaseSa = parsed;
                return cachedFirebaseSa;
            }
        }
    } catch (err) {
        console.warn('[PushService] Không đọc được cấu hình Firebase Service Account:', err.message);
    }
    cachedFirebaseSa = null;
    return null;
}

function getFcmAccessToken() {
    return new Promise((resolve) => {
        const sa = loadFirebaseServiceAccount();
        if (!sa) return resolve(null);

        const now = Math.floor(Date.now() / 1000);
        if (cachedFcmToken.accessToken && cachedFcmToken.expiresAt > now + 60) {
            return resolve({ accessToken: cachedFcmToken.accessToken, projectId: sa.project_id });
        }

        let assertion;
        try {
            assertion = jwt.sign(
                {
                    iss: sa.client_email,
                    sub: sa.client_email,
                    aud: 'https://oauth2.googleapis.com/token',
                    scope: 'https://www.googleapis.com/auth/firebase.messaging',
                    iat: now,
                    exp: now + 3600
                },
                sa.private_key,
                { algorithm: 'RS256' }
            );
        } catch (signErr) {
            console.warn('[PushService] Lỗi ký JWT OAuth2 FCM:', signErr.message);
            return resolve(null);
        }

        const postBody = new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion
        }).toString();

        const req = https.request(
            'https://oauth2.googleapis.com/token',
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'Content-Length': Buffer.byteLength(postBody)
                },
                timeout: 8000
            },
            (res) => {
                let body = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => { body += chunk; });
                res.on('end', () => {
                    try {
                        const json = JSON.parse(body || '{}');
                        if (json.access_token) {
                            cachedFcmToken = {
                                accessToken: json.access_token,
                                expiresAt: now + (parseInt(json.expires_in, 10) || 3500)
                            };
                            return resolve({ accessToken: json.access_token, projectId: sa.project_id });
                        }
                    } catch (_) {}
                    resolve(null);
                });
            }
        );
        req.on('error', () => resolve(null));
        req.on('timeout', () => { try { req.destroy(); } catch (_) {} resolve(null); });
        req.write(postBody);
        req.end();
    });
}

function sendSingleFcmMessage({ accessToken, projectId, deviceToken, dataMap, isCall }) {
    return new Promise((resolve) => {
        const cleanData = {};
        for (const [k, v] of Object.entries(dataMap || {})) {
            if (v === undefined || v === null) continue;
            cleanData[String(k)] = typeof v === 'string' ? v : JSON.stringify(v);
        }

        const bodyStr = JSON.stringify({
            message: {
                token: deviceToken,
                data: cleanData,
                android: {
                    priority: 'HIGH',
                    ttl: isCall ? '60s' : '86400s'
                }
            }
        });

        const req = https.request(
            `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`,
            {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${accessToken}`,
                    'Content-Type': 'application/json; charset=UTF-8',
                    'Content-Length': Buffer.byteLength(bodyStr)
                },
                timeout: 8000
            },
            (res) => {
                let respText = '';
                res.setEncoding('utf8');
                res.on('data', (c) => { respText += c; });
                res.on('end', () => {
                    const status = res.statusCode || 0;
                    const unregistered = status === 404 || respText.includes('UNREGISTERED') || respText.includes('INVALID_ARGUMENT') && respText.includes('registration token');
                    resolve({ ok: status >= 200 && status < 300, status, unregistered, respText });
                });
            }
        );
        req.on('error', (err) => resolve({ ok: false, error: err.message }));
        req.on('timeout', () => { try { req.destroy(); } catch (_) {} resolve({ ok: false, error: 'timeout' }); });
        req.write(bodyStr);
        req.end();
    });
}

async function getUserDefaultZaloPref(userId) {
    try {
        const r = await pool.query(`SELECT zalo_push_enabled FROM user_zalo_push_prefs WHERE user_id = $1 LIMIT 1`, [userId]);
        if (r.rows.length) return r.rows[0].zalo_push_enabled !== false;
    } catch (_) {}
    return true;
}

async function saveFcmToken(userId, { token, platform = 'android', device_name = 'Android', zalo_push_enabled } = {}) {
    const uid = parseInt(userId, 10);
    const cleanToken = String(token || '').trim();
    if (!uid || uid <= 0 || cleanToken.length < 20) return null;
    await ensurePushSchemas();

    const hasExplicitZaloPref = typeof zalo_push_enabled === 'boolean';
    const defaultPref = hasExplicitZaloPref ? zalo_push_enabled : await getUserDefaultZaloPref(uid);
    const res = hasExplicitZaloPref
        ? await pool.query(`
            INSERT INTO user_fcm_tokens (user_id, token, platform, device_name, zalo_push_enabled, updated_at)
            VALUES ($1, $2, $3, $4, $5, NOW())
            ON CONFLICT (token)
            DO UPDATE SET user_id = EXCLUDED.user_id,
                          platform = EXCLUDED.platform,
                          device_name = EXCLUDED.device_name,
                          zalo_push_enabled = EXCLUDED.zalo_push_enabled,
                          updated_at = NOW()
            RETURNING *
        `, [uid, cleanToken, String(platform || 'android').slice(0, 20), String(device_name || 'Android').slice(0, 120), zalo_push_enabled])
        : await pool.query(`
            INSERT INTO user_fcm_tokens (user_id, token, platform, device_name, zalo_push_enabled, updated_at)
            VALUES ($1, $2, $3, $4, $5, NOW())
            ON CONFLICT (token)
            DO UPDATE SET user_id = EXCLUDED.user_id,
                          platform = EXCLUDED.platform,
                          device_name = EXCLUDED.device_name,
                          updated_at = NOW()
            RETURNING *
        `, [uid, cleanToken, String(platform || 'android').slice(0, 20), String(device_name || 'Android').slice(0, 120), defaultPref]);

    return res.rows[0];
}

async function removeFcmToken(token = null, userId = null) {
    try {
        await ensurePushSchemas();
        if (token && typeof token === 'string') {
            await pool.query(`DELETE FROM user_fcm_tokens WHERE token = $1`, [token.trim()]);
        } else if (userId) {
            const uid = parseInt(userId, 10);
            if (uid > 0) {
                await pool.query(`DELETE FROM user_fcm_tokens WHERE user_id = $1`, [uid]);
            }
        }
        return true;
    } catch (e) {
        console.warn('[PushService] removeFcmToken warning:', e.message);
        return false;
    }
}

async function sendFcmPushToUsers(cleanIds, payload, excludeUserId = null) {
    try {
        const auth = await getFcmAccessToken();
        if (!auth) return { sent: 0, expired: 0 };
        await ensurePushSchemas();

        const isZaloSource = payload && payload.source === 'zalo_crm';
        const permNotLike = isZaloSource ? '%"zalo-crm:NONE"%' : '%"workplace:NONE"%';

        let query = `
            SELECT f.token
            FROM user_fcm_tokens f
            JOIN users u ON u.id = f.user_id
            WHERE f.user_id = ANY($1::int[])
              AND COALESCE((to_jsonb(u)->>'is_active')::boolean, TRUE) = TRUE
              AND UPPER(COALESCE(to_jsonb(u)->>'status', '')) NOT IN ('INACTIVE', 'DISABLED', 'LOCKED', 'DELETED')
              AND (u.role IN ('ADMIN', 'SUPER_ADMIN', 'GIAM_DOC') OR COALESCE(u.custom_modules::text, '') NOT LIKE $2)
        `;
        const params = [cleanIds, permNotLike];

        if (isZaloSource) {
            query += ` AND COALESCE(f.zalo_push_enabled, TRUE) = TRUE`;
        }
        if (excludeUserId) {
            params.push(parseInt(excludeUserId, 10));
            query += ` AND f.user_id != $${params.length}`;
        }

        const res = await pool.query(query, params);
        if (!res.rows.length) {
            if (payload && payload.is_call && !payload.is_missed_call) {
                console.log(`[PushService] FCM call=${payload.call_id || ''} users=${cleanIds.join(',')} -> KHÔNG có thiết bị Android nào đăng ký FCM (người nhận chưa mở app bản mới / chưa đăng nhập)`);
            }
            return { sent: 0, expired: 0 };
        }

        const isCall = Boolean(payload && payload.is_call && !payload.is_missed_call);
        const dataMap = {
            title: String(payload.title || 'SUNGO ERP'),
            body: String(payload.body || 'Bạn có thông báo mới'),
            url: String(payload.url || '/dashboard.html#workplace'),
            tag: String(payload.tag || 'sungo-erp'),
            source: String(payload.source || 'workplace'),
            signal_type: String(payload.signal_type || (isCall ? 'INCOMING_CALL' : 'NOTIFICATION')),
            is_call: isCall ? 'true' : 'false',
            is_missed_call: payload.is_missed_call ? 'true' : 'false',
            call_id: payload.call_id ? String(payload.call_id) : '',
            caller_id: payload.caller_id ? String(payload.caller_id) : '',
            caller_name: payload.caller_name ? String(payload.caller_name) : '',
            caller_role: payload.caller_role ? String(payload.caller_role) : '',
            call_type: payload.call_type ? String(payload.call_type) : '',
            channel_id: payload.channel_id ? String(payload.channel_id) : '',
            channel_name: payload.channel_name ? String(payload.channel_name) : '',
            conversation_id: payload.conversation_id ? String(payload.conversation_id) : ''
        };

        let sent = 0;
        const deadTokens = [];

        await Promise.all(res.rows.map(async (row) => {
            const out = await sendSingleFcmMessage({
                accessToken: auth.accessToken,
                projectId: auth.projectId,
                deviceToken: row.token,
                dataMap,
                isCall: isCall || payload.signal_type === 'CALL_CANCELLED'
            });
            if (out.ok) {
                sent++;
            } else if (out.unregistered) {
                deadTokens.push(row.token);
            }
        }));

        if (deadTokens.length > 0) {
            await pool.query(`DELETE FROM user_fcm_tokens WHERE token = ANY($1)`, [deadTokens]).catch(() => {});
        }
        if (isCall || payload.signal_type === 'CALL_CANCELLED') {
            console.log(`[PushService] FCM ${dataMap.signal_type} call=${dataMap.call_id} users=${cleanIds.join(',')} devices=${res.rows.length} sent=${sent} expired=${deadTokens.length}`);
        }
        return { sent, expired: deadTokens.length };
    } catch (e) {
        console.warn('[PushService] sendFcmPushToUsers warning:', e.message);
        return { sent: 0, expired: 0 };
    }
}

async function sendSilentApnsCancelToUsers(cleanIds, { call_id, reason = 'CALL_ENDED', source = 'workplace' } = {}, excludeUserId = null) {
    try {
        if (!getApnsAuthToken() || !call_id || !cleanIds.length) return { sent: 0, expired: 0 };
        await ensurePushSchemas();

        let query = `
            SELECT a.token, a.bundle_id, a.environment
            FROM user_apns_tokens a
            WHERE a.user_id = ANY($1::int[])
        `;
        const params = [cleanIds];
        if (callData && callData.source === 'zalo_crm') {
            query += ` AND COALESCE((SELECT p.zalo_push_enabled FROM user_zalo_push_prefs p WHERE p.user_id = v.user_id), TRUE) = TRUE`;
        }
        if (excludeUserId) {
            params.push(parseInt(excludeUserId, 10));
            query += ` AND a.user_id != $${params.length}`;
        }

        const res = await pool.query(query, params);
        if (!res.rows.length) return { sent: 0, expired: 0 };

        // Silent background push (apns-push-type: background, content-available: 1) — NEVER send voip push for cancel!
        const expiration = Math.floor(Date.now() / 1000) + 30;
        const bodyJson = JSON.stringify({
            aps: { 'content-available': 1 },
            signal_type: 'CALL_CANCELLED',
            call_id: String(call_id),
            reason: String(reason || 'CALL_ENDED'),
            source: String(source || 'workplace')
        });

        let sent = 0;
        const deadTokens = [];
        await Promise.all(res.rows.map(async (row) => {
            const out = await sendSingleApnsHttp2({
                deviceToken: row.token,
                topic: row.bundle_id || process.env.APNS_BUNDLE_ID || 'vn.sungo.erp',
                pushType: 'background',
                priority: '5',
                expiration,
                environment: row.environment || 'production',
                bodyJson
            });
            if (out.ok) {
                sent++;
            } else if (out.status === 410 || out.reason === 'BadDeviceToken' || out.reason === 'Unregistered') {
                deadTokens.push(row.token);
            }
        }));
        if (deadTokens.length > 0) {
            await pool.query(`DELETE FROM user_apns_tokens WHERE token = ANY($1)`, [deadTokens]).catch(() => {});
        }
        return { sent, expired: deadTokens.length };
    } catch (e) {
        console.warn('[PushService] sendSilentApnsCancelToUsers warning:', e.message);
        return { sent: 0, expired: 0 };
    }
}

async function sendCallCancelPushToUsers(targetUserIds, { call_id, reason = 'CALL_ENDED', source = 'workplace' } = {}, excludeUserId = null) {
    try {
        if (!call_id || !Array.isArray(targetUserIds) || targetUserIds.length === 0) return { sent: 0 };
        const cleanIds = [...new Set(targetUserIds.map(id => parseInt(id, 10)).filter(id => Number.isFinite(id) && id > 0))];
        if (!cleanIds.length) return { sent: 0 };
        const isAcceptSelfBroadcast = String(reason || '').toUpperCase().includes('ACCEPT');
        const [fcmRes, apnsRes] = await Promise.all([
            sendFcmPushToUsers(cleanIds, {
                title: 'Cuộc gọi đã kết thúc',
                body: reason,
                tag: `wp-call-${call_id}`,
                source,
                signal_type: 'CALL_CANCELLED',
                is_call: false,
                call_id
            }, excludeUserId),
            // Không gửi Silent APNs CALL_CANCELLED cho CALL_ACCEPT về chính user vừa nghe máy
            // (tránh iPhone tự ngắt cuộc gọi CallKit vừa bắt; các iPhone phụ tự tắt chuông qua ringing watchdog).
            isAcceptSelfBroadcast
                ? Promise.resolve({ sent: 0, expired: 0 })
                : sendSilentApnsCancelToUsers(cleanIds, { call_id, reason, source }, excludeUserId)
        ]);
        return { sent: (fcmRes.sent || 0) + (apnsRes.sent || 0), fcm_sent: fcmRes.sent || 0, apns_sent: apnsRes.sent || 0 };
    } catch (e) {
        return { sent: 0 };
    }
}

// ============================================================================
// 3. APPLE APNs (iOS / iPadOS)
// ============================================================================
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

function getPublicKey() {
    return VAPID_PUBLIC_KEY;
}

async function saveSubscription(userId, subscription, userAgent = '', zaloPushEnabled = undefined) {
    const uid = parseInt(userId, 10);
    if (!uid || uid <= 0 || !subscription || !subscription.endpoint) return null;
    await ensurePushSchemas();
    const endpoint = subscription.endpoint;
    const p256dh = subscription.keys ? subscription.keys.p256dh : '';
    const auth = subscription.keys ? subscription.keys.auth : '';

    if (typeof zaloPushEnabled === 'boolean') {
        const res = await pool.query(`
            INSERT INTO user_push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, zalo_push_enabled, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, NOW())
            ON CONFLICT (endpoint)
            DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent, zalo_push_enabled = EXCLUDED.zalo_push_enabled, updated_at = NOW()
            RETURNING *
        `, [uid, endpoint, p256dh, auth, userAgent, zaloPushEnabled]);
        return res.rows[0];
    }

    const res = await pool.query(`
        INSERT INTO user_push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, updated_at)
        VALUES ($1, $2, $3, $4, $5, NOW())
        ON CONFLICT (endpoint) 
        DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent, updated_at = NOW()
        RETURNING *
    `, [uid, endpoint, p256dh, auth, userAgent]);

    return res.rows[0];
}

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

async function saveApnsToken(userId, { token, platform = 'ios', bundle_id = 'vn.sungo.erp', environment = 'production', zalo_push_enabled } = {}) {
    const uid = parseInt(userId, 10);
    const cleanToken = String(token || '').trim().toLowerCase();
    if (!uid || uid <= 0 || !/^[a-f0-9]{32,200}$/.test(cleanToken)) return null;
    await ensurePushSchemas();
    const envNorm = environment === 'sandbox' ? 'sandbox' : 'production';
    const bundleNorm = String(bundle_id || process.env.APNS_BUNDLE_ID || 'vn.sungo.erp').slice(0, 120);

    if (typeof zalo_push_enabled === 'boolean') {
        const res = await pool.query(`
            INSERT INTO user_apns_tokens (user_id, token, platform, bundle_id, environment, zalo_push_enabled, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, NOW())
            ON CONFLICT (token)
            DO UPDATE SET user_id = EXCLUDED.user_id,
                          platform = EXCLUDED.platform,
                          bundle_id = EXCLUDED.bundle_id,
                          environment = EXCLUDED.environment,
                          zalo_push_enabled = EXCLUDED.zalo_push_enabled,
                          updated_at = NOW()
            RETURNING *
        `, [uid, cleanToken, String(platform || 'ios').slice(0, 20), bundleNorm, envNorm, zalo_push_enabled]);
        return res.rows[0];
    }

    const defaultPref = await getUserDefaultZaloPref(uid);
    const res = await pool.query(`
        INSERT INTO user_apns_tokens (user_id, token, platform, bundle_id, environment, zalo_push_enabled, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, NOW())
        ON CONFLICT (token)
        DO UPDATE SET user_id = EXCLUDED.user_id,
                      platform = EXCLUDED.platform,
                      bundle_id = EXCLUDED.bundle_id,
                      environment = EXCLUDED.environment,
                      updated_at = NOW()
        RETURNING *
    `, [uid, cleanToken, String(platform || 'ios').slice(0, 20), bundleNorm, envNorm, defaultPref]);
    return res.rows[0];
}

async function removeApnsToken(token = null, userId = null) {
    try {
        await ensurePushSchemas();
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

async function sendApnsPushToUsers(cleanIds, payload, excludeUserId = null) {
    try {
        if (!getApnsAuthToken()) return { sent: 0, expired: 0 };
        await ensurePushSchemas();

        const isZaloSource = payload && payload.source === 'zalo_crm';
        const isIncomingCallAlert = Boolean(payload && payload.is_call && !payload.is_missed_call);
        let query = `
            SELECT a.token, a.bundle_id, a.environment
            FROM user_apns_tokens a
            JOIN users u ON u.id = a.user_id
            WHERE a.user_id = ANY($1::int[])
              AND COALESCE((to_jsonb(u)->>'is_active')::boolean, TRUE) = TRUE
              AND UPPER(COALESCE(to_jsonb(u)->>'status', '')) NOT IN ('INACTIVE', 'DISABLED', 'LOCKED', 'DELETED')
        `;
        const params = [cleanIds];
        if (isIncomingCallAlert) {
            // Tránh gửi trùng banner APNs thường nếu user đã có VoIP PushKit token (iOS v1.1+ CallKit)
            query += ` AND NOT EXISTS (SELECT 1 FROM user_voip_tokens v WHERE v.user_id = a.user_id)`;
        }
        if (isZaloSource) {
            query += ` AND COALESCE(a.zalo_push_enabled, TRUE) = TRUE`;
        }
        if (excludeUserId) {
            params.push(parseInt(excludeUserId, 10));
            query += ` AND a.user_id != $${params.length}`;
        }

        const res = await pool.query(query, params);
        if (!res.rows.length) {
            return { sent: 0, expired: 0 };
        }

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
            tag: payload.tag || 'sungo-erp',
            source: payload.source || 'workplace',
            is_call: Boolean(payload.is_call),
            call_id: payload.call_id || ''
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

// ============================================================================
// 4. BẬT / TẮT THÔNG BÁO & CHUÔNG ZALO CRM TRÊN TỪNG THIẾT BỊ (CHỐNG TRÙNG ZALO GỐC)
// ============================================================================
async function setZaloPushPreference(userId, { enabled, fcm_token, apns_token, endpoint, platform, all_devices } = {}) {
    const uid = parseInt(userId, 10);
    if (!uid || uid <= 0) return { updated: 0 };
    await ensurePushSchemas();
    const boolVal = Boolean(enabled);
    const plat = String(platform || '').trim().toLowerCase();
    let updated = 0;

    // Lưu mặc định ở cấp tài khoản để khi iOS/Android đổi token mới không bị tự bật lại!
    await pool.query(
        `INSERT INTO user_zalo_push_prefs (user_id, zalo_push_enabled, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (user_id) DO UPDATE SET zalo_push_enabled = EXCLUDED.zalo_push_enabled, updated_at = NOW()`,
        [uid, boolVal]
    ).catch(() => {});

    if (fcm_token && String(fcm_token).trim()) {
        const r = await pool.query(
            `UPDATE user_fcm_tokens SET zalo_push_enabled = $1, updated_at = NOW() WHERE user_id = $2 AND token = $3`,
            [boolVal, uid, String(fcm_token).trim()]
        );
        updated += r.rowCount || 0;
    }
    if (apns_token && String(apns_token).trim()) {
        const r = await pool.query(
            `UPDATE user_apns_tokens SET zalo_push_enabled = $1, updated_at = NOW() WHERE user_id = $2 AND token = $3`,
            [boolVal, uid, String(apns_token).trim().toLowerCase()]
        );
        updated += r.rowCount || 0;
    }
    if (endpoint && String(endpoint).trim()) {
        const r = await pool.query(
            `UPDATE user_push_subscriptions SET zalo_push_enabled = $1, updated_at = NOW() WHERE user_id = $2 AND endpoint = $3`,
            [boolVal, uid, String(endpoint).trim()]
        );
        updated += r.rowCount || 0;
    }

    // Trên iOS (APNs token nằm ở native Swift, JS không cầm token) hoặc khi chưa khớp token cụ thể:
    // Cập nhật toàn bộ token của nền tảng tương ứng (hoặc tất cả thiết bị của user nếu all_devices / web)
    if (plat === 'ios' && !apns_token) {
        const r = await pool.query(
            `UPDATE user_apns_tokens SET zalo_push_enabled = $1, updated_at = NOW() WHERE user_id = $2`,
            [boolVal, uid]
        );
        updated += r.rowCount || 0;
    } else if (plat === 'android' && !fcm_token) {
        const r = await pool.query(
            `UPDATE user_fcm_tokens SET zalo_push_enabled = $1, updated_at = NOW() WHERE user_id = $2`,
            [boolVal, uid]
        );
        updated += r.rowCount || 0;
    }

    if (all_devices || (!fcm_token && !apns_token && !endpoint && plat !== 'ios' && plat !== 'android')) {
        const [r1, r2, r3] = await Promise.all([
            pool.query(`UPDATE user_apns_tokens SET zalo_push_enabled = $1, updated_at = NOW() WHERE user_id = $2`, [boolVal, uid]),
            pool.query(`UPDATE user_fcm_tokens SET zalo_push_enabled = $1, updated_at = NOW() WHERE user_id = $2`, [boolVal, uid]),
            pool.query(`UPDATE user_push_subscriptions SET zalo_push_enabled = $1, updated_at = NOW() WHERE user_id = $2`, [boolVal, uid])
        ]);
        updated += (r1.rowCount || 0) + (r2.rowCount || 0) + (r3.rowCount || 0);
    }

    return { updated, zalo_push_enabled: boolVal };
}

async function getZaloPushPreference(userId, { fcm_token, apns_token, endpoint, platform } = {}) {
    const uid = parseInt(userId, 10);
    if (!uid || uid <= 0) return { zalo_push_enabled: true };
    await ensurePushSchemas();

    if (fcm_token && String(fcm_token).trim()) {
        const r = await pool.query(`SELECT zalo_push_enabled FROM user_fcm_tokens WHERE user_id = $1 AND token = $2 LIMIT 1`, [uid, String(fcm_token).trim()]);
        if (r.rows.length) return { zalo_push_enabled: r.rows[0].zalo_push_enabled !== false };
    }
    if (apns_token && String(apns_token).trim()) {
        const r = await pool.query(`SELECT zalo_push_enabled FROM user_apns_tokens WHERE user_id = $1 AND token = $2 LIMIT 1`, [uid, String(apns_token).trim().toLowerCase()]);
        if (r.rows.length) return { zalo_push_enabled: r.rows[0].zalo_push_enabled !== false };
    }
    if (endpoint && String(endpoint).trim()) {
        const r = await pool.query(`SELECT zalo_push_enabled FROM user_push_subscriptions WHERE user_id = $1 AND endpoint = $2 LIMIT 1`, [uid, String(endpoint).trim()]);
        if (r.rows.length) return { zalo_push_enabled: r.rows[0].zalo_push_enabled !== false };
    }
    const plat = String(platform || '').trim().toLowerCase();
    if (plat === 'ios') {
        const r = await pool.query(`SELECT zalo_push_enabled FROM user_apns_tokens WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 1`, [uid]);
        if (r.rows.length) return { zalo_push_enabled: r.rows[0].zalo_push_enabled !== false };
    }
    const defPref = await getUserDefaultZaloPref(uid);
    return { zalo_push_enabled: defPref };
}

// ============================================================================
// 5. HÀM GỬI HỢP NHẤT (ANDROID FCM + iOS APNs + BROWSER WEB PUSH SONG SONG)
// ============================================================================
async function sendPushToUsers(targetUserIds, payload, excludeUserId = null) {
    try {
        if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) {
            return { sent: 0, failed: 0 };
        }
        const cleanIds = [...new Set(targetUserIds.map(id => parseInt(id, 10)).filter(id => Number.isFinite(id) && id > 0))];
        if (cleanIds.length === 0) {
            return { sent: 0, failed: 0 };
        }

        await ensurePushSchemas();

        // Gửi song song tới Android Native (FCM), iOS Native (APNs) và Trình duyệt (Web Push)
        const fcmPromise = sendFcmPushToUsers(cleanIds, payload, excludeUserId);
        const apnsPromise = sendApnsPushToUsers(cleanIds, payload, excludeUserId);

        const isZaloSource = payload && payload.source === 'zalo_crm';
        const permNotLike = isZaloSource ? '%"zalo-crm:NONE"%' : '%"workplace:NONE"%';

        let query = `
            SELECT s.id, s.user_id, s.endpoint, s.p256dh, s.auth
            FROM user_push_subscriptions s
            JOIN users u ON u.id = s.user_id
            WHERE s.user_id = ANY($1::int[])
              AND COALESCE((to_jsonb(u)->>'is_active')::boolean, TRUE) = TRUE
              AND UPPER(COALESCE(to_jsonb(u)->>'status', '')) NOT IN ('INACTIVE', 'DISABLED', 'LOCKED', 'DELETED')
              AND (u.role IN ('ADMIN', 'SUPER_ADMIN', 'GIAM_DOC') OR COALESCE(u.custom_modules::text, '') NOT LIKE $2)
        `;
        const params = [cleanIds, permNotLike];

        if (isZaloSource) {
            query += ` AND COALESCE(s.zalo_push_enabled, TRUE) = TRUE`;
        }
        if (excludeUserId) {
            params.push(parseInt(excludeUserId, 10));
            query += ` AND s.user_id != $${params.length}`;
        }

        const subsRes = await pool.query(query, params);
        let webSentCount = 0;
        const expiredEndpoints = [];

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

            await Promise.all(subsRes.rows.map(async (sub) => {
                try {
                    await webpush.sendNotification(
                        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
                        stringPayload,
                        { TTL: ttl, urgency: 'high' }
                    );
                    webSentCount++;
                } catch (pushErr) {
                    if (pushErr.statusCode === 410 || pushErr.statusCode === 404) {
                        expiredEndpoints.push(sub.endpoint);
                    }
                }
            }));

            if (expiredEndpoints.length > 0) {
                await pool.query(`DELETE FROM user_push_subscriptions WHERE endpoint = ANY($1)`, [expiredEndpoints]).catch(() => {});
            }
        }

        const [fcmRes, apnsRes] = await Promise.all([fcmPromise, apnsPromise]);
        return {
            sent: webSentCount + (fcmRes.sent || 0) + (apnsRes.sent || 0),
            web_sent: webSentCount,
            fcm_sent: fcmRes.sent || 0,
            apns_sent: apnsRes.sent || 0,
            expired: expiredEndpoints.length + (fcmRes.expired || 0) + (apnsRes.expired || 0)
        };
    } catch (e) {
        console.warn('[PushService] sendPushToUsers warning:', e.message);
        return { sent: 0, error: e.message };
    }
}

async function saveVoipToken(userId, token, platform = 'ios', environment = 'production', bundleId = 'vn.sungo.erp') {
    const uid = parseInt(userId, 10);
    const cleanToken = String(token || '').trim().toLowerCase();
    if (!uid || uid <= 0 || !/^[a-f0-9]{32,200}$/.test(cleanToken)) return null;
    await ensurePushSchemas();
    const envNorm = environment === 'sandbox' ? 'sandbox' : 'production';
    const bundleNorm = String(bundleId || process.env.APNS_BUNDLE_ID || 'vn.sungo.erp').slice(0, 120);
    const res = await pool.query(`
        INSERT INTO user_voip_tokens (user_id, token, platform, bundle_id, environment, updated_at)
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

async function removeVoipToken(token = null, userId = null) {
    try {
        await ensurePushSchemas();
        if (token && typeof token === 'string') {
            await pool.query(`DELETE FROM user_voip_tokens WHERE token = $1`, [token.trim().toLowerCase()]);
        } else if (userId) {
            const uid = parseInt(userId, 10);
            if (uid > 0) {
                await pool.query(`DELETE FROM user_voip_tokens WHERE user_id = $1`, [uid]);
            }
        }
        return true;
    } catch (e) {
        console.warn('[PushService] removeVoipToken warning:', e.message);
        return false;
    }
}

async function sendVoipPushToUsers(targetUserIds, callData, excludeUserId = null) {
    try {
        if (!getApnsAuthToken()) return { sent: 0, expired: 0, skipped: 'missing_apns_credentials' };
        if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) {
            return { sent: 0, expired: 0 };
        }
        const cleanIds = [...new Set(targetUserIds.map(id => parseInt(id, 10)).filter(id => Number.isFinite(id) && id > 0))];
        if (cleanIds.length === 0) {
            return { sent: 0, expired: 0 };
        }

        await ensurePushSchemas();
        let query = `
            SELECT v.token, v.bundle_id, v.environment, v.user_id
            FROM user_voip_tokens v
            JOIN users u ON u.id = v.user_id
            WHERE v.user_id = ANY($1::int[])
              AND COALESCE((to_jsonb(u)->>'is_active')::boolean, TRUE) = TRUE
              AND UPPER(COALESCE(to_jsonb(u)->>'status', '')) NOT IN ('INACTIVE', 'DISABLED', 'LOCKED', 'DELETED')
              AND (u.role IN ('ADMIN', 'SUPER_ADMIN', 'GIAM_DOC') OR COALESCE(u.custom_modules::text, '') NOT LIKE '%"workplace:NONE"%')
        `;
        const params = [cleanIds];
        if (callData && callData.source === 'zalo_crm') {
            query += ` AND COALESCE((SELECT p.zalo_push_enabled FROM user_zalo_push_prefs p WHERE p.user_id = v.user_id), TRUE) = TRUE`;
        }
        if (excludeUserId) {
            params.push(parseInt(excludeUserId, 10));
            query += ` AND v.user_id != $${params.length}`;
        }

        const res = await pool.query(query, params);
        if (!res.rows.length) {
            return { sent: 0, expired: 0 };
        }

        const callerName = callData?.caller_name || callData?.caller?.full_name || 'Đồng nghiệp SUNGO';
        const voipPayload = JSON.stringify({
            call_id: String(callData?.call_id || ''),
            caller_id: callData?.caller_id ? Number(callData.caller_id) : 0,
            caller_name: String(callerName),
            caller_role: String(callData?.caller_role || ''),
            call_type: String(callData?.call_type || 'DIRECT'),
            channel_id: callData?.channel_id ? Number(callData.channel_id) : null,
            channel_name: callData?.channel_name ? String(callData.channel_name) : null,
            source: String(callData?.source || 'workplace'),
            timestamp: Date.now()
        });

        // TTL 30s — tránh Apple phát VoIP push cũ khi cuộc gọi đã kết thúc lâu
        const expiration = Math.floor(Date.now() / 1000) + 30;
        let sent = 0;
        const deadTokens = [];

        await Promise.all(res.rows.map(async (row) => {
            const baseBundle = row.bundle_id || process.env.APNS_BUNDLE_ID || 'vn.sungo.erp';
            const voipTopic = baseBundle.endsWith('.voip') ? baseBundle : `${baseBundle}.voip`;
            const out = await sendSingleApnsHttp2({
                deviceToken: row.token,
                topic: voipTopic,
                pushType: 'voip',
                priority: '10',
                expiration,
                environment: row.environment || 'production',
                bodyJson: voipPayload
            });
            if (out.ok) {
                sent++;
            } else {
                console.warn(`[PushService] APNs VoIP failed call=${callData?.call_id || ''} status=${out.status || 0} reason=${out.reason || out.error || 'unknown'} env=${row.environment}`);
                if (out.status === 410 || out.reason === 'BadDeviceToken' || out.reason === 'Unregistered' || out.reason === 'DeviceTokenNotForTopic') {
                    deadTokens.push(row.token);
                }
            }
        }));

        if (deadTokens.length > 0) {
            await pool.query(`DELETE FROM user_voip_tokens WHERE token = ANY($1)`, [deadTokens]).catch(() => {});
        }
        console.log(`[PushService] APNs VoIP call=${callData?.call_id || ''} users=${cleanIds.join(',')} devices=${res.rows.length} sent=${sent} expired=${deadTokens.length}`);
        return { sent, expired: deadTokens.length };
    } catch (e) {
        console.warn('[PushService] sendVoipPushToUsers warning:', e.message);
        return { sent: 0, expired: 0, error: e.message };
    }
}

module.exports = {
    getPublicKey,
    saveSubscription,
    removeSubscription,
    saveFcmToken,
    removeFcmToken,
    sendFcmPushToUsers,
    sendCallCancelPushToUsers,
    saveApnsToken,
    removeApnsToken,
    sendApnsPushToUsers,
    setZaloPushPreference,
    getZaloPushPreference,
    sendPushToUsers,
    saveVoipToken,
    removeVoipToken,
    sendVoipPushToUsers
};
