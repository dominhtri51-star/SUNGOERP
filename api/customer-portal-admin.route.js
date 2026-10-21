/**
 * SUNGO – API cho NHÂN VIÊN: duyệt & quản lý tài khoản cổng khách hàng (portal)
 *
 * File nằm trong api/ nên server.js TỰ ĐỘNG nạp tại /api/customer-portal-admin, phía sau
 * authMiddleware (bắt buộc token nhân viên). KHÔNG đặt tên bắt đầu bằng "portal" vì mọi
 * đường dẫn /api/portal* nằm trong danh sách công khai của auth.middleware.js.
 *
 * Giao diện: public/modules/portal-accounts.html (menu "Duyệt Tài Khoản Portal").
 *
 * Quy tắc phân quyền:
 *  - Duyệt / từ chối / tạo link / khoá: ADMIN, SUPER_ADMIN, GIAM_DOC, TONG_GIAM_DOC, DIRECTOR,
 *    SALE_ADMIN, TRUONG_PHONG_KD, SALE_LEAD.
 *  - Đổi HẠNG GIÁ khi duyệt: chỉ Admin / Giám đốc (giống quy định đổi hạng trong CRM).
 */
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const pool = require('../config/database');
const { ensurePortalSchema } = require('../services/portalSchema.service');

let buildSqlUnaccentSearch = null;
try { ({ buildSqlUnaccentSearch } = require('../services/smartSearch.service')); } catch (e) { /* dùng tìm kiếm đơn giản */ }

const PORTAL_PUBLIC_URL = (process.env.PORTAL_PUBLIC_URL || 'https://app.sungo.vn').replace(/\/+$/, '');
const LINK_TTL_HOURS = 48;

const TIER_ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR'];
const REVIEW_ROLES = [...TIER_ADMIN_ROLES, 'SALE_ADMIN', 'TRUONG_PHONG_KD', 'SALE_LEAD'];

const TIER_NAMES = { 1: 'Khách Lẻ', 2: 'Đại Lý / Khách Sỉ', 3: 'Đại Lý Cấp 1', 4: 'Đại Lý VIP', 5: 'Nhà Phân Phối', 6: 'Đối Tác Chiến Lược' };

class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

function staffOf(req) {
    const u = req.user || {};
    return {
        id: u.id || null,
        name: u.full_name || u.username || ('NV #' + (u.id || '?')),
        role: String(u.role || '').toUpperCase().trim()
    };
}

// Bắt buộc nhân viên có vai trò phù hợp
router.use((req, res, next) => {
    const s = staffOf(req);
    if (!req.user || !s.id) return res.status(401).json({ success: false, message: 'Yêu cầu đăng nhập tài khoản nhân viên.' });
    if (!REVIEW_ROLES.includes(s.role)) {
        return res.status(403).json({ success: false, message: 'Bạn không có quyền quản lý tài khoản cổng khách hàng. Liên hệ Quản trị viên.' });
    }
    ensurePortalSchema().then(() => next(), () => res.status(503).json({ success: false, message: 'Hệ thống đang khởi động, thử lại sau ít giây.' }));
});

const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const str = (v, max = 255) => String(v == null ? '' : v).trim().slice(0, max);

function parseTier(v) {
    if (v === undefined || v === null || v === '') return null;
    const t = parseInt(v, 10);
    if (!(t >= 1 && t <= 6)) throw new HttpError(400, 'Hạng giá phải từ 1 đến 6.');
    return t;
}

function fail(res, err, label) {
    if (err instanceof HttpError) return res.status(err.status).json({ success: false, message: err.message });
    console.error(label, err);
    return res.status(500).json({ success: false, message: 'Lỗi máy chủ: ' + (err && err.message ? err.message : '') });
}

async function audit(db, { customerId = null, registrationId = null, staff, action, detail = null }) {
    try {
        await db.query(
            `INSERT INTO portal_audit_log (customer_id, registration_id, actor_type, actor_id, actor_name, action, detail)
             VALUES ($1, $2, 'staff', $3, $4, $5, $6)`,
            [customerId, registrationId, staff.id, staff.name, action, detail ? JSON.stringify(detail) : null]
        );
    } catch (e) { /* không chặn thao tác chính */ }
}

