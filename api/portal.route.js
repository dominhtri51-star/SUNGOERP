/**
 * SUNGO – Cổng khách hàng (portal) – bản bảo mật có ĐĂNG KÝ + NHÂN VIÊN DUYỆT TAY
 *
 * Luồng tài khoản:
 *  1. Khách tự đăng ký (form hoặc Google) → vào bảng portal_registrations, CHƯA vào CRM,
 *     chưa thấy giá sỉ, chưa thấy đơn hàng.
 *  2. Nhân viên mở phân hệ "Duyệt Tài Khoản Portal" trong ERP, gọi xác minh đúng SĐT,
 *     rồi GẮN vào hồ sơ CRM có sẵn hoặc TẠO khách mới trong CRM, chọn hạng giá.
 *  3. Khách đăng nhập bằng SĐT/Email + mật khẩu đã tự đặt lúc đăng ký (hoặc Google).
 *  Khách CRM có sẵn chưa từng đăng ký: nhân viên tạo "link đặt mật khẩu" gửi qua Zalo.
 *
 *  - Chỉ customers.portal_status = 'active' mới đăng nhập được.
 *  - Google: kiểm tra chữ ký token thật + email đã xác minh.
 *  - Đơn hàng: chỉ xem / huỷ đơn của chính mình theo customer_id.
 *  - Hạng giá đọc từ DB mỗi lần gọi; ghi nợ hạn mức khoá dòng trong transaction.
 *  - Token portal ký bằng PORTAL_JWT_SECRET riêng, audience 'sungo-portal'.
 *
 * Cấu trúc DB tự tạo khi khởi động: services/portalSchema.service.js
 * Biến môi trường: PORTAL_JWT_SECRET (≥ 32 ký tự ngẫu nhiên), GOOGLE_CLIENT_ID
 */
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const pool = require('../config/database');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const { ensurePortalSchema } = require('../services/portalSchema.service');

// Tạo cấu trúc DB khi khởi động; mọi request portal chờ bước này xong
ensurePortalSchema().catch(() => {});
router.use((req, res, next) => {
    ensurePortalSchema().then(() => next(), () => res.status(503).json({ success: false, message: 'Hệ thống đang khởi động, vui lòng thử lại sau ít giây.' }));
});

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '812216379673-s3i99t7igtt9gs2ghhr5bijm0pnuk1o8.apps.googleusercontent.com';
const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

// ---------------------------------------------------------------------------
// Khoá ký token portal
// ---------------------------------------------------------------------------
const OLD_LEAKED_SECRET = 'SUNGO_ERP_JWT_SUPER_SECRET_KEY_2026_@#!$';
const PORTAL_JWT_SECRET = (() => {
    const s = process.env.PORTAL_JWT_SECRET;
    if (s && s.length >= 32 && s !== OLD_LEAKED_SECRET) return s;
    console.error(
        '[PORTAL] ⚠️ Chưa đặt PORTAL_JWT_SECRET (hoặc quá ngắn). Đang dùng khoá ngẫu nhiên tạm thời: ' +
        'khách sẽ bị đăng xuất mỗi khi server khởi động lại. Hãy đặt biến môi trường này!'
    );
    return crypto.randomBytes(48).toString('hex');
})();
const PORTAL_JWT_AUDIENCE = 'sungo-portal';
const JWT_EXPIRES_IN = '30d';

const PORTAL_PUBLIC_URL = (process.env.PORTAL_PUBLIC_URL || 'https://app.sungo.vn').replace(/\/+$/, '');
const HOTLINE = '0988.762.435';

const TIER_NAMES = {
    1: 'Khách Lẻ',
    2: 'Đại Lý / Khách Sỉ',
    3: 'Đại Lý Cấp 1',
    4: 'Đại Lý VIP',
    5: 'Nhà Phân Phối',
    6: 'Đối Tác Chiến Lược'
};

const BANK_INFO = {
    bank_id: 'TCB',
    bank_name: 'Techcombank (Ngân hàng TMCP Kỹ thương Việt Nam)',
    account_number: '19134128005010',
    account_name: 'CONG TY TNHH DIEN MAT TROI SUNGO',
    hotline: '0979 888 999 - 0988 762 435'
};

// Hạng giá: giống CRM → COALESCE(tier, vip_level, 1)
const CUSTOMER_COLS = `id, customer_code, full_name, name, phone, email, address,
    COALESCE(tier, vip_level, 1) AS tier, debt_limit, current_debt, portal_status, portal_token_version`;

// Hash giả để so sánh khi không tìm thấy tài khoản (thời gian phản hồi như nhau)
const DUMMY_HASH = bcrypt.hashSync('sungo-dummy-password-' + crypto.randomBytes(8).toString('hex'), 10);

// ---------------------------------------------------------------------------
// Tiện ích chung
// ---------------------------------------------------------------------------
class HttpError extends Error {
    constructor(status, message, extra = {}) {
        super(message);
        this.status = status;
        this.extra = extra;
    }
}

// Gồm cả dải IP proxy/LB của Google (35.191.x, 130.211.0-3.x) để không nhầm proxy là khách
const PRIVATE_IP = /^(10\.|127\.|169\.254\.|35\.191\.|130\.211\.[0-3]\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::1$|fc|fd|fe80:)/i;

/**
 * IP thật của khách khi chạy sau proxy (Cloud Run / Render / Nginx).
 * Lấy địa chỉ công khai nằm NGOÀI CÙNG BÊN PHẢI trong X-Forwarded-For: phần này do proxy
 * của nhà cung cấp thêm vào nên khách không giả được (khách chỉ chèn được ở bên trái).
 */
function clientIp(req) {
    const xff = String(req.headers['x-forwarded-for'] || '');
    if (xff) {
        const parts = xff.split(',').map(s => s.trim().replace(/^::ffff:/, '')).filter(Boolean);
        for (let i = parts.length - 1; i >= 0; i--) {
            if (!PRIVATE_IP.test(parts[i])) return parts[i];
        }
    }
    return String(req.ip || (req.socket && req.socket.remoteAddress) || 'unknown').replace(/^::ffff:/, '');
}

// Giới hạn số lần gọi trong bộ nhớ (đủ dùng khi chạy 1 instance;
// nếu chạy nhiều instance Cloud Run, mỗi instance đếm riêng — vẫn có tác dụng giảm dò mật khẩu).
const rlBuckets = new Map();
function rateLimit(key, max, windowMs) {
    const now = Date.now();
    let b = rlBuckets.get(key);
    if (!b || b.reset < now) {
        b = { count: 0, reset: now + windowMs };
        rlBuckets.set(key, b);
    }
    b.count++;
    if (rlBuckets.size > 20000) {
        for (const [k, v] of rlBuckets) if (v.reset < now) rlBuckets.delete(k);
    }
    return b.count <= max;
}

/** Trả về các dạng SĐT có thể có trong DB: 0xxxxxxxxx và 84xxxxxxxxx (chỉ chữ số) */
function phoneVariants(input) {
    const digits = String(input || '').replace(/\D/g, '');
    if (!digits) return [];
    const set = new Set([digits]);
    if (digits.startsWith('84') && digits.length >= 11) set.add('0' + digits.slice(2));
    if (digits.startsWith('0') && digits.length >= 10) set.add('84' + digits.slice(1));
    return [...set];
}

function cleanPhone(phone) {
    if (!phone) return '';
    return String(phone).replace(/[^\d+]/g, '').slice(0, 20);
}

function str(v, max = 255) {
    return String(v == null ? '' : v).trim().slice(0, max);
}

