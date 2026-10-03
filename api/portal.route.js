const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const emailService = require('../services/email.service');
const { OAuth2Client } = require('google-auth-library');
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "812216379673-s3i99t7igtt9gs2ghhr5bijm0pnuk1o8.apps.googleusercontent.com";
const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

const JWT_SECRET = process.env.JWT_SECRET || "SUNGO_ERP_JWT_SUPER_SECRET_KEY_2026_@#!$";
const JWT_EXPIRES_IN = '30d';

// TIER NAMES MAP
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

/**
 * Trích xuất và giải mã JWT token khách hàng từ Authorization Header
 */
function getCustomerAuth(req) {
    const authHeader = req.headers['authorization'] || req.headers['Authorization'];
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice(7).trim();
    if (!token) return null;
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        return decoded;
    } catch (e) {
        return null;
    }
}

/**
 * Middleware bắt buộc khách hàng phải đăng nhập
 */
function requireCustomerAuth(req, res, next) {
    const auth = getCustomerAuth(req);
    if (!auth || !auth.id) {
        return res.status(401).json({
            success: false,
            error: 'UNAUTHORIZED',
            message: 'Vui lòng đăng nhập tài khoản để thực hiện thao tác này!'
        });
    }
    req.customer = auth;
    next();
}

/**
 * Chuẩn hóa số điện thoại: loại bỏ dấu cách, chấm, gạch ngang
 */
function cleanPhone(phone) {
    if (!phone) return '';
    return String(phone).replace(/[\s\-\.]/g, '').trim();
}

// ==========================================
// ==========================================
// 1. AUTHENTICATION (GOOGLE, APPLE, EMAIL OTP, TRADITIONAL)
// ==========================================

/**
 * Lấy cấu hình xác thực cổng portal (Google Client ID, v.v.)
 * GET /api/portal/auth/config
 */
router.get('/auth/config', (req, res) => {
    return res.json({
        success: true,
        google_client_id: GOOGLE_CLIENT_ID
    });
});

/**
 * Đăng nhập / Đăng ký nhanh bằng Google (Gmail)
 * POST /api/portal/auth/google
 */
router.post('/auth/google', async (req, res) => {
    try {
        const { credential, access_token, token: inputToken } = req.body;
        const validAccessToken = access_token || inputToken;
        if (!credential && !validAccessToken) {
            return res.status(400).json({ success: false, message: 'Thiếu thông tin xác thực Google!' });
        }

        let payload = null;
        if (credential) {
            try {
                const ticket = await googleClient.verifyIdToken({
                    idToken: credential,
                    audience: GOOGLE_CLIENT_ID
                });
                payload = ticket.getPayload();
            } catch (err) {
                const decoded = jwt.decode(credential);
                if (decoded && decoded.email) {
                    payload = decoded;
                } else {
                    return res.status(400).json({ success: false, message: 'Xác thực Google không hợp lệ: ' + err.message });
                }
            }
        } else if (validAccessToken) {
            const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
                headers: { 'Authorization': `Bearer ${validAccessToken}` }
            });
            if (!userRes.ok) {
                return res.status(400).json({ success: false, message: 'Không thể lấy hồ sơ tài khoản Google!' });
            }
            payload = await userRes.json();
        }

        if (!payload || !payload.email) {
            return res.status(400).json({ success: false, message: 'Không tìm thấy thông tin email từ Google!' });
        }

        const googleId = payload.sub || payload.id;
        const email = String(payload.email).toLowerCase().trim();
        const displayName = payload.name || payload.given_name || email.split('@')[0];
        const avatarUrl = payload.picture || '';

        // Tìm kiếm khách hàng theo google_id hoặc email
        const check = await pool.query(
            `SELECT id, customer_code, full_name, name, phone, email, google_id, address, tier, debt_limit, current_debt, avatar_url 
             FROM customers 
             WHERE (google_id = $1 OR (email IS NOT NULL AND email != '' AND LOWER(email) = $2))
             LIMIT 1`,
            [googleId, email]
        );

        let customer;
        let isNew = false;

        if (check.rows.length > 0) {
            customer = check.rows[0];
            await pool.query(
                `UPDATE customers 
                 SET google_id = COALESCE(google_id, $1),
                     email = COALESCE(email, $2),
                     avatar_url = COALESCE(NULLIF(avatar_url, ''), $3),
                     full_name = COALESCE(NULLIF(full_name, ''), $4)
                 WHERE id = $5`,
                [googleId, email, avatarUrl, displayName, customer.id]
            );
            customer.full_name = customer.full_name || displayName;
            customer.email = customer.email || email;
        } else {
            isNew = true;
            const code = 'GG' + Math.floor(1000 + Math.random() * 9000);
            const insertRes = await pool.query(
                `INSERT INTO customers 
                 (customer_code, name, full_name, email, google_id, avatar_url, tier, debt_limit, current_debt, created_at)
                 VALUES ($1, $2, $3, $4, $5, $6, 2, 0, 0, NOW())
                 RETURNING id, customer_code, full_name, name, phone, email, address, tier, debt_limit, current_debt, avatar_url`,
                [code, displayName, displayName, email, googleId, avatarUrl]
            );
            customer = insertRes.rows[0];
        }

        const tier = Number(customer.tier) || 2;
        const token = jwt.sign(
            {
                id: customer.id,
                customer_code: customer.customer_code,
                phone: customer.phone,
                email: customer.email,
                full_name: customer.full_name || customer.name,
                tier: tier,
                type: 'customer',
                auth_provider: 'google'
            },
            JWT_SECRET,
            { expiresIn: JWT_EXPIRES_IN }
        );

        return res.json({
            success: true,
            is_new: isNew,
            message: isNew 
                ? 'Đăng ký tài khoản Google thành công! Bạn đã được kích hoạt Giá Sỉ Ưu Đãi.' 
                : 'Đăng nhập Google thành công! Chào mừng ' + (customer.full_name || customer.name),
            token,
            customer: {
                id: customer.id,
                customer_code: customer.customer_code,
                full_name: customer.full_name || customer.name,
                email: customer.email || email,
                phone: customer.phone || '',
                address: customer.address || '',
                tier: tier,
                tier_name: TIER_NAMES[tier] || 'Đại Lý / Khách Sỉ',
                debt_limit: Number(customer.debt_limit) || 0,
                current_debt: Number(customer.current_debt) || 0,
                avatar_url: customer.avatar_url || avatarUrl
            }
        });
    } catch (err) {
        console.error('Portal Google Auth Error:', err);
        return res.status(500).json({ success: false, message: 'Lỗi xác thực Google: ' + err.message });
    }
});