/** Ghi 1 dòng vào nhật ký chăm sóc khách hàng của CRM (bảng customer_logs) */
async function crmLog(customerId, note, staff) {
    try {
        await pool.query(
            `INSERT INTO customer_logs (customer_id, note, status, handler) VALUES ($1, $2, 'NOTE', $3)`,
            [customerId, note, staff.name]
        );
    } catch (e) { /* bảng có thể chưa tồn tại ở môi trường thử */ }
}

function searchClause(q, startIndex, fields) {
    if (!q) return { clause: '1=1', params: [] };
    if (buildSqlUnaccentSearch) return buildSqlUnaccentSearch(fields, q, startIndex);
    const target = fields.map(f => `COALESCE(${f}::text, '')`).join(" || ' ' || ");
    return { clause: `(${target}) ILIKE $${startIndex}`, params: [`%${q}%`] };
}

const CRM_COLS = `c.id, c.customer_code, COALESCE(NULLIF(c.full_name, ''), c.name, 'Khách Lẻ') AS full_name,
    c.name, c.phone, c.email, c.address, c.nickname,
    COALESCE(c.company_name, c.vat_company, '') AS company_name,
    COALESCE(c.tax_code, c.vat_taxcode, '') AS tax_code,
    COALESCE(c.tier, c.vip_level, 1) AS tier,
    COALESCE(c.debt_limit, 0) AS debt_limit, COALESCE(c.current_debt, 0) AS current_debt,
    c.portal_status, c.portal_last_login_at, c.portal_approved_at,
    (c.password_hash IS NOT NULL) AS has_password, (c.google_id IS NOT NULL) AS has_google,
    (c.portal_locked_until IS NOT NULL AND c.portal_locked_until > NOW()) AS temp_locked`;

// ---------------------------------------------------------------------------
// Tổng quan
// ---------------------------------------------------------------------------
router.get('/summary', async (req, res) => {
    try {
        const r = await pool.query(`
            SELECT
              (SELECT COUNT(*) FROM portal_registrations WHERE status = 'pending')::int AS pending,
              (SELECT COUNT(*) FROM customers WHERE portal_status = 'active')::int AS active,
              (SELECT COUNT(*) FROM customers WHERE portal_status = 'locked')::int AS locked`);
        const s = staffOf(req);
        return res.json({ success: true, ...r.rows[0], can_set_tier: TIER_ADMIN_ROLES.includes(s.role), tier_names: TIER_NAMES });
    } catch (err) {
        return fail(res, err, 'Portal Admin Summary Error:');
    }
});

// ---------------------------------------------------------------------------
// Yêu cầu đăng ký
// ---------------------------------------------------------------------------

/** GET /registrations?status=pending|approved|rejected — kèm gợi ý hồ sơ CRM trùng SĐT/email/MST */
router.get('/registrations', async (req, res) => {
    try {
        const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
        const r = await pool.query(
            `SELECT r.id, r.source, r.full_name, r.shop_name, r.phone, r.email, r.province, r.tax_code, r.note,
                    r.status, r.customer_id, r.suggested_customer_id, r.reviewed_by_name, r.reviewed_at, r.reject_reason,
                    r.created_at, (r.password_hash IS NOT NULL) AS has_password, (r.google_id IS NOT NULL) AS has_google,
                    lc.customer_code AS linked_code, COALESCE(NULLIF(lc.full_name, ''), lc.name) AS linked_name
             FROM portal_registrations r
             LEFT JOIN customers lc ON lc.id = r.customer_id
             WHERE r.status = $1
             ORDER BY r.created_at ${status === 'pending' ? 'ASC' : 'DESC'}
             LIMIT 200`,
            [status]
        );

        const regs = r.rows;
        if (status === 'pending' && regs.length) {
            for (const reg of regs) {
                const phoneDigits = String(reg.phone || '').replace(/\D/g, '');
                const variants = phoneDigits ? [phoneDigits, phoneDigits.startsWith('0') ? '84' + phoneDigits.slice(1) : phoneDigits] : [];
                const cand = await pool.query(
                    `SELECT ${CRM_COLS},
                            (c.id = $4) AS is_suggested,
                            (cardinality($1::text[]) > 0 AND regexp_replace(COALESCE(c.phone, ''), '\\D', '', 'g') = ANY($1::text[])) AS match_phone,
                            ($2 <> '' AND LOWER(COALESCE(c.email, '')) = $2) AS match_email,
                            ($3 <> '' AND regexp_replace(COALESCE(c.vat_taxcode, ''), '\\s', '', 'g') = $3) AS match_tax
                     FROM customers c
                     WHERE c.id = $4
                        OR (cardinality($1::text[]) > 0 AND regexp_replace(COALESCE(c.phone, ''), '\\D', '', 'g') = ANY($1::text[]))
                        OR ($2 <> '' AND LOWER(COALESCE(c.email, '')) = $2)
                        OR ($3 <> '' AND regexp_replace(COALESCE(c.vat_taxcode, ''), '\\s', '', 'g') = $3)
                     ORDER BY (c.id = $4) DESC, c.id ASC
                     LIMIT 6`,
                    [variants, String(reg.email || '').toLowerCase(), String(reg.tax_code || '').replace(/\s/g, ''), reg.suggested_customer_id || 0]
                );
                reg.candidates = cand.rows;
            }
        }
        return res.json({ success: true, registrations: regs });
    } catch (err) {
        return fail(res, err, 'Portal Admin Registrations Error:');
    }
});