function sha256(s) {
    return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function customerDto(c) {
    const tier = Number(c.tier) || 1;
    return {
        id: c.id,
        customer_code: c.customer_code,
        full_name: c.full_name || c.name,
        phone: c.phone || '',
        email: c.email || '',
        address: c.address || '',
        tier,
        tier_name: TIER_NAMES[tier] || 'Khách Hàng',
        debt_limit: Number(c.debt_limit) || 0,
        current_debt: Number(c.current_debt) || 0
    };
}

function signPortalToken(c) {
    return jwt.sign(
        { id: c.id, type: 'customer', tv: Number(c.portal_token_version) || 1 },
        PORTAL_JWT_SECRET,
        { expiresIn: JWT_EXPIRES_IN, audience: PORTAL_JWT_AUDIENCE, algorithm: 'HS256' }
    );
}

/**
 * Đọc token → nạp khách hàng từ DB. Chỉ trả về khi tài khoản đang 'active'
 * và token chưa bị thu hồi (portal_token_version khớp).
 */
async function loadPortalCustomer(req) {
    const authHeader = req.headers['authorization'] || '';
    if (!authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice(7).trim();
    if (!token) return null;

    let decoded;
    try {
        decoded = jwt.verify(token, PORTAL_JWT_SECRET, { audience: PORTAL_JWT_AUDIENCE, algorithms: ['HS256'] });
    } catch (e) {
        return null;
    }
    if (!decoded || decoded.type !== 'customer' || !decoded.id) return null;

    const r = await pool.query(`SELECT ${CUSTOMER_COLS} FROM customers WHERE id = $1`, [decoded.id]);
    const c = r.rows[0];
    if (!c) return null;
    if (c.portal_status !== 'active') return null;
    if ((Number(c.portal_token_version) || 1) !== Number(decoded.tv)) return null;
    return c;
}

/** Middleware: bắt buộc đăng nhập bằng tài khoản đang hoạt động */
async function requireCustomer(req, res, next) {
    try {
        const c = await loadPortalCustomer(req);
        if (!c) {
            return res.status(401).json({
                success: false,
                error: 'UNAUTHORIZED',
                message: 'Vui lòng đăng nhập tài khoản để thực hiện thao tác này!'
            });
        }
        req.customer = c;
        next();
    } catch (err) {
        next(err);
    }
}

function sendError(res, err, logLabel) {
    if (err instanceof HttpError) {
        return res.status(err.status).json({ success: false, message: err.message, ...err.extra });
    }
    console.error(logLabel, err);
    // Không trả err.message ra ngoài để tránh lộ cấu trúc DB
    return res.status(500).json({ success: false, message: 'Lỗi máy chủ, vui lòng thử lại sau ít phút.' });
}

function notifyStaff(payload) {
    try {
        const notificationService = require('../services/notification.service');
        notificationService.createNotification(payload);
    } catch (e) {
        console.warn('Portal notification warning:', e.message);
    }
}

async function auditLog(customerId, action, detail, req, registrationId = null) {
    try {
        await pool.query(
            `INSERT INTO portal_audit_log (customer_id, registration_id, actor_type, action, detail, ip)
             VALUES ($1, $2, 'customer', $3, $4, $5)`,
            [customerId || null, registrationId || null, action, detail ? JSON.stringify(detail) : null, req ? clientIp(req) : null]
        );
    } catch (e) {
        // Không làm hỏng luồng chính nếu ghi log lỗi
    }
}

const STAFF_REVIEW_ROLES = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE_ADMIN', 'TRUONG_PHONG_KD', 'SALE_LEAD'];

/** Báo cho nhân viên có quyền duyệt (chuông thông báo ERP), mở thẳng phân hệ duyệt */
function notifyNewRegistration(reg) {
    notifyStaff({
        type: 'PORTAL_SIGNUP',
        title: `🔐 Yêu cầu mở tài khoản Portal: ${reg.full_name || reg.email || reg.phone || 'Khách mới'}`,
        body: `${reg.shop_name ? reg.shop_name + ' • ' : ''}${reg.phone || ''}${reg.email ? ' • ' + reg.email : ''}${reg.province ? ' • ' + reg.province : ''} — cần gọi xác minh & duyệt.`,
        link: '#portal-accounts',
        sender_id: null,
        sender_name: 'Cổng Khách Hàng',
        target_roles: STAFF_REVIEW_ROLES,
        data: { registration_id: reg.id, source: reg.source }
    });
}

// ==========================================
// 1. XÁC THỰC
let getPortalConfigFromDb = null;
try { ({ getPortalConfigFromDb } = require('./portal-settings.route')); } catch(e) {}

/** GET /api/portal/auth/config & GET /api/portal/config */
router.get(['/auth/config', '/config'], async (req, res) => {
    let portalConfig = {};
    if (getPortalConfigFromDb) {
        try { portalConfig = await getPortalConfigFromDb(); } catch(e) {}
    }
    return res.json({
        success: true,
        google_client_id: GOOGLE_CLIENT_ID,
        portal_config: portalConfig
    });
});

/**
 * Lấy thông tin Google đã được KIỂM TRA (chữ ký, audience, email đã xác minh).
 * Nhận ID token (credential) hoặc access token của đúng Client ID này.
 */
async function getVerifiedGoogleProfile(body) {
    const credential = body && body.credential;
    const accessToken = body && (body.access_token || body.token);

    if (credential) {
        let p;
        try {
            const ticket = await googleClient.verifyIdToken({ idToken: String(credential), audience: GOOGLE_CLIENT_ID });
            p = ticket.getPayload();
        } catch (e) {
            throw new HttpError(401, 'Xác thực Google không hợp lệ, vui lòng thử lại.');
        }
        return { sub: p.sub, email: p.email, email_verified: p.email_verified === true, name: p.name, picture: p.picture };
    }

    if (accessToken) {
        // tokeninfo cho biết token được cấp cho ứng dụng nào (aud/azp) → chặn token của app khác
        const infoRes = await fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(String(accessToken)));
        if (!infoRes.ok) throw new HttpError(401, 'Xác thực Google không hợp lệ, vui lòng thử lại.');
        const info = await infoRes.json();
        if (info.aud !== GOOGLE_CLIENT_ID && info.azp !== GOOGLE_CLIENT_ID) {
            throw new HttpError(401, 'Xác thực Google không hợp lệ, vui lòng thử lại.');
        }
        let profile = {};
        try {
            const u = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
                headers: { Authorization: `Bearer ${accessToken}` }
            });
            if (u.ok) profile = await u.json();
        } catch (e) { /* tên hiển thị không bắt buộc */ }
        return {
            sub: info.sub,
            email: info.email,
            email_verified: info.email_verified === true || info.email_verified === 'true',
            name: profile.name,
            picture: profile.picture
        };
    }

    throw new HttpError(400, 'Thiếu thông tin xác thực Google!');
}

const PENDING_MESSAGE =
    'SUNGO đã nhận yêu cầu mở tài khoản của Quý khách. Nhân viên sẽ GỌI ĐIỆN XÁC MINH trong giờ làm việc ' +
    `(8:00 – 17:30, Thứ 2 – Thứ 7). Sau khi được duyệt, Quý khách đăng nhập để xem giá sỉ. Cần gấp vui lòng gọi ${HOTLINE}.`;
const PENDING_LOGIN_MESSAGE =
    `Tài khoản của Quý khách đang chờ SUNGO xác minh. Nhân viên sẽ gọi điện trong giờ làm việc; cần gấp vui lòng gọi ${HOTLINE}.`;
const DENIED_MESSAGE =
    `Tài khoản chưa được cấp quyền truy cập cổng giá sỉ. Vui lòng liên hệ Hotline SUNGO ${HOTLINE}.`;
const LOCKED_MESSAGE =
    `Tài khoản đang bị tạm khoá. Vui lòng liên hệ Hotline SUNGO ${HOTLINE}.`;

/** Gợi ý hồ sơ CRM có thể là của người đăng ký (theo SĐT hoặc email) — chỉ để nhân viên tham khảo */
async function findSuggestedCustomer(phoneDigitsList, emailLower) {
    const r = await pool.query(
        `SELECT id FROM customers
         WHERE (cardinality($1::text[]) > 0 AND regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') = ANY($1::text[]))
            OR ($2 <> '' AND email IS NOT NULL AND LOWER(email) = $2)
         ORDER BY (portal_status = 'active') DESC, id ASC
         LIMIT 1`,
        [phoneDigitsList || [], emailLower || '']
    );
    return r.rows[0] ? r.rows[0].id : null;
}