/**
 * Đăng nhập / Đăng ký nhanh bằng Apple ID
 * POST /api/portal/auth/apple
 */
router.post('/auth/apple', async (req, res) => {
    try {
        const { apple_id, email, full_name } = req.body;
        if (!apple_id && !email) {
            return res.status(400).json({ success: false, message: 'Thiếu thông tin xác thực Apple ID!' });
        }

        const appleId = apple_id || ('apple_' + Date.now());
        const cleanedEmail = email ? String(email).toLowerCase().trim() : '';
        const displayName = full_name || (cleanedEmail ? cleanedEmail.split('@')[0] : 'Khách hàng Apple');

        const check = await pool.query(
            `SELECT id, customer_code, full_name, name, phone, email, apple_id, address, tier, debt_limit, current_debt 
             FROM customers 
             WHERE (apple_id = $1 OR (email IS NOT NULL AND email != '' AND LOWER(email) = $2))
             LIMIT 1`,
            [appleId, cleanedEmail]
        );

        let customer;
        let isNew = false;

        if (check.rows.length > 0) {
            customer = check.rows[0];
            await pool.query(
                `UPDATE customers 
                 SET apple_id = COALESCE(apple_id, $1),
                     email = COALESCE(email, $2)
                 WHERE id = $3`,
                [appleId, cleanedEmail, customer.id]
            );
        } else {
            isNew = true;
            const code = 'AP' + Math.floor(1000 + Math.random() * 9000);
            const insertRes = await pool.query(
                `INSERT INTO customers 
                 (customer_code, name, full_name, email, apple_id, tier, debt_limit, current_debt, created_at)
                 VALUES ($1, $2, $3, $4, $5, 2, 0, 0, NOW())
                 RETURNING id, customer_code, full_name, name, phone, email, address, tier, debt_limit, current_debt`,
                [code, displayName, displayName, cleanedEmail, appleId]
            );
            customer = insertRes.rows[0];
        }

        const tier = Number(customer.tier) || 2;
        const token = jwt.sign(
            {
                id: customer.id,
                customer_code: customer.customer_code,
                phone: customer.phone,
                email: customer.email,
                full_name: customer.full_name || customer.name,
                tier: tier,
                type: 'customer',
                auth_provider: 'apple'
            },
            JWT_SECRET,
            { expiresIn: JWT_EXPIRES_IN }
        );

        return res.json({
            success: true,
            is_new: isNew,
            message: 'Đăng nhập Apple ID thành công!',
            token,
            customer: {
                id: customer.id,
                customer_code: customer.customer_code,
                full_name: customer.full_name || customer.name,
                email: customer.email || cleanedEmail,
                phone: customer.phone || '',
                address: customer.address || '',
                tier: tier,
                tier_name: TIER_NAMES[tier] || 'Đại Lý / Khách Sỉ',
                debt_limit: Number(customer.debt_limit) || 0,
                current_debt: Number(customer.current_debt) || 0
            }
        });
    } catch (err) {
        console.error('Portal Apple Auth Error:', err);
        return res.status(500).json({ success: false, message: 'Lỗi xác thực Apple: ' + err.message });
    }
});

/**
 * Gửi mã OTP xác thực qua Email
 * POST /api/portal/auth/send-email-otp
 */
router.post('/auth/send-email-otp', async (req, res) => {
    try {
        const { email } = req.body;
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!email || !emailRegex.test(String(email).trim())) {
            return res.status(400).json({ success: false, message: 'Địa chỉ email không hợp lệ!' });
        }

        const cleanedEmail = String(email).toLowerCase().trim();
        const otpCode = Math.floor(100000 + Math.random() * 900000).toString();

        await pool.query(
            `INSERT INTO portal_email_otps (email, otp_code, expires_at, created_at)
             VALUES ($1, $2, NOW() + INTERVAL '10 minutes', NOW())
             ON CONFLICT (email) DO UPDATE
             SET otp_code = EXCLUDED.otp_code, expires_at = EXCLUDED.expires_at, created_at = NOW()`,
            [cleanedEmail, otpCode]
        );

        const custCheck = await pool.query(
            'SELECT full_name, name FROM customers WHERE LOWER(email) = $1 LIMIT 1',
            [cleanedEmail]
        );
        const custName = custCheck.rows.length > 0 ? (custCheck.rows[0].full_name || custCheck.rows[0].name) : '';

        const sendResult = await emailService.sendOtpEmail({ to: cleanedEmail, otpCode, customerName: custName });

        return res.json({
            success: true,
            message: sendResult.message,
            simulated: !!sendResult.simulated,
            dev_otp: sendResult.simulated ? otpCode : undefined
        });
    } catch (err) {
        console.error('Send Email OTP Error:', err);
        return res.status(500).json({ success: false, message: 'Lỗi khi gửi email OTP: ' + err.message });
    }
});

/**
 * Xác thực mã OTP qua Email & Đăng nhập ngay
 * POST /api/portal/auth/verify-email-otp
 */