/** GET /crm-search?q= — tìm hồ sơ CRM để gắn */
router.get('/crm-search', async (req, res) => {
    try {
        const q = str(req.query.q, 100);
        if (!q) return res.json({ success: true, customers: [] });
        const s = searchClause(q, 1, ['c.name', 'c.full_name', 'c.phone', 'c.customer_code', 'c.email', 'c.nickname', 'c.vat_taxcode', 'c.vat_company']);
        const r = await pool.query(`SELECT ${CRM_COLS} FROM customers c WHERE ${s.clause} ORDER BY c.id DESC LIMIT 20`, s.params);
        return res.json({ success: true, customers: r.rows });
    } catch (err) {
        return fail(res, err, 'Portal Admin CRM Search Error:');
    }
});

/**
 * POST /registrations/:id/approve
 *  { mode: 'link', customer_id, tier? }  → gắn vào hồ sơ CRM có sẵn
 *  { mode: 'create', tier? }             → tạo khách mới trong CRM từ thông tin đăng ký
 */
router.post('/registrations/:id/approve', async (req, res) => {
    const client = await pool.connect();
    let inTx = false;
    try {
        const staff = staffOf(req);
        const canSetTier = TIER_ADMIN_ROLES.includes(staff.role);
        const regId = parseInt(req.params.id, 10);
        const mode = req.body && req.body.mode === 'create' ? 'create' : 'link';
        const tierReq = parseTier(req.body && req.body.tier);

        await client.query('BEGIN');
        inTx = true;

        const rr = await client.query(`SELECT * FROM portal_registrations WHERE id = $1 FOR UPDATE`, [regId]);
        const reg = rr.rows[0];
        if (!reg) throw new HttpError(404, 'Không tìm thấy yêu cầu đăng ký.');
        if (reg.status !== 'pending') throw new HttpError(409, 'Yêu cầu này đã được xử lý trước đó.');

        if (reg.google_id) {
            const usedBy = await client.query(`SELECT id FROM customers WHERE google_id = $1`, [reg.google_id]);
            const otherIds = usedBy.rows.map(x => x.id);
            if (otherIds.length && !(mode === 'link' && otherIds.length === 1 && otherIds[0] === parseInt(req.body.customer_id, 10))) {
                throw new HttpError(409, 'Tài khoản Google này đã gắn với một hồ sơ CRM khác.');
            }
        }

        let customerId;
        let customerLabel;
        if (mode === 'link') {
            customerId = parseInt(req.body && req.body.customer_id, 10);
            if (!customerId) throw new HttpError(400, 'Chưa chọn hồ sơ CRM để gắn.');
            const cr = await client.query(
                `SELECT id, customer_code, COALESCE(NULLIF(full_name, ''), name) AS full_name, google_id, portal_status,
                        COALESCE(tier, vip_level, 1) AS tier
                 FROM customers WHERE id = $1 FOR UPDATE`,
                [customerId]
            );
            const c = cr.rows[0];
            if (!c) throw new HttpError(404, 'Không tìm thấy hồ sơ CRM.');
            if (c.portal_status === 'locked') throw new HttpError(409, 'Hồ sơ này đang bị KHOÁ portal. Mở khoá ở tab "Tài khoản" trước khi gắn.');
            if (reg.google_id && c.google_id && c.google_id !== reg.google_id) {
                throw new HttpError(409, 'Hồ sơ CRM này đã liên kết một tài khoản Google khác.');
            }
            if (tierReq !== null && tierReq !== Number(c.tier) && !canSetTier) {
                throw new HttpError(403, 'Chỉ Admin / Giám đốc mới được đổi hạng giá. Hãy giữ hạng hiện tại của khách.');
            }

            await client.query(
                `UPDATE customers SET
                    portal_status = 'active',
                    tier = COALESCE($2, tier),
                    vip_level = COALESCE($2, vip_level),
                    password_hash = COALESCE($3, password_hash),
                    password_set_at = CASE WHEN $3::text IS NOT NULL THEN NOW() ELSE password_set_at END,
                    google_id = COALESCE(google_id, $4),
                    email = COALESCE(NULLIF(email, ''), $5),
                    portal_token_version = portal_token_version + 1,
                    portal_failed_logins = 0,
                    portal_locked_until = NULL,
                    portal_approved_by = $6,
                    portal_approved_at = NOW()
                 WHERE id = $1`,
                [customerId, canSetTier ? tierReq : null, reg.password_hash, reg.google_id, reg.email, staff.id]
            );
            if (reg.customer_id && reg.customer_id !== customerId) {
                await client.query(`UPDATE orders SET customer_id = $2 WHERE customer_id = $1`, [reg.customer_id, customerId]);
                await client.query(`UPDATE customers SET portal_status = 'merged' WHERE id = $1`, [reg.customer_id]);
            }
            customerLabel = `${c.customer_code} – ${c.full_name}`;
        } else {
            if (reg.customer_id) {
                customerId = reg.customer_id;
                const cr = await client.query(
                    `SELECT id, customer_code, COALESCE(NULLIF(full_name, ''), name) AS full_name,
                            COALESCE(tier, vip_level, 2) AS tier
                     FROM customers WHERE id = $1 FOR UPDATE`,
                    [customerId]
                );
                const c = cr.rows[0];
                if (tierReq !== null && tierReq !== Number(c?.tier || 2) && !canSetTier) {
                    throw new HttpError(403, 'Chỉ Admin / Giám đốc mới được đổi hạng giá.');
                }
                const targetTier = canSetTier ? (tierReq || c?.tier || 2) : (c?.tier || 2);
                await client.query(
                    `UPDATE customers SET
                        tier = $2,
                        vip_level = $2,
                        portal_status = 'active',
                        portal_approved_by = $3,
                        portal_approved_at = NOW()
                     WHERE id = $1`,
                    [customerId, targetTier, staff.id]
                );
                customerLabel = `${c?.customer_code || 'KH'} – ${c?.full_name || 'Khách'}`;
            } else {
                const tier = canSetTier ? (tierReq || 2) : 2;
                const code = 'KH' + Date.now() + crypto.randomInt(100, 999);
                const name = reg.full_name || reg.shop_name || 'Khách Portal';
                const ins = await client.query(
                    `INSERT INTO customers
                     (customer_code, name, full_name, phone, address, nickname, vat_taxcode, email, tier, vip_level, debt_limit,
                      portal_status, password_hash, password_set_at, google_id, portal_approved_by, portal_approved_at)
                     VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $8, 0,
                             'active', $9, CASE WHEN $9::text IS NOT NULL THEN NOW() END, $10, $11, NOW())
                     RETURNING id`,
                    [code, name, reg.phone || '', reg.province || '', reg.shop_name || '', reg.tax_code || '', reg.email,
                     tier, reg.password_hash, reg.google_id, staff.id]
                );
                customerId = ins.rows[0].id;
                customerLabel = `${code} – ${name}`;
            }
        }

        await client.query(
            `UPDATE portal_registrations
             SET status = 'approved', customer_id = $2, reviewed_by = $3, reviewed_by_name = $4, reviewed_at = NOW()
             WHERE id = $1`,
            [regId, customerId, staff.id, staff.name]
        );
        await audit(client, { customerId, registrationId: regId, staff, action: mode === 'create' ? 'approve_new' : 'approve_link', detail: { tier: tierReq } });
        await client.query('COMMIT');
        inTx = false;

        await crmLog(customerId,
            `🔐 Mở tài khoản Cổng Khách Hàng (Portal) — duyệt bởi ${staff.name}. ` +
            `Đăng ký: ${reg.full_name || ''}${reg.shop_name ? ' / ' + reg.shop_name : ''} • ${reg.phone || reg.email || ''}` +
            `${reg.source === 'google' ? ' • qua Google ' + (reg.email || '') : ''}`, staff);

        return res.json({
            success: true,
            message: mode === 'create' ? `Đã xác nhận tài khoản (${customerLabel}) và cập nhật hạng giá.` : `Đã gắn vào hồ sơ CRM ${customerLabel} và cập nhật portal.`,
            customer_id: customerId,
            login_hint: reg.password_hash ? 'Khách đăng nhập bằng SĐT/Email + mật khẩu đã đặt lúc đăng ký.' : 'Khách đăng nhập bằng nút "Tiếp tục với Google".'
        });
    } catch (err) {
        if (inTx) await client.query('ROLLBACK').catch(() => {});
        return fail(res, err, 'Portal Admin Approve Error:');
    } finally {
        client.release();
    }
});

