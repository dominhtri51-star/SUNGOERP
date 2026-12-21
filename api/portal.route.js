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
const zaloCheckout = require('../services/zaloCheckout.service');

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

const PORTAL_PUBLIC_URL = (process.env.PORTAL_PUBLIC_URL || 'https://shop.sungo.vn').replace(/\/+$/, '');
const HOTLINE = '0389.537.893';

// Tên 6 cấp giá nay lấy từ dịch vụ giá dùng chung, thống nhất với
// màn hình Quản lý sản phẩm. Mã cấp 1..6 giữ nguyên, dữ liệu khách không đổi.
const pricing = require('../services/pricing.service');
const TIER_NAMES = pricing.TIER_NAMES;

const BANK_INFO = {
    bank_id: 'TCB',
    bank_name: 'Techcombank (Ngân hàng TMCP Kỹ thương Việt Nam)',
    account_number: '19134128005010',
    account_name: 'CONG TY TNHH DIEN MAT TROI SUNGO',
    hotline: '0389.537.893'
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

            // BẢO MẬT CHỐNG CHIẾM ĐOẠT TÀI KHOẢN: Nếu SĐT đã kích hoạt Portal và đã có mật khẩu -> KHÔNG cho ghi đè mật khẩu!
            const alreadyActiveWithPass = existing.rows.find(c => c.portal_status === 'active' && c.password_hash);
            if (alreadyActiveWithPass) {
                throw new HttpError(409, 'Số điện thoại này đã được đăng ký tài khoản. Vui lòng chuyển sang màn hình Đăng nhập.');
            }

            // Hồ sơ CRM chưa từng đặt mật khẩu hoặc tài khoản cũ đã xóa đăng ký lại
            const target = existing.rows[0];
            const isReRegisterAfterDelete = target.portal_status === 'deleted';
            const updated = await pool.query(
                `UPDATE customers SET
                    portal_status = 'active',
                    password_hash = $1,
                    password_set_at = NOW(),
                    tier = CASE WHEN $8::boolean THEN 2 ELSE GREATEST(COALESCE(tier, 1), 2) END,
                    vip_level = CASE WHEN $8::boolean THEN 2 ELSE GREATEST(COALESCE(vip_level, 1), 2) END,
                    full_name = CASE WHEN $8::boolean THEN $2 ELSE COALESCE(NULLIF(full_name, ''), $2) END,
                    name = CASE WHEN $8::boolean THEN $2 ELSE COALESCE(NULLIF(name, ''), $2) END,
                    address = CASE WHEN $8::boolean THEN $3 ELSE COALESCE(NULLIF(address, ''), $3) END,
                    vat_taxcode = COALESCE(NULLIF(vat_taxcode, ''), $4),
                    nickname = CASE WHEN $8::boolean THEN $5 ELSE COALESCE(NULLIF(nickname, ''), $5) END,
                    email = CASE WHEN $8::boolean THEN NULLIF($6, '') ELSE COALESCE(NULLIF(email, ''), NULLIF($6, '')) END,
                    portal_failed_logins = 0,
                    portal_locked_until = NULL,
                    portal_token_version = COALESCE(portal_token_version, 1) + 1
                 WHERE id = $7
                 RETURNING ${CUSTOMER_COLS}`,
                [hash, fullName, province, taxCode || null, shopName || null, email || null, target.id, isReRegisterAfterDelete]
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
    let contractorInfo = null;
    try {
        const contractorSvc = require('../services/contractorPortal.service');
        const team = contractorSvc.findTeamForCustomer(req.customer);
        if (team) {
            contractorInfo = {
                is_contractor: contractorSvc.isTeamPortalActive(team),
                status: String(team.status || 'ACTIVE').toUpperCase(),
                team: contractorSvc.safeTeamPublicDto(team)
            };
        }
    } catch (_) {}
    return res.json({ success: true, customer: customerDto(req.customer), contractor: contractorInfo });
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

/**
 * Đăng nhập 1 chạm trên Zalo Mini App bằng SĐT xác thực từ Zalo Graph API
 * POST /api/portal/auth/zalo-miniapp
 * Bảo mật: BẮT BUỘC giải mã phone_token trực tiếp với máy chủ Zalo bằng ZALO_APP_SECRET_KEY,
 * tuyệt đối không tin SĐT gửi thô từ phía client.
 */
router.post('/auth/zalo-miniapp', async (req, res) => {
    try {
        if (!rateLimit('zalo_auth:' + clientIp(req), 20, 15 * 60 * 1000)) {
            throw new HttpError(429, 'Thao tác quá nhiều lần, vui lòng thử lại sau ít phút.');
        }

        const zaloSecret = str(process.env.ZALO_APP_SECRET_KEY, 200);
        if (!zaloSecret) {
            throw new HttpError(
                503,
                'Máy chủ chưa cấu hình ZALO_APP_SECRET_KEY cho Zalo Mini App. Quý khách tạm thời đăng nhập bằng Số điện thoại & mật khẩu!'
            );
        }

        const b = req.body || {};
        const accessToken = str(b.access_token, 1000);
        const phoneToken = str(b.phone_token, 1000);
        const displayName = str(b.full_name, 150) || 'Đại lý Zalo SUNGO';

        if (!accessToken || !phoneToken) {
            throw new HttpError(400, 'Thiếu mã xác thực SĐT từ ứng dụng Zalo!');
        }

        const graphRes = await fetch('https://graph.zalo.me/v2.0/me/info', {
            method: 'GET',
            headers: {
                access_token: accessToken,
                code: phoneToken,
                secret_key: zaloSecret
            }
        });
        if (!graphRes.ok) {
            throw new HttpError(401, 'Không thể xác minh số điện thoại với máy chủ Zalo.');
        }
        const graphJson = await graphRes.json();
        const rawZaloPhone = graphJson && graphJson.data && graphJson.data.number;
        if (graphJson.error !== 0 || !rawZaloPhone) {
            throw new HttpError(401, 'Phiên xác thực SĐT Zalo đã hết hạn, vui lòng bấm thử lại.');
        }

        const phone = normalizeVnPhone(rawZaloPhone);
        if (!phone) {
            throw new HttpError(400, 'Số điện thoại Zalo không thuộc định dạng di động Việt Nam hợp lệ.');
        }

        const variants = phoneVariants(phone);
        const existing = await pool.query(
            `SELECT ${CUSTOMER_COLS}
             FROM customers
             WHERE regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') = ANY($1::text[])
             ORDER BY (portal_status = 'active') DESC, id ASC
             LIMIT 5`,
            [variants]
        );

        let customerRow = null;
        if (existing.rows.length > 0) {
            const locked = existing.rows.find(c => c.portal_status === 'locked' || c.portal_status === 'deleted');
            if (locked && existing.rows.every(c => c.portal_status !== 'active')) {
                throw new HttpError(403, LOCKED_MESSAGE);
            }
            const target = existing.rows.find(c => c.portal_status === 'active') || existing.rows[0];
            const upd = await pool.query(
                `UPDATE customers SET
                    portal_status = 'active',
                    tier = GREATEST(COALESCE(tier, 1), 2),
                    vip_level = GREATEST(COALESCE(vip_level, 1), 2),
                    full_name = COALESCE(NULLIF(full_name, ''), $1),
                    name = COALESCE(NULLIF(name, ''), $1)
                 WHERE id = $2
                 RETURNING ${CUSTOMER_COLS}`,
                [displayName, target.id]
            );
            customerRow = upd.rows[0];
        } else {
            const customerCode = 'KHZ' + Date.now().toString().slice(-6) + crypto.randomInt(100, 999);
            const insCust = await pool.query(
                `INSERT INTO customers
                 (customer_code, name, full_name, phone, tier, vip_level, debt_limit, portal_status, portal_token_version)
                 VALUES ($1, $2, $2, $3, 2, 2, 0, 'active', 1)
                 RETURNING ${CUSTOMER_COLS}`,
                [customerCode, displayName, phone]
            );
            customerRow = insCust.rows[0];

            const insReg = await pool.query(
                `INSERT INTO portal_registrations
                 (source, full_name, phone, phone_digits, status, customer_id, suggested_customer_id, ip)
                 VALUES ('zalo_miniapp', $1, $2, $2, 'pending', $3, $3, $4)
                 RETURNING id`,
                [displayName, phone, customerRow.id, clientIp(req)]
            );
            notifyStaff({
                type: 'PORTAL_SIGNUP',
                title: `📱 Đại lý mới từ Zalo Mini App: ${displayName}`,
                body: `${phone} (Đã mở Cấp 2 qua Zalo Mini App) — cần kiểm tra & gắn CRM.`,
                link: '#portal-accounts',
                sender_id: null,
                sender_name: 'Zalo Mini App',
                target_roles: STAFF_REVIEW_ROLES,
                data: { registration_id: insReg.rows[0].id, customer_id: customerRow.id, source: 'zalo_miniapp' }
            });
        }

        return loginSuccess(res, req, customerRow, 'zalo_miniapp');
    } catch (err) {
        return sendError(res, err, 'Portal Zalo MiniApp Auth Error:');
    }
});

/**
 * Xóa / Vô hiệu hóa tài khoản Portal theo yêu cầu bắt buộc Apple App Store Guideline 5.1.1(v).
 * Bảo toàn 100% lịch sử đơn hàng & công nợ kế toán trong bảng customers/orders của ERP.
 * DELETE /api/portal/auth/account
 */
router.delete('/auth/account', requireCustomer, async (req, res) => {
    try {
        const reason = str(req.body && req.body.reason, 300) || 'Người dùng tự yêu cầu xóa tài khoản trực tuyến';
        await pool.query(
            `UPDATE customers
             SET portal_status = 'deleted',
                 password_hash = NULL,
                 apple_id = NULL,
                 email = NULL,
                 portal_token_version = COALESCE(portal_token_version, 1) + 1
             WHERE id = $1`,
            [req.customer.id]
        );
        await pool.query(`DELETE FROM portal_push_devices WHERE customer_id = $1`, [req.customer.id]).catch(() => {});
        await auditLog(req.customer.id, 'account_deleted_by_user', { reason }, req);
        notifyStaff({
            type: 'PORTAL_ACCOUNT_CLOSED',
            title: `🔒 Khách tự đóng tài khoản Portal: ${req.customer.full_name || req.customer.phone}`,
            body: `Mã KH: ${req.customer.customer_code || req.customer.id} • Lý do: ${reason}`,
            link: '#portal-accounts',
            sender_id: null,
            sender_name: 'SUNGO Shop App',
            target_roles: STAFF_REVIEW_ROLES,
            data: { customer_id: req.customer.id, reason }
        });
        return res.json({
            success: true,
            message: 'Tài khoản trực tuyến của Quý khách đã được vô hiệu hóa và đăng xuất khỏi mọi thiết bị.'
        });
    } catch (err) {
        return sendError(res, err, 'Portal Delete Account Error:');
    }
});

/**
 * Sinh chữ ký HMAC-SHA256 (mac) cho Zalo Checkout SDK (Payment.createOrder)
 * POST /api/portal/zalo-checkout-mac
 */
router.post('/zalo-checkout-mac', async (req, res) => {
    try {
        if (!rateLimit('zalo_mac:' + clientIp(req), 60, 15 * 60 * 1000)) {
            throw new HttpError(429, 'Thao tác quá nhiều lần, vui lòng thử lại sau ít phút.');
        }
        const payload = (req.body && req.body.order_params && typeof req.body.order_params === 'object')
            ? req.body.order_params
            : {};
        const signed = zaloCheckout.signCheckoutCreateOrderMac(payload);
        return res.json({
            success: true,
            mac: signed.mac,
            configured: signed.configured
        });
    } catch (err) {
        return sendError(res, err, 'Portal Zalo Checkout MAC Error:');
    }
});

/**
 * Notify Url & Callback Url cho Zalo Mini App Checkout SDK (Tích hợp toàn diện)
 * GET / POST /api/portal/zalo-checkout-notify
 *
 * Nhận thông báo khởi tạo phương thức thanh toán (COD / BANK / *_SANDBOX) và kết quả giao dịch,
 * xác thực chữ ký HMAC-SHA256 (`mac` / `overallMac`), gắn `zalo_order_id` vào đơn hàng ERP,
 * và trả về `{ returnCode: 1, returnMessage: "Success" }` đúng chuẩn Zalo Checkout SDK.
 */
router.all('/zalo-checkout-notify', async (req, res) => {
    try {
        if (req.method === 'GET' || req.method === 'HEAD') {
            return res.status(200).json({ returnCode: 1, returnMessage: 'Success' });
        }

        const body = (req.body && typeof req.body === 'object') ? req.body : {};
        if (Object.keys(body).length === 0) {
            return res.status(200).json({ returnCode: 1, returnMessage: 'Success' });
        }

        const check = zaloCheckout.verifyCheckoutCallbackMac(body);
        if (!check.valid) {
            await zaloCheckout.logCheckoutEvent({
                zaloOrderId: check.dataObj && (check.dataObj.orderId || check.dataObj.zmpOrderId),
                eventType: 'notify_invalid_mac',
                method: check.dataObj && check.dataObj.method,
                payload: { reason: check.reason, ip: clientIp(req), body }
            });
            return res.status(200).json({ returnCode: 0, returnMessage: 'Invalid MAC' });
        }

        const dataObj = check.dataObj || {};
        const zaloOrderId = str(dataObj.orderId || dataObj.zmpOrderId || dataObj.transId || '', 120);
        const method = str(dataObj.method || dataObj.channel || '', 40);
        const hasResultCode = dataObj.resultCode !== undefined && dataObj.resultCode !== null && dataObj.resultCode !== '';
        const parsedResultCode = hasResultCode ? Number(dataObj.resultCode) : null;
        const validResultCode = (parsedResultCode === 1 || parsedResultCode === 0 || parsedResultCode === -1)
            ? parsedResultCode
            : null;

        let extraObj = {};
        if (typeof dataObj.extradata === 'string' && dataObj.extradata.trim()) {
            try { extraObj = JSON.parse(dataObj.extradata); } catch (_) {}
        } else if (dataObj.extradata && typeof dataObj.extradata === 'object') {
            extraObj = dataObj.extradata;
        }

        const erpOrderId = parseInt(extraObj.myOrderId || extraObj.erpOrderId || extraObj.orderId || 0, 10) || null;
        const orderCode = str(extraObj.orderCode || '', 60);

        let matchedOrderId = erpOrderId;
        let matchedOrderCode = orderCode;

        if (zaloOrderId) {
            let upd = { rows: [] };
            if (erpOrderId) {
                upd = await pool.query(
                    `UPDATE orders
                     SET zalo_order_id = COALESCE(NULLIF(zalo_order_id, ''), $1),
                         zalo_payment_method = COALESCE(NULLIF($2, ''), zalo_payment_method),
                         zalo_result_code = COALESCE($3::smallint, zalo_result_code),
                         zalo_synced_at = CASE WHEN $3::smallint IS NOT NULL THEN NOW() ELSE zalo_synced_at END
                     WHERE id = $4
                     RETURNING id, order_code`,
                    [zaloOrderId, method, validResultCode, erpOrderId]
                );
            } else if (orderCode) {
                upd = await pool.query(
                    `UPDATE orders
                     SET zalo_order_id = COALESCE(NULLIF(zalo_order_id, ''), $1),
                         zalo_payment_method = COALESCE(NULLIF($2, ''), zalo_payment_method),
                         zalo_result_code = COALESCE($3::smallint, zalo_result_code),
                         zalo_synced_at = CASE WHEN $3::smallint IS NOT NULL THEN NOW() ELSE zalo_synced_at END
                     WHERE order_code = $4
                     RETURNING id, order_code`,
                    [zaloOrderId, method, validResultCode, orderCode]
                );
            } else {
                upd = await pool.query(
                    `UPDATE orders
                     SET zalo_payment_method = COALESCE(NULLIF($2, ''), zalo_payment_method),
                         zalo_result_code = COALESCE($3::smallint, zalo_result_code),
                         zalo_synced_at = CASE WHEN $3::smallint IS NOT NULL THEN NOW() ELSE zalo_synced_at END
                     WHERE zalo_order_id = $1
                     RETURNING id, order_code`,
                    [zaloOrderId, method, validResultCode]
                );
            }
            if (upd.rows[0]) {
                matchedOrderId = upd.rows[0].id;
                matchedOrderCode = upd.rows[0].order_code;
            }
        }

        await zaloCheckout.logCheckoutEvent({
            zaloOrderId,
            erpOrderId: matchedOrderId,
            orderCode: matchedOrderCode,
            eventType: validResultCode !== null ? 'callback_result' : 'notify_method',
            method,
            resultCode: validResultCode,
            payload: body
        });

        return res.status(200).json({ returnCode: 1, returnMessage: 'Success' });
    } catch (err) {
        console.error('Portal Zalo Checkout Notify Error:', err);
        return res.status(200).json({ returnCode: 0, returnMessage: 'Internal Server Error' });
    }
});

// Cache JWK khóa công khai của Apple trong 6 giờ để xác thực Sign in with Apple cực nhanh
let appleJwksCache = { keys: null, at: 0 };
async function verifyAppleIdentityToken(idToken) {
    const parts = String(idToken || '').split('.');
    if (parts.length !== 3) throw new HttpError(401, 'Token Apple không hợp lệ.');

    let header, claims;
    try {
        header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
        claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch (_) {
        throw new HttpError(401, 'Không đọc được định dạng Token Apple.');
    }

    if (claims.iss !== 'https://appleid.apple.com') {
        throw new HttpError(401, 'Nguồn phát hành Token Apple không hợp lệ.');
    }
    const allowedAuds = (process.env.APPLE_BUNDLE_IDS || 'vn.sungo.shop,host.exp.Exponent')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
    if (!allowedAuds.includes(String(claims.aud || ''))) {
        throw new HttpError(401, 'Ứng dụng đăng nhập Apple không khớp định danh SUNGO Shop.');
    }
    if (!claims.exp || Number(claims.exp) * 1000 < Date.now()) {
        throw new HttpError(401, 'Phiên xác thực Apple đã hết hạn, vui lòng đăng nhập lại.');
    }

    const now = Date.now();
    if (!appleJwksCache.keys || now - appleJwksCache.at > 6 * 3600 * 1000) {
        const jwksRes = await fetch('https://appleid.apple.com/auth/keys');
        if (!jwksRes.ok) throw new HttpError(503, 'Không thể kết nối máy chủ xác thực Apple.');
        const jwksJson = await jwksRes.json();
        appleJwksCache = { keys: Array.isArray(jwksJson.keys) ? jwksJson.keys : [], at: now };
    }

    const jwk = appleJwksCache.keys.find(k => k.kid === header.kid && k.alg === (header.alg || 'RS256'));
    if (!jwk) throw new HttpError(401, 'Không tìm thấy khóa chữ ký số hợp lệ từ Apple.');

    const pubKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const sigValid = crypto.verify(
        'RSA-SHA256',
        Buffer.from(`${parts[0]}.${parts[1]}`),
        pubKey,
        Buffer.from(parts[2], 'base64url')
    );
    if (!sigValid || !claims.sub) {
        throw new HttpError(401, 'Chữ ký xác thực Apple không hợp lệ.');
    }
    return {
        sub: String(claims.sub),
        email: claims.email ? String(claims.email).toLowerCase().trim() : ''
    };
}

/**
 * Đăng nhập / Đăng ký bằng Sign in with Apple trên ứng dụng iOS (vn.sungo.shop)
 * POST /api/portal/auth/apple
 */
router.post('/auth/apple', async (req, res) => {
    try {
        if (!rateLimit('apple_auth:' + clientIp(req), 20, 15 * 60 * 1000)) {
            throw new HttpError(429, 'Thao tác quá nhiều lần, vui lòng thử lại sau ít phút.');
        }
        const b = req.body || {};
        const identityToken = str(b.identity_token, 4000);
        if (!identityToken) throw new HttpError(400, 'Thiếu thông tin xác thực Apple!');

        const appleUser = await verifyAppleIdentityToken(identityToken);
        const fallbackName = appleUser.email ? appleUser.email.split('@')[0] : 'Khách Hàng Apple';
        const displayName = str(b.full_name, 150) || fallbackName;

        const existing = await pool.query(
            `SELECT ${CUSTOMER_COLS}
             FROM customers
             WHERE apple_id = $1
                OR ($2 <> '' AND email IS NOT NULL AND LOWER(email) = $2)
             ORDER BY (apple_id = $1) DESC, (portal_status = 'active') DESC, id ASC
             LIMIT 3`,
            [appleUser.sub, appleUser.email]
        );

        let customerRow = null;
        if (existing.rows.length > 0) {
            const target = existing.rows[0];
            if (target.portal_status === 'locked') {
                throw new HttpError(403, LOCKED_MESSAGE);
            }
            const upd = await pool.query(
                `UPDATE customers SET
                    apple_id = COALESCE(apple_id, $1),
                    email = COALESCE(NULLIF(email, ''), NULLIF($2, '')),
                    portal_status = 'active',
                    tier = GREATEST(COALESCE(tier, 1), 2),
                    vip_level = GREATEST(COALESCE(vip_level, 1), 2)
                 WHERE id = $3
                 RETURNING ${CUSTOMER_COLS}`,
                [appleUser.sub, appleUser.email, target.id]
            );
            customerRow = upd.rows[0];
        } else {
            const customerCode = 'AP' + Date.now().toString().slice(-6) + crypto.randomInt(100, 999);
            const insCust = await pool.query(
                `INSERT INTO customers
                 (customer_code, name, full_name, email, apple_id, tier, vip_level, debt_limit, portal_status, portal_token_version)
                 VALUES ($1, $2, $2, NULLIF($3, ''), $4, 2, 2, 0, 'active', 1)
                 RETURNING ${CUSTOMER_COLS}`,
                [customerCode, displayName, appleUser.email, appleUser.sub]
            );
            customerRow = insCust.rows[0];
        }

        return loginSuccess(res, req, customerRow, 'apple');
    } catch (err) {
        return sendError(res, err, 'Portal Apple Auth Error:');
    }
});

/**
 * Đăng ký / Hủy thiết bị nhận thông báo đẩy đơn hàng (iOS / Android)
 */
router.post('/push/register', requireCustomer, async (req, res) => {
    try {
        const { push_token, platform, device_name } = req.body || {};
        const token = str(push_token, 250);
        if (!token) throw new HttpError(400, 'Thiếu push_token!');
        const { registerCustomerPushDevice } = require('../services/portalPush.service');
        await registerCustomerPushDevice(req.customer.id, token, str(platform, 20) || 'ios', str(device_name, 120));
        return res.json({ success: true });
    } catch (err) {
        return sendError(res, err, 'Portal Push Register Error:');
    }
});

router.delete('/push/unregister', async (req, res) => {
    try {
        const token = str(req.body && req.body.push_token, 250);
        if (token) {
            const { unregisterCustomerPushDevice } = require('../services/portalPush.service');
            await unregisterCustomerPushDevice(token);
        }
        return res.json({ success: true });
    } catch (err) {
        return sendError(res, err, 'Portal Push Unregister Error:');
    }
});

/**
 * Webhook Zalo Mini App (Xử lý sự kiện user.revoke.consent & ping kiểm tra từ Zalo)
 * GET / POST /api/portal/zalo-webhook
 */
router.all('/zalo-webhook', async (req, res) => {
    try {
        if (req.method === 'GET' || req.method === 'HEAD') {
            return res.status(200).json({ error: 0, message: 'SUNGO Shop Zalo Webhook OK' });
        }
        const body = (req.body && typeof req.body === 'object') ? req.body : {};
        const eventName = str(body.event_name || body.event || '', 120);
        const senderId = str(
            (body.sender && body.sender.id) ||
            body.user_id_by_app ||
            body.user_id ||
            (body.data && body.data.user_id) ||
            '',
            120
        );

        if (eventName === 'user.revoke.consent' && senderId) {
            const revoked = await pool.query(
                `UPDATE customers
                 SET zalo_id = NULL,
                     portal_token_version = COALESCE(portal_token_version, 1) + 1
                 WHERE zalo_id = $1
                 RETURNING id, customer_code`,
                [senderId]
            ).catch(() => ({ rows: [] }));

            const matchedId = revoked.rows && revoked.rows[0] ? revoked.rows[0].id : null;
            await auditLog(matchedId, 'zalo_user_revoke_consent', {
                event_name: eventName,
                zalo_user_id: senderId,
                signature_present: Boolean(req.headers['x-zevent-signature'])
            }, req);
        }

        return res.status(200).json({ error: 0, message: 'ok' });
    } catch (err) {
        console.warn('Zalo Webhook Warning:', err.message);
        return res.status(200).json({ error: 0, message: 'ok' });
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

// Quy tắc giá đã chuyển sang services/pricing.service.js để BOQ, API báo giá
// và trợ lý AI dùng chung một bản duy nhất. Hành vi giữ nguyên 100%.
const getPrice2 = pricing.getPrice2;

/** Giá áp dụng cho một hạng (0 = vãng lai → giá niêm yết) */
const priceForTier = pricing.priceForTier;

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

/** GET /api/portal/brands — Danh sách thương hiệu kèm số lượng sản phẩm đang kinh doanh */
router.get('/brands', async (req, res) => {
    try {
        const r = await pool.query(`
            SELECT TRIM(brand) AS brand, COUNT(*)::int AS count
            FROM products
            WHERE brand IS NOT NULL AND TRIM(brand) <> '' AND retail_price IS NOT NULL
            GROUP BY TRIM(brand)
            ORDER BY count DESC, TRIM(brand) ASC
            LIMIT 40
        `);
        return res.json({ success: true, brands: r.rows });
    } catch (err) {
        return sendError(res, err, 'Portal Brands Error:');
    }
});

/**
 * GET /api/portal/combos — Danh sách Gói Combo Điện Mặt Trời Trọn Bộ & Kệ Hàng Sẵn Kho Đẩy Mạnh
 * BẢO MẬT TUYỆT ĐỐI: Chỉ trả giá bán theo hạng khách hàng (applyTierPricing), không bao giờ trả import_price / giá vốn!
 */
router.get('/combos', async (req, res) => {
    try {
        const userTier = await getViewerTier(req);
        const sysFilter = str(req.query.system_type, 30).toUpperCase();

        const prodRes = await pool.query(`
            SELECT id, sku, product_name, category, brand, image_url, unit, description, short_desc,
                   doc_datasheet, doc_manual, stock_qty,
                   retail_price, price_2, price_3, price_4, price_5, price_6, wholesale_price
            FROM products
            WHERE retail_price IS NOT NULL
        `);

        const byId = new Map();
        const bySku = new Map();
        prodRes.rows.forEach(p => {
            byId.set(Number(p.id), p);
            if (p.sku) bySku.set(String(p.sku).trim().toUpperCase(), p);
        });

        // 1. Tải CHỈ những Gói Combo mà Hội sở chủ động bật "Chia sẻ lên SUNGO Shop" (share_to_shop = TRUE)
        // Bảo vệ tuyệt đối bí mật cấu hình BOQ nội bộ của SUNGO & các công ty con!
        let rawCombos = [];
        let featuredSkus = [];
        let skuBadges = {};
        try {
            await pool.query('ALTER TABLE boq_combo_templates ADD COLUMN IF NOT EXISTS share_to_shop BOOLEAN NOT NULL DEFAULT FALSE').catch(() => {});
            const conds = ['is_active = TRUE', 'COALESCE(share_to_shop, FALSE) = TRUE'];
            const params = [];
            if (sysFilter && sysFilter !== 'ALL') {
                params.push(sysFilter);
                conds.push(`UPPER(system_type) = $${params.length}`);
            }
            const cRes = await pool.query(
                `SELECT id, combo_code, title, subtitle, system_type, category_tag, badge_label,
                        system_kwp, monthly_bill_suggest, warranty_years, phase_type, items
                 FROM boq_combo_templates
                 WHERE ${conds.join(' AND ')}
                 ORDER BY is_priority DESC, sort_order ASC, id DESC
                 LIMIT 30`,
                params
            );
            rawCombos = cRes.rows;

            const stRes = await pool.query('SELECT config FROM boq_combo_strategy WHERE id = 1 LIMIT 1');
            if (stRes.rows[0] && stRes.rows[0].config) {
                featuredSkus = Array.isArray(stRes.rows[0].config.featured_skus) ? stRes.rows[0].config.featured_skus : [];
                skuBadges = stRes.rows[0].config.sku_badges || {};
            }
        } catch (_) {
            // Fallback an toàn sang file JSON (chỉ lấy gói có share_to_shop === true)
            try {
                const fs = require('fs');
                const path = require('path');
                const fbPath = path.join(__dirname, '../data/boq-combos.json');
                if (fs.existsSync(fbPath)) {
                    const fb = JSON.parse(fs.readFileSync(fbPath, 'utf8'));
                    rawCombos = (fb.combos || []).filter(c => c.is_active !== false && c.share_to_shop === true);
                    if (sysFilter && sysFilter !== 'ALL') {
                        rawCombos = rawCombos.filter(c => String(c.system_type || '').toUpperCase() === sysFilter);
                    }
                    featuredSkus = (fb.strategy && fb.strategy.featured_skus) || [];
                    skuBadges = (fb.strategy && fb.strategy.sku_badges) || {};
                }
            } catch (__) {}
        }

        const combos = rawCombos.map(c => {
            const rawItems = Array.isArray(c.items) ? c.items : [];
            let totalPrice = 0;
            let totalRetail = 0;
            const mappedItems = [];

            for (const it of rawItems) {
                const qty = Math.max(1, Math.round(Number(it.quantity || it.qty) || 1));
                const prod = (it.product_id && byId.get(Number(it.product_id)))
                    || (it.sku && bySku.get(String(it.sku).trim().toUpperCase()));
                if (!prod || Number(prod.retail_price) <= 0) continue;

                const priced = applyTierPricing({
                    id: prod.id,
                    sku: prod.sku || '',
                    product_name: prod.product_name || '',
                    unit: prod.unit || 'Bộ',
                    image_url: sanitizeImageUrl(prod.image_url),
                    stock_qty: Math.max(0, Number(prod.stock_qty) || 0)
                }, prod, userTier);

                const lineTotal = priced.price * qty;
                const lineRetail = priced.retail_price * qty;
                totalPrice += lineTotal;
                totalRetail += lineRetail;

                mappedItems.push({
                    product_id: priced.id,
                    sku: priced.sku,
                    product_name: priced.product_name,
                    unit: priced.unit,
                    image_url: priced.image_url,
                    quantity: qty,
                    price: priced.price,
                    retail_price: priced.retail_price,
                    line_total: lineTotal
                });
            }

            return {
                id: c.id,
                combo_code: c.combo_code || `COMBO-${c.id}`,
                title: c.title || 'Gói Combo Điện Mặt Trời',
                subtitle: c.subtitle || '',
                system_type: String(c.system_type || 'HYBRID').toUpperCase(),
                badge_label: c.badge_label || '',
                system_kwp: Number(c.system_kwp) || 0,
                monthly_bill_suggest: Number(c.monthly_bill_suggest) || 0,
                warranty_years: Number(c.warranty_years) || 5,
                phase_type: c.phase_type || '1_PHASE',
                total_price: totalPrice,
                total_retail_price: totalRetail,
                savings_amount: Math.max(0, totalRetail - totalPrice),
                items: mappedItems
            };
        }).filter(c => c.items.length > 0);

        const featuredProducts = featuredSkus
            .map(sku => {
                const p = bySku.get(String(sku || '').trim().toUpperCase());
                if (!p || Number(p.retail_price) <= 0) return null;
                return applyTierPricing({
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
                    stock_status: Number(p.stock_qty) > 0 ? 'IN_STOCK' : 'PREORDER',
                    badge: skuBadges[p.sku] || '🔥 Sẵn kho giá tốt'
                }, p, userTier);
            })
            .filter(Boolean);

        return res.json({
            success: true,
            combos,
            featured_products: featuredProducts,
            user_tier: userTier,
            can_view_wholesale: userTier > 0
        });
    } catch (err) {
        return sendError(res, err, 'Portal Combos Error:');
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

/** GET /api/portal/products/lookup?code=... — Quét mã QR / SKU để xem & đặt hàng trực tiếp trên shop.sungo.vn */
router.get('/products/lookup', async (req, res) => {
    try {
        const rawCode = String(req.query.code || '').trim();
        if (!rawCode) {
            return res.status(400).json({ success: false, error: 'Chưa có mã QR hoặc mã SKU để tìm kiếm!' });
        }
        const userTier = await getViewerTier(req);

        const baseSelect = `
            SELECT id, sku, product_name, category, brand, image_url, unit, description, short_desc,
                   doc_datasheet, doc_manual, doc_catalog, stock_qty,
                   retail_price, price_2, price_3, price_4, price_5, price_6, wholesale_price
            FROM products
        `;

        let p = null;

        // 1. Khớp định dạng QR Kép (https://shop.sungo.vn/?pid=123) hoặc QR Nội Bộ (SUNGO:P:123)
        const idMatch = rawCode.match(/^SUNGO:P:(\d+)/i)
            || rawCode.match(/(?:[?&](?:pid|product|product_id|qr)=|\/p\/)(\d+)/i);
        if (idMatch) {
            const pid = parseInt(idMatch[1], 10);
            if (pid > 0) {
                const r = await pool.query(`${baseSelect} WHERE id = $1 LIMIT 1`, [pid]);
                if (r.rows.length > 0) p = r.rows[0];
            }
        }

        // 2. Khớp theo SKU (SUNGO:SKU:... hoặc mã SKU thuần)
        if (!p) {
            const skuMatch = rawCode.match(/^SUNGO:SKU:(.+)$/i);
            const candidateSku = (skuMatch ? skuMatch[1] : rawCode).trim();
            const r = await pool.query(
                `${baseSelect} WHERE UPPER(TRIM(COALESCE(sku, ''))) = UPPER($1) LIMIT 1`,
                [candidateSku]
            );
            if (r.rows.length > 0) p = r.rows[0];
        }

        // 3. Khớp ID thuần số
        if (!p && /^\d+$/.test(rawCode)) {
            const pid = parseInt(rawCode, 10);
            const r = await pool.query(`${baseSelect} WHERE id = $1 LIMIT 1`, [pid]);
            if (r.rows.length > 0) p = r.rows[0];
        }

        if (!p) {
            return res.status(404).json({
                success: false,
                error: `Không tìm thấy sản phẩm khớp với mã "${rawCode}". Vui lòng quét lại mã QR trên Menu SUNGO!`
            });
        }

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

        return res.json({
            success: true,
            product: item,
            user_tier: userTier,
            user_tier_name: TIER_NAMES[userTier] || 'Khách Vãng Lai',
            can_view_wholesale: userTier > 0
        });
    } catch (err) {
        return sendError(res, err, 'Portal Product QR Lookup Error:');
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
                    hotline: cfg.hotline_sales || '0389.537.893'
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

        const { items, recipient_name, recipient_phone, recipient_address, notes, payment_method, zalo_order_id, zalo_payment_method } = req.body || {};
        if (!Array.isArray(items) || items.length === 0) {
            throw new HttpError(400, 'Giỏ hàng trống! Vui lòng chọn sản phẩm cần đặt.');
        }
        if (items.length > 100) throw new HttpError(400, 'Đơn hàng có quá nhiều dòng sản phẩm.');

        const validMethods = ['COD', 'VIETQR', 'DEBT'];
        const selectedMethod = validMethods.includes(payment_method) ? payment_method : 'COD';
        const cleanZaloOrderId = str(zalo_order_id || '', 120) || null;
        const cleanZaloMethod = str(zalo_payment_method || '', 40) || null;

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
            `SELECT id, sku, product_name, retail_price, price_2, price_3, price_4, price_5, price_6, wholesale_price,
                    COALESCE(NULLIF(import_price::text, '')::numeric, 0) AS import_price, stock_qty
             FROM products
             WHERE id = ANY($1::int[]) AND retail_price > 0`,
            [productIds]
        );
        const prodMap = new Map(prodRes.rows.map(p => [p.id, p]));

        let totalAmount = 0;
        let totalCogs = 0;
        const verifiedItems = [];
        for (const it of items) {
            const pid = parseInt(it && it.product_id, 10);
            const p = prodMap.get(pid);
            if (!p) throw new HttpError(400, `Sản phẩm mã #${pid} không tồn tại hoặc đã ngừng kinh doanh!`);
            const qty = Math.min(100000, Math.max(1, parseInt(it.quantity, 10) || 1));
            const price = priceForTier(p, userTier); // giá luôn tính ở server
            const lineTotal = price * qty;
            const unitCost = Math.max(0, Math.round(Number(p.import_price) || 0));
            totalAmount += lineTotal;
            totalCogs += unitCost * qty;
            verifiedItems.push({ product_id: p.id, sku: p.sku || '', product_name: p.product_name, quantity: qty, price, total: lineTotal, cost_price: unitCost });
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
        const grossProfit = Math.round(totalAmount - totalCogs);
        const insertOrderRes = await client.query(
            `INSERT INTO orders
             (order_code, customer_id, customer_name, customer_phone, customer_address,
              recipient_name, recipient_phone, subtotal_amount, total_amount, paid_amount,
              cost_of_goods, gross_profit, net_profit, status, payment_method, notes,
              zalo_order_id, zalo_payment_method, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, $10, $11, $12, 'PENDING', $13, $14, $15, $16, NOW())
             RETURNING id, order_code, total_amount, status, created_at`,
            [
                orderCode, customer.id, custName, finalPhone, finalAddress, finalName, finalPhone,
                String(totalAmount), totalAmount, String(Math.round(totalCogs)), String(grossProfit), String(grossProfit), selectedMethod,
                finalNotes ? `[Đặt qua Cổng Khách Hàng] ${finalNotes}` : '[Đặt qua Cổng Khách Hàng]',
                cleanZaloOrderId, cleanZaloMethod
            ]
        );
        const newOrder = insertOrderRes.rows[0];

        for (const it of verifiedItems) {
            await client.query(
                `INSERT INTO order_items (order_id, product_id, sku, product_name, quantity, price, total, cost_price)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [newOrder.id, it.product_id, it.sku, it.product_name, it.quantity, it.price, it.total, it.cost_price]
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

/**
 * Đặt hàng lẻ không cần đăng nhập (trên iOS App & Zalo Mini App)
 * POST /api/portal/orders/guest
 * Chỉ tính theo Giá bán lẻ niêm yết (retail_price) và CHỈ chấp nhận COD hoặc VIETQR.
 */
router.post('/orders/guest', async (req, res) => {
    const client = await pool.connect();
    let inTx = false;
    try {
        if (!rateLimit('guest_order:' + clientIp(req), 12, 60 * 60 * 1000)) {
            throw new HttpError(429, 'Quý khách gửi quá nhiều đơn trong thời gian ngắn, vui lòng gọi Hotline ' + HOTLINE);
        }

        const { items, recipient_name, recipient_phone, recipient_address, notes, payment_method, source_channel, zalo_order_id, zalo_payment_method } = req.body || {};
        if (!Array.isArray(items) || items.length === 0) {
            throw new HttpError(400, 'Giỏ hàng trống! Vui lòng chọn sản phẩm cần đặt.');
        }
        if (items.length > 50) throw new HttpError(400, 'Đơn hàng vượt quá số dòng sản phẩm cho phép.');

        const finalName = str(recipient_name, 150);
        const finalPhone = normalizeVnPhone(recipient_phone);
        const finalAddress = str(recipient_address, 500);
        const finalNotes = str(notes, 1000);
        const channelLabel = source_channel === 'ZALO_MINIAPP' ? 'Zalo Mini App' : 'iOS App';
        const cleanZaloOrderId = str(zalo_order_id || '', 120) || null;
        const cleanZaloMethod = str(zalo_payment_method || '', 40) || null;

        if (finalName.length < 2) throw new HttpError(400, 'Vui lòng nhập họ tên người nhận hàng.');
        if (!finalPhone) throw new HttpError(400, 'Số điện thoại người nhận không hợp lệ (cần 10 số).');
        if (finalAddress.length < 5) throw new HttpError(400, 'Vui lòng nhập địa chỉ nhận hàng chi tiết.');

        const selectedMethod = payment_method === 'VIETQR' ? 'VIETQR' : 'COD';

        await client.query('BEGIN');
        inTx = true;

        const productIds = [...new Set(items.map(it => parseInt(it && it.product_id, 10)).filter(Boolean))];
        const prodRes = await client.query(
            `SELECT id, sku, product_name, retail_price,
                    COALESCE(NULLIF(import_price::text, '')::numeric, 0) AS import_price
             FROM products
             WHERE id = ANY($1::int[]) AND retail_price > 0`,
            [productIds]
        );
        const prodMap = new Map(prodRes.rows.map(p => [p.id, p]));

        let totalAmount = 0;
        let totalCogs = 0;
        const verifiedItems = [];
        for (const it of items) {
            const pid = parseInt(it && it.product_id, 10);
            const p = prodMap.get(pid);
            if (!p) throw new HttpError(400, `Sản phẩm mã #${pid} không tồn tại hoặc cần liên hệ báo giá!`);
            const qty = Math.min(10000, Math.max(1, parseInt(it.quantity, 10) || 1));
            const price = Math.round(Number(p.retail_price) || 0);
            const lineTotal = price * qty;
            const unitCost = Math.max(0, Math.round(Number(p.import_price) || 0));
            totalAmount += lineTotal;
            totalCogs += unitCost * qty;
            verifiedItems.push({ product_id: p.id, sku: p.sku || '', product_name: p.product_name, quantity: qty, price, total: lineTotal, cost_price: unitCost });
        }

        // Gắn customer_id nếu SĐT trùng khách có sẵn trong CRM (không làm lộ thông tin khách ra ngoài)
        const matchedCust = await client.query(
            `SELECT id FROM customers WHERE regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') = ANY($1::text[]) ORDER BY id ASC LIMIT 1`,
            [phoneVariants(finalPhone)]
        );
        const linkedCustomerId = matchedCust.rows[0] ? matchedCust.rows[0].id : null;

        const orderCode = (source_channel === 'ZALO_MINIAPP' ? 'DH-ZALO-' : 'DH-APP-') + crypto.randomInt(100000000, 999999999);
        const grossProfit = Math.round(totalAmount - totalCogs);
        const insertOrderRes = await client.query(
            `INSERT INTO orders
             (order_code, customer_id, customer_name, customer_phone, customer_address,
              recipient_name, recipient_phone, subtotal_amount, total_amount, paid_amount,
              cost_of_goods, gross_profit, net_profit, status, payment_method, notes,
              zalo_order_id, zalo_payment_method, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, $10, $11, $12, 'PENDING', $13, $14, $15, $16, NOW())
             RETURNING id, order_code, total_amount, status, created_at`,
            [
                orderCode, linkedCustomerId, finalName, finalPhone, finalAddress, finalName, finalPhone,
                String(totalAmount), totalAmount, String(Math.round(totalCogs)), String(grossProfit), String(grossProfit), selectedMethod,
                finalNotes ? `[Đặt lẻ qua ${channelLabel}] ${finalNotes}` : `[Đặt lẻ qua ${channelLabel}]`,
                cleanZaloOrderId, cleanZaloMethod
            ]
        );
        const newOrder = insertOrderRes.rows[0];

        for (const it of verifiedItems) {
            await client.query(
                `INSERT INTO order_items (order_id, product_id, sku, product_name, quantity, price, total, cost_price)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [newOrder.id, it.product_id, it.sku, it.product_name, it.quantity, it.price, it.total, it.cost_price]
            );
        }

        await client.query('COMMIT');
        inTx = false;

        const transferMemo = `TT ${orderCode}`;
        const bInfo = await getDynamicBankInfo();

        notifyStaff({
            type: 'ORDER',
            title: `📲 Đơn Khách Lẻ (${channelLabel}): ${orderCode}`,
            body: `Khách: ${finalName} (${finalPhone}) • Tổng: ${fmtVnd(totalAmount)} đ • ${selectedMethod}`,
            link: `#order-history?order_id=${newOrder.id}`,
            sender_id: null,
            sender_name: `${channelLabel} (${finalName})`,
            target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE', 'SALES', 'TRUONG_PHONG_KD', 'SALE_LEAD', 'SALE_ADMIN', 'NHAN_VIEN_KHO', 'WAREHOUSE', 'KE_TOAN'],
            data: { order_id: newOrder.id, order_code: orderCode, customer_name: finalName, amount: totalAmount, method: selectedMethod, source: source_channel || 'MOBILE_APP' }
        });

        return res.json({
            success: true,
            message: 'Đặt hàng thành công! Nhân viên SUNGO sẽ sớm liên hệ xác nhận giao hàng.',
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
        return sendError(res, err, 'Portal Guest Order Error:');
    } finally {
        client.release();
    }
});

function parseProofImages(raw) {
    if (!raw) return [];
    if (Array.isArray(raw)) return raw.filter(Boolean).map(u => sanitizeImageUrl(String(u)));
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) return parsed.filter(Boolean).map(u => sanitizeImageUrl(String(u)));
        } catch (_) {
            if (raw.startsWith('/') || raw.startsWith('http')) return [sanitizeImageUrl(raw)];
        }
    }
    return [];
}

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
        carrier_address: o.carrier_address || '',
        driver_name: o.driver_name || '',
        license_plate: o.license_plate || o.vehicle_plate || '',
        shipping_note: o.shipping_note || '',
        delivery_proofs: parseProofImages(o.delivery_proofs),
        notes: o.notes,
        cancel_reason: o.cancel_reason,
        created_at: o.created_at,
        items: items || [],
        qr_url: (paid < total && o.status !== 'CANCELLED') ? vietQrUrl(total - paid, memo, bInfo) : null,
        can_cancel: o.status === 'PENDING',
        zalo_order_id: o.zalo_order_id || null,
        zalo_payment_method: o.zalo_payment_method || null,
        zalo_result_code: (o.zalo_result_code === 1 || o.zalo_result_code === 0 || o.zalo_result_code === -1)
            ? Number(o.zalo_result_code)
            : null,
        zalo_synced_at: o.zalo_synced_at || null
    };
}

const ORDER_COLS = `id, order_code, total_amount, paid_amount, status, payment_method,
    delivery_company, carrier_address, driver_name, license_plate, shipping_note, delivery_proofs,
    notes, cancel_reason, recipient_name, recipient_phone, customer_address,
    zalo_order_id, zalo_payment_method, zalo_result_code, zalo_synced_at, created_at`;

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
            `SELECT order_id, product_id, sku, product_name, quantity, price, total, serial_number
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
            `SELECT id, product_id, sku, product_name, quantity, price, total, serial_number FROM order_items WHERE order_id = $1`,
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
        // Đồng bộ trạng thái Thất bại (-1) sang Zalo Checkout SDK nếu đơn gắn zalo_order_id
        await zaloCheckout.syncErpOrderWithZaloById(o.id, { resultCode: -1, force: true });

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

async function loadAuthorizedPortalOrGuestOrder(req, rawCode, rawPhone) {
    const code = str(rawCode || '', 60);
    if (!code) throw new HttpError(404, 'Không tìm thấy đơn hàng!');

    const orderRes = await pool.query(
        `SELECT ${ORDER_COLS}, customer_id, customer_name, customer_phone
         FROM orders
         WHERE order_code = $1
         LIMIT 1`,
        [code]
    );
    const o = orderRes.rows[0];
    if (!o) throw new HttpError(404, 'Không tìm thấy đơn hàng!');

    const authedCustomer = await loadPortalCustomer(req).catch(() => null);
    if (authedCustomer && o.customer_id && Number(o.customer_id) === Number(authedCustomer.id)) {
        return o;
    }

    const inputVariants = phoneVariants(rawPhone);
    const orderPhones = new Set([
        ...phoneVariants(o.recipient_phone),
        ...phoneVariants(o.customer_phone)
    ]);
    const phoneMatched = inputVariants.some(v => orderPhones.has(v));
    if (!phoneMatched) {
        throw new HttpError(403, 'Thông tin số điện thoại xác thực đơn hàng không khớp.');
    }
    return o;
}

/**
 * Liên kết mã `orderId` trả về từ Zalo Checkout SDK (`Payment.createOrder`) với đơn hàng ERP
 * POST /api/portal/orders/:code/zalo-link
 */
router.post('/orders/:code/zalo-link', async (req, res) => {
    try {
        if (!rateLimit('zalo_link:' + clientIp(req), 40, 15 * 60 * 1000)) {
            throw new HttpError(429, 'Thao tác quá nhiều lần, vui lòng thử lại sau ít phút.');
        }
        const { zalo_order_id, zalo_payment_method, recipient_phone } = req.body || {};
        const cleanZaloId = str(zalo_order_id || '', 120);
        if (!cleanZaloId) throw new HttpError(400, 'Thiếu mã giao dịch Zalo Checkout SDK.');
        const cleanMethod = str(zalo_payment_method || '', 40) || null;

        const o = await loadAuthorizedPortalOrGuestOrder(req, req.params.code, recipient_phone);
        const upd = await pool.query(
            `UPDATE orders
             SET zalo_order_id = $1,
                 zalo_payment_method = COALESCE($2, zalo_payment_method)
             WHERE id = $3
             RETURNING id, order_code, status, zalo_order_id, zalo_payment_method, zalo_result_code`,
            [cleanZaloId, cleanMethod, o.id]
        );
        await zaloCheckout.logCheckoutEvent({
            zaloOrderId: cleanZaloId,
            erpOrderId: o.id,
            orderCode: o.order_code,
            eventType: 'client_order_linked',
            method: cleanMethod || o.payment_method,
            payload: { order_code: o.order_code }
        });
        return res.json({
            success: true,
            order: upd.rows[0]
        });
    } catch (err) {
        return sendError(res, err, 'Portal Zalo Order Link Error:');
    }
});

/**
 * Tra cứu trạng thái đơn hàng & trạng thái giao dịch Zalo Checkout SDK
 * GET /api/portal/orders/:code/zalo-status?phone=...
 */
router.get('/orders/:code/zalo-status', async (req, res) => {
    try {
        const o = await loadAuthorizedPortalOrGuestOrder(req, req.params.code, req.query.phone);
        const bInfo = await getDynamicBankInfo();
        const dto = orderDto(o, [], bInfo);
        dto.bank_info = { ...bInfo, transfer_memo: `TT ${o.order_code}`, amount: dto.remaining_amount };
        return res.json({
            success: true,
            order: dto
        });
    } catch (err) {
        return sendError(res, err, 'Portal Zalo Order Status Error:');
    }
});

/**
 * Cập nhật trạng thái hủy đơn (cả khách lẻ & đại lý) và đồng bộ sang Zalo Checkout SDK (`cod-callback-payment` / `bank-callback-payment`)
 * POST /api/portal/orders/:code/zalo-action
 */
router.post('/orders/:code/zalo-action', async (req, res) => {
    try {
        if (!rateLimit('zalo_act:' + clientIp(req), 30, 15 * 60 * 1000)) {
            throw new HttpError(429, 'Thao tác quá nhiều lần, vui lòng thử lại sau ít phút.');
        }
        const { action, recipient_phone, reason, zalo_order_id, zalo_payment_method } = req.body || {};
        const o = await loadAuthorizedPortalOrGuestOrder(req, req.params.code, recipient_phone);

        // Nếu truyền kèm zalo_order_id lúc đóng popup thanh toán sớm thì gắn trước khi đồng bộ
        const incomingZaloId = str(zalo_order_id || '', 120);
        const incomingZaloMethod = str(zalo_payment_method || '', 40);
        if (incomingZaloId && !o.zalo_order_id) {
            await pool.query(
                `UPDATE orders
                 SET zalo_order_id = $1,
                     zalo_payment_method = COALESCE(NULLIF($2, ''), zalo_payment_method)
                 WHERE id = $3`,
                [incomingZaloId, incomingZaloMethod, o.id]
            );
            o.zalo_order_id = incomingZaloId;
            if (incomingZaloMethod) o.zalo_payment_method = incomingZaloMethod;
        }

        if (action === 'cancel') {
            if (o.status !== 'PENDING' && o.status !== 'CANCELLED') {
                throw new HttpError(400, `Đơn hàng đang được xử lý (${o.status}), vui lòng liên hệ Hotline SUNGO ${HOTLINE} để được hỗ trợ.`);
            }
            const cancelReason = str(reason || '', 300) || 'Khách hàng hủy đơn / hủy thanh toán trên Zalo Mini App';
            if (o.status === 'PENDING') {
                await pool.query(
                    `UPDATE orders SET status = 'CANCELLED', cancel_reason = $1 WHERE id = $2 AND status = 'PENDING'`,
                    [cancelReason, o.id]
                );
                notifyStaff({
                    type: 'ORDER_CANCEL',
                    title: `⚠️ Khách hủy đơn Zalo Mini App: ${o.order_code}`,
                    body: `Khách: ${o.recipient_name || o.customer_name} vừa hủy đơn. Lý do: "${cancelReason}"`,
                    link: `#order-history?order_id=${o.id}`,
                    sender_id: null,
                    sender_name: `Zalo Mini App (${o.recipient_name || o.customer_name})`,
                    target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE', 'SALES', 'SALE_ADMIN', 'NHAN_VIEN_KHO', 'KE_TOAN'],
                    data: { order_id: o.id, order_code: o.order_code, cancel_reason: cancelReason }
                });
            }
            const syncRes = await zaloCheckout.syncErpOrderWithZaloById(o.id, { resultCode: -1, force: true });
            return res.json({
                success: true,
                message: 'Đã hủy đơn hàng và cập nhật trạng thái giao dịch thất bại trên Zalo.',
                zalo_result_code: -1,
                zalo_sync: syncRes
            });
        }

        if (action === 'sandbox_confirm_success') {
            const zm = String(o.zalo_payment_method || '').toUpperCase();
            if (!zm.endsWith('_SANDBOX')) {
                throw new HttpError(403, 'Thao tác mô phỏng xác nhận thanh toán chỉ khả dụng cho giao dịch Sandbox.');
            }
            const syncRes = await zaloCheckout.syncErpOrderWithZaloById(o.id, { resultCode: 1, force: true });
            return res.json({
                success: true,
                message: 'Đã xác nhận giao dịch Sandbox thành công trên Zalo Checkout SDK.',
                zalo_result_code: 1,
                zalo_sync: syncRes
            });
        }

        throw new HttpError(400, 'Thao tác không hợp lệ.');
    } catch (err) {
        return sendError(res, err, 'Portal Zalo Order Action Error:');
    }
});