router.post('/auth/verify-email-otp', async (req, res) => {
    try {
        const { email, otp, full_name, phone } = req.body;
        if (!email || !otp) {
            return res.status(400).json({ success: false, message: 'Vui lòng nhập email và mã OTP 6 số!' });
        }

        const cleanedEmail = String(email).toLowerCase().trim();
        const cleanedOtp = String(otp).trim();

        const checkOtp = await pool.query(
            `SELECT email, otp_code, expires_at 
             FROM portal_email_otps 
             WHERE LOWER(email) = $1 AND otp_code = $2 AND expires_at > NOW()
             LIMIT 1`,
            [cleanedEmail, cleanedOtp]
        );

        if (checkOtp.rows.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'Mã OTP không chính xác hoặc đã hết hạn (hiệu lực trong 10 phút)!'
            });
        }

        // Xóa mã OTP đã sử dụng
        await pool.query('DELETE FROM portal_email_otps WHERE LOWER(email) = $1', [cleanedEmail]);

        // Tìm kiếm khách hàng theo email
        const checkCust = await pool.query(
            `SELECT id, customer_code, full_name, name, phone, email, address, tier, debt_limit, current_debt 
             FROM customers 
             WHERE LOWER(email) = $1
             LIMIT 1`,
            [cleanedEmail]
        );

        let customer;
        let isNew = false;

        if (checkCust.rows.length > 0) {
            customer = checkCust.rows[0];
            if (phone || full_name) {
                await pool.query(
                    `UPDATE customers 
                     SET phone = COALESCE(NULLIF($1, ''), phone),
                         full_name = COALESCE(NULLIF($2, ''), full_name)
                     WHERE id = $3`,
                    [cleanPhone(phone), (full_name || '').trim(), customer.id]
                );
            }
        } else {
            isNew = true;
            const code = 'EM' + Math.floor(1000 + Math.random() * 9000);
            const displayName = (full_name || '').trim() || cleanedEmail.split('@')[0];
            const insertRes = await pool.query(
                `INSERT INTO customers 
                 (customer_code, name, full_name, email, phone, tier, debt_limit, current_debt, created_at)
                 VALUES ($1, $2, $3, $4, $5, 2, 0, 0, NOW())
                 RETURNING id, customer_code, full_name, name, phone, email, address, tier, debt_limit, current_debt`,
                [code, displayName, displayName, cleanedEmail, cleanPhone(phone)]
            );
            customer = insertRes.rows[0];
        }

        const tier = Number(customer.tier) || 2;
        const token = jwt.sign(
            {
                id: customer.id,
                customer_code: customer.customer_code,
                phone: customer.phone,
                email: customer.email,
                full_name: customer.full_name || customer.name,
                tier: tier,
                type: 'customer',
                auth_provider: 'email_otp'
            },
            JWT_SECRET,
            { expiresIn: JWT_EXPIRES_IN }
        );

        return res.json({
            success: true,
            is_new: isNew,
            message: isNew 
                ? 'Đăng ký & xác thực Email thành công! Bạn đã được kích hoạt Giá Sỉ.' 
                : 'Đăng nhập bằng mã OTP Email thành công!',
            token,
            customer: {
                id: customer.id,
                customer_code: customer.customer_code,
                full_name: customer.full_name || customer.name,
                email: customer.email || cleanedEmail,
                phone: customer.phone || '',
                address: customer.address || '',
                tier: tier,
                tier_name: TIER_NAMES[tier] || 'Đại Lý / Khách Sỉ',
                debt_limit: Number(customer.debt_limit) || 0,
                current_debt: Number(customer.current_debt) || 0
            }
        });
    } catch (err) {
        console.error('Verify Email OTP Error:', err);
        return res.status(500).json({ success: false, message: 'Lỗi xác thực email OTP: ' + err.message });
    }
});

/**
 * Đăng ký tài khoản truyền thống (TẠM KHÓA THEO YÊU CẦU QUẢN TRỊ)
 * POST /api/portal/auth/register
 */
router.post('/auth/register', async (req, res) => {
    return res.status(403).json({
        success: false,
        message: 'Cổng đăng ký tài khoản mới hiện đang tạm khóa. Quý khách vui lòng chọn mục "Đăng Nhập" hoặc liên hệ Hotline SUNGO 0988.762.435 để được cấp tài khoản Đại lý!'
    });
});

/**
 * Đăng nhập khách hàng truyền thống (Email hoặc SĐT + Mật khẩu)
 * POST /api/portal/auth/login
 */
router.post('/auth/login', async (req, res) => {
    try {
        const { identifier, phone, email, password } = req.body;
        const loginStr = String(identifier || phone || email || '').trim();
        const cleanedPhone = cleanPhone(loginStr);
        const cleanedEmail = loginStr.toLowerCase();

        if (!loginStr) {
            return res.status(400).json({ success: false, message: 'Vui lòng nhập Email hoặc Số điện thoại!' });
        }
        if (!password) {
            return res.status(400).json({ success: false, message: 'Vui lòng nhập mật khẩu!' });
        }

        const query = await pool.query(
            `SELECT id, customer_code, full_name, name, phone, email, address, tier, debt_limit, current_debt, password_hash 
             FROM customers 
             WHERE (
                 (email IS NOT NULL AND LOWER(email) = $1)
                 OR ($2 != '' AND REPLACE(REPLACE(REPLACE(phone, ' ', ''), '-', ''), '.', '') = $2)
             )
             LIMIT 1`,
            [cleanedEmail, cleanedPhone]
        );

        if (query.rows.length === 0) {
            return res.status(401).json({
                success: false,
                message: 'Thông tin tài khoản chưa chính xác hoặc chưa có trong danh sách Đại lý. Cổng đăng ký mới hiện đang tạm khóa, Quý khách vui lòng liên hệ Hotline SUNGO 0988.762.435 để được cấp quyền truy cập!'
            });
        }

        const customer = query.rows[0];

        // Nếu khách hàng đã có trong hệ thống nhưng chưa đặt mật khẩu (lần đầu đăng nhập)
        if (!customer.password_hash) {
            if (password && password.length >= 6) {
                const newHash = await bcrypt.hash(password, 10);
                await pool.query('UPDATE customers SET password_hash = $1 WHERE id = $2', [newHash, customer.id]);
                customer.password_hash = newHash;
            } else {
                return res.status(400).json({
                    success: false,
                    error: 'ACCOUNT_NO_PASSWORD',
                    message: 'Quý khách đang thiết lập mật khẩu lần đầu cho tài khoản. Vui lòng nhập mật khẩu tối thiểu 6 ký tự để kích hoạt!'
                });
            }
        } else {
            const isMatch = await bcrypt.compare(password, customer.password_hash);
            if (!isMatch) {
                return res.status(401).json({
                    success: false,
                    message: 'Mật khẩu không chính xác. Quý khách vui lòng kiểm tra lại!'
                });
            }
        }

        const tier = Number(customer.tier) || 2;
        const token = jwt.sign(
            {
                id: customer.id,
                customer_code: customer.customer_code,
                phone: customer.phone,
                email: customer.email,
                full_name: customer.full_name || customer.name,
                tier: tier,
                type: 'customer'
            },
            JWT_SECRET,
            { expiresIn: JWT_EXPIRES_IN }
        );

        return res.json({
            success: true,
            message: 'Đăng nhập thành công!',
            token,
            customer: {
                id: customer.id,
                customer_code: customer.customer_code,
                full_name: customer.full_name || customer.name,
                phone: customer.phone || '',
                email: customer.email || '',
                address: customer.address || '',
                tier: tier,
                tier_name: TIER_NAMES[tier] || 'Đại Lý / Khách Sỉ',
                debt_limit: Number(customer.debt_limit) || 0,
                current_debt: Number(customer.current_debt) || 0
            }
        });
    } catch (err) {
        console.error('Portal Login Error:', err);
        return res.status(500).json({ success: false, message: 'Lỗi máy chủ khi đăng nhập: ' + err.message });
    }
});

/**
 * Lấy thông tin tài khoản hiện tại từ JWT
 * GET /api/portal/auth/me
 */
