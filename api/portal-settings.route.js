/**
 * SUNGO ERP – API Cấu Hình Cổng Khách Hàng (Portal Settings)
 * Quản trị viên & Sales Admin chỉnh sửa Hotline, Chân trang Footer, VietQR, Banner thông báo
 * URL: /api/portal-settings (bảo vệ bằng token nhân viên)
 */
const express = require('express');
const router = express.Router();
const pool = require('../config/database');

const ALLOWED_ROLES = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR', 'SALE_ADMIN', 'TRUONG_PHONG_KD', 'SALE_LEAD'];

const DEFAULT_PORTAL_CONFIG = {
    // 1. Hotline & Liên hệ
    hotline_sales: '0988.762.435',
    hotline_tech: '0988.762.435',
    zalo_phone: '0988762435',
    work_hours: '08:00 – 17:30 (Thứ 2 – Thứ 7)',

    // 2. Doanh nghiệp & Footer
    company_name: 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO',
    company_desc: 'Đơn vị chuyên nhập khẩu, phân phối và lắp đặt trọn gói hệ thống điện năng lượng mặt trời hòa lưới, hybrid và lưu trữ công nghiệp hàng đầu Việt Nam.',
    company_address: '419/13 Song Hành Hà Nội, P. Trường Thọ, TP. Thủ Đức, TP.HCM',
    company_warehouse: 'Kho Vận SUNGO, TP. Thủ Đức, TP.HCM',
    company_tax_code: '0315614349',
    company_email: 'contact@sungo.vn',
    footer_copyright: '© 2026 SUNGO Solar. All rights reserved. Hệ thống Cổng Khách Hàng Đồng Bộ ERP Độc Quyền.',

    // 3. Tài khoản VietQR
    bank_name: 'Techcombank (TCB)',
    bank_code: 'TCB',
    bank_account: '19134128005010',
    bank_holder: 'CONG TY TNHH DIEN MAT TROI SUNGO',

    // 4. Banner thông báo khuyến mãi đầu trang (Marquee)
    announcement_enabled: true,
    announcement_text: '🔥 CHÍNH SÁCH GIÁ SỈ TẬN GỐC CHO ĐẠI LÝ & THỢ LẮP ĐẶT • BẢO HÀNH CHÍNH HÃNG CO/CQ • GIAO HỎA TỐC TOÀN QUỐC • HOTLINE: 0988.762.435',

    // 5. Mạng xã hội
    social_zalo: 'https://zalo.me/0988762435',
    social_facebook: 'https://facebook.com/sungo.vn',
    social_youtube: 'https://youtube.com/@sungosolar',

    // 6. Quy định đăng ký & giá
    allow_free_registration: true,
    default_registration_tier: 2
};

let cachedPortalConfig = null;
let cacheTime = 0;
const CACHE_TTL_MS = 30000;

async function getPortalConfigFromDb() {
    const now = Date.now();
    if (cachedPortalConfig && (now - cacheTime < CACHE_TTL_MS)) {
        return cachedPortalConfig;
    }
    try {
        const r = await pool.query("SELECT setting_value FROM system_settings WHERE setting_key = 'portal_config'");
        if (r.rows[0] && r.rows[0].setting_value) {
            let parsed = {};
            try { parsed = JSON.parse(r.rows[0].setting_value); } catch(e) {}
            cachedPortalConfig = { ...DEFAULT_PORTAL_CONFIG, ...parsed };
        } else {
            cachedPortalConfig = { ...DEFAULT_PORTAL_CONFIG };
        }
    } catch (e) {
        console.warn('Lỗi đọc portal_config từ DB:', e.message);
        cachedPortalConfig = { ...DEFAULT_PORTAL_CONFIG };
    }
    cacheTime = now;
    return cachedPortalConfig;
}

function checkPermission(req, res, next) {
    const u = req.user || {};
    const role = String(u.role || '').toUpperCase().trim();
    if (!ALLOWED_ROLES.includes(role)) {
        return res.status(403).json({
            success: false,
            message: 'Bạn không có quyền quản lý cấu hình cổng khách hàng. Vui lòng liên hệ Admin / Giám đốc.'
        });
    }
    next();
}

/**
 * GET /api/portal-settings
 * Đọc cấu hình Portal cho giao diện quản trị ERP
 */
router.get('/', checkPermission, async (req, res) => {
    try {
        const config = await getPortalConfigFromDb();
        return res.json({ success: true, data: config });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Lỗi máy chủ: ' + err.message });
    }
});

/**
 * PUT /api/portal-settings
 * Cập nhật cấu hình Portal từ giao diện quản trị ERP
 */
router.put('/', checkPermission, async (req, res) => {
    try {
        const b = req.body || {};
        const current = await getPortalConfigFromDb();
        const updated = {
            ...current,
            hotline_sales: String(b.hotline_sales || current.hotline_sales).trim(),
            hotline_tech: String(b.hotline_tech || current.hotline_tech).trim(),
            zalo_phone: String(b.zalo_phone || current.zalo_phone).trim(),
            work_hours: String(b.work_hours || current.work_hours).trim(),

            company_name: String(b.company_name || current.company_name).trim(),
            company_desc: String(b.company_desc || current.company_desc).trim(),
            company_address: String(b.company_address || current.company_address).trim(),
            company_warehouse: String(b.company_warehouse || current.company_warehouse).trim(),
            company_tax_code: String(b.company_tax_code || current.company_tax_code).trim(),
            company_email: String(b.company_email || current.company_email).trim(),
            footer_copyright: String(b.footer_copyright || current.footer_copyright).trim(),

            bank_name: String(b.bank_name || current.bank_name).trim(),
            bank_code: String(b.bank_code || current.bank_code).trim(),
            bank_account: String(b.bank_account || current.bank_account).trim(),
            bank_holder: String(b.bank_holder || current.bank_holder).trim().toUpperCase(),

            announcement_enabled: b.announcement_enabled === true || b.announcement_enabled === 'true',
            announcement_text: String(b.announcement_text || current.announcement_text).trim(),

            social_zalo: String(b.social_zalo || current.social_zalo).trim(),
            social_facebook: String(b.social_facebook || current.social_facebook).trim(),
            social_youtube: String(b.social_youtube || current.social_youtube).trim(),

            allow_free_registration: b.allow_free_registration !== false && b.allow_free_registration !== 'false',
            default_registration_tier: 2
        };

        const jsonStr = JSON.stringify(updated);
        await pool.query(
            `INSERT INTO system_settings (setting_key, setting_value)
             VALUES ('portal_config', $1)
             ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
            [jsonStr]
        );

        cachedPortalConfig = updated;
        cacheTime = Date.now();

        // Ghi nhật ký hệ thống
        try {
            const staffName = req.user?.full_name || req.user?.username || ('NV #' + req.user?.id);
            await pool.query(
                `INSERT INTO portal_audit_log (actor_type, actor_id, actor_name, action, detail)
                 VALUES ('staff', $1, $2, 'update_portal_config', $3)`,
                [req.user?.id || null, staffName, JSON.stringify({ keys: Object.keys(b) })]
            );
        } catch(e) {}

        return res.json({ success: true, message: 'Đã lưu cấu hình Cổng Khách Hàng thành công!', data: updated });
    } catch (err) {
        return res.status(500).json({ success: false, message: 'Lỗi lưu cấu hình: ' + err.message });
    }
});

module.exports = router;
module.exports.getPortalConfigFromDb = getPortalConfigFromDb;