// ===========================================================================
// MÁY TÍNH CÔNG SUẤT ĐIỆN MẶT TRỜI (KẾT HỢP CÁCH 1 + CÁCH 2 TỪ SUNGO ERP)
// & ENGINE XUẤT BÁO GIÁ PDF AI ĐA PHONG CÁCH CHO THỢ / ĐẠI LÝ
// ===========================================================================

function foldViText(s) {
    return String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .toLowerCase();
}

function isPumpRelatedText(folded) {
    return /\b(bom|pump|solpump|motor|vfd|gieng|tuoi)\b/.test(folded);
}

function extractPanelWattFromProduct(p) {
    const txt = foldViText(`${p.product_name || ''} ${p.short_desc || ''}`);
    const matches = [...txt.matchAll(/(\d{3})\s*w(?:p)?\b/g)];
    for (const m of matches) {
        const w = Number(m[1]);
        if (w >= 350 && w <= 850) return w;
    }
    return 585;
}

function extractInverterKwFromProduct(p) {
    const txt = foldViText(`${p.product_name || ''} ${p.short_desc || ''}`);
    const matches = [...txt.matchAll(/(\d+(?:[.,]\d+)?)\s*kw(?!h)\b/g)];
    for (const m of matches) {
        const kw = parseFloat(String(m[1]).replace(',', '.'));
        if (kw >= 1.5 && kw <= 150) return kw;
    }
    const ktl = txt.match(/(\d{1,3})\s*ktl\b/);
    if (ktl) {
        const kw = Number(ktl[1]);
        if (kw >= 2 && kw <= 150) return kw;
    }
    return 6;
}