/** POST /registrations/:id/reject { reason } */
router.post('/registrations/:id/reject', async (req, res) => {
    try {
        const staff = staffOf(req);
        const regId = parseInt(req.params.id, 10);
        const reason = str(req.body && req.body.reason, 300) || null;
        const r = await pool.query(
            `UPDATE portal_registrations
             SET status = 'rejected', reject_reason = $2, reviewed_by = $3, reviewed_by_name = $4, reviewed_at = NOW()
             WHERE id = $1 AND status = 'pending' RETURNING id, customer_id`,
            [regId, reason, staff.id, staff.name]
        );
        if (!r.rows[0]) return res.status(409).json({ success: false, message: 'Yêu cầu không còn ở trạng thái chờ duyệt.' });
        if (r.rows[0].customer_id) {
            await pool.query(`UPDATE customers SET portal_status = 'locked' WHERE id = $1`, [r.rows[0].customer_id]);
        }
        await audit(pool, { registrationId: regId, staff, action: 'reject', detail: { reason } });
        return res.json({ success: true, message: 'Đã từ chối yêu cầu và khóa tài khoản.' });
    } catch (err) {
        return fail(res, err, 'Portal Admin Reject Error:');
    }
});

// ---------------------------------------------------------------------------
// Tài khoản đang dùng portal (khách CRM)
// ---------------------------------------------------------------------------

