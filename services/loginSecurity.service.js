/**
 * =========================================================================
 * SUNGO ERP – GIÁM SÁT ĐĂNG NHẬP & CẢNH BÁO TẤN CÔNG
 * - Ghi nhật ký mọi lần đăng nhập (thành công / thất bại): IP, thiết bị, trình duyệt
 * - Phát hiện: IP lạ, thiết bị lạ, dò mật khẩu 1 tài khoản, rải mật khẩu nhiều tài khoản từ 1 IP,
 *   đăng nhập thành công ngay sau chuỗi sai mật khẩu, tài khoản quản trị đăng nhập từ nơi lạ, giờ bất thường
 * - Cảnh báo: thông báo cho chính chủ tài khoản + Ban quản trị (chuông thông báo / push)
 * - "Không phải tôi": thu hồi toàn bộ phiên đăng nhập của tài khoản (users.tokens_valid_after)
 * Chỉ THÊM bảng mới / cột mới (IF NOT EXISTS) – không sửa dữ liệu cũ.
 * =========================================================================
 */
const crypto = require('crypto');
const pool = require('../config/database');
let notificationService = null;
try { notificationService = require('./notification.service'); } catch (e) {}

const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'];
const DEFAULT_SETTINGS = {
    enabled: true,
    trusted_ips: [],                 // IP / tiền tố IP văn phòng (vd "113.161.10.25", "113.161.10.") – không coi là lạ
    blocked_ips: [],                 // IP bị chặn đăng nhập
    notify_roles: ADMIN_ROLES,       // ai nhận cảnh báo hệ thống
    privileged_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'KE_TOAN', 'HR'],
    notify_user_new_ip: true,        // báo cho chính chủ khi đăng nhập từ IP lạ
    fail_user_threshold: 5,          // số lần sai / 15 phút trên 1 tài khoản → cảnh báo dò mật khẩu
    fail_ip_users_threshold: 4,      // số tài khoản khác nhau bị thử sai từ 1 IP / 15 phút → cảnh báo rải mật khẩu
    night_start: 0, night_end: 5,    // khung giờ bất thường (giờ VN)
    retention_days: 180
};

// ------------------------------------------------------------------ schema (chỉ thêm mới)
let ready = null;
function ensureSchema() {
    if (!ready) {
        ready = (async () => {
            await pool.query(`
                CREATE TABLE IF NOT EXISTS login_events (
                    id BIGSERIAL PRIMARY KEY,
                    user_id INTEGER,
                    username TEXT,
                    success BOOLEAN NOT NULL DEFAULT false,
                    reason TEXT,
                    ip TEXT,
                    ip_chain TEXT,
                    user_agent TEXT,
                    device TEXT,
                    device_hash TEXT,
                    is_new_ip BOOLEAN DEFAULT false,
                    is_new_device BOOLEAN DEFAULT false,
                    risk TEXT DEFAULT 'LOW',
                    risk_reasons JSONB DEFAULT '[]'::jsonb,
                    alerted BOOLEAN DEFAULT false,
                    status TEXT DEFAULT 'NONE',
                    handled_by INTEGER,
                    handled_at TIMESTAMPTZ,
                    created_at TIMESTAMPTZ DEFAULT NOW()
                );
                CREATE INDEX IF NOT EXISTS idx_login_events_user_time ON login_events (user_id, created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_login_events_ip_time ON login_events (ip, created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_login_events_uname_time ON login_events (username, created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_login_events_alert ON login_events (alerted, created_at DESC);
                CREATE TABLE IF NOT EXISTS user_known_ips (
                    user_id INTEGER NOT NULL,
                    ip TEXT NOT NULL,
                    first_seen TIMESTAMPTZ DEFAULT NOW(),
                    last_seen TIMESTAMPTZ DEFAULT NOW(),
                    hits INTEGER DEFAULT 1,
                    PRIMARY KEY (user_id, ip)
                );
                CREATE TABLE IF NOT EXISTS user_known_devices (
                    user_id INTEGER NOT NULL,
                    device_hash TEXT NOT NULL,
                    device TEXT,
                    first_seen TIMESTAMPTZ DEFAULT NOW(),
                    last_seen TIMESTAMPTZ DEFAULT NOW(),
                    hits INTEGER DEFAULT 1,
                    PRIMARY KEY (user_id, device_hash)
                );
                CREATE TABLE IF NOT EXISTS security_settings (
                    key TEXT PRIMARY KEY,
                    value JSONB NOT NULL DEFAULT '{}'::jsonb,
                    updated_at TIMESTAMPTZ DEFAULT NOW(),
                    updated_by INTEGER
                );
                ALTER TABLE users ADD COLUMN IF NOT EXISTS tokens_valid_after TIMESTAMPTZ;
            `);
            // Dọn nhật ký quá hạn lưu trữ (chỉ bảng nhật ký mới của module này)
            try {
                const s = await getSettings();
                await pool.query(`DELETE FROM login_events WHERE created_at < NOW() - ($1 || ' days')::interval`, [String(parseInt(s.retention_days, 10) || 180)]);
            } catch (e) {}
        })().catch(e => { ready = null; throw e; });
    }
    return ready;
}