/** POST /api/portal/auth/google */
router.post('/auth/google', async (req, res) => {
    try {
        if (!rateLimit('google:' + clientIp(req), 30, 15 * 60 * 1000)) {
            throw new HttpError(429, 'Thao tác quá nhiều lần, vui lòng thử lại sau ít phút.');
        }

        const g = await getVerifiedGoogleProfile(req.body);
        if (!g.sub || !g.email) throw new HttpError(401, 'Không lấy được thông tin tài khoản Google.');
        if (!g.email_verified) throw new HttpError(401, 'Email Google chưa được xác minh, không thể dùng để đăng nhập.');

        const email = String(g.email).toLowerCase().trim();
        const displayName = str(g.name, 150) || email.split('@')[0];

        // 1) Khách CRM đã liên kết đúng tài khoản Google này
        const byGoogle = await pool.query(`SELECT ${CUSTOMER_COLS} FROM customers WHERE google_id = $1 LIMIT 1`, [g.sub]);
        if (byGoogle.rows[0]) {
            const c = byGoogle.rows[0];
            if (c.portal_status === 'active') return loginSuccess(res, req, c, 'google');
            if (c.portal_status === 'locked') throw new HttpError(403, LOCKED_MESSAGE);
        }

        // 2) Khách CRM đang được dùng portal, có email này (do nhân viên nhập) nhưng chưa liên kết Google
        const byEmail = await pool.query(
            `SELECT ${CUSTOMER_COLS}, google_id FROM customers
             WHERE portal_status = 'active' AND email IS NOT NULL AND email <> '' AND LOWER(email) = $1
             LIMIT 5`,
            [email]
        );
        const free = byEmail.rows.filter(r => !r.google_id);
        if (free.length === 1) {
            await pool.query(`UPDATE customers SET google_id = $1 WHERE id = $2 AND google_id IS NULL`, [g.sub, free[0].id]);
            await auditLog(free[0].id, 'google_linked', { email }, req);
            return loginSuccess(res, req, free[0], 'google');
        }
        if (free.length > 1) {
            throw new HttpError(409, `Email này đang gắn với nhiều hồ sơ khách hàng. Vui lòng liên hệ ${HOTLINE} để được hỗ trợ.`);
        }

        // 3) Đã có hồ sơ liên kết google trước đó nhưng chưa active
        const existingGoogle = await pool.query(
            `SELECT ${CUSTOMER_COLS} FROM customers WHERE google_id = $1 LIMIT 1`,
            [g.sub]
        );
        if (existingGoogle.rows[0]) {
            const c = existingGoogle.rows[0];
            if (c.portal_status === 'locked') throw new HttpError(403, LOCKED_MESSAGE);
            await pool.query(`UPDATE customers SET portal_status = 'active', tier = GREATEST(COALESCE(tier, 1), 2), vip_level = GREATEST(COALESCE(vip_level, 1), 2) WHERE id = $1`, [c.id]);
            const updated = await pool.query(`SELECT ${CUSTOMER_COLS} FROM customers WHERE id = $1`, [c.id]);
            return loginSuccess(res, req, updated.rows[0], 'google');
        }

        // 4) Tạo khách hàng mới qua Google — CẤP NGAY MỨC GIÁ SỈ ĐẠI LÝ (CẤP 2) & ĐĂNG NHẬP NGAY
        if (!rateLimit('register:' + clientIp(req), 10, 60 * 60 * 1000)) {
            throw new HttpError(429, 'Bạn đã gửi quá nhiều yêu cầu, vui lòng thử lại sau.');
        }

        const customerCode = 'KH' + Date.now().toString().slice(-6) + crypto.randomInt(100, 999);
        const insCust = await pool.query(
            `INSERT INTO customers
             (customer_code, name, full_name, email, tier, vip_level, debt_limit, portal_status, google_id, portal_token_version)
             VALUES ($1, $2, $2, $3, 2, 2, 0, 'active', $4, 1)
             RETURNING ${CUSTOMER_COLS}`,
            [customerCode, displayName, email, g.sub]
        );
        const newCust = insCust.rows[0];

        const ins = await pool.query(
            `INSERT INTO portal_registrations (source, full_name, email, google_id, status, customer_id, suggested_customer_id, ip)
             VALUES ('google', $1, $2, $3, 'pending', $4, $4, $5)
             RETURNING id, source, full_name, email, phone, shop_name, province`,
            [displayName, email, g.sub, newCust.id, clientIp(req)]
        );
        await auditLog(newCust.id, 'register_active_tier2_google', { via: 'google', email, tier: 2 }, req, ins.rows[0].id);

        notifyStaff({
            type: 'PORTAL_SIGNUP',
            title: `⭐ Khách Google mới đăng ký: ${displayName}`,
            body: `${email} (Đã nhận Cấp 2 Đại Lý) — cần kiểm tra & gắn CRM / nâng hạng giá.`,
            link: '#portal-accounts',
            sender_id: null,
            sender_name: 'Cổng Khách Hàng',
            target_roles: STAFF_REVIEW_ROLES,
            data: { registration_id: ins.rows[0].id, customer_id: newCust.id, source: 'google' }
        });

        return loginSuccess(res, req, newCust, 'google');
    } catch (err) {
        return sendError(res, err, 'Portal Google Auth Error:');
    }
});

async function loginSuccess(res, req, c, provider) {
    await pool.query(
        `UPDATE customers SET portal_failed_logins = 0, portal_locked_until = NULL, portal_last_login_at = NOW() WHERE id = $1`,
        [c.id]
    );
    await auditLog(c.id, 'login_ok', { provider }, req);
    const dto = customerDto(c);
    return res.json({
        success: true,
        message: 'Đăng nhập thành công! Chào mừng ' + dto.full_name,
        token: signPortalToken(c),
        customer: dto
    });
}