function extractBatteryKwhFromProduct(p) {
    const txt = foldViText(`${p.product_name || ''} ${p.short_desc || ''}`);
    const kwhMatches = [...txt.matchAll(/(\d+(?:[.,]\d+)?)\s*kwh\b/g)];
    for (const m of kwhMatches) {
        const kwh = parseFloat(String(m[1]).replace(',', '.'));
        if (kwh >= 2 && kwh <= 120) return kwh;
    }
    const ahMatch = txt.match(/(\d{2,3})\s*ah\b/);
    if (ahMatch) {
        const ah = Number(ahMatch[1]);
        if (ah >= 280) return Number(((ah * 51.2) / 1000).toFixed(2));
        if (ah >= 180) return 10.24;
        if (ah >= 90) return 5.12;
    }
    const kwFallback = txt.match(/(\d+(?:[.,]\d+)?)\s*kw\b/);
    if (kwFallback) {
        const v = parseFloat(String(kwFallback[1]).replace(',', '.'));
        if (v >= 4 && v <= 60) return v;
    }
    return 5.12;
}

function mapPortalCalcProduct(prod, userTier, badgeOverride = '') {
    const priced = applyTierPricing({
        id: prod.id,
        sku: prod.sku || '',
        product_name: prod.product_name || '',
        category: prod.category || '',
        brand: prod.brand || '',
        image_url: sanitizeImageUrl(prod.image_url),
        unit: prod.unit || 'Bộ',
        short_desc: prod.short_desc || '',
        description: prod.description || '',
        doc_datasheet: prod.doc_datasheet || null,
        doc_manual: prod.doc_manual || null,
        stock_qty: Math.max(0, Number(prod.stock_qty) || 0),
        stock_status: Number(prod.stock_qty) > 0 ? 'IN_STOCK' : 'PREORDER',
        badge: badgeOverride || ''
    }, prod, userTier);
    return priced;
}