// ------------------------------------------------------------------ cài đặt
let settingsCache = null, settingsAt = 0;
async function getSettings() {
    if (settingsCache && Date.now() - settingsAt < 30000) return settingsCache;
    let v = {};
    try {
        const r = await pool.query(`SELECT value FROM security_settings WHERE key = 'login'`);
        v = (r.rows[0] && r.rows[0].value) || {};
    } catch (e) {}
    settingsCache = Object.assign({}, DEFAULT_SETTINGS, v);
    settingsAt = Date.now();
    return settingsCache;
}
async function saveSettings(patch, userId) {
    await ensureSchema();
    const cur = await getSettings();
    const clean = Object.assign({}, cur);
    const ipList = v => (Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/))
        .map(x => String(x).trim()).filter(x => /^[0-9a-fA-F:.]{2,45}$/.test(x)).slice(0, 200);
    if (patch.trusted_ips !== undefined) clean.trusted_ips = ipList(patch.trusted_ips);
    if (patch.blocked_ips !== undefined) clean.blocked_ips = ipList(patch.blocked_ips);
    for (const k of ['enabled', 'notify_user_new_ip']) if (patch[k] !== undefined) clean[k] = !!patch[k];
    for (const k of ['fail_user_threshold', 'fail_ip_users_threshold', 'night_start', 'night_end', 'retention_days']) {
        if (patch[k] !== undefined) { const n = parseInt(patch[k], 10); if (Number.isFinite(n) && n >= 0 && n <= 3650) clean[k] = n; }
    }
    await pool.query(`INSERT INTO security_settings (key, value, updated_at, updated_by) VALUES ('login', $1, NOW(), $2)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW(), updated_by = EXCLUDED.updated_by`, [JSON.stringify(clean), userId || null]);
    settingsCache = null;
    return getSettings();
}

// ------------------------------------------------------------------ IP & thiết bị
/**
 * IP thật của người dùng. Cloud Run (Google Front End) NỐI THÊM IP kết nối thực vào CUỐI X-Forwarded-For,
 * nên lấy phần tử thứ N tính từ cuối (N = TRUSTED_PROXY_HOPS, mặc định 1). Phần đầu chuỗi do trình duyệt
 * tự gửi được → không tin. Lưu cả chuỗi để đối chiếu.
 */