/** Chuẩn hoá SĐT Việt Nam về dạng 0xxxxxxxxx; trả '' nếu không hợp lệ */
function normalizeVnPhone(input) {
    let d = String(input || '').replace(/\D/g, '');
    if (d.startsWith('84') && d.length === 11) d = '0' + d.slice(2);
    return /^0\d{9}$/.test(d) ? d : '';
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Khách tự đăng ký → yêu cầu CHỜ DUYỆT (chưa vào CRM, chưa có quyền gì)
 * POST /api/portal/auth/register
 */
router.post('/auth/register', async (req, res) => {
    try {
        const b = req.body || {};
        const fullName = str(b.full_name, 150);
        const shopName = str(b.shop_name, 200);
        const phone = normalizeVnPhone(b.phone);
        const email = str(b.email, 255).toLowerCase();
        const province = str(b.province, 100);
        const taxCode = str(b.tax_code, 30);
        const note = str(b.note, 500);
        const password = String(b.password || '');

        if (fullName.length < 2) throw new HttpError(400, 'Vui lòng nhập họ tên người liên hệ.');
        if (!phone) throw new HttpError(400, 'Số điện thoại không hợp lệ (cần 10 số, ví dụ 0901234567).');
        if (email && !EMAIL_RE.test(email)) throw new HttpError(400, 'Email không hợp lệ.');
        if (!province) throw new HttpError(400, 'Vui lòng nhập Tỉnh / Thành phố.');
        if (password.length < 8 || password.length > 200) throw new HttpError(400, 'Mật khẩu phải có ít nhất 8 ký tự.');

        if (!rateLimit('register:' + clientIp(req), 5, 60 * 60 * 1000)) {
            throw new HttpError(429, 'Bạn đã gửi quá nhiều yêu cầu, vui lòng thử lại sau.');
        }

        const dup = await pool.query(
            `SELECT COUNT(*)::int AS n FROM portal_registrations WHERE phone_digits = $1 AND status = 'pending'`,
            [phone]
        );
        if (dup.rows[0].n >= 3) {
            throw new HttpError(429, `Số điện thoại này đã có yêu cầu đang chờ duyệt. Nhân viên SUNGO sẽ sớm liên hệ, cần gấp vui lòng gọi ${HOTLINE}.`);
        }

        const variants = phoneVariants(phone);
        const hash = await bcrypt.hash(password, 10);

        // 1. Kiểm tra xem SĐT này đã có trong bảng customers (CRM) chưa
        const existing = await pool.query(
            `SELECT ${CUSTOMER_COLS}, password_hash
             FROM customers
             WHERE regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') = ANY($1::text[])
             ORDER BY id ASC LIMIT 5`,
            [variants]
        );

        let customerRow = null;

        if (existing.rows.length > 0) {
            const locked = existing.rows.find(c => c.portal_status === 'locked');
            if (locked) {
                throw new HttpError(403, `Tài khoản liên kết với số điện thoại này đang bị tạm khoá. Vui lòng liên hệ Hotline SUNGO: ${HOTLINE}.`);
            }

            // Đã có hồ sơ CRM: Cập nhật mật khẩu, kích hoạt portal và nâng hạng giá lên ít nhất Cấp 2
            const target = existing.rows[0];
            const updated = await pool.query(
                `UPDATE customers SET
                    portal_status = 'active',
                    password_hash = $1,
                    password_set_at = NOW(),
                    tier = GREATEST(COALESCE(tier, 1), 2),
                    vip_level = GREATEST(COALESCE(vip_level, 1), 2),
                    full_name = COALESCE(NULLIF(full_name, ''), $2),
                    name = COALESCE(NULLIF(name, ''), $2),
                    address = COALESCE(NULLIF(address, ''), $3),
                    vat_taxcode = COALESCE(NULLIF(vat_taxcode, ''), $4),
                    nickname = COALESCE(NULLIF(nickname, ''), $5),
                    email = COALESCE(NULLIF(email, ''), $6),
                    portal_failed_logins = 0,
                    portal_locked_until = NULL,
                    portal_token_version = portal_token_version + 1
                 WHERE id = $7
                 RETURNING ${CUSTOMER_COLS}`,
                [hash, fullName, province, taxCode || null, shopName || null, email || null, target.id]
            );
            customerRow = updated.rows[0];
        } else {
            // Khách hoàn toàn mới: Tạo ngay hồ sơ trong customers với tier = 2 (Đại Lý / Khách Sỉ)
            const customerCode = 'KH' + Date.now().toString().slice(-6) + crypto.randomInt(100, 999);
            const insCust = await pool.query(
                `INSERT INTO customers
                 (customer_code, name, full_name, phone, address, nickname, vat_taxcode, email,
                  tier, vip_level, debt_limit, portal_status, password_hash, password_set_at, portal_token_version)
                 VALUES ($1, $2, $2, $3, $4, $5, $6, NULLIF($7, ''),
                         2, 2, 0, 'active', $8, NOW(), 1)
                 RETURNING ${CUSTOMER_COLS}`,
                [customerCode, fullName, phone, province, shopName || null, taxCode || null, email, hash]
            );
            customerRow = insCust.rows[0];
        }

        // 2. Ghi nhận yêu cầu vào portal_registrations để nhân viên CRM thấy trong module Duyệt Tài Khoản Portal
        // (để lọc khách, duyệt nâng hạng giá lên Cấp 3, 4, 5, 6 và gắn CRM chuẩn)
        const insReg = await pool.query(
            `INSERT INTO portal_registrations
             (source, full_name, shop_name, phone, phone_digits, email, province, tax_code, note, password_hash, status, customer_id, suggested_customer_id, ip)
             VALUES ('form', $1, $2, $3, $3, NULLIF($4, ''), $5, NULLIF($6, ''), NULLIF($7, ''), $8, 'pending', $9, $9, $10)
             RETURNING id, source, full_name, shop_name, phone, email, province`,
            [fullName, shopName || null, phone, email, province, taxCode, note, hash, customerRow.id, clientIp(req)]
        );

        await auditLog(customerRow.id, 'register_active_tier2', { via: 'form', phone, tier: 2 }, req, insReg.rows[0].id);

        // 3. Báo chuông thông báo ERP cho nhân viên bán hàng / Admin
        notifyStaff({
            type: 'PORTAL_SIGNUP',
            title: `⭐ Đại lý mới đăng ký: ${customerRow.full_name || phone}`,
            body: `${shopName ? shopName + ' • ' : ''}${phone}${province ? ' • ' + province : ''} (Đã nhận Cấp 2 Đại Lý) — cần kiểm tra & gắn CRM / nâng hạng giá.`,
            link: '#portal-accounts',
            sender_id: null,
            sender_name: 'Cổng Khách Hàng',
            target_roles: STAFF_REVIEW_ROLES,
            data: { registration_id: insReg.rows[0].id, customer_id: customerRow.id, source: 'form' }
        });

        // 4. Kích hoạt và tự động đăng nhập luôn với Mức Giá Sỉ Cấp 2!
        return loginSuccess(res, req, customerRow, 'register');
    } catch (err) {
        return sendError(res, err, 'Portal Register Error:');
    }
});

const LOGIN_FAIL_MESSAGE = 'Số điện thoại/Email hoặc mật khẩu không đúng.';

/**
 * Đăng nhập bằng SĐT/Email + mật khẩu
 * POST /api/portal/auth/login
 */
router.post('/auth/login', async (req, res) => {
    try {
        if (!rateLimit('login:' + clientIp(req), 20, 15 * 60 * 1000)) {
            throw new HttpError(429, 'Đăng nhập sai quá nhiều lần, vui lòng thử lại sau 15 phút.');
        }

        const { identifier, phone, email } = req.body || {};
        const loginStr = str(identifier || phone || email, 120);
        const password = String((req.body && req.body.password) || '');
        if (!loginStr) throw new HttpError(400, 'Vui lòng nhập Email hoặc Số điện thoại!');
        if (!password) throw new HttpError(400, 'Vui lòng nhập mật khẩu!');
        if (password.length > 200) throw new HttpError(400, LOGIN_FAIL_MESSAGE);

        const isEmail = loginStr.includes('@');
        const emailLower = isEmail ? loginStr.toLowerCase() : '';
        const variants = isEmail ? [] : phoneVariants(loginStr);

        let rows = [];
        if (isEmail) {
            const r = await pool.query(
                `SELECT ${CUSTOMER_COLS}, password_hash, portal_locked_until
                 FROM customers
                 WHERE portal_status = 'active' AND email IS NOT NULL AND LOWER(email) = $1
                 LIMIT 5`,
                [emailLower]
            );
            rows = r.rows;
        } else if (variants.length > 0) {
            const r = await pool.query(
                `SELECT ${CUSTOMER_COLS}, password_hash, portal_locked_until
                 FROM customers
                 WHERE portal_status = 'active'
                   AND regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') = ANY($1::text[])
                 LIMIT 5`,
                [variants]
            );
            rows = r.rows;
        }

        if (rows.length === 0) {
            // Có thể khách đã đăng ký và đang chờ duyệt → báo rõ (chỉ khi mật khẩu đúng)
            const regs = await pool.query(
                `SELECT id, password_hash FROM portal_registrations
                 WHERE status = 'pending' AND password_hash IS NOT NULL
                   AND ((cardinality($1::text[]) > 0 AND phone_digits = ANY($1::text[])) OR ($2 <> '' AND LOWER(email) = $2))
                 ORDER BY id DESC LIMIT 3`,
                [variants, emailLower]
            );
            for (const r of regs.rows) {
                if (await bcrypt.compare(password, r.password_hash)) {
                    throw new HttpError(403, PENDING_LOGIN_MESSAGE, { pending: true });
                }
            }
            if (regs.rows.length === 0) await bcrypt.compare(password, DUMMY_HASH);
            throw new HttpError(401, LOGIN_FAIL_MESSAGE);
        }

        const now = Date.now();
        if (rows.every(r => r.portal_locked_until && new Date(r.portal_locked_until).getTime() > now)) {
            throw new HttpError(429, 'Đăng nhập sai quá nhiều lần, vui lòng thử lại sau 15 phút.');
        }

        const withPassword = rows.filter(r => r.password_hash);
        if (withPassword.length === 0) {
            throw new HttpError(401, `Tài khoản chưa có mật khẩu. Quý khách đăng nhập bằng Google, hoặc liên hệ ${HOTLINE} để nhận link đặt mật khẩu qua Zalo.`, { error: 'ACCOUNT_NOT_ACTIVATED' });
        }

        // Một SĐT có thể trùng nhiều hồ sơ: chỉ chấp nhận khi đúng 1 hồ sơ khớp mật khẩu
        const matched = [];
        for (const r of withPassword) {
            if (r.portal_locked_until && new Date(r.portal_locked_until).getTime() > now) continue;
            if (await bcrypt.compare(password, r.password_hash)) matched.push(r);
        }

        if (matched.length !== 1) {
            const ids = withPassword.map(r => r.id);
            await pool.query(
                `UPDATE customers
                 SET portal_failed_logins = portal_failed_logins + 1,
                     portal_locked_until = CASE WHEN portal_failed_logins + 1 >= 5
                                                THEN NOW() + INTERVAL '15 minutes'
                                                ELSE portal_locked_until END
                 WHERE id = ANY($1::int[])`,
                [ids]
            );
            await auditLog(ids[0], 'login_fail', { identifier: loginStr }, req);
            throw new HttpError(401, LOGIN_FAIL_MESSAGE);
        }

        return loginSuccess(res, req, matched[0], 'password');
    } catch (err) {
        return sendError(res, err, 'Portal Login Error:');
    }
});

/**
 * Kích hoạt / đặt lại mật khẩu bằng link nhân viên gửi
 * POST /api/portal/auth/activate  { token, password }
 */
router.post('/auth/activate', async (req, res) => {
    const client = await pool.connect();
    let inTx = false;
    try {
        if (!rateLimit('activate:' + clientIp(req), 20, 15 * 60 * 1000)) {
            throw new HttpError(429, 'Thao tác quá nhiều lần, vui lòng thử lại sau ít phút.');
        }
        const rawToken = str(req.body && req.body.token, 200);
        const password = String((req.body && req.body.password) || '');
        if (!rawToken) throw new HttpError(400, 'Link kích hoạt không hợp lệ.');
        if (password.length < 8 || password.length > 200) {
            throw new HttpError(400, 'Mật khẩu phải có ít nhất 8 ký tự.');
        }

        await client.query('BEGIN');
        inTx = true;
        const t = await client.query(
            `SELECT t.id, t.customer_id, t.expires_at, t.used_at, c.portal_status
             FROM portal_tokens t
             JOIN customers c ON c.id = t.customer_id
             WHERE t.token_hash = $1
             FOR UPDATE OF t`,
            [sha256(rawToken)]
        );
        const row = t.rows[0];
        if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now()) {
            throw new HttpError(400, `Link kích hoạt đã hết hạn hoặc đã được dùng. Vui lòng liên hệ ${HOTLINE} để nhận link mới.`);
        }
        if (row.portal_status !== 'active') {
            throw new HttpError(403, DENIED_MESSAGE);
        }

        const hash = await bcrypt.hash(password, 10);
        const upd = await client.query(
            `UPDATE customers
             SET password_hash = $1,
                 password_set_at = NOW(),
                 portal_token_version = portal_token_version + 1,
                 portal_failed_logins = 0,
                 portal_locked_until = NULL
             WHERE id = $2
             RETURNING ${CUSTOMER_COLS}`,
            [hash, row.customer_id]
        );
        // Huỷ link này và mọi link khác còn hiệu lực của cùng khách
        await client.query(
            `UPDATE portal_tokens SET used_at = NOW() WHERE customer_id = $1 AND used_at IS NULL`,
            [row.customer_id]
        );
        await client.query('COMMIT');
        inTx = false;

        await auditLog(row.customer_id, 'password_set', null, req);
        const c = upd.rows[0];
        return res.json({
            success: true,
            message: 'Đặt mật khẩu thành công! Quý khách đã được đăng nhập.',
            token: signPortalToken(c),
            customer: customerDto(c)
        });
    } catch (err) {
        if (inTx) await client.query('ROLLBACK').catch(() => {});
        return sendError(res, err, 'Portal Activate Error:');
    } finally {
        client.release();
    }
});