function detectComboItemRole(prod) {
    const nameFold = foldViText(prod.product_name || '');
    const hay = foldViText(`${prod.product_name || ''} ${prod.category || ''}`);
    const retail = Number(prod.retail_price) || 0;

    if (
        retail >= 1000000 &&
        !nameFold.includes('day ') &&
        !nameFold.includes('kep ') &&
        !nameFold.includes('bat ') &&
        (nameFold.includes('tam pin') || nameFold.includes('pin mat troi') || /\b\d{3}\s*w(?:p)?\b/.test(nameFold))
    ) {
        return { key: 'PANEL', label: 'TẤM PIN N-TYPE HIỆU SUẤT CAO' };
    }
    if (
        retail >= 4000000 &&
        !nameFold.includes('tu dien') &&
        !nameFold.includes('pin luu tru') &&
        (nameFold.includes('bien tan') || nameFold.includes('inverter') || nameFold.includes('hybrid') || nameFold.includes('hoa luoi'))
    ) {
        return { key: 'INVERTER', label: 'BIẾN TẦN CHÍNH HÃNG' };
    }
    if (
        retail >= 8000000 &&
        !nameFold.includes('day ') &&
        !nameFold.includes('cap ') &&
        (nameFold.includes('pin luu tru') || nameFold.includes('luu tru') || nameFold.includes('lifepo4') || nameFold.includes('lithium') || /\b\d+(?:[.,]\d+)?\s*kwh\b/.test(nameFold))
    ) {
        return { key: 'BATTERY', label: 'PIN LƯU TRỮ LITHIUM LIFEPO4' };
    }
    if (retail >= 500000 && hay.includes('tu dien')) {
        return { key: 'CABINET', label: 'TỦ ĐIỆN BẢO VỆ AC/DC ĐỒNG BỘ' };
    }
    return { key: 'ACCESSORY', label: 'VẬT TƯ PHỤ & PHỤ KIỆN LẮP ĐẶT' };
}