function clientIp(req) {
    const chain = String((req.headers && req.headers['x-forwarded-for']) || '').split(',').map(s => s.trim()).filter(Boolean);
    const hops = Math.max(1, parseInt(process.env.TRUSTED_PROXY_HOPS || '1', 10) || 1);
    let ip = chain.length >= hops ? chain[chain.length - hops] : '';
    if (!ip) ip = (req.socket && req.socket.remoteAddress) || req.ip || '';
    ip = String(ip).replace(/^::ffff:/, '').slice(0, 64);
    return { ip, chain: chain.join(', ').slice(0, 300) };
}
function parseDevice(ua) {
    ua = String(ua || '');
    let os = 'Khác';
    if (/iPhone/i.test(ua)) os = 'iPhone';
    else if (/iPad/i.test(ua)) os = 'iPad';
    else if (/Android/i.test(ua)) os = 'Android';
    else if (/Windows/i.test(ua)) os = 'Windows';
    else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
    else if (/Linux/i.test(ua)) os = 'Linux';
    let br = 'Trình duyệt khác';
    if (/Zalo/i.test(ua)) br = 'Zalo';
    else if (/Capacitor|SungoApp|wv\)/i.test(ua)) br = 'App SUNGO';
    else if (/Edg\//i.test(ua)) br = 'Edge';
    else if (/OPR\//i.test(ua)) br = 'Opera';
    else if (/CriOS|Chrome\//i.test(ua)) br = 'Chrome';
    else if (/FxiOS|Firefox\//i.test(ua)) br = 'Firefox';
    else if (/Safari\//i.test(ua)) br = 'Safari';
    else if (/curl|python|wget|postman|axios|node-fetch|Go-http|okhttp|Java\//i.test(ua) || !ua) br = 'Công cụ tự động';
    const device = `${br} · ${os}`;
    return { device, device_hash: crypto.createHash('sha256').update(device).digest('hex').slice(0, 32), automated: br === 'Công cụ tự động' };
}
function ipMatches(ip, list) {
    ip = String(ip || '');
    return (list || []).some(p => p && (ip === p || (/[.:]$/.test(p) && ip.startsWith(p))));
}
function isPrivateIp(ip) {
    return /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80)/i.test(String(ip || ''));
}
function vnHour() { return new Date(Date.now() + 7 * 3600 * 1000).getUTCHours(); }

// ------------------------------------------------------------------ thông báo
function notify(payload) {
    if (!notificationService || typeof notificationService.createNotification !== 'function') return Promise.resolve();
    return notificationService.createNotification(Object.assign({ type: 'SECURITY', sender_name: 'Hệ thống bảo mật' }, payload)).catch(() => {});
}
async function notifyAdmins(title, body, data, settings) {
    const s = settings || await getSettings();
    return notify({ title, body, link: '#security-center', target_roles: s.notify_roles && s.notify_roles.length ? s.notify_roles : ADMIN_ROLES, data });
}
// chống gửi trùng cảnh báo hệ thống (theo khoá, mỗi instance)
const sentKeys = new Map();
function once(key, ttlMs) {
    const now = Date.now();
    for (const [k, t] of sentKeys) if (now - t > 6 * 3600 * 1000) sentKeys.delete(k);
    if (sentKeys.has(key) && now - sentKeys.get(key) < ttlMs) return false;
    sentKeys.set(key, now);
    return true;
}
const RISK_ORDER = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };
const maxRisk = (a, b) => (RISK_ORDER[b] > RISK_ORDER[a] ? b : a);

// ------------------------------------------------------------------ ghi nhận
async function isIpBlocked(req) {
    try {
        const s = await getSettings();
        const { ip } = clientIp(req);
        return ipMatches(ip, s.blocked_ips);
    } catch (e) { return false; }
}

/** Đăng nhập THẤT BẠI (sai mật khẩu, tài khoản không tồn tại, bị khoá, bị chặn...) */
async function recordFailure(req, username, userId, reason) {
    try {
        await ensureSchema();
        const s = await getSettings();
        if (!s.enabled) return;
        const { ip, chain } = clientIp(req);
        const ua = String(req.headers['user-agent'] || '').slice(0, 400);
        const dev = parseDevice(ua);
        const uname = String(username || '').trim().toLowerCase().slice(0, 100);
        const reasons = [];
        let risk = 'LOW';
        const ins = await pool.query(`INSERT INTO login_events (user_id, username, success, reason, ip, ip_chain, user_agent, device, device_hash, risk, risk_reasons)
            VALUES ($1, $2, false, $3, $4, $5, $6, $7, $8, 'LOW', '[]'::jsonb) RETURNING id`,
            [userId || null, uname, reason || 'WRONG_PASSWORD', ip, chain, ua, dev.device, dev.device_hash]);
        const evId = ins.rows[0].id;

        // 1) Dò mật khẩu 1 tài khoản
        const fu = await pool.query(`SELECT COUNT(*)::int AS n, COUNT(DISTINCT ip)::int AS ips FROM login_events
            WHERE username = $1 AND success = false AND created_at > NOW() - INTERVAL '15 minutes'`, [uname]);
        const nUser = fu.rows[0].n;
        if (nUser >= (s.fail_user_threshold || 5)) {
            risk = 'HIGH';
            reasons.push(`Sai mật khẩu ${nUser} lần trong 15 phút${fu.rows[0].ips > 1 ? ` từ ${fu.rows[0].ips} IP khác nhau` : ''}`);
            if (once('bf:' + uname, 30 * 60 * 1000)) {
                await notifyAdmins('🚨 Phát hiện dò mật khẩu',
                    `Tài khoản "${uname}" bị nhập sai mật khẩu ${nUser} lần trong 15 phút (IP gần nhất: ${ip}).`, { kind: 'BRUTE_FORCE', username: uname, ip }, s);
                if (userId) await notify({ recipient_id: userId, title: '⚠️ Có người đang thử mật khẩu tài khoản của bạn',
                    body: `Tài khoản của bạn bị nhập sai mật khẩu ${nUser} lần trong 15 phút từ IP ${ip}. Nếu không phải bạn, hãy đổi mật khẩu ngay.`,
                    link: '#my-hub', data: { kind: 'BRUTE_FORCE', ip } });
            }
        }
        // 2) Rải mật khẩu: 1 IP thử nhiều tài khoản
        const fi = await pool.query(`SELECT COUNT(DISTINCT username)::int AS users, COUNT(*)::int AS n FROM login_events
            WHERE ip = $1 AND success = false AND created_at > NOW() - INTERVAL '15 minutes'`, [ip]);
        if (fi.rows[0].users >= (s.fail_ip_users_threshold || 4)) {
            risk = 'CRITICAL';
            reasons.push(`IP ${ip} thử sai ${fi.rows[0].users} tài khoản khác nhau (${fi.rows[0].n} lần) trong 15 phút`);
            if (once('spray:' + ip, 60 * 60 * 1000)) {
                await notifyAdmins('🚨 Tấn công rải mật khẩu nhiều tài khoản',
                    `IP ${ip} đã thử đăng nhập sai vào ${fi.rows[0].users} tài khoản khác nhau trong 15 phút. Nên chặn IP này trong Trung Tâm Bảo Mật.`,
                    { kind: 'PASSWORD_SPRAY', ip }, s);
            }
        }
        if (dev.automated) { reasons.push('Đăng nhập bằng công cụ tự động (không phải trình duyệt)'); risk = maxRisk(risk, 'MEDIUM'); }
        if (reason === 'BLOCKED_IP') { reasons.push('IP nằm trong danh sách chặn'); risk = maxRisk(risk, 'HIGH'); }
        if (reasons.length) {
            await pool.query(`UPDATE login_events SET risk = $2, risk_reasons = $3, alerted = $4, status = CASE WHEN $4 THEN 'OPEN' ELSE status END WHERE id = $1`,
                [evId, risk, JSON.stringify(reasons), RISK_ORDER[risk] >= RISK_ORDER.HIGH]);
        }
    } catch (e) {
        console.error('[LOGIN-SECURITY] recordFailure:', e.message);
    }
}

/** Đăng nhập THÀNH CÔNG → đánh giá rủi ro, cảnh báo nếu bất thường */
async function recordSuccess(req, user) {
    try {
        await ensureSchema();
        const s = await getSettings();
        if (!s.enabled || !user || !user.id) return null;
        const { ip, chain } = clientIp(req);
        const ua = String(req.headers['user-agent'] || '').slice(0, 400);
        const dev = parseDevice(ua);
        const uid = parseInt(user.id, 10);
        const uname = String(user.username || '').trim().toLowerCase();
        const role = String(user.role || '').toUpperCase();
        const trusted = ipMatches(ip, s.trusted_ips);

        const hist = await pool.query(`SELECT
                (SELECT COUNT(*)::int FROM user_known_ips WHERE user_id = $1) AS known_ips,
                (SELECT COUNT(*)::int FROM user_known_ips WHERE user_id = $1 AND ip = $2) AS this_ip,
                (SELECT COUNT(*)::int FROM user_known_devices WHERE user_id = $1) AS known_devs,
                (SELECT COUNT(*)::int FROM user_known_devices WHERE user_id = $1 AND device_hash = $3) AS this_dev,
                (SELECT COUNT(*)::int FROM login_events WHERE username = $4 AND success = false AND created_at > NOW() - INTERVAL '30 minutes') AS recent_fails,
                (SELECT COUNT(DISTINCT username)::int FROM login_events WHERE ip = $2 AND success = false AND created_at > NOW() - INTERVAL '60 minutes') AS ip_spray`,
            [uid, ip, dev.device_hash, uname]);
        const h = hist.rows[0];
        const learning = h.known_ips === 0;          // lần đầu hệ thống ghi nhận tài khoản này → chỉ học, không báo động
        const isNewIp = !learning && h.this_ip === 0 && !trusted;
        const isNewDevice = h.known_devs > 0 && h.this_dev === 0;
        const reasons = [];
        let risk = 'LOW';

        if (isNewIp) { risk = 'MEDIUM'; reasons.push(`Đăng nhập từ IP mới ${ip}${isPrivateIp(ip) ? ' (mạng nội bộ)' : ''}`); }
        if (isNewDevice) { risk = maxRisk(risk, 'MEDIUM'); reasons.push(`Thiết bị/trình duyệt mới: ${dev.device}`); }
        if (isNewIp && isNewDevice) risk = maxRisk(risk, 'HIGH');
        if (h.recent_fails >= 3) { risk = maxRisk(risk, 'HIGH'); reasons.push(`Đăng nhập thành công sau ${h.recent_fails} lần sai mật khẩu`); }
        if (h.ip_spray >= 3) { risk = 'CRITICAL'; reasons.push(`IP này vừa thử sai ${h.ip_spray} tài khoản khác nhau`); }
        if ((isNewIp || isNewDevice) && s.privileged_roles.includes(role)) { risk = maxRisk(risk, 'HIGH'); reasons.push(`Tài khoản quyền cao (${role})`); }
        const hr = vnHour();
        if ((isNewIp || isNewDevice) && hr >= s.night_start && hr < s.night_end) { risk = maxRisk(risk, 'HIGH'); reasons.push(`Giờ bất thường (${hr}h)`); }
        if (dev.automated) { risk = maxRisk(risk, 'HIGH'); reasons.push('Đăng nhập bằng công cụ tự động (không phải trình duyệt)'); }

        const alerted = RISK_ORDER[risk] >= RISK_ORDER.MEDIUM;
        const ins = await pool.query(`INSERT INTO login_events (user_id, username, success, reason, ip, ip_chain, user_agent, device, device_hash,
                is_new_ip, is_new_device, risk, risk_reasons, alerted, status)
            VALUES ($1, $2, true, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
            [uid, uname, learning ? 'FIRST_SEEN' : 'OK', ip, chain, ua, dev.device, dev.device_hash, isNewIp, isNewDevice, risk,
             JSON.stringify(reasons), alerted, alerted ? 'OPEN' : 'NONE']);
        const evId = ins.rows[0].id;

        await pool.query(`INSERT INTO user_known_ips (user_id, ip) VALUES ($1, $2)
            ON CONFLICT (user_id, ip) DO UPDATE SET last_seen = NOW(), hits = user_known_ips.hits + 1`, [uid, ip]);
        await pool.query(`INSERT INTO user_known_devices (user_id, device_hash, device) VALUES ($1, $2, $3)
            ON CONFLICT (user_id, device_hash) DO UPDATE SET last_seen = NOW(), hits = user_known_devices.hits + 1`, [uid, dev.device_hash, dev.device]);

        if (alerted) {
            const when = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');
            if (s.notify_user_new_ip || RISK_ORDER[risk] >= RISK_ORDER.HIGH) {
                await notify({ recipient_id: uid, title: RISK_ORDER[risk] >= RISK_ORDER.HIGH ? '🚨 Đăng nhập bất thường vào tài khoản của bạn' : '🔐 Đăng nhập từ nơi mới',
                    body: `${when} · ${dev.device} · IP ${ip}. ${reasons.join('; ')}. Nếu KHÔNG phải bạn: vào Trang Cá Nhân → Bảo mật → bấm "Không phải tôi".`,
                    link: '#my-hub', data: { kind: 'NEW_LOGIN', event_id: evId, ip, risk } });
            }
            if (RISK_ORDER[risk] >= RISK_ORDER.HIGH) {
                await notifyAdmins(`🚨 Cảnh báo đăng nhập ${risk === 'CRITICAL' ? 'NGUY HIỂM' : 'rủi ro cao'}: ${user.full_name || uname}`,
                    `${uname} (${role}) · ${dev.device} · IP ${ip} · ${when}. ${reasons.join('; ')}.`, { kind: 'RISKY_LOGIN', event_id: evId, user_id: uid, ip, risk }, s);
            }
        }
        return { id: evId, risk, reasons, isNewIp, isNewDevice };
    } catch (e) {
        console.error('[LOGIN-SECURITY] recordSuccess:', e.message);
        return null;
    }
}

// ------------------------------------------------------------------ thu hồi phiên
async function revokeAllSessions(userId) {
    await ensureSchema();
    await pool.query(`UPDATE users SET tokens_valid_after = NOW() WHERE id = $1`, [parseInt(userId, 10)]);
    try { require('../middlewares/auth.middleware').clearAccountCache(userId); } catch (e) {}
}

module.exports = {
    ensureSchema, getSettings, saveSettings, clientIp, parseDevice, ipMatches, isIpBlocked,
    recordFailure, recordSuccess, revokeAllSessions, notifyAdmins, ADMIN_ROLES, RISK_ORDER
};