/** GET /api/portal/auth/me */
router.get('/auth/me', requireCustomer, (req, res) => {
    return res.json({ success: true, customer: customerDto(req.customer) });
});

/** PUT /api/portal/auth/profile — chỉ cho sửa tên & địa chỉ giao hàng */
router.put('/auth/profile', requireCustomer, async (req, res) => {
    try {
        const r = await pool.query(
            `UPDATE customers
             SET full_name = COALESCE(NULLIF($1, ''), full_name),
                 address = COALESCE(NULLIF($2, ''), address)
             WHERE id = $3
             RETURNING ${CUSTOMER_COLS}`,
            [str(req.body && req.body.full_name, 150), str(req.body && req.body.address, 500), req.customer.id]
        );
        return res.json({ success: true, message: 'Cập nhật thông tin thành công!', customer: customerDto(r.rows[0]) });
    } catch (err) {
        return sendError(res, err, 'Portal Update Profile Error:');
    }
});

// ==========================================
// 2. DANH MỤC & GIÁ THEO HẠNG
// ==========================================

// Mapping alias cho các slug cũ để đảm bảo tương thích ngược tuyệt đối (URL bookmarks, v.v.)
const LEGACY_SLUG_MAP = {
    'inverter': 8,
    'battery': 15,
    'pump': 20,
    'cabinet': 24,
    'accessories': 31,
    'panel': 4
};

// Cache danh mục portal trong memory (15 giây) để tốc độ phản hồi < 2ms
let portalCategoriesCache = { data: null, timestamp: 0 };

async function getPortalCategoryTree() {
    const now = Date.now();
    if (portalCategoriesCache.data && (now - portalCategoriesCache.timestamp < 15000)) {
        return portalCategoriesCache.data;
    }

    const catResult = await pool.query('SELECT * FROM categories ORDER BY sort_order ASC, id ASC');
    const prodResult = await pool.query('SELECT id, category, category_id, category_ids, retail_price FROM products');

    const categories = catResult.rows;
    const products = prodResult.rows;

    const productCatMap = products.map(p => {
        const catSet = new Set();
        if (Array.isArray(p.category_ids) && p.category_ids.length > 0) {
            p.category_ids.forEach(cid => {
                const parsed = parseInt(cid, 10);
                if (!isNaN(parsed)) catSet.add(parsed);
            });
        }
        if (p.category_id) {
            const parsed = parseInt(p.category_id, 10);
            if (!isNaN(parsed)) catSet.add(parsed);
        }
        if (catSet.size === 0 && p.category) {
            const catName = (p.category || '').trim().toLowerCase();
            if (catName) {
                let matched = categories.find(c => c.name.trim().toLowerCase() === catName);
                if (!matched) {
                    matched = categories.find(c => {
                        const clean = c.name.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();
                        return clean && (clean === catName || catName === clean);
                    });
                }
                if (!matched) {
                    matched = categories.find(c => {
                        const clean = c.name.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();
                        return (clean.length > 3 && catName.includes(clean)) || (c.name.length > 3 && catName.includes(c.name.trim().toLowerCase()));
                    });
                }
                if (matched) catSet.add(matched.id);
            }
        }
        return { id: p.id, catSet };
    });

    const getBranchIds = (catId) => {
        const ids = [catId];
        const children = categories.filter(c => c.parent_id === catId);
        children.forEach(ch => ids.push(...getBranchIds(ch.id)));
        return ids;
    };

    const getCount = (catId) => {
        const branchSet = new Set(getBranchIds(catId));
        return productCatMap.filter(p => {
            for (const cid of p.catSet) {
                if (branchSet.has(cid)) return true;
            }
            return false;
        }).length;
    };

    const rootCats = categories.filter(c => !c.parent_id);
    const masterGroups = rootCats.map(root => {
        const level2Cats = categories.filter(c => c.parent_id === root.id);
        const subCategories = level2Cats.map(l2 => {
            const level3Cats = categories.filter(c => c.parent_id === l2.id);
            const children = level3Cats.map(l3 => ({
                id: l3.id,
                name: l3.name,
                count: getCount(l3.id),
                icon: l3.icon || 'fa-tag'
            }));
            return {
                id: l2.id,
                name: l2.name,
                count: getCount(l2.id),
                icon: l2.icon || 'fa-folder',
                children
            };
        });

        let legacySlug = null;
        for (const [k, v] of Object.entries(LEGACY_SLUG_MAP)) {
            if (v === root.id) { legacySlug = k; break; }
        }

        return {
            id: root.id,
            slug: legacySlug || String(root.id),
            name: root.name,
            icon: root.icon || 'fa-layer-group',
            color: root.color || 'emerald',
            count: getCount(root.id),
            categories: subCategories
        };
    });

    const catList = categories.map(c => ({
        id: c.id,
        name: c.name,
        parent_id: c.parent_id,
        count: getCount(c.id)
    }));

    const result = {
        total_products: products.length,
        categories: catList,
        master_groups: masterGroups,
        categories_raw: categories
    };

    portalCategoriesCache = { data: result, timestamp: now };
    return result;
}