/**
 * GET /api/portal/solar-calculator/recommend
 * Kết hợp Cách 2 (Ưu tiên Mẫu Combo BOQ chuẩn trên ERP) + Cách 1 (Bảng Thiết Bị Chủ Lực theo Mốc Công Suất trên ERP)
 */
router.get('/solar-calculator/recommend', async (req, res) => {
    try {
        const userTier = await getViewerTier(req);
        const monthlyBill = Math.max(300000, Math.min(200000000, Number(req.query.monthly_bill) || 2500000));
        const systemMode = String(req.query.system_mode || 'HYBRID').toUpperCase() === 'ON_GRID' ? 'ON_GRID' : 'HYBRID';
        const erpSysType = systemMode === 'HYBRID' ? 'HYBRID' : 'ONGRID';
        const phaseMode = String(req.query.phase_mode || '1P').toUpperCase() === '3P' ? '3P' : '1P';
        const erpPhaseType = phaseMode === '3P' ? '3_PHASE' : '1_PHASE';
        const dayRatioRaw = Number(req.query.day_ratio);
        const dayRatio = Number.isFinite(dayRatioRaw) && dayRatioRaw >= 0.15 && dayRatioRaw <= 0.95 ? dayRatioRaw : 0.5;
        const modeParam = String(req.query.mode || 'auto').toLowerCase(); // 'auto' | 'equipment' | 'combo'
        const forcedComboId = Number(req.query.combo_id) || 0;

        // 1. Tải toàn bộ sản phẩm hợp lệ từ kho
        const prodRes = await pool.query(`
            SELECT id, sku, product_name, category, brand, image_url, unit, description, short_desc,
                   doc_datasheet, doc_manual, stock_qty,
                   retail_price, price_2, price_3, price_4, price_5, price_6, wholesale_price
            FROM products
            WHERE retail_price IS NOT NULL AND retail_price > 0
        `);
        const allProds = prodRes.rows;
        const bySku = new Map();
        const byId = new Map();
        allProds.forEach(p => {
            byId.set(Number(p.id), p);
            if (p.sku) bySku.set(String(p.sku).trim().toUpperCase(), p);
        });

        // 2. Tải Chiến lược Thiết bị chủ lực & Gói Combo mẫu từ ERP
        let strategy = {};
        let rawCombos = [];
        try {
            const stRes = await pool.query('SELECT config FROM boq_combo_strategy WHERE id = 1 LIMIT 1');
            if (stRes.rows[0] && stRes.rows[0].config) {
                strategy = stRes.rows[0].config;
            }
            await pool.query('ALTER TABLE boq_combo_templates ADD COLUMN IF NOT EXISTS share_to_shop BOOLEAN NOT NULL DEFAULT FALSE').catch(() => {});
            const cbRes = await pool.query(
                `SELECT id, combo_code, title, subtitle, system_type, category_tag, badge_label,
                        system_kwp, monthly_bill_suggest, warranty_years, phase_type,
                        items, labor_items, include_labor, technical_notes, is_priority, sort_order
                 FROM boq_combo_templates
                 WHERE is_active = TRUE AND COALESCE(share_to_shop, FALSE) = TRUE AND UPPER(system_type) = $1
                 ORDER BY is_priority DESC, sort_order ASC, id DESC`,
                [erpSysType]
            );
            rawCombos = cbRes.rows;
        } catch (_) {
            // Nếu bảng chưa khởi tạo thì dùng thuật toán mặc định an toàn
        }

        const skuBadges = (strategy && strategy.sku_badges) || {};
        const defSys = (strategy && strategy.default_by_system && strategy.default_by_system[erpSysType]) || {};
        const calcCfg = (strategy && strategy.calculator_config) || {};
        const matchComboFirst = calcCfg.match_combo_first !== false;
        const tolerancePct = Math.max(5, Math.min(50, Number(calcCfg.combo_tolerance_pct) || 22));

        // 3. Tính nhu cầu công suất nền tảng từ hóa đơn tiền điện
        const avgTariff = monthlyBill > 4000000 ? 3150 : monthlyBill > 2000000 ? 2850 : 2550;
        const estConsumptionKwh = Math.max(120, Math.round(monthlyBill / avgTariff));
        const targetOffsetRatio = systemMode === 'HYBRID'
            ? Math.min(0.92, Math.max(0.75, dayRatio + 0.35))
            : Math.min(0.82, Math.max(0.42, dayRatio + 0.1));
        const targetGenKwh = estConsumptionKwh * targetOffsetRatio;
        const rawTargetKwp = Math.max(2.5, targetGenKwh / 120);

        // 4. Xây dựng danh sách Thiết bị Thay thế chuẩn theo 4 nhóm (loại trừ tuyệt đối hàng Bơm nước)
        const nonPumpProds = allProds
            .filter(p => !isPumpRelatedText(foldViText(`${p.product_name} ${p.category || ''}`)))
            .sort((a, b) => Number(b.stock_qty || 0) - Number(a.stock_qty || 0));

        const panelCandidates = nonPumpProds.filter(p => {
            const hay = foldViText(`${p.product_name} ${p.category || ''}`);
            const price = Number(p.retail_price) || 0;
            return (
                price >= 1200000 &&
                price <= 5500000 &&
                !hay.includes('bien tan') &&
                !hay.includes('luu tru') &&
                !hay.includes('den ') &&
                (hay.includes('tam pin') || hay.includes('pin mat troi') || /\b\d{3}\s*w(?:p)?\b/.test(hay))
            );
        });

        const inverterCandidates = nonPumpProds.filter(p => {
            const hay = foldViText(`${p.product_name} ${p.category || ''}`);
            const price = Number(p.retail_price) || 0;
            if (
                price < 4500000 ||
                hay.includes('tam pin') ||
                hay.includes('pin luu tru') ||
                hay.includes('tu dien') ||
                hay.includes('dong ho') ||
                hay.includes('ct ') ||
                hay.includes('wifi')
            ) {
                return false;
            }
            const hasInvWord = hay.includes('bien tan') || hay.includes('inverter') || hay.includes('hybrid') || hay.includes('hoa luoi');
            if (!hasInvWord) return false;
            const isHybrid = hay.includes('hybrid') || hay.includes('luu tru');
            if (systemMode === 'HYBRID' && !isHybrid) return false;
            if (systemMode === 'ON_GRID' && isHybrid) return false;
            return true;
        });

        const batteryCandidates = nonPumpProds.filter(p => {
            const hay = foldViText(`${p.product_name} ${p.category || ''}`);
            const price = Number(p.retail_price) || 0;
            return (
                price >= 10000000 &&
                !hay.includes('bien tan') &&
                !hay.includes('tam pin') &&
                !hay.includes('cap ') &&
                !hay.includes('tu dien') &&
                (hay.includes('pin luu tru') || hay.includes('luu tru') || hay.includes('lithium') || hay.includes('lifepo4'))
            );
        });

        const cabinetCandidates = nonPumpProds.filter(p => {
            const hay = foldViText(`${p.product_name} ${p.category || ''}`);
            const price = Number(p.retail_price) || 0;
            return (
                price >= 700000 &&
                price <= 18000000 &&
                hay.includes('tu dien') &&
                !hay.includes('ats cong nghiep')
            );
        });

        // 5. Chuẩn bị danh sách Gói Combo khả dụng của hệ này để khớp Cách 2
        const validCombos = rawCombos
            .map(cb => {
                const rawItems = Array.isArray(cb.items) ? cb.items : [];
                const mapped = [];
                for (const it of rawItems) {
                    const qty = Math.max(1, Math.round(Number(it.quantity || it.qty) || 1));
                    const prod = (it.sku && bySku.get(String(it.sku).trim().toUpperCase()))
                        || (it.product_id && byId.get(Number(it.product_id)));
                    if (!prod || Number(prod.retail_price) <= 0) continue;
                    const roleInfo = detectComboItemRole(prod);
                    mapped.push({
                        role_key: roleInfo.key,
                        role_label: roleInfo.label,
                        qty,
                        raw_prod: prod,
                        product: mapPortalCalcProduct(prod, userTier, skuBadges[prod.sku] || '')
                    });
                }
                const rawLabor = Array.isArray(cb.labor_items) ? cb.labor_items : [];
                const laborFee = cb.include_labor !== false
                    ? rawLabor.reduce((s, lb) => s + (Math.max(1, Number(lb.qty) || 1) * Math.max(0, Number(lb.price) || 0)), 0)
                    : 0;
                return {
                    ...cb,
                    system_kwp: Number(cb.system_kwp) || 0,
                    monthly_bill_suggest: Number(cb.monthly_bill_suggest) || 0,
                    mapped_items: mapped,
                    labor_fee_suggest: laborFee
                };
            })
            .filter(cb => cb.mapped_items.length > 0);

        let chosenCombo = null;
        if (forcedComboId > 0) {
            chosenCombo = validCombos.find(c => Number(c.id) === forcedComboId) || null;
        } else if (modeParam !== 'equipment' && matchComboFirst && validCombos.length > 0) {
            // Tìm Combo cùng pha (hoặc nếu >=12kW có thể khớp linh hoạt) trong ngưỡng tolerancePct
            const samePhaseCombos = validCombos.filter(c => String(c.phase_type || '1_PHASE').toUpperCase() === erpPhaseType);
            const poolCombos = samePhaseCombos.length > 0 ? samePhaseCombos : [];

            let bestScore = Infinity;
            for (const cb of poolCombos) {
                const kwpDiffPct = cb.system_kwp > 0
                    ? (Math.abs(cb.system_kwp - rawTargetKwp) / rawTargetKwp) * 100
                    : 999;
                const billDiffPct = cb.monthly_bill_suggest > 0
                    ? (Math.abs(cb.monthly_bill_suggest - monthlyBill) / monthlyBill) * 100
                    : 999;
                const effDiff = Math.min(kwpDiffPct, billDiffPct);
                if (effDiff <= tolerancePct) {
                    const priorityBonus = cb.is_priority ? -2.5 : 0;
                    if (effDiff + priorityBonus < bestScore) {
                        bestScore = effDiff + priorityBonus;
                        chosenCombo = cb;
                    }
                }
            }
        }

        const nearbyCombos = validCombos.slice(0, 5).map(cb => ({
            id: cb.id,
            combo_code: cb.combo_code,
            title: cb.title,
            badge_label: cb.badge_label || '',
            system_kwp: cb.system_kwp,
            monthly_bill_suggest: cb.monthly_bill_suggest,
            phase_type: cb.phase_type || '1_PHASE',
            warranty_years: Number(cb.warranty_years) || 5
        }));

        let finalItems = [];
        let panelCount = 0;
        let panelWatt = 585;
        let systemKwp = 0;
        let inverterKw = 0;
        let inverterQty = 1;
        let batteryKwh = 0;
        let batteryQty = 0;
        let phaseHint = '';
        let installFeeSuggest = 0;
        let technicalNotes = '';
        let source = 'ERP_STRATEGY';

        if (chosenCombo) {
            // =================================================================
            // CÁCH 2: ÁP DỤNG ĐÚNG BỘ VẬT TƯ TRONG GÓI COMBO MẪU TRÊN ERP
            // =================================================================
            source = 'ERP_COMBO';
            finalItems = chosenCombo.mapped_items.map(it => ({
                role_key: it.role_key,
                role_label: it.role_label,
                qty: it.qty,
                product: it.product
            }));

            const panelLine = chosenCombo.mapped_items.find(x => x.role_key === 'PANEL');
            if (panelLine) {
                panelWatt = extractPanelWattFromProduct(panelLine.raw_prod);
                panelCount = panelLine.qty;
                systemKwp = Number(((panelCount * panelWatt) / 1000).toFixed(2));
            } else {
                systemKwp = chosenCombo.system_kwp || Number(rawTargetKwp.toFixed(2));
                panelCount = Math.max(4, Math.round((systemKwp * 1000) / 585));
            }

            const invLine = chosenCombo.mapped_items.find(x => x.role_key === 'INVERTER');
            if (invLine) {
                inverterQty = invLine.qty;
                inverterKw = Number((extractInverterKwFromProduct(invLine.raw_prod) * inverterQty).toFixed(1));
            } else {
                inverterKw = Math.round(systemKwp);
            }

            const batLine = chosenCombo.mapped_items.find(x => x.role_key === 'BATTERY');
            if (batLine && systemMode === 'HYBRID') {
                batteryQty = batLine.qty;
                batteryKwh = Number((extractBatteryKwhFromProduct(batLine.raw_prod) * batteryQty).toFixed(2));
            }

            installFeeSuggest = chosenCombo.labor_fee_suggest > 0
                ? chosenCombo.labor_fee_suggest
                : Math.round(systemKwp * 950000);
            technicalNotes = chosenCombo.technical_notes || chosenCombo.subtitle || '';
        } else {
            // =================================================================
            // CÁCH 1: TÍNH THEO BẢNG THIẾT BỊ CHỦ LỰC ERP & ĐỊNH LƯỢNG CHUẨN KỸ THUẬT
            // =================================================================
            source = 'ERP_STRATEGY';

            const pickBySku = (sku, validPool) => {
                const clean = String(sku || '').trim().toUpperCase();
                if (!clean) return null;
                const p = bySku.get(clean);
                if (!p) return null;
                if (isPumpRelatedText(foldViText(`${p.product_name} ${p.category || ''}`))) return null;
                if (Array.isArray(validPool) && validPool.length > 0 && !validPool.some(x => x.id === p.id)) {
                    // Vẫn cho phép nếu Admin chủ đích chọn SKU trên ERP (miễn không phải hàng bơm)
                    return p;
                }
                return p;
            };

            // 1) TẤM PIN MẶT TRỜI CHỦ LỰC (tính đúng Wp thực tế của tấm pin)
            const chosenPanel = pickBySku(calcCfg.panel_sku, panelCandidates)
                || pickBySku(defSys.panel_sku, panelCandidates)
                || panelCandidates[0]
                || null;

            panelWatt = chosenPanel ? extractPanelWattFromProduct(chosenPanel) : 585;
            const rawPanels = Math.max(4, Math.ceil((rawTargetKwp * 1000) / panelWatt));
            panelCount = rawPanels >= 8 && rawPanels % 2 === 1 ? rawPanels + 1 : rawPanels;
            systemKwp = Number(((panelCount * panelWatt) / 1000).toFixed(2));

            if (chosenPanel) {
                finalItems.push({
                    role_key: 'PANEL',
                    role_label: `TẤM PIN N-TYPE ${panelWatt}WP HIỆU SUẤT CAO`,
                    qty: panelCount,
                    product: mapPortalCalcProduct(chosenPanel, userTier, skuBadges[chosenPanel.sku] || '')
                });
            }

            // 2) BIẾN TẦN CHỦ LỰC THEO DẢI CÔNG SUẤT & PHA (Tự ghép song song nếu vượt công suất 1 máy)
            const targetInvKw = systemKwp * 0.92;
            const invCfgMap = (calcCfg.inverters && typeof calcCfg.inverters === 'object') ? calcCfg.inverters : {};
            let configuredInvSku = '';

            if (systemMode === 'HYBRID') {
                if (phaseMode === '1P') {
                    const b = invCfgMap.HYBRID_1P || {};
                    if (targetInvKw <= 5.3) configuredInvSku = b.up_to_5kw;
                    else if (targetInvKw <= 8.5) configuredInvSku = b.up_to_8kw;
                    else if (targetInvKw <= 12.8) configuredInvSku = b.up_to_12kw;
                    else configuredInvSku = b.over_12kw || b.up_to_12kw || b.up_to_8kw;
                } else {
                    const b = invCfgMap.HYBRID_3P || {};
                    if (targetInvKw <= 10.8) configuredInvSku = b.up_to_10kw;
                    else if (targetInvKw <= 16.5) configuredInvSku = b.up_to_15kw;
                    else configuredInvSku = b.over_15kw || b.up_to_15kw || b.up_to_10kw;
                }
            } else {
                if (phaseMode === '1P') {
                    const b = invCfgMap.ONGRID_1P || {};
                    configuredInvSku = targetInvKw <= 5.5 ? b.up_to_5kw : (b.up_to_10kw || b.up_to_5kw);
                } else {
                    const b = invCfgMap.ONGRID_3P || {};
                    configuredInvSku = targetInvKw <= 16 ? b.up_to_15kw : (b.over_15kw || b.up_to_15kw);
                }
            }

            // Tìm ứng viên tự động khớp pha & sát công suất nhất nếu ô cấu hình để trống
            const autoMatchInverter = () => {
                const scored = inverterCandidates.map(p => {
                    const hay = foldViText(`${p.product_name} ${p.category || ''}`);
                    const is3P = hay.includes('3 pha') || hay.includes('3p') || hay.includes('380v') || hay.includes('three phase');
                    const unitKw = extractInverterKwFromProduct(p);
                    let score = 0;
                    if (phaseMode === '3P' && is3P) score += 25;
                    else if (phaseMode === '1P' && !is3P) score += 25;
                    else score -= 20;

                    // Ưu tiên máy đủ công suất hoặc ghép chẵn 2 máy đẹp nhất
                    const neededUnits = unitKw * 1.25 >= targetInvKw ? 1 : Math.ceil(targetInvKw / (unitKw * 1.12));
                    const totalCap = unitKw * neededUnits;
                    const diffRatio = Math.abs(totalCap - targetInvKw) / Math.max(3, targetInvKw);
                    score += Math.max(0, 20 - diffRatio * 22);
                    if (neededUnits === 1) score += 8;
                    if (Number(p.stock_qty) > 0) score += 5;
                    if (skuBadges[p.sku]) score += 4;
                    return { p, score };
                });
                scored.sort((a, b) => b.score - a.score);
                return scored[0] ? scored[0].p : null;
            };

            let chosenInverter = pickBySku(configuredInvSku, inverterCandidates);
            if (!chosenInverter && defSys.inverter_sku) {
                const defInv = pickBySku(defSys.inverter_sku, inverterCandidates);
                if (defInv) {
                    const defHay = foldViText(defInv.product_name);
                    const defIs3P = defHay.includes('3 pha') || defHay.includes('3p') || defHay.includes('380v');
                    const defKw = extractInverterKwFromProduct(defInv);
                    if (((phaseMode === '3P') === defIs3P) && defKw * 2.2 >= targetInvKw) {
                        chosenInverter = defInv;
                    }
                }
            }
            if (!chosenInverter) {
                chosenInverter = autoMatchInverter();
            }

            if (chosenInverter) {
                const invUnitKw = extractInverterKwFromProduct(chosenInverter);
                // Cho phép DC/AC oversize tối đa ~1.28 lần (chuẩn kỹ thuật Solar PV), vượt quá thì ghép song song
                inverterQty = (invUnitKw * 1.28 >= systemKwp)
                    ? 1
                    : Math.max(1, Math.ceil(targetInvKw / (invUnitKw * 1.08)));
                inverterKw = Number((invUnitKw * inverterQty).toFixed(1));

                const phaseLabel = phaseMode === '3P' ? '3 PHA' : '1 PHA';
                const parallelTag = inverterQty > 1 ? ` • GHÉP SONG SONG ${inverterQty} MÁY (${inverterKw}KW)` : '';
                finalItems.push({
                    role_key: 'INVERTER',
                    role_label: `${systemMode === 'HYBRID' ? `BIẾN TẦN HYBRID (${phaseLabel})` : `BIẾN TẦN HÒA LƯỚI (${phaseLabel})`}${parallelTag}`,
                    qty: inverterQty,
                    product: mapPortalCalcProduct(chosenInverter, userTier, skuBadges[chosenInverter.sku] || '')
                });
            } else {
                inverterKw = Math.round(targetInvKw);
            }

            if (phaseMode === '1P' && systemKwp >= 12) {
                phaseHint = 'Gợi ý kỹ thuật: Hệ thống ≥ 12 kWp nếu công trình có sẵn điện 3 Pha (380V), bạn có thể chuyển sang tab Điện 3 Pha để dùng 1 biến tần công suất lớn tối ưu chi phí hơn.';
            }

            // 3) PIN LƯU TRỮ LITHIUM CHỦ LỰC (Chia chính xác theo kWh thực tế của từng bộ pin, VD 16kWh = 1 Bộ!)
            if (systemMode === 'HYBRID') {
                const chosenBattery = pickBySku(calcCfg.battery_sku, batteryCandidates)
                    || pickBySku(defSys.battery_sku, batteryCandidates)
                    || batteryCandidates[0]
                    || null;

                const nightShare = Math.max(0.25, 1 - dayRatio);
                const dailyKwh = estConsumptionKwh / 30;
                // Cân đối dung lượng lưu trữ thực tế theo công suất giàn pin sạc dư ban ngày (~1.15 - 1.35 kWh / kWp)
                const maxChargeableByPv = systemKwp * (dayRatio <= 0.35 ? 1.45 : 1.18);
                const targetStorageKwh = Math.max(5, Math.min(maxChargeableByPv, dailyKwh * nightShare * 0.72));

                if (chosenBattery) {
                    const unitKwh = extractBatteryKwhFromProduct(chosenBattery);
                    batteryQty = Math.max(1, Math.round(targetStorageKwh / unitKwh));
                    batteryKwh = Number((batteryQty * unitKwh).toFixed(2));
                    finalItems.push({
                        role_key: 'BATTERY',
                        role_label: `PIN LƯU TRỮ LITHIUM LIFEPO4 (${unitKwh} KWH/BỘ)`,
                        qty: batteryQty,
                        product: mapPortalCalcProduct(chosenBattery, userTier, skuBadges[chosenBattery.sku] || '')
                    });
                } else {
                    batteryQty = Math.max(1, Math.round(targetStorageKwh / 5.12));
                    batteryKwh = Number((batteryQty * 5.12).toFixed(2));
                }
            }

            // 4) TỦ ĐIỆN BẢO VỆ AC/DC ĐỒNG BỘ (Loại bỏ 100% tủ điện biến tần bơm!)
            const cabCfgMap = (calcCfg.cabinets && typeof calcCfg.cabinets === 'object') ? calcCfg.cabinets : {};
            const cabSlotKey = `${erpSysType === 'HYBRID' ? 'HYBRID' : 'ONGRID'}_${phaseMode}`;
            let chosenCabinet = pickBySku(cabCfgMap[cabSlotKey], cabinetCandidates);
            if (!chosenCabinet && cabinetCandidates.length > 0) {
                const scoredCabs = cabinetCandidates.map(p => {
                    const hay = foldViText(`${p.product_name} ${p.category || ''}`);
                    let sc = 0;
                    const is3P = hay.includes('3 pha') || hay.includes('3p');
                    const isHyb = hay.includes('hybrid');
                    if (phaseMode === '3P' && is3P) sc += 12;
                    else if (phaseMode === '1P' && !is3P) sc += 10;
                    if (systemMode === 'HYBRID' && isHyb) sc += 12;
                    else if (systemMode === 'ON_GRID' && (hay.includes('hoa luoi') || !isHyb)) sc += 8;
                    const kwMatch = hay.match(/(\d{1,2})\s*kw\b/);
                    if (kwMatch) {
                        const cabKw = Number(kwMatch[1]);
                        if (cabKw >= systemKwp * 0.75 && cabKw <= systemKwp * 1.8) sc += 10;
                    }
                    if (Number(p.stock_qty) > 0) sc += 4;
                    return { p, sc };
                });
                scoredCabs.sort((a, b) => b.sc - a.sc);
                chosenCabinet = scoredCabs[0] ? scoredCabs[0].p : null;
            }

            if (chosenCabinet) {
                finalItems.push({
                    role_key: 'CABINET',
                    role_label: 'TỦ ĐIỆN BẢO VỆ DC/AC ĐỒNG BỘ',
                    qty: 1,
                    product: mapPortalCalcProduct(chosenCabinet, userTier, skuBadges[chosenCabinet.sku] || '')
                });
            }

            // 5) VẬT TƯ PHỤ ĐÍNH KÈM TỪ CẤU HÌNH ERP (NẾU ADMIN CÀI ĐẶT THÊM)
            const extraCfg = Array.isArray(calcCfg.extra_items) ? calcCfg.extra_items : [];
            for (const ex of extraCfg) {
                const exProd = pickBySku(ex.sku, null);
                if (!exProd) continue;
                let exQty = 1;
                if (ex.qty_mode === 'PER_PANEL') {
                    exQty = Math.max(1, Math.ceil(panelCount * (Number(ex.qty_factor) || 1)));
                } else if (ex.qty_mode === 'PER_KWP') {
                    exQty = Math.max(1, Math.ceil(systemKwp * (Number(ex.qty_factor) || 1)));
                } else {
                    exQty = Math.max(1, Math.round(Number(ex.qty_factor) || 1));
                }
                finalItems.push({
                    role_key: 'ACCESSORY',
                    role_label: ex.role_label || 'VẬT TƯ PHỤ & PHỤ KIỆN LẮP ĐẶT',
                    qty: exQty,
                    product: mapPortalCalcProduct(exProd, userTier, skuBadges[exProd.sku] || '')
                });
            }

            installFeeSuggest = Math.round(systemKwp * (systemMode === 'HYBRID' ? 950000 : 800000) / 100000) * 100000;
            technicalNotes = systemMode === 'HYBRID'
                ? `Hệ thống Điện Mặt Trời Hybrid ${systemKwp} kWp (${panelCount} tấm pin ${panelWatt}Wp + Lưu trữ Lithium ${batteryKwh} kWh), vận hành ưu tiên tiêu thụ ban ngày và tích điện xả ban đêm / dự phòng mất điện lưới.`
                : `Hệ thống Điện Mặt Trời Hòa Lưới Bám Tải ${systemKwp} kWp (${panelCount} tấm pin ${panelWatt}Wp), tối ưu cắt giảm hóa đơn điện bậc thang cao khung giờ ban ngày.`;
        }

        const monthlyGenKwh = Math.round(systemKwp * 120);
        const monthlySavingsVnd = Math.min(
            Math.round(monthlyBill * 0.93),
            Math.round(monthlyGenKwh * avgTariff * (systemMode === 'HYBRID' ? 0.96 : 0.85))
        );
        const roofAreaM2 = Math.ceil(panelCount * (panelWatt >= 600 ? 2.75 : 2.62));
        const equipmentRetailTotal = finalItems.reduce(
            (sum, it) => sum + (Math.max(Number(it.product.retail_price) || 0, Number(it.product.price) || 0) * it.qty),
            0
        );
        const paybackYears = Number(
            Math.max(
                2.1,
                Math.min(
                    6.8,
                    (equipmentRetailTotal + installFeeSuggest) / Math.max(1, monthlySavingsVnd * 12)
                )
            ).toFixed(1)
        );

        // Danh sách thay thế nhanh trên App (lọc đúng pha cho Biến tần)
        const filteredInvAlts = inverterCandidates
            .filter(p => {
                const hay = foldViText(p.product_name);
                const is3P = hay.includes('3 pha') || hay.includes('3p') || hay.includes('380v');
                return (phaseMode === '3P') === is3P;
            });
        const invAltPool = filteredInvAlts.length > 0 ? filteredInvAlts : inverterCandidates;

        const alternatives = {
            PANEL: panelCandidates.slice(0, 8).map(p => mapPortalCalcProduct(p, userTier, skuBadges[p.sku] || '')),
            INVERTER: invAltPool.slice(0, 8).map(p => mapPortalCalcProduct(p, userTier, skuBadges[p.sku] || '')),
            BATTERY: systemMode === 'HYBRID'
                ? batteryCandidates.slice(0, 8).map(p => mapPortalCalcProduct(p, userTier, skuBadges[p.sku] || ''))
                : [],
            CABINET: cabinetCandidates.slice(0, 8).map(p => mapPortalCalcProduct(p, userTier, skuBadges[p.sku] || ''))
        };

        return res.json({
            success: true,
            source,
            matched_combo: chosenCombo ? {
                id: chosenCombo.id,
                combo_code: chosenCombo.combo_code,
                title: chosenCombo.title,
                subtitle: chosenCombo.subtitle || '',
                badge_label: chosenCombo.badge_label || '🔥 Mẫu chuẩn SUNGO',
                warranty_years: Number(chosenCombo.warranty_years) || 5
            } : null,
            nearby_combos: nearbyCombos,
            sizing: {
                monthly_bill: monthlyBill,
                est_consumption_kwh: estConsumptionKwh,
                system_kwp: systemKwp,
                panel_count: panelCount,
                panel_watt: panelWatt,
                inverter_kw: inverterKw,
                inverter_qty: inverterQty,
                battery_kwh: batteryKwh,
                battery_qty: batteryQty,
                roof_area_m2: roofAreaM2,
                monthly_gen_kwh: monthlyGenKwh,
                monthly_savings_vnd: monthlySavingsVnd,
                payback_years: paybackYears,
                phase_hint: phaseHint,
                install_fee_suggest: installFeeSuggest,
                technical_notes: technicalNotes
            },
            items: finalItems,
            alternatives,
            user_tier: userTier,
            can_view_wholesale: userTier > 0
        });
    } catch (err) {
        return sendError(res, err, 'Portal Solar Calculator Recommend Error:');
    }
});