/** GET /accounts?status=active|locked|portal|crm&q= */
router.get('/accounts', async (req, res) => {
    try {
        const status = String(req.query.status || 'portal');
        const q = str(req.query.q, 100);
        const where = [];
        let params = [];
        if (status === 'active' || status === 'locked') {
            params.push(status);
            where.push(`c.portal_status = $${params.length}`);
        } else if (status !== 'crm') {
            where.push(`c.portal_status <> 'none'`);
        } else if (!q) {
            return res.json({ success: true, accounts: [] }); // tìm toàn bộ CRM thì bắt buộc có từ khoá
        }
        if (q) {
            const s = searchClause(q, params.length + 1, ['c.name', 'c.full_name', 'c.phone', 'c.customer_code', 'c.email', 'c.nickname', 'c.vat_taxcode', 'c.vat_company']);
            where.push(s.clause);
            params = params.concat(s.params);
        }
        const r = await pool.query(
            `SELECT ${CRM_COLS} FROM customers c
             ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
             ORDER BY c.portal_last_login_at DESC NULLS LAST, c.id DESC
             LIMIT 200`,
            params
        );
        return res.json({ success: true, accounts: r.rows });
    } catch (err) {
        return fail(res, err, 'Portal Admin Accounts Error:');
    }
});

/**
 * POST /accounts/:id/password-link — link đặt mật khẩu dùng 1 lần (kích hoạt khách CRM có sẵn / quên mật khẩu).
 * Tạo link = nhân viên xác nhận khách này được dùng portal → tài khoản chuyển 'active'.
 */