function sanitizeImageUrl(url) {
    if (!url || typeof url !== 'string') return '/assets/no-image.svg';
    const trimmed = url.trim();
    if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed === '/assets/no-image.png') return '/assets/no-image.svg';
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('/')) {
        return trimmed;
    }
    return '/assets/no-image.svg';
}

function getPrice2(p) {
    const retail = Number(p.retail_price) || 0;
    if (Number(p.price_2) > 0) return Number(p.price_2);
    if (Number(p.wholesale_price) > 0) return Number(p.wholesale_price);
    return retail;
}

/** Giá áp dụng cho một hạng (0 = vãng lai → giá niêm yết) */
function priceForTier(p, userTier) {
    const retail = Number(p.retail_price) || 0;
    if (userTier <= 0) return retail;
    const price2 = getPrice2(p);
    if (userTier >= 3 && userTier <= 6) {
        const tp = Number(p['price_' + userTier]);
        return tp > 0 ? tp : price2;
    }
    return price2;
}

/** Gắn các trường giá vào item, CHỈ những trường mà hạng này được xem */
function applyTierPricing(item, p, userTier) {
    const retail = Number(p.retail_price) || 0;
    item.retail_price = retail;
    item.contact_for_price = retail <= 0;
    if (userTier === 0) {
        item.price = retail;
        item.can_view_wholesale = false;
        item.user_tier = 0;
        item.tier_name = 'Khách Vãng Lai';
        return item;
    }
    const price2 = getPrice2(p);
    const myPrice = priceForTier(p, userTier);
    item.promo_price = price2;
    if (userTier >= 3 && userTier <= 6) item.tier_price = myPrice;
    item.price = myPrice;
    item.discount_percent = (retail > 0 && retail > myPrice) ? Math.round(((retail - myPrice) / retail) * 100) : 0;
    item.can_view_wholesale = true;
    item.user_tier = userTier;
    item.tier_name = TIER_NAMES[userTier] || 'Đại Lý / Khách Sỉ';
    return item;
}

async function getViewerTier(req) {
    const c = await loadPortalCustomer(req);
    return c ? (Number(c.tier) || 1) : 0;
}

/** GET /api/portal/categories */
router.get('/categories', async (req, res) => {
    try {
        const tree = await getPortalCategoryTree();
        return res.json({
            success: true,
            total_products: tree.total_products,
            categories: tree.categories,
            master_groups: tree.master_groups
        });
    } catch (err) {
        return sendError(res, err, 'Portal Categories Error:');
    }
});

/** GET /api/portal/products */
router.get('/products', async (req, res) => {
    try {
        const userTier = await getViewerTier(req);

        const { category_id, category, master_group, search, brand, sort, in_stock, page = 1, limit = 50 } = req.query;
        const pageNum = Math.max(1, parseInt(page, 10) || 1);
        const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));
        const offset = (pageNum - 1) * limitNum;

        const conditions = ['(p.retail_price IS NOT NULL)'];
        const params = [];

        let targetCatId = null;
        if (category_id) {
            const parsed = parseInt(category_id, 10);
            if (!isNaN(parsed) && parsed > 0) targetCatId = parsed;
        }

        if (!targetCatId && master_group && master_group !== 'all') {
            if (LEGACY_SLUG_MAP[master_group]) {
                targetCatId = LEGACY_SLUG_MAP[master_group];
            } else {
                const parsed = parseInt(master_group, 10);
                if (!isNaN(parsed) && parsed > 0) targetCatId = parsed;
            }
        }

        if (!targetCatId && category && category !== 'Tất Cả') {
            const tree = await getPortalCategoryTree();
            const found = tree.categories_raw.find(c => c.name.trim().toLowerCase() === String(category).trim().toLowerCase());
            if (found) {
                targetCatId = found.id;
            }
        }

        if (targetCatId) {
            const tree = await getPortalCategoryTree();
            const categories = tree.categories_raw;
            const getBranchIds = (cid) => {
                const ids = [cid];
                const children = categories.filter(c => c.parent_id === cid);
                children.forEach(ch => ids.push(...getBranchIds(ch.id)));
                return ids;
            };
            const branchIds = getBranchIds(targetCatId);
            const branchNames = categories.filter(c => branchIds.includes(c.id)).map(c => c.name);

            params.push(branchIds);
            const p1 = `$${params.length}`;
            params.push(branchNames);
            const p2 = `$${params.length}`;

            conditions.push(`(p.category_id = ANY(${p1}::int[]) OR p.category_ids && ${p1}::int[] OR p.category = ANY(${p2}::text[]))`);
        } else if (category && category !== 'Tất Cả') {
            params.push(String(category));
            conditions.push(`p.category = $${params.length}`);
        }

        if (brand) {
            params.push(String(brand));
            conditions.push(`p.brand = $${params.length}`);
        }

        if (in_stock === 'true') {
            conditions.push(`p.stock_qty > 0`);
        }

        if (search && String(search).trim()) {
            const keywords = String(search).trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
            keywords.forEach(kw => {
                params.push(`%${kw.slice(0, 50)}%`);
                conditions.push(`unaccent(lower(p.product_name || ' ' || COALESCE(p.sku, '') || ' ' || COALESCE(p.brand, '') || ' ' || COALESCE(p.category, ''))) LIKE unaccent(lower($${params.length}))`);
            });
        }

        const whereSql = `WHERE ${conditions.join(' AND ')}`;

        const countQuery = await pool.query(`SELECT COUNT(*) as total FROM products p ${whereSql}`, params);
        const totalItems = parseInt(countQuery.rows[0].total, 10);

        let orderSql = 'ORDER BY p.id DESC';
        if (sort === 'price_asc') orderSql = 'ORDER BY p.retail_price ASC';
        else if (sort === 'price_desc') orderSql = 'ORDER BY p.retail_price DESC';
        else if (sort === 'popular') orderSql = 'ORDER BY p.stock_qty DESC, p.id DESC';
        else if (sort === 'name_asc') orderSql = 'ORDER BY p.product_name ASC';

        const queryRes = await pool.query(`
            SELECT p.id, p.sku, p.product_name, p.category, p.brand, p.image_url, p.unit, p.description, p.short_desc,
                   p.doc_datasheet, p.doc_manual, p.doc_catalog, p.stock_qty,
                   p.retail_price, p.price_2, p.price_3, p.price_4, p.price_5, p.price_6, p.wholesale_price
            FROM products p
            ${whereSql}
            ${orderSql}
            LIMIT ${limitNum} OFFSET ${offset}
        `, params);

        const products = queryRes.rows.map(p => applyTierPricing({
            id: p.id,
            sku: p.sku || '',
            product_name: p.product_name || '',
            category: p.category || '',
            brand: p.brand || '',
            image_url: sanitizeImageUrl(p.image_url),
            unit: p.unit || 'Bộ',
            short_desc: p.short_desc || '',
            description: p.description || '',
            doc_datasheet: p.doc_datasheet || null,
            doc_manual: p.doc_manual || null,
            stock_qty: Math.max(0, Number(p.stock_qty) || 0),
            stock_status: Number(p.stock_qty) > 0 ? 'IN_STOCK' : 'PREORDER'
        }, p, userTier));

        return res.json({
            success: true,
            products,
            pagination: { total: totalItems, page: pageNum, limit: limitNum, totalPages: Math.ceil(totalItems / limitNum) },
            user_tier: userTier,
            user_tier_name: TIER_NAMES[userTier] || 'Khách Vãng Lai',
            can_view_wholesale: userTier > 0
        });
    } catch (err) {
        return sendError(res, err, 'Portal Products Error:');
    }
});