/**
 * POST /api/portal/quote-ai-style
 * AI Đổi Phong Cách Bài Trí & Soạn Lời Dẫn Báo Giá PDF Không Trùng Lặp Cho Thợ / Đại Lý
 * BẢO MẬT TUYỆT ĐỐI: Không sửa đổi danh sách thiết bị, số lượng hay đơn giá!
 */
const PORTAL_AI_ARCHETYPES = [
    { id: 'executive-split', name: 'Doanh Nghiệp Hiện Đại', desc: 'Header đối xứng 2 cột, dải màu đỉnh trang & khung thông số sắc nét' },
    { id: 'banner-hero', name: 'Tập Đoàn Năng Lượng', desc: 'Banner màu thương hiệu tràn viền sang trọng, nổi bật gói giải pháp' },
    { id: 'minimal-swiss', name: 'Kiến Trúc Tối Giản Bắc Âu', desc: 'Bố cục thoáng sạch, đường kẻ thanh mảnh tinh tế, dễ đọc trên điện thoại & giấy A4' },
    { id: 'sidebar-accent', name: 'Studio Kỹ Sư Solar', desc: 'Thanh màu dọc chạy suốt mép trái trang A4, khối thông tin 3 cột hiện đại' },
    { id: 'industrial-grid', name: 'Hồ Sơ Kỹ Thuật Cơ Điện M&E', desc: 'Đóng khung chuẩn bản vẽ kỹ thuật M&E, bảng lưới rõ ràng chuyên nghiệp' },
    { id: 'luxury-villa', name: 'Biệt Thự Cao Cấp Đối Xứng', desc: 'Tiêu đề căn giữa trang trọng, nhấn mạnh thẩm mỹ mái nhà & an toàn lâu dài' },
    { id: 'classic-contract', name: 'Hồ Sơ Dự Thầu Truyền Thống', desc: 'Phông chữ Serif hợp đồng, viền đôi chuẩn mực tạo độ tin cậy cao' },
    { id: 'compact-pro', name: 'Báo Giá Tinh Gọn 1 Trang', desc: 'Cô đọng toàn bộ thông số, bảng thiết bị & tổng kết gọn gàng trên 1 mặt A4' }
];