router.post('/accounts/:id/password-link', async (req, res) => {
    try {
        const staff = staffOf(req);
        const id = parseInt(req.params.id, 10);
        const c = await pool.query(
            `SELECT id, customer_code, COALESCE(NULLIF(full_name, ''), name) AS full_name, phone, portal_status FROM customers WHERE id = $1`,
            [id]
        );
        const cust = c.rows[0];
        if (!cust) return res.status(404).json({ success: false, message: 'Không tìm thấy khách hàng.' });
        if (cust.portal_status === 'locked') {
            return res.status(409).json({ success: false, message: 'Tài khoản đang bị khoá. Mở khoá trước khi gửi link.' });
        }

        const wasNew = cust.portal_status !== 'active';
        await pool.query(
            `UPDATE customers SET portal_status = 'active',
                    portal_approved_by = COALESCE(portal_approved_by, $2),
                    portal_approved_at = COALESCE(portal_approved_at, NOW())
             WHERE id = $1`,
            [id, staff.id]
        );
        await pool.query(`UPDATE portal_tokens SET used_at = NOW() WHERE customer_id = $1 AND used_at IS NULL`, [id]);

        const rawToken = crypto.randomBytes(32).toString('base64url');
        await pool.query(
            `INSERT INTO portal_tokens (customer_id, token_hash, purpose, expires_at, created_by)
             VALUES ($1, $2, 'set_password', NOW() + ($3 || ' hours')::interval, $4)`,
            [id, sha256(rawToken), String(LINK_TTL_HOURS), staff.id]
        );
        await audit(pool, { customerId: id, staff, action: 'password_link' });
        if (wasNew) await crmLog(id, `🔐 Mở tài khoản Cổng Khách Hàng (Portal) bằng link đặt mật khẩu — bởi ${staff.name}.`, staff);

        const origin = (req.headers['x-forwarded-host'] || req.headers.host)
            ? `${req.headers['x-forwarded-proto'] || req.protocol || 'https'}://${req.headers['x-forwarded-host'] || req.headers.host}`
            : PORTAL_PUBLIC_URL;
        const base = process.env.PORTAL_PUBLIC_URL ? PORTAL_PUBLIC_URL : origin;
        return res.json({
            success: true,
            link: `${base}/portal?activate=${rawToken}`,
            expires_in_hours: LINK_TTL_HOURS,
            customer: { code: cust.customer_code, name: cust.full_name, phone: cust.phone },
            message: `Link dùng 1 lần, hiệu lực ${LINK_TTL_HOURS} giờ. Chỉ gửi qua Zalo / SMS tới đúng SĐT ${cust.phone || ''} của khách.`
        });
    } catch (err) {
        return fail(res, err, 'Portal Admin Password Link Error:');
    }
});

/** POST /accounts/:id/lock — khoá + đăng xuất mọi thiết bị */
router.post('/accounts/:id/lock', async (req, res) => {
    try {
        const staff = staffOf(req);
        const id = parseInt(req.params.id, 10);
        const r = await pool.query(
            `UPDATE customers SET portal_status = 'locked', portal_token_version = portal_token_version + 1
             WHERE id = $1 AND portal_status <> 'none' RETURNING id`,
            [id]
        );
        if (!r.rows[0]) return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản portal.' });
        await pool.query(`UPDATE portal_tokens SET used_at = NOW() WHERE customer_id = $1 AND used_at IS NULL`, [id]);
        await audit(pool, { customerId: id, staff, action: 'lock', detail: { reason: str(req.body && req.body.reason, 200) || null } });
        await crmLog(id, `⛔ Khoá tài khoản Cổng Khách Hàng (Portal) — bởi ${staff.name}.`, staff);
        return res.json({ success: true, message: 'Đã khoá tài khoản và đăng xuất khỏi mọi thiết bị.' });
    } catch (err) {
        return fail(res, err, 'Portal Admin Lock Error:');
    }
});

/** POST /accounts/:id/unlock — mở khoá (cả khoá tay lẫn khoá tạm do nhập sai mật khẩu) */
router.post('/accounts/:id/unlock', async (req, res) => {
    try {
        const staff = staffOf(req);
        const id = parseInt(req.params.id, 10);
        const r = await pool.query(
            `UPDATE customers SET portal_status = 'active', portal_failed_logins = 0, portal_locked_until = NULL
             WHERE id = $1 AND portal_status <> 'none' RETURNING id`,
            [id]
        );
        if (!r.rows[0]) return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản portal.' });
        await audit(pool, { customerId: id, staff, action: 'unlock' });
        await crmLog(id, `✅ Mở khoá tài khoản Cổng Khách Hàng (Portal) — bởi ${staff.name}.`, staff);
        return res.json({ success: true, message: 'Đã mở khoá tài khoản.' });
    } catch (err) {
        return fail(res, err, 'Portal Admin Unlock Error:');
    }
});

