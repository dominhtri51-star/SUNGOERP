const express = require('express');
const router = express.Router();
const companyContext = require('../services/companyContext.service');

/**
 * GET /api/company-info
 * Trả về thông tin nhận diện thương hiệu của Công ty / Shop đang chọn
 * (tự nhận diện theo X-Company-Code, ?company_code=, cookie, hoặc subdomain gialai./bmt.).
 */
router.get('/', async (req, res) => {
    try {
        let comp = req.company || null;

        if (!comp) {
            const reqCode = String(req.headers['x-company-code'] || req.query.company_code || '').toUpperCase().trim();
            if (reqCode) {
                comp = await companyContext.getCompanyByCode(reqCode);
            }
        }
        if (!comp) {
            comp = await companyContext.getCompanyByHost(req.headers['x-forwarded-host'] || req.headers.host);
        }
        if (!comp) {
            comp = await companyContext.getCompanyByCode('HQ');
        }

        if (comp) {
            return res.json({
                success: true,
                company: {
                    code: comp.code,
                    name: comp.name,
                    short_name: comp.short_name,
                    tagline: comp.is_hq
                        ? 'Hệ thống Quản trị Năng lượng Thông minh'
                        : `Chi nhánh / Công ty Thành viên ${comp.short_name} — Kế toán Độc lập`,
                    color: comp.color || (comp.is_hq ? '#f59e0b' : '#059669'),
                    logo_url: comp.logo_url || '',
                    tax_code: comp.tax_code || '',
                    address: comp.address || '',
                    phone: comp.phone || '',
                    domain: comp.domain || 'app.sungo.vn',
                    is_hq: Boolean(comp.is_hq),
                    is_subsidiary: !comp.is_hq
                }
            });
        }

        const code = String(process.env.COMPANY_CODE || 'HQ').toUpperCase().trim();
        const isSub = String(process.env.IS_SUBSIDIARY || '').toLowerCase() === 'true' || code !== 'HQ';
        res.json({
            success: true,
            company: {
                code,
                name: process.env.COMPANY_NAME || 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO',
                short_name: process.env.COMPANY_SHORT || (isSub ? `SUNGO ${code}` : 'SUNGO Hội Sở'),
                tagline: process.env.COMPANY_TAGLINE || 'Hệ thống Quản trị Năng lượng Thông minh',
                color: process.env.COMPANY_COLOR || '#f59e0b',
                domain: process.env.COMPANY_DOMAIN || 'app.sungo.vn',
                is_hq: !isSub,
                is_subsidiary: isSub
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