/** GET /api/portal/products/:id */
router.get('/products/:id', async (req, res) => {
    try {
        const productId = parseInt(req.params.id, 10);
        if (!productId) throw new HttpError(404, 'Không tìm thấy sản phẩm!');
        const userTier = await getViewerTier(req);

        const queryRes = await pool.query(
            `SELECT id, sku, product_name, category, brand, image_url, unit, description, short_desc,
                    doc_datasheet, doc_manual, doc_catalog, stock_qty,
                    retail_price, price_2, price_3, price_4, price_5, price_6, wholesale_price
             FROM products
             WHERE id = $1 AND (retail_price IS NOT NULL)`,
            [productId]
        );
        if (queryRes.rows.length === 0) throw new HttpError(404, 'Không tìm thấy sản phẩm!');

        const p = queryRes.rows[0];
        const item = applyTierPricing({
            id: p.id,
            sku: p.sku || '',
            product_name: p.product_name || '',
            category: p.category || '',
            brand: p.brand || '',
            image_url: sanitizeImageUrl(p.image_url),
            unit: p.unit || 'Bộ',
            short_desc: p.short_desc || '',
            description: p.description || '',
            doc_datasheet: p.doc_datasheet || null,
            doc_manual: p.doc_manual || null,
            doc_catalog: p.doc_catalog || null,
            stock_qty: Math.max(0, Number(p.stock_qty) || 0),
            stock_status: Number(p.stock_qty) > 0 ? 'IN_STOCK' : 'PREORDER'
        }, p, userTier);

        const relatedRes = await pool.query(
            `SELECT id, sku, product_name, category, brand, image_url,
                    retail_price, price_2, price_3, price_4, price_5, price_6, wholesale_price
             FROM products
             WHERE category = $1 AND id != $2 AND retail_price > 0
             ORDER BY stock_qty DESC, id DESC LIMIT 4`,
            [p.category, p.id]
        );
        item.related_products = relatedRes.rows.map(r => applyTierPricing({
            id: r.id,
            sku: r.sku,
            product_name: r.product_name,
            image_url: sanitizeImageUrl(r.image_url)
        }, r, userTier));

        return res.json({ success: true, product: item, user_tier: userTier, can_view_wholesale: userTier > 0 });
    } catch (err) {
        return sendError(res, err, 'Portal Product Detail Error:');
    }
});

// ==========================================
async function getDynamicBankInfo() {
    if (getPortalConfigFromDb) {
        try {
            const cfg = await getPortalConfigFromDb();
            if (cfg && cfg.bank_account) {
                return {
                    bank_id: cfg.bank_code || 'TCB',
                    bank_name: cfg.bank_name || 'Techcombank',
                    account_number: cfg.bank_account,
                    account_name: cfg.bank_holder || 'CONG TY TNHH DIEN MAT TROI SUNGO',
                    hotline: cfg.hotline_sales || '0988 762 435'
                };
            }
        } catch(e) {}
    }
    return BANK_INFO;
}

function vietQrUrl(amount, memo, bInfo = BANK_INFO) {
    const bankId = bInfo.bank_id || BANK_INFO.bank_id;
    const accNum = bInfo.account_number || BANK_INFO.account_number;
    const accName = bInfo.account_name || BANK_INFO.account_name;
    return `https://img.vietqr.io/image/${bankId}-${accNum}-compact2.png?amount=${amount}&addInfo=${encodeURIComponent(memo)}&accountName=${encodeURIComponent(accName)}`;
}

const fmtVnd = n => new Intl.NumberFormat('vi-VN').format(n);

/** POST /api/portal/orders */
router.post('/orders', requireCustomer, async (req, res) => {
    const client = await pool.connect();
    let inTx = false;
    try {
        if (!rateLimit('order:' + req.customer.id, 30, 60 * 60 * 1000)) {
            throw new HttpError(429, 'Quý khách đặt quá nhiều đơn trong thời gian ngắn, vui lòng liên hệ sale để được hỗ trợ.');
        }

        const { items, recipient_name, recipient_phone, recipient_address, notes, payment_method } = req.body || {};
        if (!Array.isArray(items) || items.length === 0) {
            throw new HttpError(400, 'Giỏ hàng trống! Vui lòng chọn sản phẩm cần đặt.');
        }
        if (items.length > 100) throw new HttpError(400, 'Đơn hàng có quá nhiều dòng sản phẩm.');

        const validMethods = ['COD', 'VIETQR', 'DEBT'];
        const selectedMethod = validMethods.includes(payment_method) ? payment_method : 'COD';

        await client.query('BEGIN');
        inTx = true;

        // Khoá dòng khách hàng để 2 đơn ghi nợ gửi cùng lúc không vượt hạn mức
        const custRes = await client.query(
            `SELECT ${CUSTOMER_COLS} FROM customers WHERE id = $1 FOR UPDATE`,
            [req.customer.id]
        );
        const customer = custRes.rows[0];
        if (!customer || customer.portal_status !== 'active') throw new HttpError(401, 'Phiên đăng nhập không hợp lệ.');

        const userTier = Number(customer.tier) || 1;
        const custName = customer.full_name || customer.name || 'Khách Hàng';
        const finalPhone = cleanPhone(recipient_phone) || customer.phone;
        const finalAddress = str(recipient_address, 500) || customer.address || 'Giao tại kho SUNGO';
        const finalName = str(recipient_name, 150) || custName;
        const finalNotes = str(notes, 1000);

        const productIds = [...new Set(items.map(it => parseInt(it && it.product_id, 10)).filter(Boolean))];
        const prodRes = await client.query(
            `SELECT id, sku, product_name, retail_price, price_2, price_3, price_4, price_5, price_6, wholesale_price, stock_qty
             FROM products
             WHERE id = ANY($1::int[]) AND retail_price > 0`,
            [productIds]
        );
        const prodMap = new Map(prodRes.rows.map(p => [p.id, p]));

        let totalAmount = 0;
        const verifiedItems = [];
        for (const it of items) {
            const pid = parseInt(it && it.product_id, 10);
            const p = prodMap.get(pid);
            if (!p) throw new HttpError(400, `Sản phẩm mã #${pid} không tồn tại hoặc đã ngừng kinh doanh!`);
            const qty = Math.min(100000, Math.max(1, parseInt(it.quantity, 10) || 1));
            const price = priceForTier(p, userTier); // giá luôn tính ở server
            const lineTotal = price * qty;
            totalAmount += lineTotal;
            verifiedItems.push({ product_id: p.id, sku: p.sku || '', product_name: p.product_name, quantity: qty, price, total: lineTotal });
        }

        if (selectedMethod === 'DEBT') {
            const debtLimit = Number(customer.debt_limit) || 0;
            const currentDebt = Number(customer.current_debt) || 0;
            if (debtLimit <= 0) {
                throw new HttpError(400, 'Tài khoản chưa được kích hoạt hạn mức công nợ B2B. Vui lòng chọn Chuyển khoản VietQR hoặc Thanh toán khi nhận hàng (COD)!');
            }
            // Cộng thêm các đơn ghi nợ đặt qua portal đang chờ xử lý (chưa vào current_debt)
            const pendingRes = await client.query(
                `SELECT COALESCE(SUM(total_amount - COALESCE(paid_amount, 0)), 0) AS pending_debt
                 FROM orders
                 WHERE customer_id = $1 AND payment_method = 'DEBT' AND status = 'PENDING'`,
                [customer.id]
            );
            const pendingDebt = Number(pendingRes.rows[0].pending_debt) || 0;
            const availableDebt = Math.max(0, debtLimit - currentDebt - pendingDebt);
            if (totalAmount > availableDebt) {
                throw new HttpError(400, `Đơn hàng (${fmtVnd(totalAmount)} đ) vượt quá hạn mức công nợ khả dụng (${fmtVnd(availableDebt)} đ)! Vui lòng chọn Chuyển khoản VietQR.`);
            }
        }

        const orderCode = 'DH-WEB-' + crypto.randomInt(100000000, 999999999);
        const insertOrderRes = await client.query(
            `INSERT INTO orders
             (order_code, customer_id, customer_name, customer_phone, customer_address,
              recipient_name, recipient_phone, total_amount, paid_amount, status, payment_method, notes, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 'PENDING', $9, $10, NOW())
             RETURNING id, order_code, total_amount, status, created_at`,
            [
                orderCode, customer.id, custName, finalPhone, finalAddress, finalName, finalPhone, totalAmount, selectedMethod,
                finalNotes ? `[Đặt qua Cổng Khách Hàng] ${finalNotes}` : '[Đặt qua Cổng Khách Hàng]'
            ]
        );
        const newOrder = insertOrderRes.rows[0];

        for (const it of verifiedItems) {
            await client.query(
                `INSERT INTO order_items (order_id, product_id, sku, product_name, quantity, price, total)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [newOrder.id, it.product_id, it.sku, it.product_name, it.quantity, it.price, it.total]
            );
        }

        await client.query('COMMIT');
        inTx = false;

        const transferMemo = `TT ${orderCode}`;
        const methodTitle = selectedMethod === 'VIETQR' ? 'Chuyển khoản VietQR' : (selectedMethod === 'DEBT' ? 'Ghi nợ B2B' : 'COD');
        notifyStaff({
            type: 'ORDER',
            title: `🛒 Khách Tự Đặt Đơn: ${orderCode}`,
            body: `Khách: ${custName} (${finalPhone}) • Tổng: ${fmtVnd(totalAmount)} đ • PTTT: ${methodTitle}`,
            link: `#order-history?order_id=${newOrder.id}`,
            sender_id: null,
            sender_name: `Cổng Khách Hàng (${custName})`,
            target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE', 'SALES', 'TRUONG_PHONG_KD', 'SALE_LEAD', 'SALE_ADMIN', 'NHAN_VIEN_KHO', 'WAREHOUSE', 'KE_TOAN'],
            data: { order_id: newOrder.id, order_code: orderCode, customer_name: custName, amount: totalAmount, method: selectedMethod, source: 'CUSTOMER_PORTAL' }
        });

        const bInfo = await getDynamicBankInfo();

        return res.json({
            success: true,
            message: 'Đặt hàng thành công! Đơn hàng của quý khách đã được chuyển tới bộ phận kho vận để đóng gói.',
            order_id: newOrder.id,
            order_code: orderCode,
            total_amount: totalAmount,
            payment_method: selectedMethod,
            created_at: newOrder.created_at,
            qr_url: vietQrUrl(totalAmount, transferMemo, bInfo),
            bank_info: { ...bInfo, transfer_memo: transferMemo, amount: totalAmount }
        });
    } catch (err) {
        if (inTx) await client.query('ROLLBACK').catch(() => {});
        return sendError(res, err, 'Portal Create Order Error:');
    } finally {
        client.release();
    }
});