/**
 * GET /accounts/:id — Lấy chi tiết tài khoản khách hàng để sửa cấu hình
 */
router.get('/accounts/:id', async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!id) return res.status(400).json({ success: false, message: 'ID không hợp lệ.' });
        const r = await pool.query(
            `SELECT ${CRM_COLS} FROM customers c WHERE c.id = $1`,
            [id]
        );
        const cust = r.rows[0];
        if (!cust) return res.status(404).json({ success: false, message: 'Không tìm thấy khách hàng.' });
        const staff = staffOf(req);
        return res.json({
            success: true,
            account: cust,
            can_set_tier: TIER_ADMIN_ROLES.includes(staff.role)
        });
    } catch (err) {
        return fail(res, err, 'Portal Admin Get Account Error:');
    }
});

/**
 * PUT /accounts/:id & POST /accounts/:id/update-config
 * Cập nhật cấu hình tài khoản khách hàng (Hạng giá sỉ, hạn mức nợ, trạng thái portal, thông tin, đổi mật khẩu)
 */
async function handleUpdateAccountConfig(req, res) {
    try {
        const staff = staffOf(req);
        const canSetTier = TIER_ADMIN_ROLES.includes(staff.role);
        const id = parseInt(req.params.id, 10);
        if (!id) return res.status(400).json({ success: false, message: 'ID khách hàng không hợp lệ.' });

        const curRes = await pool.query(
            `SELECT id, customer_code, COALESCE(NULLIF(full_name, ''), name) AS full_name,
                    phone, email, address, COALESCE(company_name, vat_company) AS company_name,
                    COALESCE(tax_code, vat_taxcode) AS tax_code,
                    COALESCE(tier, vip_level, 1) AS tier, COALESCE(debt_limit, 0) AS debt_limit,
                    portal_status, portal_token_version, password_hash
             FROM customers WHERE id = $1`,
            [id]
        );
        const cur = curRes.rows[0];
        if (!cur) return res.status(404).json({ success: false, message: 'Không tìm thấy khách hàng.' });

        const body = req.body || {};
        const newTier = body.tier !== undefined && body.tier !== '' ? parseTier(body.tier) : null;
        const debtLimit = body.debt_limit !== undefined && body.debt_limit !== '' ? Math.max(0, parseFloat(body.debt_limit) || 0) : null;
        const portalStatus = body.portal_status !== undefined && body.portal_status !== '' ? String(body.portal_status).toLowerCase().trim() : null;
        const fullName = body.full_name !== undefined ? str(body.full_name, 150) : null;
        const phone = body.phone !== undefined ? str(body.phone, 30) : null;
        const email = body.email !== undefined ? str(body.email, 150) : null;
        const companyName = body.company_name !== undefined ? str(body.company_name, 255) : null;
        const taxCode = body.tax_code !== undefined ? str(body.tax_code, 50) : null;
        const address = body.address !== undefined ? str(body.address, 255) : null;
        const newPassword = body.new_password ? String(body.new_password).trim() : null;
        const note = str(body.note, 255);

        // Kiểm tra quyền đổi hạng giá sỉ
        if (newTier !== null && newTier !== Number(cur.tier) && !canSetTier) {
            throw new HttpError(403, 'Chỉ Admin / Giám đốc mới có quyền thay đổi hạng giá sỉ của khách.');
        }

        if (portalStatus && !['active', 'locked', 'none'].includes(portalStatus)) {
            throw new HttpError(400, 'Trạng thái portal không hợp lệ (chỉ chấp nhận active, locked, none).');
        }

        if (newPassword && newPassword.length < 6) {
            throw new HttpError(400, 'Mật khẩu mới phải có ít nhất 6 ký tự.');
        }

        let passwordHash = null;
        if (newPassword) {
            passwordHash = await bcrypt.hash(newPassword, 10);
        }

        const targetTier = newTier !== null ? (canSetTier ? newTier : cur.tier) : cur.tier;
        const targetDebtLimit = debtLimit !== null ? debtLimit : cur.debt_limit;
        const targetStatus = portalStatus || cur.portal_status;
        const targetName = fullName || cur.full_name;
        const targetPhone = phone !== null ? phone : cur.phone;
        const targetEmail = email !== null ? (email || null) : cur.email;
        const targetCompany = companyName !== null ? (companyName || null) : cur.company_name;
        const targetTax = taxCode !== null ? (taxCode || null) : cur.tax_code;
        const targetAddress = address !== null ? (address || null) : cur.address;

        let shouldBumpToken = false;
        if (newPassword || (portalStatus === 'locked' && cur.portal_status !== 'locked')) {
            shouldBumpToken = true;
        }

        await pool.query(
            `UPDATE customers SET
                tier = $2,
                vip_level = $2,
                debt_limit = $3,
                portal_status = $4::varchar,
                full_name = $5::text,
                name = $5::text,
                phone = $6::text,
                email = $7::text,
                company_name = $8::text,
                vat_company = $8::varchar,
                tax_code = $9::text,
                vat_taxcode = $9::varchar,
                address = $10::text,
                password_hash = COALESCE($11::text, password_hash),
                password_set_at = CASE WHEN $11::text IS NOT NULL THEN NOW() ELSE password_set_at END,
                portal_token_version = CASE WHEN $12::boolean THEN portal_token_version + 1 ELSE portal_token_version END,
                portal_failed_logins = CASE WHEN $11::text IS NOT NULL OR $4::varchar = 'active' THEN 0 ELSE portal_failed_logins END,
                portal_locked_until = CASE WHEN $11::text IS NOT NULL OR $4::varchar = 'active' THEN NULL ELSE portal_locked_until END
             WHERE id = $1`,
            [
                id, targetTier, targetDebtLimit, targetStatus, targetName,
                targetPhone, targetEmail, targetCompany, targetTax, targetAddress,
                passwordHash, shouldBumpToken
            ]
        );

        // Ghi nhật ký audit & CRM
        const changes = [];
        if (Number(cur.tier) !== Number(targetTier)) {
            changes.push(`Hạng giá: Cấp ${cur.tier} (${TIER_NAMES[cur.tier] || ''}) ➔ Cấp ${targetTier} (${TIER_NAMES[targetTier] || ''})`);
        }
        if (Number(cur.debt_limit) !== Number(targetDebtLimit)) {
            changes.push(`Hạn mức nợ: ${Math.round(cur.debt_limit).toLocaleString('vi-VN')} đ ➔ ${Math.round(targetDebtLimit).toLocaleString('vi-VN')} đ`);
        }
        if (cur.portal_status !== targetStatus) {
            changes.push(`Trạng thái portal: ${cur.portal_status} ➔ ${targetStatus}`);
        }
        if (newPassword) {
            changes.push('Đặt lại mật khẩu trực tiếp');
        }
        if (note) changes.push(`Ghi chú: ${note}`);

        const changeDesc = changes.length ? changes.join('; ') : 'Cập nhật thông tin cấu hình tài khoản';

        await audit(pool, {
            customerId: id,
            staff,
            action: 'update_account_config',
            detail: { changes, note }
        });
        await crmLog(id, `⚙️ ${changeDesc} — bởi ${staff.name}.`, staff);

        return res.json({
            success: true,
            message: 'Đã cập nhật cấu hình tài khoản khách hàng thành công!',
            changes
        });
    } catch (err) {
        return fail(res, err, 'Portal Admin Update Account Error:');
    }
}

router.put('/accounts/:id', handleUpdateAccountConfig);
router.post('/accounts/:id/update-config', handleUpdateAccountConfig);

// ---------------------------------------------------------------------------
// Nhật ký
// ---------------------------------------------------------------------------
router.get('/audit', async (req, res) => {
    try {
        const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 200));
        const r = await pool.query(
            `SELECT l.id, l.created_at, l.actor_type, l.actor_name, l.action, l.detail, l.ip, l.customer_id, l.registration_id,
                    c.customer_code, COALESCE(NULLIF(c.full_name, ''), c.name) AS customer_name,
                    r.full_name AS registration_name, r.phone AS registration_phone
             FROM portal_audit_log l
             LEFT JOIN customers c ON c.id = l.customer_id
             LEFT JOIN portal_registrations r ON r.id = l.registration_id
             ORDER BY l.created_at DESC
             LIMIT ${limit}`
        );
        return res.json({ success: true, logs: r.rows });
    } catch (err) {
        return fail(res, err, 'Portal Admin Audit Error:');
    }
});

module.exports = router;