const PORTAL_AI_PALETTES = [
    { id: 'emerald-solar', name: 'Xanh Năng Lượng', primary: '#059669', primaryDark: '#064e3b', primarySoft: '#ecfdf5', accent: '#d97706', accentSoft: '#fffbeb', accentBorder: '#fde68a', accentText: '#78350f' },
    { id: 'navy-executive', name: 'Xanh Hải Quân', primary: '#1d4ed8', primaryDark: '#1e3a8a', primarySoft: '#eff6ff', accent: '#0284c7', accentSoft: '#f0f9ff', accentBorder: '#bae6fd', accentText: '#0c4a6e' },
    { id: 'teal-ocean', name: 'Xanh Ngọc Biển', primary: '#0d9488', primaryDark: '#134e4a', primarySoft: '#f0fdfa', accent: '#0f766e', accentSoft: '#f0fdfa', accentBorder: '#99f6e4', accentText: '#115e59' },
    { id: 'sungo-gold', name: 'Vàng Hoàng Kim', primary: '#d97706', primaryDark: '#0f172a', primarySoft: '#fffbeb', accent: '#f59e0b', accentSoft: '#fef3c7', accentBorder: '#fcd34d', accentText: '#78350f' },
    { id: 'slate-obsidian', name: 'Đen Than Chì', primary: '#334155', primaryDark: '#0f172a', primarySoft: '#f1f5f9', accent: '#ca8a04', accentSoft: '#fefce8', accentBorder: '#fef08a', accentText: '#713f12' },
    { id: 'indigo-tech', name: 'Xanh Công Nghệ', primary: '#4338ca', primaryDark: '#312e81', primarySoft: '#eef2ff', accent: '#6366f1', accentSoft: '#f5f3ff', accentBorder: '#c7d2fe', accentText: '#312e81' },
    { id: 'amber-bronze', name: 'Đồng Hoàng Gia', primary: '#b45309', primaryDark: '#78350f', primarySoft: '#fffbeb', accent: '#92400e', accentSoft: '#fef3c7', accentBorder: '#fcd34d', accentText: '#78350f' },
    { id: 'burgundy-trust', name: 'Đỏ Đô Doanh Nghiệp', primary: '#be123c', primaryDark: '#881337', primarySoft: '#fff1f2', accent: '#9f1239', accentSoft: '#fff1f2', accentBorder: '#fecdd3', accentText: '#881337' },
    { id: 'cobalt-cyan', name: 'Xanh Điện Tử M&E', primary: '#0369a1', primaryDark: '#0c4a6e', primarySoft: '#e0f2fe', accent: '#0891b2', accentSoft: '#ecfeff', accentBorder: '#a5f3fc', accentText: '#164e63' },
    { id: 'graphite-orange', name: 'Xám Titan & Cam Nắng', primary: '#ea580c', primaryDark: '#18181b', primarySoft: '#fff7ed', accent: '#c2410c', accentSoft: '#fff7ed', accentBorder: '#fed7aa', accentText: '#7c2d12' }
];