function orderDto(o, items, bInfo = BANK_INFO) {
    const total = Number(o.total_amount) || 0;
    const paid = Number(o.paid_amount) || 0;
    const memo = `TT ${o.order_code}`;
    return {
        id: o.id,
        order_code: o.order_code,
        total_amount: total,
        paid_amount: paid,
        remaining_amount: Math.max(0, total - paid),
        status: o.status,
        payment_method: o.payment_method,
        recipient_name: o.recipient_name,
        recipient_phone: o.recipient_phone,
        customer_address: o.customer_address,
        delivery_company: o.delivery_company || '',
        driver_name: o.driver_name || '',
        license_plate: o.license_plate || '',
        notes: o.notes,
        cancel_reason: o.cancel_reason,
        created_at: o.created_at,
        items: items || [],
        qr_url: (paid < total && o.status !== 'CANCELLED') ? vietQrUrl(total - paid, memo, bInfo) : null,
        can_cancel: o.status === 'PENDING'
    };
}

const ORDER_COLS = `id, order_code, total_amount, paid_amount, status, payment_method,
    delivery_company, driver_name, license_plate, notes, cancel_reason,
    recipient_name, recipient_phone, customer_address, created_at`;

/**
 * Đơn hàng của tôi — CHỈ theo customer_id của tài khoản đang đăng nhập
 * GET /api/portal/orders
 */
router.get('/orders', requireCustomer, async (req, res) => {
    try {
        const params = [req.customer.id];
        let statusSql = '';
        const status = req.query.status;
        if (status && status !== 'ALL') {
            params.push(String(status).slice(0, 30));
            statusSql = ` AND status = $2`;
        }

        const ordersRes = await pool.query(
            `SELECT ${ORDER_COLS} FROM orders WHERE customer_id = $1${statusSql} ORDER BY id DESC LIMIT 50`,
            params
        );
        if (ordersRes.rows.length === 0) return res.json({ success: true, orders: [] });

        const itemsRes = await pool.query(
            `SELECT order_id, product_id, sku, product_name, quantity, price, total
             FROM order_items WHERE order_id = ANY($1::int[])`,
            [ordersRes.rows.map(o => o.id)]
        );
        const itemsByOrder = new Map();
        itemsRes.rows.forEach(it => {
            if (!itemsByOrder.has(it.order_id)) itemsByOrder.set(it.order_id, []);
            itemsByOrder.get(it.order_id).push(it);
        });

        const bInfo = await getDynamicBankInfo();
        return res.json({ success: true, orders: ordersRes.rows.map(o => orderDto(o, itemsByOrder.get(o.id), bInfo)) });
    } catch (err) {
        return sendError(res, err, 'Portal Get Orders Error:');
    }
});

/** GET /api/portal/orders/:id */
router.get('/orders/:id', requireCustomer, async (req, res) => {
    try {
        const orderId = parseInt(req.params.id, 10);
        if (!orderId) throw new HttpError(404, 'Không tìm thấy đơn hàng!');

        const orderRes = await pool.query(
            `SELECT ${ORDER_COLS} FROM orders WHERE id = $1 AND customer_id = $2`,
            [orderId, req.customer.id]
        );
        if (orderRes.rows.length === 0) throw new HttpError(404, 'Không tìm thấy đơn hàng!');

        const o = orderRes.rows[0];
        const itemsRes = await pool.query(
            `SELECT id, product_id, sku, product_name, quantity, price, total FROM order_items WHERE order_id = $1`,
            [o.id]
        );
        const bInfo = await getDynamicBankInfo();
        const dto = orderDto(o, itemsRes.rows, bInfo);
        dto.bank_info = { ...bInfo, transfer_memo: `TT ${o.order_code}`, amount: dto.remaining_amount };
        return res.json({ success: true, order: dto });
    } catch (err) {
        return sendError(res, err, 'Portal Order Detail Error:');
    }
});

/** POST /api/portal/orders/:id/cancel — chỉ huỷ đơn của chính mình, còn PENDING */
router.post('/orders/:id/cancel', requireCustomer, async (req, res) => {
    try {
        const orderId = parseInt(req.params.id, 10);
        if (!orderId) throw new HttpError(404, 'Không tìm thấy đơn hàng cần hủy!');
        const cancelReason = str(req.body && req.body.reason, 300) || 'Khách hàng tự hủy đơn trên Cổng Khách Hàng';

        const upd = await pool.query(
            `UPDATE orders SET status = 'CANCELLED', cancel_reason = $1
             WHERE id = $2 AND customer_id = $3 AND status = 'PENDING'
             RETURNING id, order_code, customer_name`,
            [cancelReason, orderId, req.customer.id]
        );

        if (upd.rows.length === 0) {
            const exists = await pool.query(`SELECT 1 FROM orders WHERE id = $1 AND customer_id = $2`, [orderId, req.customer.id]);
            if (exists.rows.length === 0) throw new HttpError(404, 'Không tìm thấy đơn hàng cần hủy!');
            throw new HttpError(400, `Đơn hàng đã được bộ phận kho tiếp nhận đóng gói hoặc đang giao hàng, không thể tự hủy trực tuyến! Quý khách vui lòng liên hệ Hotline SUNGO (${HOTLINE}) để được hỗ trợ kịp thời.`);
        }

        const o = upd.rows[0];
        notifyStaff({
            type: 'ORDER_CANCEL',
            title: `⚠️ Khách tự hủy đơn: ${o.order_code}`,
            body: `Khách: ${o.customer_name} vừa hủy đơn hàng. Lý do: "${cancelReason}"`,
            link: `#order-history?order_id=${o.id}`,
            sender_id: null,
            sender_name: `Cổng Khách Hàng (${o.customer_name})`,
            target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE', 'SALES', 'SALE_ADMIN', 'NHAN_VIEN_KHO', 'KE_TOAN'],
            data: { order_id: o.id, order_code: o.order_code, cancel_reason: cancelReason }
        });

        return res.json({ success: true, message: 'Đã hủy đơn hàng thành công!' });
    } catch (err) {
        return sendError(res, err, 'Portal Cancel Order Error:');
    }
});

module.exports = router;