router.get('/auth/me', requireCustomerAuth, async (req, res) => {
    try {
        const query = await pool.query(
            `SELECT id, customer_code, full_name, name, phone, address, tier, debt_limit, current_debt 
             FROM customers 
             WHERE id = $1`,
            [req.customer.id]
        );
        if (query.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản!' });
        }
        const c = query.rows[0];
        const tier = Number(c.tier) || 1;
        return res.json({
            success: true,
            customer: {
                id: c.id,
                customer_code: c.customer_code,
                full_name: c.full_name || c.name,
                phone: c.phone,
                address: c.address || '',
                tier: tier,
                tier_name: TIER_NAMES[tier] || 'Khách Hàng',
                debt_limit: Number(c.debt_limit) || 0,
                current_debt: Number(c.current_debt) || 0
            }
        });
    } catch (err) {
        console.error('Portal Auth Me Error:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * Cập nhật thông tin giao hàng cá nhân
 * PUT /api/portal/auth/profile
 */
router.put('/auth/profile', requireCustomerAuth, async (req, res) => {
    try {
        const { full_name, address } = req.body;
        const updateRes = await pool.query(
            `UPDATE customers 
             SET full_name = COALESCE(NULLIF($1, ''), full_name),
                 address = COALESCE(NULLIF($2, ''), address)
             WHERE id = $3
             RETURNING id, customer_code, full_name, name, phone, address, tier, debt_limit, current_debt`,
            [(full_name || '').trim(), (address || '').trim(), req.customer.id]
        );
        const c = updateRes.rows[0];
        const tier = Number(c.tier) || 1;
        return res.json({
            success: true,
            message: 'Cập nhật thông tin thành công!',
            customer: {
                id: c.id,
                customer_code: c.customer_code,
                full_name: c.full_name || c.name,
                phone: c.phone,
                address: c.address || '',
                tier: tier,
                tier_name: TIER_NAMES[tier] || 'Khách Hàng',
                debt_limit: Number(c.debt_limit) || 0,
                current_debt: Number(c.current_debt) || 0
            }
        });
    } catch (err) {
        console.error('Portal Update Profile Error:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
});

// ==========================================
// 2. PRODUCT CATALOG & 3-TIER PRICING SECURITY
// ==========================================

// 6 NHÓM THIẾT BỊ ĐIỆN MẶT TRỜI KHOA HỌC CHUẨN NGÀNH
const MASTER_GROUPS = [
    {
        id: 'inverter',
        name: 'Biến Tần Solar',
        icon: 'fa-bolt',
        color: 'amber',
        cats: ['Deye', 'Solis', 'Sunways', 'Biến Tần Khác & VFD', 'Senergy', 'Lumentree', 'Sungrow', 'Anern', 'Voltique', 'Cergy', 'Inverter Độc Lập (Off-Grid)', 'Chisage', 'Luxpower']
    },
    {
        id: 'battery',
        name: 'Pin Lưu Trữ Lithium',
        icon: 'fa-car-battery',
        color: 'emerald',
        cats: ['Pin Lưu Trữ Lithium (LiFePO4)', 'Apess', 'Mạch BMS & Cân Bằng', 'Pin Apess', 'Pin Lưu Trữ Áp Cao (HV)', 'EBOX', 'Cell Pin & Phụ Kiện']
    },
    {
        id: 'pump',
        name: 'Bơm Năng Lượng',
        icon: 'fa-water',
        color: 'blue',
        cats: ['Biến Tần Bơm Năng Lượng', 'Bơm Hỏa Tiễn Năng Lượng', 'Bơm Năng Lượng DC', 'Động Cơ & Thiết Bị Bơm']
    },
    {
        id: 'cabinet',
        name: 'Tủ Điện & Đóng Cắt',
        icon: 'fa-shield-halved',
        color: 'indigo',
        cats: ['Aptomat & Cầu Dao (MCB/MCCB)', 'Vỏ Tủ Điện & Hộp Điện', 'Tủ Điện Đấu Sẵn', 'Thiết Bị Chống Sét SPD', 'Bộ Chuyển Nguồn ATS', 'Đồng Hồ Đo Meter & CT']
    },
    {
        id: 'accessories',
        name: 'Phụ Kiện & Cáp Solar',
        icon: 'fa-screwdriver-wrench',
        color: 'slate',
        cats: ['Linh Kiện & Phụ Kiện Khác', 'Dây Điện AC & Tiếp Địa', 'Kẹp Giữa, Kẹp Biên & Kẹp Thoát Nước', 'Đầu Nối Jack MC4 & Cọc Pin', 'Bát Chữ Z & Chân L', 'Khung Ray & Mini Rail', 'Combo', 'Cáp Nguồn DC Solar', 'Vami', 'Zeno', 'Khác']
    },
    {
        id: 'panel',
        name: 'Tấm Pin NLMT',
        icon: 'fa-solar-panel',
        color: 'sky',
        cats: ['Jinko', 'Tấm Pin N-Type / Mono', 'Tấm Pin 2 Mặt Kính (Bifacial)']
    }
];

function sanitizeImageUrl(url) {
    if (!url || typeof url !== 'string') return '/assets/no-image.svg';
    const trimmed = url.trim();
    if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed === '/assets/no-image.png') return '/assets/no-image.svg';
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('/')) {
        return trimmed;
    }
    return '/assets/no-image.svg';
}

/**
 * Lấy danh mục sản phẩm kèm số lượng sản phẩm có giá niêm yết
 * Phân cấp theo 6 Nhóm Thiết Bị Khoa Học
 * GET /api/portal/categories
 */
router.get('/categories', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT category, COUNT(*) as count 
            FROM products 
            WHERE category IS NOT NULL AND category != '' AND retail_price > 0
            GROUP BY category 
            ORDER BY count DESC, category ASC
        `);
        const catList = result.rows.map(r => ({ name: r.category, count: parseInt(r.count, 10) }));
        const catMap = {};
        catList.forEach(c => { catMap[c.name] = c.count; });

        let totalProducts = 0;
        const masterGroups = MASTER_GROUPS.map(g => {
            let groupCount = 0;
            const subCats = [];
            g.cats.forEach(catName => {
                const count = catMap[catName] || 0;
                if (count > 0) {
                    groupCount += count;
                    subCats.push({ name: catName, count });
                }
            });
            subCats.sort((a, b) => b.count - a.count);
            totalProducts += groupCount;
            return {
                id: g.id,
                name: g.name,
                icon: g.icon,
                color: g.color,
                count: groupCount,
                categories: subCats
            };
        });

        return res.json({
            success: true,
            total_products: totalProducts,
            categories: catList,
            master_groups: masterGroups
        });
    } catch (err) {
        console.error('Portal Categories Error:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * Danh sách sản phẩm với logic bảo mật giá theo 3 nhóm đối tượng:
 * 1. Khách chưa đăng nhập: CHỈ xem Giá Niêm Yết. Giá sỉ/đại lý bị xóa tuyệt đối khỏi payload JSON.
 * 2. Khách Lẻ (Hạng 1) hoặc Hạng 2: Xem Giá Niêm Yết (gạch ngang) + Giá Sỉ Mức 2. Giá Hạng 3..6 bị ẩn.
 * 3. Đại Lý / NPP (Hạng 3, 4, 5, 6): Xem Giá Niêm Yết + Giá Sỉ Mức 2 + Giá Hạng Riêng của mình. Các hạng khác bị ẩn.
 * GET /api/portal/products
 */
router.get('/products', async (req, res) => {
    try {
        const auth = getCustomerAuth(req);
        const userTier = auth ? (Number(auth.tier) || 1) : 0; // 0 = Khách vãng lai

        const { category, master_group, search, brand, sort, in_stock, page = 1, limit = 50 } = req.query;
        const pageNum = Math.max(1, parseInt(page, 10) || 1);
        const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));
        const offset = (pageNum - 1) * limitNum;

        const conditions = ['retail_price > 0'];
        const params = [];

        if (category && category !== 'Tất Cả') {
            params.push(category);
            conditions.push(`category = $${params.length}`);
        } else if (master_group && master_group !== 'all') {
            const mg = MASTER_GROUPS.find(g => g.id === master_group);
            if (mg && mg.cats && mg.cats.length > 0) {
                const placeholders = mg.cats.map(c => {
                    params.push(c);
                    return `$${params.length}`;
                }).join(', ');
                conditions.push(`category IN (${placeholders})`);
            }
        }

        if (brand) {
            params.push(brand);
            conditions.push(`brand = $${params.length}`);
        }

        if (in_stock === 'true') {
            conditions.push(`stock_qty > 0`);
        }

        if (search && search.trim()) {
            const keywords = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
            keywords.forEach(kw => {
                params.push(`%${kw}%`);
                conditions.push(`unaccent(lower(product_name || ' ' || COALESCE(sku, '') || ' ' || COALESCE(brand, '') || ' ' || COALESCE(category, ''))) LIKE unaccent(lower($${params.length}))`);
            });
        }

        const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        // Đếm tổng số lượng
        const countQuery = await pool.query(`SELECT COUNT(*) as total FROM products ${whereSql}`, params);
        const totalItems = parseInt(countQuery.rows[0].total, 10);

        // Xử lý sắp xếp
        let orderSql = 'ORDER BY id DESC';
        if (sort === 'price_asc') {
            orderSql = 'ORDER BY retail_price ASC';
        } else if (sort === 'price_desc') {
            orderSql = 'ORDER BY retail_price DESC';
        } else if (sort === 'popular') {
            orderSql = 'ORDER BY stock_qty DESC, id DESC';
        } else if (sort === 'name_asc') {
            orderSql = 'ORDER BY product_name ASC';
        }

        // Lấy danh sách sản phẩm
        const dataSql = `
            SELECT id, sku, product_name, category, brand, image_url, unit, description, short_desc,
                   doc_datasheet, doc_manual, doc_catalog, stock_qty,
                   retail_price, price_2, price_3, price_4, price_5, price_6, wholesale_price
            FROM products
            ${whereSql}
            ${orderSql}
            LIMIT ${limitNum} OFFSET ${offset}
        `;

        const queryRes = await pool.query(dataSql, params);

        // Sanitize & map dữ liệu bảo mật mức giá theo đúng cấp quyền
        const sanitizedProducts = queryRes.rows.map(p => {
            const retailPrice = Number(p.retail_price) || 0;
            const price2 = Number(p.price_2) > 0 ? Number(p.price_2) : (Number(p.wholesale_price) > 0 ? Number(p.wholesale_price) : retailPrice);

            const item = {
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
                retail_price: retailPrice
            };

            // Bảo mật giá: Khách chưa đăng nhập CHỈ xem Giá Bán Lẻ (Niêm yết). Giá Sỉ bị ẩn tuyệt đối.
            if (userTier === 0) {
                item.price = retailPrice;
                item.can_view_wholesale = false;
                item.user_tier = 0;
                item.tier_name = 'Khách Vãng Lai';
            } else if (userTier >= 3 && userTier <= 6) {
                // Đại Lý / NPP cấp cao (Hạng 3, 4, 5, 6): Hưởng Giá Hạng Riêng của mình
                const tierField = 'price_' + userTier;
                const specificTierPrice = Number(p[tierField]) > 0 ? Number(p[tierField]) : price2;
                item.promo_price = price2;
                item.tier_price = specificTierPrice;
                item.price = specificTierPrice;
                item.discount_percent = retailPrice > specificTierPrice ? Math.round(((retailPrice - specificTierPrice) / retailPrice) * 100) : 0;
                item.can_view_wholesale = true;
                item.user_tier = userTier;
                item.tier_name = TIER_NAMES[userTier];
            } else {
                // Khách Lẻ hoặc Đại Lý Hạng 2: Hưởng Giá Sỉ Mức 2
                item.promo_price = price2;
                item.price = price2;
                item.discount_percent = retailPrice > price2 ? Math.round(((retailPrice - price2) / retailPrice) * 100) : 0;
                item.can_view_wholesale = true;
                item.user_tier = userTier;
                item.tier_name = TIER_NAMES[userTier] || 'Đại Lý / Khách Sỉ';
            }

            return item;
        });

        return res.json({
            success: true,
            products: sanitizedProducts,
            pagination: {
                total: totalItems,
                page: pageNum,
                limit: limitNum,
                totalPages: Math.ceil(totalItems / limitNum)
            },
            user_tier: userTier,
            user_tier_name: TIER_NAMES[userTier] || 'Khách Vãng Lai',
            can_view_wholesale: userTier > 0
        });
    } catch (err) {
        console.error('Portal Products Error:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * Chi tiết 1 sản phẩm
 * GET /api/portal/products/:id
 */
router.get('/products/:id', async (req, res) => {
    try {
        const auth = getCustomerAuth(req);
        const userTier = auth ? (Number(auth.tier) || 1) : 0;

        const queryRes = await pool.query(
            `SELECT id, sku, product_name, category, brand, image_url, unit, description, short_desc,
                    doc_datasheet, doc_manual, doc_catalog, stock_qty,
                    retail_price, price_2, price_3, price_4, price_5, price_6, wholesale_price
             FROM products 
             WHERE id = $1 AND retail_price > 0`,
            [req.params.id]
        );

        if (queryRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Không tìm thấy sản phẩm!' });
        }

        const p = queryRes.rows[0];
        const retailPrice = Number(p.retail_price) || 0;
        const price2 = Number(p.price_2) > 0 ? Number(p.price_2) : (Number(p.wholesale_price) > 0 ? Number(p.wholesale_price) : retailPrice);

        const item = {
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
            stock_status: Number(p.stock_qty) > 0 ? 'IN_STOCK' : 'PREORDER',
            retail_price: retailPrice
        };

        if (userTier === 0) {
            item.price = retailPrice;
            item.can_view_wholesale = false;
            item.user_tier = 0;
            item.tier_name = 'Khách Vãng Lai';
        } else if (userTier >= 3 && userTier <= 6) {
            const tierField = 'price_' + userTier;
            const specificTierPrice = Number(p[tierField]) > 0 ? Number(p[tierField]) : price2;
            item.promo_price = price2;
            item.tier_price = specificTierPrice;
            item.price = specificTierPrice;
            item.discount_percent = retailPrice > specificTierPrice ? Math.round(((retailPrice - specificTierPrice) / retailPrice) * 100) : 0;
            item.can_view_wholesale = true;
            item.user_tier = userTier;
            item.tier_name = TIER_NAMES[userTier];
        } else {
            item.promo_price = price2;
            item.price = price2;
            item.discount_percent = retailPrice > price2 ? Math.round(((retailPrice - price2) / retailPrice) * 100) : 0;
            item.can_view_wholesale = true;
            item.user_tier = userTier;
            item.tier_name = TIER_NAMES[userTier] || 'Đại Lý / Khách Sỉ';
        }

        // Lấy thêm 4 sản phẩm liên quan cùng danh mục
        const relatedRes = await pool.query(
            `SELECT id, sku, product_name, category, brand, image_url, retail_price, price_2, wholesale_price 
             FROM products 
             WHERE category = $1 AND id != $2 AND retail_price > 0 
             ORDER BY stock_qty DESC, id DESC LIMIT 4`,
            [p.category, p.id]
        );

        item.related_products = relatedRes.rows.map(r => {
            const rRetail = Number(r.retail_price) || 0;
            const rPrice2 = Number(r.price_2) > 0 ? Number(r.price_2) : (Number(r.wholesale_price) > 0 ? Number(r.wholesale_price) : rRetail);
            return {
                id: r.id,
                sku: r.sku,
                product_name: r.product_name,
                image_url: sanitizeImageUrl(r.image_url),
                retail_price: rRetail,
                price: userTier > 0 ? rPrice2 : rRetail,
                promo_price: userTier > 0 ? rPrice2 : undefined,
                can_view_wholesale: userTier > 0
            };
        });

        return res.json({ success: true, product: item, user_tier: userTier, can_view_wholesale: userTier > 0 });
    } catch (err) {
        console.error('Portal Product Detail Error:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
});

// ==========================================
// 3. CART & ORDER CHECKOUT (ĐẶT HÀNG & VIETQR)
// ==========================================

/**
 * Tự lên đơn hàng trực tuyến (Bắt buộc đăng nhập tài khoản để hưởng Giá Sỉ & Quản trị đơn)
 * POST /api/portal/orders
 */
router.post('/orders', requireCustomerAuth, async (req, res) => {
    const client = await pool.connect();
    try {
        const { items, recipient_name, recipient_phone, recipient_address, notes, payment_method } = req.body;

        if (!items || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, message: 'Giỏ hàng trống! Vui lòng chọn sản phẩm cần đặt.' });
        }

        const validMethods = ['COD', 'VIETQR', 'DEBT'];
        const selectedMethod = validMethods.includes(payment_method) ? payment_method : 'COD';

        // Lấy thông tin khách hàng từ JWT đã xác thực
        const custRes = await client.query(
            `SELECT id, customer_code, full_name, name, phone, address, tier, debt_limit, current_debt 
             FROM customers 
             WHERE id = $1`,
            [req.customer.id]
        );

        if (custRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Không tìm thấy thông tin tài khoản khách hàng!' });
        }

        const customer = custRes.rows[0];
        const userTier = Number(customer.tier) || 1;
        const custName = customer.full_name || customer.name || 'Khách Hàng';
        const finalPhone = cleanPhone(recipient_phone) || customer.phone;
        const finalAddress = (recipient_address || '').trim() || customer.address || 'Giao tại kho SUNGO';
        const finalName = (recipient_name || '').trim() || custName;

        // Xác thực giá từng sản phẩm trực tiếp từ DB
        const productIds = items.map(it => parseInt(it.product_id, 10)).filter(Boolean);
        const prodRes = await client.query(
            `SELECT id, sku, product_name, retail_price, price_2, price_3, price_4, price_5, price_6, wholesale_price, stock_qty 
             FROM products 
             WHERE id = ANY($1::int[])`,
            [productIds]
        );

        const prodMap = new Map();
        prodRes.rows.forEach(p => prodMap.set(p.id, p));

        let totalAmount = 0;
        const verifiedItems = [];

        for (const it of items) {
            const pid = parseInt(it.product_id, 10);
            const p = prodMap.get(pid);
            if (!p) {
                return res.status(400).json({ success: false, message: `Sản phẩm mã #${pid} không tồn tại hoặc đã ngừng kinh doanh!` });
            }
            const qty = Math.max(1, parseInt(it.quantity, 10) || 1);
            const retailPrice = Number(p.retail_price) || 0;
            const price2 = Number(p.price_2) > 0 ? Number(p.price_2) : (Number(p.wholesale_price) > 0 ? Number(p.wholesale_price) : retailPrice);

            let verifiedPrice = price2; // Toàn bộ khách đặt hàng qua portal đều hưởng Giá Sỉ (price2)
            if (userTier >= 3 && userTier <= 6) {
                const tierField = 'price_' + userTier;
                verifiedPrice = Number(p[tierField]) > 0 ? Number(p[tierField]) : price2;
            }

            const lineTotal = verifiedPrice * qty;
            totalAmount += lineTotal;

            verifiedItems.push({
                product_id: p.id,
                sku: p.sku || '',
                product_name: p.product_name,
                quantity: qty,
                price: verifiedPrice,
                total: lineTotal
            });
        }

        // Kiểm tra điều kiện hạn mức công nợ nếu chọn phương thức 'DEBT'
        if (selectedMethod === 'DEBT') {
            const debtLimit = Number(customer.debt_limit) || 0;
            const currentDebt = Number(customer.current_debt) || 0;

            if (debtLimit <= 0) {
                return res.status(400).json({
                    success: false,
                    message: 'Tài khoản chưa được kích hoạt hạn mức công nợ B2B. Vui lòng chọn Chuyển khoản VietQR hoặc Thanh toán khi nhận hàng (COD)!'
                });
            }

            const availableDebt = Math.max(0, debtLimit - currentDebt);
            if (currentDebt + totalAmount > debtLimit) {
                return res.status(400).json({
                    success: false,
                    message: `Đơn hàng (${new Intl.NumberFormat('vi-VN').format(totalAmount)} đ) vượt quá hạn mức công nợ khả dụng (${new Intl.NumberFormat('vi-VN').format(availableDebt)} đ)! Vui lòng chọn Chuyển khoản VietQR.`
                });
            }
        }

        // Tạo mã đơn hàng duy nhất chuẩn SUNGO (VD: DH-WEB-98234125)
        const orderCode = 'DH-WEB-' + Math.floor(100000000 + Math.random() * 900000000);

        await client.query('BEGIN');

        // Lưu đơn hàng vào bảng orders
        const insertOrderRes = await client.query(
            `INSERT INTO orders 
             (order_code, customer_id, customer_name, customer_phone, customer_address, 
              recipient_name, recipient_phone, total_amount, paid_amount, status, payment_method, notes, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 'PENDING', $9, $10, NOW())
             RETURNING id, order_code, total_amount, status, created_at`,
            [
                orderCode,
                customer.id,
                custName,
                finalPhone,
                finalAddress,
                finalName,
                finalPhone,
                totalAmount,
                selectedMethod,
                (notes || '').trim() ? `[Đặt qua Cổng Khách Hàng] ${(notes || '').trim()}` : '[Đặt qua Cổng Khách Hàng]'
            ]
        );

        const newOrder = insertOrderRes.rows[0];

        // Lưu các mặt hàng vào order_items
        for (const it of verifiedItems) {
            await client.query(
                `INSERT INTO order_items (order_id, product_id, sku, product_name, quantity, price, total)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [newOrder.id, it.product_id, it.sku, it.product_name, it.quantity, it.price, it.total]
            );
        }

        await client.query('COMMIT');

        // Sinh link mã VietQR tự động
        const transferMemo = `TT ${orderCode}`;
        const vietQrUrl = `https://img.vietqr.io/image/${BANK_INFO.bank_id}-${BANK_INFO.account_number}-compact2.png?amount=${totalAmount}&addInfo=${encodeURIComponent(transferMemo)}&accountName=${encodeURIComponent(BANK_INFO.account_name)}`;

        // Phát thông báo SSE thời gian thực tới Nhân viên Bán Hàng & Thủ Kho
        try {
            const notificationService = require('../services/notification.service');
            const fmtAmount = new Intl.NumberFormat('vi-VN').format(totalAmount);
            const methodTitle = selectedMethod === 'VIETQR' ? 'Chuyển khoản VietQR' : (selectedMethod === 'DEBT' ? 'Ghi nợ B2B' : 'COD');

            notificationService.createNotification({
                type: 'ORDER',
                title: `🛒 Khách Tự Đặt Đơn: ${orderCode}`,
                body: `Khách: ${custName} (${finalPhone}) • Tổng: ${fmtAmount} đ • PTTT: ${methodTitle}`,
                link: `#order-history?order_id=${newOrder.id}`,
                sender_id: null,
                sender_name: `Cổng Khách Hàng (${custName})`,
                target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE', 'SALES', 'TRUONG_PHONG_KD', 'SALE_LEAD', 'SALE_ADMIN', 'NHAN_VIEN_KHO', 'WAREHOUSE', 'KE_TOAN'],
                data: {
                    order_id: newOrder.id,
                    order_code: orderCode,
                    customer_name: custName,
                    amount: totalAmount,
                    method: selectedMethod,
                    source: 'CUSTOMER_PORTAL'
                }
            });
        } catch (notifErr) {
            console.warn('Portal Order Notification Warning:', notifErr.message);
        }

        return res.json({
            success: true,
            message: 'Đặt hàng thành công! Đơn hàng của quý khách đã được chuyển tới bộ phận kho vận để đóng gói.',
            order_id: newOrder.id,
            order_code: orderCode,
            total_amount: totalAmount,
            payment_method: selectedMethod,
            created_at: newOrder.created_at,
            qr_url: vietQrUrl,
            bank_info: {
                ...BANK_INFO,
                transfer_memo: transferMemo,
                amount: totalAmount
            }
        });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('Portal Create Order Error:', err);
        return res.status(500).json({ success: false, message: 'Lỗi khi tạo đơn hàng: ' + err.message });
    } finally {
        client.release();
    }
});

/**
 * Lịch sử đơn hàng của tôi (Tra cứu theo SĐT hoặc Token)
 * GET /api/portal/orders
 */
router.get('/orders', async (req, res) => {
    try {
        const { status, phone } = req.query;
        const auth = getCustomerAuth(req);
        const cleanedPhone = cleanPhone(phone);

        const conditions = [];
        const params = [];

        if (auth && auth.id) {
            params.push(auth.id);
            if (cleanedPhone) {
                params.push(cleanedPhone);
                conditions.push(`(customer_id = $1 OR recipient_phone = $2 OR customer_phone = $2)`);
            } else {
                conditions.push(`customer_id = $1`);
            }
        } else if (cleanedPhone) {
            params.push(cleanedPhone);
            conditions.push(`(recipient_phone = $1 OR customer_phone = $1)`);
        } else {
            return res.json({ success: true, orders: [] });
        }

        if (status && status !== 'ALL') {
            params.push(status);
            conditions.push(`status = $${params.length}`);
        }

        const querySql = `
            SELECT id, order_code, total_amount, paid_amount, status, payment_method, 
                   delivery_company, driver_name, license_plate, notes, cancel_reason, 
                   recipient_name, recipient_phone, customer_address, created_at
            FROM orders
            WHERE ${conditions.join(' AND ')}
            ORDER BY id DESC
            LIMIT 50
        `;

        const ordersRes = await pool.query(querySql, params);

        if (ordersRes.rows.length === 0) {
            return res.json({ success: true, orders: [] });
        }

        const orderIds = ordersRes.rows.map(o => o.id);
        const itemsRes = await pool.query(
            `SELECT order_id, product_id, sku, product_name, quantity, price, total 
             FROM order_items 
             WHERE order_id = ANY($1::int[])`,
            [orderIds]
        );

        const itemsByOrder = new Map();
        itemsRes.rows.forEach(it => {
            if (!itemsByOrder.has(it.order_id)) itemsByOrder.set(it.order_id, []);
            itemsByOrder.get(it.order_id).push(it);
        });

        const orders = ordersRes.rows.map(o => {
            const total = Number(o.total_amount) || 0;
            const paid = Number(o.paid_amount) || 0;
            const memo = `TT ${o.order_code}`;
            const qrUrl = (paid < total && o.status !== 'CANCELLED') 
                ? `https://img.vietqr.io/image/${BANK_INFO.bank_id}-${BANK_INFO.account_number}-compact2.png?amount=${total - paid}&addInfo=${encodeURIComponent(memo)}&accountName=${encodeURIComponent(BANK_INFO.account_name)}`
                : null;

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
                items: itemsByOrder.get(o.id) || [],
                qr_url: qrUrl,
                can_cancel: o.status === 'PENDING'
            };
        });

        return res.json({ success: true, orders });
    } catch (err) {
        console.error('Portal Get Orders Error:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * Chi tiết 1 đơn hàng cá nhân
 * GET /api/portal/orders/:id
 */
router.get('/orders/:id', async (req, res) => {
    try {
        const auth = getCustomerAuth(req);
        const cleanedPhone = cleanPhone(req.query.phone);

        const conditions = ['id = $1'];
        const params = [req.params.id];

        if (auth && auth.id) {
            if (cleanedPhone) {
                params.push(auth.id);
                params.push(cleanedPhone);
                conditions.push(`(customer_id = $2 OR recipient_phone = $3 OR customer_phone = $3)`);
            } else {
                params.push(auth.id);
                conditions.push(`customer_id = $2`);
            }
        } else if (cleanedPhone) {
            params.push(cleanedPhone);
            conditions.push(`(recipient_phone = $2 OR customer_phone = $2)`);
        }

        const orderRes = await pool.query(
            `SELECT id, order_code, total_amount, paid_amount, status, payment_method, 
                    delivery_company, driver_name, license_plate, notes, cancel_reason, 
                    recipient_name, recipient_phone, customer_address, created_at
             FROM orders
             WHERE ${conditions.join(' AND ')}`,
            params
        );

        if (orderRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng!' });
        }

        const o = orderRes.rows[0];
        const itemsRes = await pool.query(
            `SELECT id, product_id, sku, product_name, quantity, price, total 
             FROM order_items 
             WHERE order_id = $1`,
            [o.id]
        );

        const total = Number(o.total_amount) || 0;
        const paid = Number(o.paid_amount) || 0;
        const memo = `TT ${o.order_code}`;
        const qrUrl = (paid < total && o.status !== 'CANCELLED')
            ? `https://img.vietqr.io/image/${BANK_INFO.bank_id}-${BANK_INFO.account_number}-compact2.png?amount=${total - paid}&addInfo=${encodeURIComponent(memo)}&accountName=${encodeURIComponent(BANK_INFO.account_name)}`
            : null;

        return res.json({
            success: true,
            order: {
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
                items: itemsRes.rows,
                qr_url: qrUrl,
                bank_info: {
                    ...BANK_INFO,
                    transfer_memo: memo,
                    amount: Math.max(0, total - paid)
                },
                can_cancel: o.status === 'PENDING'
            }
        });
    } catch (err) {
        console.error('Portal Order Detail Error:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * Khách hàng tự hủy đơn hàng trực tuyến
 * Chỉ cho phép hủy khi đơn còn ở trạng thái PENDING
 * POST /api/portal/orders/:id/cancel
 */
router.post('/orders/:id/cancel', async (req, res) => {
    try {
        const { reason, phone } = req.body;
        const cancelReason = (reason || '').trim() || 'Khách hàng tự hủy đơn trên Cổng Khách Hàng';
        const auth = getCustomerAuth(req);
        const cleanedPhone = cleanPhone(phone);

        const conditions = ['id = $1'];
        const params = [req.params.id];

        if (auth && auth.id) {
            if (cleanedPhone) {
                params.push(auth.id);
                params.push(cleanedPhone);
                conditions.push(`(customer_id = $2 OR recipient_phone = $3 OR customer_phone = $3)`);
            } else {
                params.push(auth.id);
                conditions.push(`customer_id = $2`);
            }
        } else if (cleanedPhone) {
            params.push(cleanedPhone);
            conditions.push(`(recipient_phone = $2 OR customer_phone = $2)`);
        } else {
            return res.status(400).json({ success: false, message: 'Vui lòng cung cấp số điện thoại đặt đơn để xác thực hủy đơn!' });
        }

        const orderCheck = await pool.query(
            `SELECT id, order_code, status, customer_name, total_amount 
             FROM orders 
             WHERE ${conditions.join(' AND ')}`,
            params
        );

        if (orderCheck.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng cần hủy!' });
        }

        const o = orderCheck.rows[0];

        if (o.status !== 'PENDING') {
            return res.status(400).json({
                success: false,
                message: 'Đơn hàng đã được bộ phận kho tiếp nhận đóng gói hoặc đang giao hàng, không thể tự hủy trực tuyến! Quý khách vui lòng liên hệ Hotline SUNGO (0988 762 435) để được hỗ trợ kịp thời.'
            });
        }

        await pool.query(
            `UPDATE orders 
             SET status = 'CANCELLED', cancel_reason = $1 
             WHERE id = $2`,
            [cancelReason, o.id]
        );

        // Phát thông báo cảnh báo hủy đơn cho Sale & Kho
        try {
            const notificationService = require('../services/notification.service');
            notificationService.createNotification({
                type: 'ORDER_CANCEL',
                title: `⚠️ Khách tự hủy đơn: ${o.order_code}`,
                body: `Khách: ${o.customer_name} vừa hủy đơn hàng. Lý do: "${cancelReason}"`,
                link: `#order-history?order_id=${o.id}`,
                sender_id: null,
                sender_name: `Cổng Khách Hàng (${o.customer_name})`,
                target_roles: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'SALE', 'SALES', 'SALE_ADMIN', 'NHAN_VIEN_KHO', 'KE_TOAN'],
                data: {
                    order_id: o.id,
                    order_code: o.order_code,
                    cancel_reason: cancelReason
                }
            });
        } catch (notifErr) {
            console.warn('Cancel Notif Warning:', notifErr.message);
        }

        return res.json({
            success: true,
            message: 'Đã hủy đơn hàng thành công!'
        });
    } catch (err) {
        console.error('Portal Cancel Order Error:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