function buildFallbackQuoteCopy(ctx) {
    const kwpTxt = ctx.systemKwp ? `${ctx.systemKwp} kWp` : 'đồng bộ tiêu chuẩn cao';
    const saveTxt = ctx.monthlySavings ? `tiết kiệm ước tính ~${new Intl.NumberFormat('vi-VN').format(ctx.monthlySavings)} đ/tháng` : 'tối ưu mạnh chi phí điện bậc thang hàng tháng';
    const voices = [
        {
            intro: `Kính gửi ${ctx.clientName}, ${ctx.dealerName} trân trọng đệ trình phương án kỹ thuật & dự toán đầu tư hệ thống Điện Mặt Trời ${kwpTxt} được thiết kế riêng theo nhu cầu phụ tải thực tế của công trình.`,
            notes: `• Cấu hình đồng bộ hiệu suất cao giúp ${saveTxt}, vận hành êm ái không tiếng ồn và giảm nhiệt mái công trình từ 3–5°C.\n• Thiết bị chính hãng mới 100%, kích hoạt bảo hành điện tử theo số Serial, thi công thẩm mỹ đúng chuẩn an toàn DC/AC.`
        },
        {
            intro: `Thay mặt ${ctx.dealerName}, chúng tôi xin gửi tới ${ctx.clientName} bảng đề xuất cấu hình Điện Mặt Trời ${kwpTxt} tối ưu hiệu suất phát điện và độ bền vận hành trên 25 năm.`,
            notes: `• Phương án được cân đối tỷ lệ DC/AC chuẩn kỹ thuật giúp hệ thống đạt sản lượng cao, ${saveTxt}.\n• Trọn gói tư vấn, lắp đặt gọn gàng, cài đặt ứng dụng theo dõi sản lượng điện trực tiếp 24/7 trên điện thoại.`
        },
        {
            intro: `Hồ sơ báo giá giải pháp năng lượng sạch ${kwpTxt} do ${ctx.dealerName} khảo sát và lập dự toán dành cho công trình của ${ctx.clientName}.`,
            notes: `• Đầu tư một lần, thụ hưởng nguồn điện xanh ổn định lâu dài (${saveTxt}), chủ động nguồn điện sinh hoạt & sản xuất.\n• Cam kết vật tư đúng chủng loại niêm yết, đấu nối tủ bảo vệ chống sét lan truyền AC/DC đầy đủ.`
        },
        {
            intro: `Trân trọng gửi ${ctx.clientName} bảng tổng hợp vật tư và giải pháp thi công hệ thống Điện Mặt Trời ${kwpTxt} từ đơn vị ${ctx.dealerName}.`,
            notes: `• Tấm pin công nghệ N-Type thế hệ mới hấp thụ bức xạ tốt ngay cả khi trời râm mát, ${saveTxt}.\n• Hỗ trợ kỹ thuật tận nơi nhanh chóng, bàn giao hồ sơ nghiệm thu và hướng dẫn vận hành chi tiết.`
        },
        {
            intro: `Đề xuất đầu tư hệ thống Điện Mặt Trời thông minh ${kwpTxt} — Giải pháp tiết kiệm điện bền vững dành cho ${ctx.clientName} (Đơn vị thực hiện: ${ctx.dealerName}).`,
            notes: `• Tối ưu thời gian thu hồi vốn với mức ${saveTxt}, nâng tầm tiện nghi và giá trị bất động sản.\n• Toàn bộ thiết bị chính được kiểm định nghiêm ngặt, bảo hành chính hãng dài hạn và đồng hành kỹ thuật suốt vòng đời dự án.`
        }
    ];
    return voices[Math.floor(Math.random() * voices.length)];
}

router.post('/quote-ai-style', async (req, res) => {
    try {
        if (!rateLimit('qai:' + clientIp(req), 45, 10 * 60 * 1000)) {
            throw new HttpError(429, 'Bạn đổi kiểu quá nhanh, vui lòng chờ vài giây.');
        }
        const body = req.body || {};
        const excludeArch = str(body.exclude_archetype || '', 40);
        const excludePal = str(body.exclude_palette || '', 40);
        const dealerName = str(body.dealer_name || 'Đơn vị Điện Mặt Trời', 100);
        const clientName = str(body.client_name || 'Quý Chủ đầu tư', 100);
        const projectTitle = str(body.project_title || 'Hệ Thống Điện Mặt Trời', 140);
        const systemKwp = Number(body.system_kwp) || 0;
        const monthlySavings = Number(body.monthly_savings) || 0;
        const generateCopy = Boolean(body.generate_copy);

        const archPool = PORTAL_AI_ARCHETYPES.filter(a => a.id !== excludeArch);
        const chosenArch = archPool[Math.floor(Math.random() * archPool.length)] || PORTAL_AI_ARCHETYPES[0];
        const palPool = PORTAL_AI_PALETTES.filter(p => p.id !== excludePal);
        const chosenPal = palPool[Math.floor(Math.random() * palPool.length)] || PORTAL_AI_PALETTES[0];

        const tableVariants = ['striped', 'clean-line', 'full-grid', 'soft-cards'];
        const fontMap = {
            'classic-contract': 'classic-serif',
            'industrial-grid': 'tech-grotesk',
            'luxury-villa': 'editorial-mix',
            'minimal-swiss': 'modern-sans'
        };
        const fontId = fontMap[chosenArch.id] || 'clean-system';
        const tableVariant = chosenArch.id === 'classic-contract' || chosenArch.id === 'industrial-grid'
            ? 'full-grid'
            : tableVariants[Math.floor(Math.random() * tableVariants.length)];

        const copyFallback = buildFallbackQuoteCopy({
            dealerName,
            clientName,
            projectTitle,
            systemKwp,
            monthlySavings
        });

        let aiIntro = copyFallback.intro;
        let aiNotes = copyFallback.notes;
        let aiSource = 'generative-engine';

        // Nếu có cấu hình OPENAI_API_KEY hoặc GEMINI_API_KEY thì sinh lời dẫn tự nhiên độc bản
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2800);
        try {
            if (process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.startsWith('sk-')) {
                const oaRes = await fetch('https://api.openai.com/v1/chat/completions', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`
                    },
                    signal: controller.signal,
                    body: JSON.stringify({
                        model: 'gpt-4o-mini',
                        temperature: 0.92,
                        response_format: { type: 'json_object' },
                        messages: [
                            {
                                role: 'system',
                                content: 'Bạn là kỹ sư tư vấn Điện Mặt Trời chuyên nghiệp tại Việt Nam. Trả về JSON {"intro":"...","notes":"..."} ngắn gọn, sang trọng, mỗi lần một văn phong hoàn toàn khác nhau để các báo giá không trùng lặp câu chữ. Không tự bịa giá tiền cụ thể.'
                            },
                            {
                                role: 'user',
                                content: `Đơn vị thi công: "${dealerName}". Khách hàng: "${clientName}". Gói: "${projectTitle}"${systemKwp > 0 ? ` (${systemKwp} kWp)` : ''}. Phong cách trình bày: "${chosenArch.name}". Viết 1 câu lời mở đầu (intro, tối đa 38 từ) và 2 ý mô tả kỹ thuật & cam kết (notes, dùng dấu • đầu dòng, tối đa 55 từ).`
                            }
                        ]
                    })
                });
                if (oaRes.ok) {
                    const oaJson = await oaRes.json();
                    const parsed = JSON.parse(String(oaJson?.choices?.[0]?.message?.content || '{}'));
                    if (parsed.intro) aiIntro = String(parsed.intro).trim().slice(0, 320);
                    if (parsed.notes) aiNotes = String(parsed.notes).trim().slice(0, 600);
                    aiSource = 'openai';
                }
            }
        } catch (_) {
            // Dùng bản sinh động nội bộ ngay lập tức nếu mạng chậm
        } finally {
            clearTimeout(timer);
        }

        return res.json({
            success: true,
            style: {
                archetype: chosenArch.id,
                archetypeName: chosenArch.name,
                archetypeDesc: chosenArch.desc,
                paletteId: chosenPal.id,
                paletteName: chosenPal.name,
                palette: chosenPal,
                fontId,
                tableVariant,
                styleLabel: `${chosenArch.name} • ${chosenPal.name}`,
                source: aiSource
            },
            copy: {
                intro: aiIntro,
                notes: aiNotes,
                generated: generateCopy || true
            }
        });
    } catch (err) {
        return sendError(res, err, 'Portal Quote AI Style Error:');
    }
});

// ==========================================
// CỔNG NHÀ THẦU & LINK THI CÔNG NHANH (TÁCH BIỆT TUYỆT ĐỐI KHỎI ERP)
// ==========================================
try {
    const { createContractorPortalRouters } = require('./portal-contractor.router');
    const { contractorRouter, fieldRouter } = createContractorPortalRouters({
        PORTAL_JWT_SECRET,
        PORTAL_JWT_AUDIENCE,
        JWT_EXPIRES_IN,
        loadPortalCustomer,
        rateLimit,
        clientIp,
        str
    });
    router.use('/contractor', contractorRouter);
    router.use('/field', fieldRouter);
} catch (err) {
    console.error('[PORTAL] Không thể nạp Cổng Nhà Thầu:', err.message);
}

module.exports = router;
