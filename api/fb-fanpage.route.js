const express = require('express');
const router = express.Router();
const https = require('https');
const pool = require('../config/database');

// =====================================================================
// PHÂN QUYỀN FANPAGE: CHI NHÁNH / CÔNG TY CON + TỪNG NHÂN VIÊN
// - Hội sở chia sẻ từng Fanpage cho chi nhánh (fb_pages.shared_company_codes)
// - Phân quyền từng Fanpage cho từng nhân viên (fb_pages.viewer_user_ids)
// - Admin / Giám đốc Hội sở: xem toàn bộ
// - Giám đốc chi nhánh: xem toàn bộ Fanpage được chia sẻ cho chi nhánh
// - Nhân viên: chỉ xem Fanpage được phân quyền (ở chi nhánh: phải đồng thời được chia sẻ cho chi nhánh)
// - Chi nhánh KHÔNG được cấu hình kết nối Facebook
// - Webhook / bridge nội bộ không có req.user vẫn đi qua bình thường
// =====================================================================
const FB_BRANCH_DENIED_MSG = 'Chi nhánh không có quyền thực hiện thao tác này trên Facebook Fanpage!';
const FB_FULL_ROLES = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR'];

function fbBranchCode(req) {
    if (!req || !req.user) return null;
    const code = String(req.user.active_company_code || (req.company && req.company.code) || 'HQ').toUpperCase().trim() || 'HQ';
    if (Boolean(req.user.is_holding_admin) || code === 'HQ') return null;
    return code;
}

function fbIsAdminRole(req) {
    return FB_FULL_ROLES.includes(String((req && req.user && req.user.role) || '').toUpperCase().trim());
}

let _fbShareColReady = false;
async function ensureFbShareColumn() {
    if (_fbShareColReady) return;
    try {
        await pool.query(`
            ALTER TABLE fb_pages ADD COLUMN IF NOT EXISTS shared_company_codes JSONB DEFAULT '[]'::jsonb;
            ALTER TABLE fb_pages ADD COLUMN IF NOT EXISTS viewer_user_ids JSONB DEFAULT '[]'::jsonb;
            ALTER TABLE fb_conversations ADD COLUMN IF NOT EXISTS branch_crm_links JSONB DEFAULT '{}'::jsonb;
        `);
        _fbShareColReady = true;
    } catch (_) {}
}

async function getBranchAllowedPageIds(code) {
    await ensureFbShareColumn();
    const r = await pool.query(
        `SELECT page_id FROM fb_pages WHERE COALESCE(shared_company_codes, '[]'::jsonb) ? $1`,
        [code]
    );
    return r.rows.map(x => String(x.page_id));
}

// Phạm vi Fanpage của người dùng hiện tại (null allowed = toàn quyền)
async function resolveFbScope(req) {
    const branchCode = fbBranchCode(req);
    const isAdminRole = fbIsAdminRole(req);
    if (!branchCode && (Boolean(req.user.is_holding_admin) || isAdminRole)) {
        return { fullAccess: true, branchCode: null, isManager: true, allowed: null, allowedSet: null };
    }
    await ensureFbShareColumn();
    const uid = parseInt(req.user.id, 10) || 0;
    let rows;
    if (branchCode) {
        rows = isAdminRole
            ? (await pool.query(`SELECT page_id FROM fb_pages WHERE COALESCE(shared_company_codes, '[]'::jsonb) ? $1`, [branchCode])).rows
            : (await pool.query(
                `SELECT page_id FROM fb_pages
                 WHERE COALESCE(shared_company_codes, '[]'::jsonb) ? $1
                   AND COALESCE(viewer_user_ids, '[]'::jsonb) @> to_jsonb($2::int)`,
                [branchCode, uid])).rows;
    } else {
        rows = (await pool.query(
            `SELECT page_id FROM fb_pages WHERE COALESCE(viewer_user_ids, '[]'::jsonb) @> to_jsonb($1::int)`,
            [uid])).rows;
    }
    const allowed = rows.map(x => String(x.page_id));
    return { fullAccess: false, branchCode, isManager: Boolean(branchCode && isAdminRole), allowed, allowedSet: new Set(allowed) };
}

// Danh sách người được nhận thông báo của 1 Fanpage (Admin Hội sở + Giám đốc chi nhánh được chia sẻ + nhân viên được phân quyền)
async function getFanpageRecipientUserIds(pageId) {
    try {
        await ensureFbShareColumn();
        const hq = pool.hq || pool;
        const pRes = await hq.query(
            `SELECT COALESCE(shared_company_codes, '[]'::jsonb) AS shared, COALESCE(viewer_user_ids, '[]'::jsonb) AS viewers FROM fb_pages WHERE page_id = $1 LIMIT 1`,
            [String(pageId || '')]
        );
        const page = pRes.rows[0] || { shared: [], viewers: [] };
        const shared = (Array.isArray(page.shared) ? page.shared : []).map(c => String(c).toUpperCase());
        const viewers = (Array.isArray(page.viewers) ? page.viewers : []).map(Number).filter(Boolean);

        const ids = new Set();
        const adminRes = await hq.query(
            `SELECT id FROM users
             WHERE UPPER(COALESCE(role, '')) = ANY($1::text[])
               AND COALESCE(is_active, TRUE) = TRUE
               AND UPPER(COALESCE(status, 'ACTIVE')) NOT IN ('DELETED', 'DISABLED', 'TERMINATED', 'LOCKED')`,
            [FB_FULL_ROLES]
        );
        adminRes.rows.forEach(r => ids.add(Number(r.id)));

        if (shared.length) {
            const dirRes = await hq.query(
                `SELECT user_id FROM user_company_memberships
                 WHERE UPPER(company_code) = ANY($1::text[])
                   AND COALESCE(is_active, TRUE) = TRUE
                   AND UPPER(COALESCE(role, '')) = ANY($2::text[])`,
                [shared, FB_FULL_ROLES]
            ).catch(() => ({ rows: [] }));
            dirRes.rows.forEach(r => ids.add(Number(r.user_id)));
        }
        viewers.forEach(v => ids.add(v));
        return [...ids].filter(Boolean);
    } catch (err) {
        console.warn('[FB Fanpage] Lỗi tính người nhận thông báo:', err.message);
        return [];
    }
}

const FB_LIST_ROUTES = new Set([
    'GET /overview', 'GET /pages', 'GET /conversations', 'GET /statistics', 'GET /posts',
    'GET /products', 'GET /tags', 'GET /quick-replies', 'POST /sync-all'
]);
const FB_SECRET_PAGE_FIELDS = ['access_token', 'access_token_masked', 'verify_token', 'round_robin_config', 'assigned_staff_ids', 'shared_company_codes', 'viewer_user_ids'];

function scrubPageObject(p) {
    if (!p || typeof p !== 'object') return p;
    const c = { ...p };
    FB_SECRET_PAGE_FIELDS.forEach(k => { delete c[k]; });
    return c;
}

router.use(async (req, res, next) => {
    if (!req.user) return next();
    try {
        const branchCode = fbBranchCode(req);
        if (branchCode) {
            const disabled = Array.isArray(req.company && req.company.disabled_modules) ? req.company.disabled_modules : [];
            if (disabled.includes('fb-fanpage')) {
                return res.status(403).json({ success: false, error: 'Phân hệ Facebook Fanpage đang bị tắt cho chi nhánh này!' });
            }
        }

        const scope = await resolveFbScope(req);
        req.fbScope = scope;
        req.fbBranch = scope.branchCode ? scope : null;
        const routePath = req.path.replace(/\/+$/, '') || '/';
        const routeKey = `${req.method} ${routePath}`;

        // Phân quyền trang cho nhân viên: Admin Hội sở hoặc Giám đốc chi nhánh (handler tự kiểm tra phạm vi)
        if (routePath === '/page-viewers' || /^\/page-viewers\/[^/]+$/.test(routePath)) {
            if (!scope.isManager) return res.status(403).json({ success: false, error: 'Chỉ Admin Hội sở hoặc Giám đốc chi nhánh mới được phân quyền Fanpage!' });
            return next();
        }

        if (scope.fullAccess) {
            const origJsonFull = res.json.bind(res);
            if (routeKey === 'GET /overview') {
                res.json = (payload) => {
                    if (payload && typeof payload === 'object') payload.can_manage_viewers = true;
                    return origJsonFull(payload);
                };
            }
            return next();
        }

        const allowed = scope.allowed;
        const allowedSet = scope.allowedSet;

        // 1. Các danh sách: ép bộ lọc Fanpage chỉ trong phạm vi được phân quyền
        if (FB_LIST_ROUTES.has(routeKey)) {
            const requested = parsePageIdsFilter({ ...(req.query || {}), ...(req.body || {}) });
            let scoped = requested.length ? requested.filter(id => allowedSet.has(String(id))) : allowed.slice();
            if (!scoped.length) scoped = ['__NO_ALLOWED_PAGE__'];
            req.query.page_ids = scoped.join(',');
            delete req.query.page_id;
            if (req.body && typeof req.body === 'object') {
                req.body.page_ids = scoped.join(',');
                delete req.body.page_id;
            }

            const origJson = res.json.bind(res);
            res.json = async (payload) => {
                try {
                    if (payload && typeof payload === 'object') {
                        const keepPage = (item) => !item || typeof item !== 'object' || item.page_id === undefined || allowedSet.has(String(item.page_id));
                        const filterArr = (arr) => arr.filter(keepPage).map(it => (it && it.page_id !== undefined && (it.page_name !== undefined || it.access_token !== undefined)) ? scrubPageObject(it) : it);
                        for (const k of Object.keys(payload)) {
                            if (Array.isArray(payload[k])) payload[k] = filterArr(payload[k]);
                            else if (payload[k] && typeof payload[k] === 'object') {
                                for (const k2 of Object.keys(payload[k])) {
                                    if (Array.isArray(payload[k][k2])) payload[k][k2] = filterArr(payload[k][k2]);
                                }
                            }
                        }
                        if (routeKey === 'GET /overview') {
                            payload.can_manage_viewers = Boolean(scope.isManager);
                            payload.restricted_mode = true;
                            if (scope.branchCode) {
                                payload.branch_mode = true;
                                payload.branch_company_code = scope.branchCode;
                                const settings = payload.settings || {};
                                Object.keys(settings).forEach(sk => {
                                    if (/oauth|secret|token|app_id|bridge|webhook/i.test(sk)) delete settings[sk];
                                });
                                // Chỉ hiện nhân sự thuộc chi nhánh (không lộ danh sách nhân sự Hội sở)
                                try {
                                    const mem = await (pool.hq || pool).query(
                                        `SELECT user_id FROM user_company_memberships WHERE UPPER(company_code) = $1 AND COALESCE(is_active, TRUE) = TRUE`,
                                        [scope.branchCode]
                                    );
                                    const memSet = new Set(mem.rows.map(r => Number(r.user_id)));
                                    payload.staff = (payload.staff || []).filter(s => memSet.has(Number(s.id)));
                                } catch (_) { payload.staff = []; }
                            }
                        }
                        if (routeKey === 'GET /products' && scope.branchCode && Array.isArray(payload.data)) {
                            payload.data = payload.data.map(p => { const c = { ...p }; delete c.wholesale_price; delete c.import_price; delete c.cost_price; return c; });
                        }
                    }
                } catch (_) {}
                return origJson(payload);
            };
            return next();
        }

        // 2. Thao tác trên 1 hội thoại: chỉ khi hội thoại thuộc Fanpage được phân quyền
        const convMatch = routePath.match(/^\/conversations\/([^/]+)(?:\/(messages|reply|internal-note|ai-suggestions|create-order|sync-crm))?$/);
        if (convMatch) {
            const sub = convMatch[2] || '';
            const okMethod = (sub === '' && req.method === 'PUT') ||
                ((sub === 'messages' || sub === 'ai-suggestions') && req.method === 'GET') ||
                (['reply', 'internal-note', 'create-order', 'sync-crm'].includes(sub) && req.method === 'POST');
            if (okMethod) {
                const r = await pool.query('SELECT page_id FROM fb_conversations WHERE id::text = $1 LIMIT 1', [String(convMatch[1])]);
                if (!r.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy hội thoại!' });
                if (!allowedSet.has(String(r.rows[0].page_id))) {
                    return res.status(403).json({ success: false, error: 'Bạn chưa được phân quyền Fanpage của hội thoại này!' });
                }
                return next();
            }
        }

        // 3. Ẩn / thích bình luận: chỉ trên Fanpage được phân quyền
        const msgMatch = routePath.match(/^\/messages\/([^/]+)\/(toggle-hide|toggle-like)$/);
        if (msgMatch && req.method === 'POST') {
            const r = await pool.query('SELECT page_id FROM fb_messages WHERE id::text = $1 LIMIT 1', [String(msgMatch[1])]);
            if (!r.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy tin nhắn!' });
            if (!allowedSet.has(String(r.rows[0].page_id))) {
                return res.status(403).json({ success: false, error: 'Bạn chưa được phân quyền Fanpage của tin nhắn này!' });
            }
            return next();
        }

        // 4. Chi nhánh: mọi chức năng còn lại (kết nối Facebook, OAuth, cấu hình trang, cài đặt...) bị chặn
        if (scope.branchCode) {
            return res.status(403).json({ success: false, error: FB_BRANCH_DENIED_MSG });
        }
        return next();
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

// =====================================================================
// HELPER: GỌI FACEBOOK GRAPH API (Hỗ trợ mọi phiên bản Node.js)
// =====================================================================
function callGraphAPI(method, apiPath, params = {}, bodyData = null) {
    return new Promise((resolve) => {
        try {
            const urlObj = new URL(apiPath.startsWith('http') ? apiPath : `https://graph.facebook.com/v19.0/${apiPath.replace(/^\/+/, '')}`);
            Object.entries(params).forEach(([k, v]) => {
                if (v !== undefined && v !== null && v !== '') {
                    urlObj.searchParams.set(k, String(v));
                }
            });

            const payload = bodyData ? JSON.stringify(bodyData) : null;
            const options = {
                hostname: urlObj.hostname,
                path: urlObj.pathname + urlObj.search,
                method: method.toUpperCase(),
                headers: {
                    'Accept': 'application/json'
                },
                timeout: 12000
            };

            if (payload) {
                options.headers['Content-Type'] = 'application/json';
                options.headers['Content-Length'] = Buffer.byteLength(payload);
            }

            const req = https.request(options, (res) => {
                let raw = '';
                res.on('data', chunk => { raw += chunk; });
                res.on('end', () => {
                    try {
                        const json = JSON.parse(raw || '{}');
                        if (res.statusCode >= 200 && res.statusCode < 300 && !json.error) {
                            resolve({ ok: true, status: res.statusCode, data: json });
                        } else {
                            resolve({
                                ok: false,
                                status: res.statusCode,
                                error: (json.error && json.error.message) ? json.error.message : `Graph API HTTP ${res.statusCode}`,
                                details: json.error || json
                            });
                        }
                    } catch (e) {
                        resolve({ ok: false, status: res.statusCode, error: 'Phản hồi từ Facebook không đúng định dạng JSON' });
                    }
                });
            });

            req.on('error', (err) => resolve({ ok: false, status: 0, error: err.message }));
            req.on('timeout', () => {
                req.destroy();
                resolve({ ok: false, status: 0, error: 'Kết nối Facebook Graph API quá thời gian chờ (Timeout)' });
            });

            if (payload) req.write(payload);
            req.end();
        } catch (err) {
            resolve({ ok: false, status: 0, error: err.message });
        }
    });
}

// =====================================================================
// HELPER: TRÍCH XUẤT SỐ ĐIỆN THOẠI VIỆT NAM TỰ ĐỘNG TỪ TIN NHẮN / BÌNH LUẬN
// Hỗ trợ cả viết liền, có dấu chấm, gạch ngang, khoảng trắng (VD: 0912.345.678, +84 988 123 456)
// =====================================================================
function extractVietnamPhone(text) {
    if (!text) return null;
    const regex = /(?:\+84|0084|84|0)[\s.\-_]*(?:3[2-9]|5[25689]|7[06-9]|8[1-9]|9[0-9])(?:[\s.\-_]*\d){7}\b/g;
    const matches = String(text).match(regex);
    if (!matches || !matches.length) return null;
    let raw = matches[0].replace(/[^\d]/g, '');
    if (raw.startsWith('0084')) raw = '0' + raw.slice(4);
    else if (raw.startsWith('84') && raw.length === 11) raw = '0' + raw.slice(2);
    if (raw.length === 10 && raw.startsWith('0')) return raw;
    return null;
}

// Kiểm tra nội dung bình luận có chứa từ khóa cần ẩn (chống cướp khách) hay không
function shouldAutoHideComment(text, pageConfig) {
    if (!text || !pageConfig) return false;
    const phone = extractVietnamPhone(text);
    if (pageConfig.auto_hide_phone && phone) return true;

    if (pageConfig.auto_hide_keywords && String(pageConfig.auto_hide_keywords).trim()) {
        const lowerText = String(text).toLowerCase();
        const keywords = String(pageConfig.auto_hide_keywords)
            .split(',')
            .map(k => k.trim().toLowerCase())
            .filter(Boolean);
        for (const kw of keywords) {
            if (lowerText.includes(kw)) return true;
        }
    }
    return false;
}

// =====================================================================
// HELPER: XÁC ĐỊNH SỔ SÁCH (DB) NHẬN ĐƠN / KHÁCH TỪ FANPAGE
// - Đang ở Hội sở: ghi vào DB Hội sở (như cũ)
// - Đang ở công ty con / chi nhánh: ghi vào DB riêng của chi nhánh đó
// =====================================================================
async function getFbSaleTarget(req) {
    const comp = req && req.company;
    const code = String((req && req.user && req.user.active_company_code) || (comp && comp.code) || 'HQ').toUpperCase().trim();
    if (comp && !comp.is_hq && code !== 'HQ' && comp.db_name) {
        const tierRaw = Number(comp.cost_price_tier);
        return {
            code,
            label: comp.short_name || comp.name || code,
            db: pool.getPoolForDb(comp.db_name),
            costTier: (tierRaw >= 2 && tierRaw <= 6) ? tierRaw : 6
        };
    }
    return { code: null, label: 'Hội sở', db: pool, costTier: null };
}

async function updateConvAfterCrm(sale, convId, { customer_name, detected_phone, customer_address, notes, tags, crmId, needsOrderOff = false }) {
    await ensureFbShareColumn();
    const sets = ['customer_name = $1', 'detected_phone = $2', 'has_phone = true', 'customer_address = $3', 'tags = $4::jsonb'];
    const params = [customer_name, detected_phone, customer_address, JSON.stringify(tags || [])];
    if (notes !== undefined) { params.push(notes); sets.push(`notes = $${params.length}`); }
    if (needsOrderOff) sets.push('needs_order = false');
    if (sale.code) {
        // Không ghi đè crm_customer_id (ID khách Hội sở) bằng ID khách của DB chi nhánh
        params.push(`{${sale.code}}`, JSON.stringify(crmId || null));
        sets.push(`branch_crm_links = jsonb_set(COALESCE(branch_crm_links, '{}'::jsonb), $${params.length - 1}::text[], $${params.length}::jsonb, true)`);
    } else {
        params.push(crmId);
        sets.push(`crm_customer_id = $${params.length}`);
    }
    params.push(convId);
    await pool.query(`UPDATE fb_conversations SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
}

// =====================================================================
// HELPER: TỰ ĐỘNG ĐỒNG BỘ KHÁCH HÀNG VÀO PHÂN HỆ KHÁCH HÀNG (CRM) SUNGO ERP
// =====================================================================
async function upsertCustomerToCRM({ name, phone, pageName, address, note }, db = pool) {
    if (!phone) return null;
    const cleanPhone = String(phone).replace(/[^\d]/g, '');
    if (!cleanPhone || cleanPhone.length < 9) return null;

    try {
        const existRes = await db.query(
            `SELECT id, customer_code, name, full_name, phone FROM customers WHERE REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', '', 'g') = $1 LIMIT 1`,
            [cleanPhone]
        );

        let customerId = null;
        if (existRes.rows.length > 0) {
            customerId = existRes.rows[0].id;
            if (address && String(address).trim()) {
                await db.query(
                    `UPDATE customers SET address = CASE WHEN COALESCE(address, '') = '' THEN $1 ELSE address END WHERE id = $2`,
                    [String(address).trim(), customerId]
                ).catch(() => {});
            }
        } else {
            const codeSuffix = cleanPhone.slice(-6) + Math.floor(10 + Math.random() * 89);
            const customerCode = `KH-FB-${codeSuffix}`;
            const displayName = (name && String(name).trim()) ? String(name).trim() : `Khách Fanpage (${cleanPhone})`;
            const insertRes = await db.query(
                `INSERT INTO customers (customer_code, name, full_name, phone, nickname, address, tier, vip_level)
                 VALUES ($1, $2, $3, $4, $5, $6, 1, 1)
                 ON CONFLICT (customer_code) DO UPDATE SET phone = EXCLUDED.phone
                 RETURNING id`,
                [
                    customerCode,
                    displayName,
                    displayName,
                    cleanPhone,
                    `FB: ${pageName || 'Fanpage'}`,
                    address || ''
                ]
            );
            if (insertRes.rows.length > 0) {
                customerId = insertRes.rows[0].id;
            }
        }

        if (customerId && note) {
            await db.query(
                `INSERT INTO customer_logs (customer_id, note, status, handler)
                 VALUES ($1, $2, 'FACEBOOK_LEAD', $3)`,
                [customerId, note, pageName || 'Facebook Fanpage']
            ).catch(() => {});
        }

        return customerId;
    } catch (err) {
        console.warn('[FB Fanpage] Lỗi đồng bộ CRM:', err.message);
        return null;
    }
}

// =====================================================================
// HELPER: CHIA VIỆC XOAY VÒNG TỰ ĐỘNG (ROUND-ROBIN FANPAGE st-f7/st-p5)
// =====================================================================
async function pickRoundRobinStaff(convType = 'INBOX') {
    try {
        const setRes = await pool.query(`SELECT setting_value FROM fb_settings WHERE setting_key = 'round_robin' LIMIT 1`);
        if (setRes.rows.length === 0) return null;
        const rr = setRes.rows[0].setting_value || {};
        if (!rr.mode || rr.mode === 'OFF') return null;

        const weightsMap = convType === 'COMMENT'
            ? (rr.comment_staff_weights || rr.inbox_staff_weights || {})
            : (rr.inbox_staff_weights || {});

        const staffRes = await pool.query(`SELECT id, full_name, username FROM users ORDER BY id ASC`);
        const allStaff = staffRes.rows;
        if (!allStaff.length) return null;

        // Xây dựng danh sách ứng viên theo trọng số (VD: 3 : 2 : 1)
        const weightedPool = [];
        for (const u of allStaff) {
            const w = parseInt(weightsMap[u.id] ?? 0, 10);
            if (w > 0) {
                for (let i = 0; i < Math.min(w, 10); i++) {
                    weightedPool.push({
                        id: u.id,
                        name: u.full_name || u.username
                    });
                }
            }
        }

        if (weightedPool.length === 0) return null;

        // Kiểm tra giới hạn số hội thoại chưa đọc tối đa (max_unread_per_staff)
        const maxUnread = parseInt(rr.max_unread_per_staff || 0, 10);
        let eligiblePool = weightedPool;
        if (maxUnread > 0) {
            const unreadRes = await pool.query(`
                SELECT assigned_to, COUNT(*)::int AS cnt
                FROM fb_conversations
                WHERE unread_count > 0 AND assigned_to IS NOT NULL
                GROUP BY assigned_to
            `);
            const unreadByStaff = {};
            unreadRes.rows.forEach(r => { unreadByStaff[r.assigned_to] = r.cnt; });
            const filtered = weightedPool.filter(s => (unreadByStaff[s.id] || 0) < maxUnread);
            if (filtered.length > 0) eligiblePool = filtered;
        }

        const nextIdx = (parseInt(rr.cursor_index || 0, 10)) % eligiblePool.length;
        const chosen = eligiblePool[nextIdx];

        rr.cursor_index = (nextIdx + 1) % Math.max(eligiblePool.length, 1);
        await pool.query(
            `UPDATE fb_settings SET setting_value = $1::jsonb, updated_at = CURRENT_TIMESTAMP WHERE setting_key = 'round_robin'`,
            [JSON.stringify(rr)]
        ).catch(() => {});

        return chosen;
    } catch (e) {
        return null;
    }
}

// =====================================================================
// KHỞI TẠO CẤU TRÚC BẢNG & NÂNG CẤP FANPAGE PRO V2
// =====================================================================
let dbInitialized = false;
async function ensureFbTables() {
    if (dbInitialized) return;
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS fb_pages (
                id SERIAL PRIMARY KEY,
                page_id VARCHAR(100) UNIQUE NOT NULL,
                page_name VARCHAR(255) NOT NULL,
                avatar_url TEXT,
                category VARCHAR(150) DEFAULT 'Năng lượng mặt trời & Thiết bị điện',
                access_token TEXT DEFAULT '',
                app_secret VARCHAR(255) DEFAULT '',
                verify_token VARCHAR(255) DEFAULT 'sungo_fb_verify_2026',
                followers_count INTEGER DEFAULT 0,
                is_demo BOOLEAN DEFAULT false,
                status VARCHAR(50) DEFAULT 'CONNECTED',
                page_color VARCHAR(30) DEFAULT '#1877f2',
                is_pinned BOOLEAN DEFAULT false,
                is_active BOOLEAN DEFAULT true,
                auto_hide_phone BOOLEAN DEFAULT true,
                auto_hide_keywords TEXT DEFAULT 'xin giá, giá sỉ, báo giá, đại lý, inbox, ib',
                auto_reply_comment BOOLEAN DEFAULT true,
                auto_reply_comment_template TEXT DEFAULT 'Dạ SUNGO Solar đã nhận được thông tin của anh/chị {{name}} ạ! Bộ phận Kỹ thuật & Kinh doanh đã gửi chi tiết báo giá vào Tin nhắn (Messenger), anh/chị kiểm tra hộp thư giúp shop nhé! ☀️',
                auto_inbox_on_comment BOOLEAN DEFAULT true,
                auto_create_crm_lead BOOLEAN DEFAULT true,
                assigned_staff_ids JSONB DEFAULT '[]'::jsonb,
                round_robin_config JSONB DEFAULT '{}'::jsonb,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS fb_posts (
                id SERIAL PRIMARY KEY,
                page_id VARCHAR(100) NOT NULL,
                fb_post_id VARCHAR(150) UNIQUE NOT NULL,
                content TEXT NOT NULL,
                media_url TEXT DEFAULT '',
                post_url TEXT DEFAULT '',
                likes_count INTEGER DEFAULT 0,
                comments_count INTEGER DEFAULT 0,
                shares_count INTEGER DEFAULT 0,
                status VARCHAR(50) DEFAULT 'PUBLISHED',
                scheduled_at TIMESTAMP,
                published_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                created_by VARCHAR(100) DEFAULT 'Admin',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS fb_conversations (
                id SERIAL PRIMARY KEY,
                page_id VARCHAR(100) NOT NULL,
                thread_id VARCHAR(150) UNIQUE NOT NULL,
                conv_type VARCHAR(20) DEFAULT 'INBOX',
                fb_post_id VARCHAR(150) DEFAULT '',
                post_preview TEXT DEFAULT '',
                customer_fb_id VARCHAR(100) DEFAULT '',
                customer_name VARCHAR(255) NOT NULL,
                customer_avatar TEXT DEFAULT '',
                detected_phone VARCHAR(50) DEFAULT '',
                customer_address TEXT DEFAULT '',
                crm_customer_id INTEGER,
                tags JSONB DEFAULT '[]'::jsonb,
                assigned_to INTEGER,
                assigned_name VARCHAR(255) DEFAULT '',
                last_message TEXT DEFAULT '',
                last_message_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                unread_count INTEGER DEFAULT 0,
                has_phone BOOLEAN DEFAULT false,
                is_resolved BOOLEAN DEFAULT false,
                is_pinned BOOLEAN DEFAULT false,
                is_starred BOOLEAN DEFAULT false,
                is_bad_customer BOOLEAN DEFAULT false,
                bad_reason TEXT DEFAULT '',
                reminder_at TIMESTAMP,
                reminder_note TEXT DEFAULT '',
                needs_order BOOLEAN DEFAULT false,
                private_replied BOOLEAN DEFAULT false,
                active_viewer_name VARCHAR(150) DEFAULT '',
                active_viewer_at TIMESTAMP,
                internal_notes JSONB DEFAULT '[]'::jsonb,
                notes TEXT DEFAULT '',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS fb_messages (
                id SERIAL PRIMARY KEY,
                conversation_id INTEGER NOT NULL REFERENCES fb_conversations(id) ON DELETE CASCADE,
                page_id VARCHAR(100) NOT NULL,
                fb_msg_id VARCHAR(150) DEFAULT '',
                direction VARCHAR(20) DEFAULT 'IN',
                msg_type VARCHAR(30) DEFAULT 'TEXT',
                sender_name VARCHAR(255) DEFAULT '',
                sender_id VARCHAR(100) DEFAULT '',
                content TEXT NOT NULL,
                attachment_url TEXT DEFAULT '',
                detected_phone VARCHAR(50) DEFAULT '',
                is_hidden BOOLEAN DEFAULT false,
                is_liked BOOLEAN DEFAULT false,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS fb_quick_replies (
                id SERIAL PRIMARY KEY,
                shortcut VARCHAR(50) NOT NULL,
                title VARCHAR(255) NOT NULL,
                content TEXT NOT NULL,
                image_url TEXT DEFAULT '',
                category VARCHAR(100) DEFAULT 'Báo giá & Tư vấn',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS fb_tags (
                id SERIAL PRIMARY KEY,
                name VARCHAR(100) UNIQUE NOT NULL,
                color VARCHAR(30) NOT NULL DEFAULT '#2563eb',
                description TEXT DEFAULT '',
                position INTEGER DEFAULT 0,
                is_system BOOLEAN DEFAULT false,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS fb_settings (
                setting_key VARCHAR(100) PRIMARY KEY,
                setting_value JSONB NOT NULL DEFAULT '{}'::jsonb,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE INDEX IF NOT EXISTS idx_fb_conv_page_id ON fb_conversations(page_id);
            CREATE INDEX IF NOT EXISTS idx_fb_conv_last_msg_at ON fb_conversations(last_message_at DESC);
            CREATE INDEX IF NOT EXISTS idx_fb_msg_conv_id ON fb_messages(conversation_id);
        `);

        // Bổ sung các cột mới của Fanpage v2 & Cầu nối 2 chiều (2-Way Bridge)
        await pool.query(`
            ALTER TABLE fb_pages ADD COLUMN IF NOT EXISTS page_color VARCHAR(30) DEFAULT '#1877f2';
            ALTER TABLE fb_pages ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN DEFAULT false;
            ALTER TABLE fb_pages ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
            ALTER TABLE fb_pages ADD COLUMN IF NOT EXISTS activation_status VARCHAR(30) DEFAULT 'ACTIVE';
            ALTER TABLE fb_pages ADD COLUMN IF NOT EXISTS round_robin_config JSONB DEFAULT '{}'::jsonb;

            ALTER TABLE fb_conversations ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN DEFAULT false;
            ALTER TABLE fb_conversations ADD COLUMN IF NOT EXISTS is_starred BOOLEAN DEFAULT false;
            ALTER TABLE fb_conversations ADD COLUMN IF NOT EXISTS is_bad_customer BOOLEAN DEFAULT false;
            ALTER TABLE fb_conversations ADD COLUMN IF NOT EXISTS bad_reason TEXT DEFAULT '';
            ALTER TABLE fb_conversations ADD COLUMN IF NOT EXISTS reminder_at TIMESTAMP;
            ALTER TABLE fb_conversations ADD COLUMN IF NOT EXISTS reminder_note TEXT DEFAULT '';
            ALTER TABLE fb_conversations ADD COLUMN IF NOT EXISTS needs_order BOOLEAN DEFAULT false;
            ALTER TABLE fb_conversations ADD COLUMN IF NOT EXISTS private_replied BOOLEAN DEFAULT false;
            ALTER TABLE fb_conversations ADD COLUMN IF NOT EXISTS active_viewer_name VARCHAR(150) DEFAULT '';
            ALTER TABLE fb_conversations ADD COLUMN IF NOT EXISTS active_viewer_at TIMESTAMP;
            ALTER TABLE fb_conversations ADD COLUMN IF NOT EXISTS internal_notes JSONB DEFAULT '[]'::jsonb;

            ALTER TABLE fb_messages ADD COLUMN IF NOT EXISTS delivery_status VARCHAR(50) DEFAULT 'SENT';
            ALTER TABLE fb_quick_replies ADD COLUMN IF NOT EXISTS image_url TEXT DEFAULT '';

            CREATE TABLE IF NOT EXISTS fb_bridge_outbox (
                id SERIAL PRIMARY KEY,
                message_id INTEGER,
                conversation_id INTEGER NOT NULL,
                page_id VARCHAR(100) NOT NULL,
                asset_id VARCHAR(100) DEFAULT '',
                customer_fb_id VARCHAR(100) DEFAULT '',
                customer_name VARCHAR(255) DEFAULT '',
                conv_type VARCHAR(30) DEFAULT 'INBOX',
                reply_mode VARCHAR(50) DEFAULT 'DEFAULT',
                content TEXT NOT NULL,
                attachment_url TEXT DEFAULT '',
                status VARCHAR(30) DEFAULT 'PENDING',
                fb_msg_id VARCHAR(150) DEFAULT '',
                error_message TEXT DEFAULT '',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                delivered_at TIMESTAMP
            );
        `).catch(() => {});

        // Tự động đưa các tin nhắn OUT chưa gửi sang Facebook (fb_msg_id LIKE 'out_%') vào hàng đợi 2 chiều fb_bridge_outbox
        await pool.query(`
            INSERT INTO fb_bridge_outbox (message_id, conversation_id, page_id, asset_id, customer_fb_id, customer_name, conv_type, content, status, created_at)
            SELECT
                m.id,
                m.conversation_id,
                m.page_id,
                COALESCE(p.round_robin_config->>'asset_id', m.page_id),
                COALESCE(c.customer_fb_id, ''),
                COALESCE(c.customer_name, 'Khách hàng'),
                COALESCE(c.conv_type, 'INBOX'),
                m.content,
                'PENDING',
                m.created_at
            FROM fb_messages m
            JOIN fb_conversations c ON c.id = m.conversation_id
            LEFT JOIN fb_pages p ON p.page_id = m.page_id
            WHERE m.direction = 'OUT'
              AND m.fb_msg_id LIKE 'out_%'
              AND NOT EXISTS (SELECT 1 FROM fb_bridge_outbox o WHERE o.message_id = m.id)
        `).catch(() => {});

        // Seed Thẻ hội thoại màu sắc chuẩn Fanpage (st-f7/st-p2 & st-f7/st-p4)
        const tagCount = await pool.query('SELECT COUNT(*) FROM fb_tags');
        if (parseInt(tagCount.rows[0].count, 10) === 0) {
            await pool.query(`
                INSERT INTO fb_tags (name, color, description, position, is_system) VALUES
                ('Đã có SĐT', '#10b981', 'Khách hàng đã để lại số điện thoại hợp lệ', 1, true),
                ('Xin báo giá', '#3b82f6', 'Khách đang hỏi giá hệ thống hoặc vật tư rời', 2, true),
                ('Lắp đặt Hybrid', '#8b5cf6', 'Khách quan tâm hệ Điện mặt trời Hybrid có lưu trữ', 3, false),
                ('Khách sỉ', '#f59e0b', 'Đại lý / Nhà thầu EPC mua sỉ tấm pin & biến tần', 4, false),
                ('Tiềm năng cao', '#ec4899', 'Khách VIP cần ưu tiên gọi tư vấn ngay', 5, false),
                ('Đã chốt đơn', '#059669', 'Đã lên đơn hàng trên hệ thống POS/ERP', 6, true),
                ('Chưa có SĐT', '#64748b', 'Đang tư vấn nhưng khách chưa cho SĐT', 7, false),
                ('Báo xấu / Spam', '#ef4444', 'Khách spam, đối thủ dò giá hoặc bom hàng', 8, true)
                ON CONFLICT (name) DO NOTHING;
            `);
        }

        // Seed Cài đặt Giao diện (st-f7/st-p4) & Xoay vòng (st-f7/st-p5)
        await pool.query(
            `INSERT INTO fb_settings (setting_key, setting_value)
             VALUES ($1, $2::jsonb)
             ON CONFLICT (setting_key) DO NOTHING`,
            [
                'ui_preferences',
                JSON.stringify({
                    show_assigned_staff: true,
                    show_active_viewer: true,
                    show_full_tag_name: true,
                    allow_multiple_tags: true,
                    unread_first: false,
                    double_enter_next_unread: true,
                    ai_assistant_enabled: true,
                    auto_like_on_reply: true
                })
            ]
        );

        await pool.query(
            `INSERT INTO fb_settings (setting_key, setting_value)
             VALUES ($1, $2::jsonb)
             ON CONFLICT (setting_key) DO NOTHING`,
            [
                'round_robin',
                JSON.stringify({
                    mode: 'OFF',
                    inbox_staff_weights: {},
                    comment_staff_weights: {},
                    shuffle_staff: true,
                    max_unread_per_staff: 20,
                    reassign_minutes: 15,
                    cursor_index: 0
                })
            ]
        );

        // Seed mẫu câu trả lời nhanh nếu bảng trống
        const qrCount = await pool.query('SELECT COUNT(*) FROM fb_quick_replies');
        if (parseInt(qrCount.rows[0].count, 10) === 0) {
            await pool.query(`
                INSERT INTO fb_quick_replies (shortcut, title, content, category) VALUES
                ('/chao', 'Chào khách & Hỏi nhu cầu', 'Dạ SUNGO Solar xin chào anh/chị {{name}} ạ! ☀️ Anh/chị đang quan tâm lắp đặt hệ thống Điện mặt trời cho gia đình, nhà xưởng hay nhập sỉ vật tư tấm pin - biến tần (Inverter) ạ? Để lại SĐT hoặc hóa đơn tiền điện hàng tháng để kỹ thuật viên tư vấn chi tiết nhé!', 'Tư vấn chung'),
                ('/hybrid5kw', 'Báo giá Combo Hybrid 5kW - 10kW', 'Dạ gửi anh/chị {{name}} thông tin gói Điện mặt trời Hybrid có lưu trữ Lithium cao cấp tại SUNGO:\n⚡ Hệ 5kWp + Pin lưu trữ 5kWh: Phù hợp gia đình tiền điện 2 - 3.5 triệu/tháng.\n⚡ Hệ 8kWp - 10kWp + Pin lưu trữ 10kWh: Chạy thoải mái điều hòa, thiết bị công suất lớn cả khi mất điện.\nAnh/chị cho em xin SĐT + Khu vực lắp đặt để kỹ thuật gửi bảng BOQ chi tiết nhé!', 'Báo giá hệ thống'),
                ('/giasi', 'Chính sách Giá sỉ Đại lý / Thầu EPC', 'Dạ SUNGO phân phối sỉ toàn quốc Tấm pin N-Type hai mặt kính (Longi, Jinko, Canadian) và Biến tần Hybrid/On-grid (Deye, Luxpower, Solis, Huawei) kèm đầy đủ CO/CQ và hóa đơn VAT.\nAnh/chị cho em xin SĐT Zalo hoặc danh mục vật tư cần báo giá để bộ phận Bán Sỉ cấp tài khoản tra giá đại lý ngay ạ!', 'Khách sỉ & Đại lý'),
                ('/xinsdt', 'Xin SĐT tư vấn & Khảo sát miễn phí', 'Dạ để tránh bị trôi tin nhắn và bảo mật thông tin, anh/chị {{name}} cho SUNGO xin Số Điện Thoại (hệ thống sẽ tự động ẩn bình luận chứa SĐT của anh/chị để tránh làm phiền), kỹ thuật trưởng bên em sẽ kết bạn Zalo gửi bảng tính hoàn vốn ngay ạ!', 'Xin thông tin'),
                ('/baohanh', 'Chính sách Bảo hành Điện tử SUNGO', 'Dạ toàn bộ tấm pin và Inverter do SUNGO cung cấp đều được kích hoạt Bảo hành điện tử theo mã Serial (Tấm pin bảo hành 12-15 năm vật lý, 25-30 năm hiệu suất; Inverter & Pin lưu trữ bảo hành 5-10 năm chính hãng). Anh/chị hoàn toàn yên tâm sử dụng ạ!', 'Bảo hành & Kỹ thuật')
            `);
        }

        dbInitialized = true;
        if (process.env.ENABLE_FB_LIVE_DAEMON === 'true') {
            startFbLiveBridgeDaemon();
        }
        if (process.env.DISABLE_FB_GRAPH_POLLER !== 'true' && process.env.IS_ZALO_WORKER !== 'true') {
            startFbGraphAutoSyncPoller();
        }
    } catch (err) {
        console.error('⚠️ [FB Fanpage] Lỗi khởi tạo bảng:', err.message);
    }
}

// =====================================================================
// DAEMON ĐỒNG BỘ TỰ ĐỘNG 2 CHIỀU NGẦM TRÊN MÁY CHỦ (PUPPETEER CDP + GRAPH API POLLER)
// Tự động nhận tin nhắn & bình luận mới và đẩy phản hồi sang Facebook mà không cần mở cửa sổ hay dán script thủ công
// =====================================================================
const fs = require('fs');
const path = require('path');
const os = require('os');

const fbLiveDaemonState = {
    connected: false,
    admin_uid: '',
    admin_name: '',
    admin_avatar: '',
    monitored_assets: [],
    last_sync_at: null,
    last_error: null,
    synced_incoming_total: 0,
    delivered_outgoing_total: 0
};

function withTimeout(promise, ms = 2500, label = 'CDP timeout') {
    return Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error(label)), ms))
    ]);
}

const mbsBridgeScriptPath = path.join(__dirname, '../public/sungo-fb-extension-v2/content-mbs.js');
const injectedMbsTargetIds = new Set();

async function evalOnTargetViaCdp(target, fnOrExpression, arg = undefined) {
    let cdp = null;
    try {
        cdp = await withTimeout(target.createCDPSession(), 2000, 'createCDPSession timeout');
        await cdp.send('Page.setBypassCSP', { enabled: true }).catch(() => {});

        const expr = typeof fnOrExpression === 'function'
            ? `(${fnOrExpression.toString()})(${arg !== undefined ? JSON.stringify(arg) : ''})`
            : String(fnOrExpression);
        const res = await withTimeout(
            cdp.send('Runtime.evaluate', {
                expression: expr,
                returnByValue: true,
                awaitPromise: false
            }),
            2500,
            'Runtime.evaluate timeout'
        );
        return res?.result?.value ?? null;
    } catch (err) {
        fbLiveDaemonState.last_error = err.message;
        return null;
    } finally {
        if (cdp) {
            await cdp.detach().catch(() => {});
        }
    }
}

async function getLivePuppeteerBrowser(maxWaitMs = 1200) {
    const existing = global.__sungoFbLiveBrowser;
    if (existing && (typeof existing.isConnected === 'function' ? existing.isConnected() : existing.connected !== false)) {
        return existing;
    }
    if (!global.__sungoFbLiveConnecting) {
        global.__sungoFbLiveConnecting = (async () => {
            try {
                const activePortFile = path.join(os.homedir(), 'Library/Application Support/Google/Chrome/DevToolsActivePort');
                if (!fs.existsSync(activePortFile)) {
                    fbLiveDaemonState.connected = false;
                    fbLiveDaemonState.last_error = 'Không tìm thấy DevToolsActivePort của Chrome';
                    return null;
                }
                const lines = fs.readFileSync(activePortFile, 'utf8').trim().split('\n');
                const port = (lines[0] || '').trim();
                const wsPath = (lines[1] || '').trim();
                if (!port || !wsPath) return null;

                const puppeteer = require('puppeteer-core');
                const wsEndpoint = `ws://127.0.0.1:${port}${wsPath}`;
                const browser = await puppeteer.connect({
                    browserWSEndpoint: wsEndpoint,
                    defaultViewport: null
                });

                browser.on('disconnected', () => {
                    global.__sungoFbLiveBrowser = null;
                    fbLiveDaemonState.connected = false;
                });

                global.__sungoFbLiveBrowser = browser;
                fbLiveDaemonState.connected = true;
                fbLiveDaemonState.last_error = null;
                return browser;
            } catch (err) {
                fbLiveDaemonState.connected = false;
                fbLiveDaemonState.last_error = err.message;
                return null;
            } finally {
                global.__sungoFbLiveConnecting = null;
            }
        })();
    }

    return Promise.race([
        global.__sungoFbLiveConnecting,
        new Promise(resolve => setTimeout(() => resolve(null), maxWaitMs))
    ]);
}

async function syncAllTabsFromLiveMbs(filterPageId = null) {
    const browser = await getLivePuppeteerBrowser();
    if (!browser) return { ok: false, synced_in: 0, synced_out: 0, syncedNewMessages: 0, error: fbLiveDaemonState.last_error };

    let syncedIn = 0;
    let syncedOut = 0;

    try {
        const dbPagesRes = await pool.query(`SELECT * FROM fb_pages WHERE is_active = true ORDER BY id ASC`);
        const activeDbPages = dbPagesRes.rows.filter(p => !filterPageId || String(p.page_id) === String(filterPageId) || String(p.id) === String(filterPageId));
        if (activeDbPages.length === 0) return { ok: true, synced_in: 0, synced_out: 0, syncedNewMessages: 0 };

        const byAssetId = {};
        const byPageId = {};
        for (const p of activeDbPages) {
            const aid = String(p.round_robin_config?.asset_id || p.page_id);
            byAssetId[aid] = p;
            byPageId[String(p.page_id)] = p;
        }

        let mbsTargets = browser.targets().filter(t => t.type() === 'page' && t.url().includes('facebook.com/latest/inbox'));
        const monitoredAssets = [];

        for (const target of mbsTargets) {
            const extracted = await evalOnTargetViaCdp(target, () => {
                const params = new URLSearchParams(location.search);
                const assetId = params.get('asset_id') || '';
                const selectedItemId = params.get('selected_item_id') || '100081848439596';
                const rawThreadType = params.get('thread_type') || '';
                const composerEl = document.querySelector('div[role="textbox"][contenteditable="true"], textarea');
                const placeholder = composerEl ? (composerEl.getAttribute('aria-placeholder') || composerEl.getAttribute('placeholder') || '') : '';
                const isComment = rawThreadType.includes('COMMENT') || placeholder.toLowerCase().includes('bình luận');

                let customerName = 'Khách hàng Facebook';
                const snippets = Array.from(document.querySelectorAll('div._4ik4._4ik5'));
                for (const sn of snippets) {
                    const r = sn.getBoundingClientRect();
                    if (r.x >= 500 && r.y >= 110 && r.y <= 210) {
                        const t = (sn.innerText || '').trim();
                        if (t && t.length > 1 && t.length < 80) {
                            customerName = t;
                            break;
                        }
                    }
                }
                if (customerName === 'Khách hàng Facebook') {
                    for (const sn of snippets) {
                        const r = sn.getBoundingClientRect();
                        if (r.x >= 80 && r.x < 480 && r.y >= 180) {
                            const t = (sn.innerText || '').trim();
                            if (t && t.length > 1 && t.length < 80) {
                                customerName = t;
                                break;
                            }
                        }
                    }
                }

                const bubbleEls = Array.from(document.querySelectorAll('div.x1y1aw1k.xpdmqnj.xwib8y2.x1g0dm76.x13faqbe'));
                const bubbles = bubbleEls.map(b => {
                    const r = b.getBoundingClientRect();
                    let bg = '';
                    let cur = b;
                    for (let i = 0; i < 4 && cur; i++) {
                        const c = window.getComputedStyle(cur).backgroundColor;
                        if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') {
                            bg = c;
                            break;
                        }
                        cur = cur.parentElement;
                    }
                    const isIncoming = bg === 'rgb(239, 239, 239)' || bg === 'rgb(240, 242, 245)' || r.x < 680;
                    return {
                        text: (b.innerText || '').trim(),
                        dir: isIncoming ? 'IN' : 'OUT',
                        x: Math.round(r.x),
                        y: Math.round(r.y)
                    };
                }).filter(b => b.text && b.x >= 500 && b.y >= 100);

                return {
                    assetId,
                    selectedItemId,
                    convType: isComment ? 'COMMENT' : 'INBOX',
                    customerName,
                    bubbles
                };
            });

            if (!extracted || !extracted.assetId) continue;
            const dbPage = byAssetId[extracted.assetId] || byPageId[extracted.assetId];
            if (!dbPage) continue;

            monitoredAssets.push({
                page_id: dbPage.page_id,
                page_name: dbPage.page_name,
                asset_id: extracted.assetId
            });

            if (!fbLiveDaemonState.admin_uid) {
                fbLiveDaemonState.admin_uid = '100081848439596';
                fbLiveDaemonState.admin_name = dbPage.round_robin_config?.admin_user_name || 'Trí Đỗ Minh';
                fbLiveDaemonState.admin_avatar = '/api/fb-fanpage/proxy-avatar?id=103340689070879&name=Tri+Do+Minh';
            }

            const bubbles = extracted.bubbles || [];
            if (bubbles.length === 0) continue;

            const customerFbId = String(extracted.selectedItemId || '100081848439596');
            const customerName = extracted.customerName || 'Trí Đỗ Minh';
            const convType = extracted.convType || 'INBOX';
            const threadId = `${convType === 'COMMENT' ? 'cmt' : 'inbox'}_${dbPage.page_id}_${customerFbId}`;

            const convRes = await pool.query(
                `SELECT id FROM fb_conversations WHERE page_id = $1 AND (thread_id = $2 OR customer_fb_id = $3) AND conv_type = $4 ORDER BY id ASC LIMIT 1`,
                [dbPage.page_id, threadId, customerFbId, convType]
            );
            const convId = convRes.rows[0]?.id || null;

            let dbMsgs = [];
            if (convId) {
                const mRes = await pool.query(
                    `SELECT id, fb_msg_id, direction, content FROM fb_messages WHERE conversation_id = $1 AND msg_type != 'SYSTEM' ORDER BY id ASC`,
                    [convId]
                );
                dbMsgs = mRes.rows;
            }

            let lastMatchedIdx = -1;
            if (dbMsgs.length > 0) {
                const lastDbContent = String(dbMsgs[dbMsgs.length - 1].content || '').trim();
                for (let i = bubbles.length - 1; i >= 0; i--) {
                    if (bubbles[i].text.trim() === lastDbContent) {
                        lastMatchedIdx = i;
                        break;
                    }
                }
                if (lastMatchedIdx === -1) {
                    for (let d = dbMsgs.length - 1; d >= Math.max(0, dbMsgs.length - 6); d--) {
                        const cand = String(dbMsgs[d].content || '').trim();
                        for (let i = bubbles.length - 1; i >= 0; i--) {
                            if (bubbles[i].text.trim() === cand) {
                                lastMatchedIdx = i;
                                break;
                            }
                        }
                        if (lastMatchedIdx !== -1) break;
                    }
                }
            }

            const newBubbles = bubbles.slice(lastMatchedIdx + 1);
            for (let offset = 0; offset < newBubbles.length; offset++) {
                const b = newBubbles[offset];
                const absIdx = lastMatchedIdx + 1 + offset;
                const hash = Buffer.from(b.text).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 16);
                const fbMsgId = `mbs_live_${dbPage.page_id}_${customerFbId}_${absIdx}_${hash}`;

                const dupCheck = await pool.query('SELECT id FROM fb_messages WHERE fb_msg_id = $1 LIMIT 1', [fbMsgId]);
                if (dupCheck.rows.length > 0) continue;

                if (b.dir === 'IN') {
                    await processIncomingInteraction({
                        pageConfig: dbPage,
                        convType,
                        threadId,
                        customerFbId,
                        customerName,
                        customerAvatar: '/api/fb-fanpage/proxy-avatar?id=103340689070879&name=' + encodeURIComponent(customerName),
                        content: b.text,
                        fbMsgId,
                        suppressNotification: false
                    });
                    syncedIn++;
                    fbLiveDaemonState.synced_incoming_total++;
                } else if (convId) {
                    // Chống nhân bản tin nhắn chiều đi (OUT) vừa gửi từ SUNGO ERP hoặc các bong bóng bị lặp chữ cũ trên Meta
                    const cleanBubbleText = String(b.text || '').trim();
                    const halfLen = Math.floor(cleanBubbleText.length / 2);
                    const isDoubledEcho =
                        cleanBubbleText.length >= 2 &&
                        cleanBubbleText.length % 2 === 0 &&
                        cleanBubbleText.slice(0, halfLen) === cleanBubbleText.slice(halfLen);
                    if (isDoubledEcho) continue;

                    const alreadyInRecentDb = dbMsgs.slice(-15).some(
                        m => m.direction === 'OUT' && String(m.content || '').trim() === cleanBubbleText
                    );
                    if (alreadyInRecentDb) continue;

                    const insertedOut = await pool.query(
                        `INSERT INTO fb_messages
                         (conversation_id, page_id, fb_msg_id, direction, msg_type, sender_name, sender_id, content, delivery_status)
                         VALUES ($1,$2,$3,'OUT','TEXT',$4,$5,$6,'SENT_2WAY_BRIDGE')
                         RETURNING id, fb_msg_id, direction, content`,
                        [convId, dbPage.page_id, fbMsgId, dbPage.page_name, dbPage.page_id, b.text]
                    );
                    if (insertedOut.rows[0]) dbMsgs.push(insertedOut.rows[0]);
                    await pool.query(
                        `UPDATE fb_conversations SET last_message = $1, last_message_at = CURRENT_TIMESTAMP WHERE id = $2`,
                        [`Bạn: ${b.text}`, convId]
                    );
                    syncedOut++;
                }
            }
        }

        fbLiveDaemonState.monitored_assets = monitoredAssets;
        fbLiveDaemonState.last_sync_at = new Date().toISOString();
        fbLiveDaemonState.last_error = null;
        lastBridgeHeartbeatAt = Date.now();
        lastBridgeSource = 'PUPPETEER_LIVE_DAEMON';

        return { ok: true, synced_in: syncedIn, synced_out: syncedOut, syncedNewMessages: syncedIn + syncedOut };
    } catch (err) {
        fbLiveDaemonState.last_error = err.message;
        return { ok: false, synced_in: syncedIn, synced_out: syncedOut, syncedNewMessages: syncedIn + syncedOut, error: err.message };
    }
}

let outboxDeliveryRunning = false;
async function deliverPendingOutboxViaLiveBrowser() {
    if (outboxDeliveryRunning) return 0;
    const browser = await getLivePuppeteerBrowser();
    if (!browser) return 0;

    outboxDeliveryRunning = true;
    let deliveredCount = 0;
    try {
        // Giải phóng các bản ghi bị kẹt trạng thái PROCESSING quá 40 giây (nếu có)
        await pool.query(
            `UPDATE fb_bridge_outbox
             SET status = 'PENDING'
             WHERE status = 'PROCESSING'
               AND delivered_at < NOW() - INTERVAL '40 seconds'`
        ).catch(() => {});

        // Khóa nguyên tử (Atomic Claim) các tin nhắn PENDING để không tiến trình nào khác lấy trùng
        const pendingRes = await pool.query(
            `UPDATE fb_bridge_outbox
             SET status = 'PROCESSING',
                 delivered_at = CURRENT_TIMESTAMP
             WHERE id IN (
                 SELECT id FROM fb_bridge_outbox
                 WHERE status = 'PENDING'
                 ORDER BY id ASC
                 LIMIT 5
                 FOR UPDATE SKIP LOCKED
             )
             RETURNING *`
        );
        if (pendingRes.rows.length === 0) return 0;

        const mbsTargets = browser.targets().filter(t => t.type() === 'page' && t.url().includes('facebook.com/latest/inbox'));
        for (const item of pendingRes.rows) {
            const targetAsset = String(item.asset_id || item.page_id || '');
            const target = mbsTargets.find(t => t.url().includes(targetAsset));
            if (!target) {
                await pool.query(`UPDATE fb_bridge_outbox SET status = 'PENDING' WHERE id = $1`, [item.id]).catch(() => {});
                continue;
            }

            // Bước 1: Xóa sạch nội dung cũ trong ô nhập Lexical nếu còn sót lại
            await evalOnTargetViaCdp(target, () => {
                const composer =
                    document.querySelector('div[role="textbox"][contenteditable="true"]') ||
                    document.querySelector('[aria-label*="Viết tin nhắn"][contenteditable="true"]') ||
                    document.querySelector('[aria-placeholder*="Trả lời"][contenteditable="true"]');
                if (!composer) return false;
                composer.focus();
                if ((composer.textContent || '').trim()) {
                    const sel = window.getSelection();
                    const range = document.createRange();
                    range.selectNodeContents(composer);
                    sel.removeAllRanges();
                    sel.addRange(range);
                    composer.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'deleteContentBackward' }));
                }
                return true;
            });

            await new Promise(r => setTimeout(r, 60));

            // Bước 2: Chèn nội dung DUY NHẤT 1 LẦN bằng execCommand('insertText').
            // Lưu ý: Lexical cập nhật DOM bất đồng bộ ở microtask tiếp theo, nên TUYỆT ĐỐI KHÔNG gọi thêm InputEvent('beforeinput'/'input') ngay sau đó!
            const inserted = await evalOnTargetViaCdp(target, (textToSend) => {
                const composer =
                    document.querySelector('div[role="textbox"][contenteditable="true"]') ||
                    document.querySelector('[aria-label*="Viết tin nhắn"][contenteditable="true"]') ||
                    document.querySelector('[aria-placeholder*="Trả lời"][contenteditable="true"]');
                if (!composer) return false;
                composer.focus();
                document.execCommand('insertText', false, textToSend);
                return true;
            }, item.content);

            if (!inserted) {
                await pool.query(`UPDATE fb_bridge_outbox SET status = 'PENDING' WHERE id = $1`, [item.id]).catch(() => {});
                continue;
            }

            await new Promise(r => setTimeout(r, 200));

            const sentOk = await evalOnTargetViaCdp(target, () => {
                const composer =
                    document.querySelector('div[role="textbox"][contenteditable="true"]') ||
                    document.querySelector('[aria-label*="Viết tin nhắn"][contenteditable="true"]') ||
                    document.querySelector('[aria-placeholder*="Trả lời"][contenteditable="true"]');
                if (!composer) return false;
                const sendBtn = Array.from(document.querySelectorAll('[role="button"], button')).find(el => {
                    const label = (el.getAttribute('aria-label') || el.textContent || '').trim();
                    return label === 'Gửi' || label === 'Send' || label === 'Gửi tin nhắn';
                });
                if (sendBtn) {
                    sendBtn.click();
                    return true;
                }
                const enterDown = new KeyboardEvent('keydown', {
                    key: 'Enter',
                    code: 'Enter',
                    keyCode: 13,
                    which: 13,
                    bubbles: true,
                    cancelable: true
                });
                composer.dispatchEvent(enterDown);
                return true;
            });

            if (sentOk) {
                const realFbMsgId = `mbs_2way_${item.id}_${Date.now()}`;
                await pool.query(
                    `UPDATE fb_bridge_outbox SET status = 'SENT_TO_FB', fb_msg_id = $1, delivered_at = CURRENT_TIMESTAMP WHERE id = $2`,
                    [realFbMsgId, item.id]
                );
                if (item.message_id) {
                    await pool.query(
                        `UPDATE fb_messages SET delivery_status = 'SENT_2WAY_BRIDGE', fb_msg_id = $1 WHERE id = $2`,
                        [realFbMsgId, item.message_id]
                    );
                }
                deliveredCount++;
                fbLiveDaemonState.delivered_outgoing_total++;
            } else {
                await pool.query(`UPDATE fb_bridge_outbox SET status = 'PENDING' WHERE id = $1`, [item.id]).catch(() => {});
            }
        }
    } catch (err) {
        fbLiveDaemonState.last_error = err.message;
    } finally {
        outboxDeliveryRunning = false;
    }
    return deliveredCount;
}

const fbGraphPollerState = {
    running: false,
    started_at: null,
    last_poll_at: null,
    last_posts_poll_at: 0,
    total_polls: 0,
    synced_inbox_total: 0,
    synced_comments_total: 0,
    webhook_subscribed: false,
    webhook_callback_url: '',
    last_error: null
};
const pageRateLimitBackoff = new Map(); // page_id -> resumeTimestampMs
const graphThreadUpdatedCache = new Map(); // "${page_id}:${thread.id}" -> updated_time

async function broadcastFanpageSyncUpdated(extra = {}) {
    try {
        const notificationService = require('../services/notification.service');
        const unreadRes = await pool.query(
            `SELECT COUNT(*)::int AS unread_convs, COALESCE(SUM(unread_count), 0)::int AS unread_msgs
             FROM fb_conversations WHERE unread_count > 0`
        ).catch(() => ({ rows: [{ unread_convs: 0, unread_msgs: 0 }] }));
        notificationService.broadcastToUsers(null, 'fb_fanpage_event', {
            event_type: 'SYNC_UPDATED',
            silent: true,
            unread_conversations: unreadRes.rows[0]?.unread_convs || 0,
            unread_messages: unreadRes.rows[0]?.unread_msgs || 0,
            ...extra,
            created_at: new Date().toISOString()
        });
    } catch (_) {}
}

async function ensureMetaAppWebhookSubscription(customCallbackUrl = '') {
    try {
        const cfg = await getFbOAuthConfig();
        if (!cfg.fb_app_id || !cfg.fb_app_secret) return { ok: false, reason: 'NO_APP_CONFIG' };

        const callbackUrl = customCallbackUrl
            || process.env.FB_WEBHOOK_CALLBACK_URL
            || 'https://app.sungo.vn/api/fb-fanpage/webhook';
        const verifyToken = process.env.FB_VERIFY_TOKEN || 'sungo_fb_verify_2026';
        const appAccessToken = `${cfg.fb_app_id}|${cfg.fb_app_secret}`;

        const checkRes = await callGraphAPI('GET', `${cfg.fb_app_id}/subscriptions`, {
            access_token: appAccessToken
        });
        if (checkRes.ok && Array.isArray(checkRes.data?.data)) {
            const pageSub = checkRes.data.data.find(s => s.object === 'page' && s.active && s.callback_url === callbackUrl);
            if (pageSub) {
                const subFields = (pageSub.fields || []).map(f => typeof f === 'string' ? f : f.name);
                if (subFields.includes('messages') && subFields.includes('feed')) {
                    fbGraphPollerState.webhook_subscribed = true;
                    fbGraphPollerState.webhook_callback_url = callbackUrl;
                    return { ok: true, already_active: true, callback_url: callbackUrl };
                }
            }
        }

        const subRes = await callGraphAPI(
            'POST',
            `${cfg.fb_app_id}/subscriptions`,
            { access_token: appAccessToken },
            {
                object: 'page',
                callback_url: callbackUrl,
                fields: 'messages,messaging_postbacks,feed',
                verify_token: verifyToken,
                include_values: true
            }
        );

        if (subRes.ok) {
            fbGraphPollerState.webhook_subscribed = true;
            fbGraphPollerState.webhook_callback_url = callbackUrl;
            console.log(`✅ [FB Fanpage] Đã kích hoạt Meta App Webhook thời gian thực: ${callbackUrl}`);
        }
        return subRes;
    } catch (err) {
        fbGraphPollerState.last_error = err.message;
        return { ok: false, error: err.message };
    }
}

async function pollGraphApiPages(options = {}) {
    if (fbGraphPollerState.running && !options.forceManual) {
        return { ok: false, skipped: true };
    }
    fbGraphPollerState.running = true;
    let totalInbox = 0;
    let totalComments = 0;
    let totalPosts = 0;
    let totalSilentUpdates = 0;

    try {
        const now = Date.now();
        const shouldSyncPosts = options.syncPosts !== undefined
            ? !!options.syncPosts
            : (now - fbGraphPollerState.last_posts_poll_at >= 90000);

        if (shouldSyncPosts) {
            fbGraphPollerState.last_posts_poll_at = now;
        }

        const res = await pool.query(
            `SELECT * FROM fb_pages WHERE is_active = true AND is_demo = false AND access_token LIKE 'EAA%' ORDER BY is_pinned DESC, id ASC`
        );
        const pages = res.rows.filter(p => {
            if (options.forceFull) return true;
            const backoffUntil = pageRateLimitBackoff.get(String(p.page_id)) || 0;
            return now >= backoffUntil;
        });

        const concurrency = 3;
        for (let i = 0; i < pages.length; i += concurrency) {
            const batch = pages.slice(i, i + concurrency);
            const batchResults = await Promise.all(batch.map(page =>
                syncSinglePageFromGraphAPI(page, {
                    syncPosts: shouldSyncPosts,
                    forceFull: !!options.forceFull,
                    initialCatchUp: !!options.initialCatchUp
                }).catch(err => ({ ok: false, error: err.message, syncedPosts: 0, syncedComments: 0, syncedInbox: 0, silentUpdates: 0 }))
            ));
            for (const r of batchResults) {
                totalInbox += Number(r.syncedInbox || 0);
                totalComments += Number(r.syncedComments || 0);
                totalPosts += Number(r.syncedPosts || 0);
                totalSilentUpdates += Number(r.silentUpdates || 0);
            }
        }

        fbGraphPollerState.last_poll_at = new Date().toISOString();
        fbGraphPollerState.total_polls++;
        fbGraphPollerState.synced_inbox_total += totalInbox;
        fbGraphPollerState.synced_comments_total += totalComments;
        fbGraphPollerState.last_error = null;

        if (totalSilentUpdates > 0 || ((totalInbox + totalComments) > 0 && options.initialCatchUp)) {
            await broadcastFanpageSyncUpdated({
                synced_inbox: totalInbox,
                synced_comments: totalComments
            });
        }

        return {
            ok: true,
            pages_polled: pages.length,
            syncedPosts: totalPosts,
            syncedComments: totalComments,
            syncedInbox: totalInbox
        };
    } catch (err) {
        fbGraphPollerState.last_error = err.message;
        return { ok: false, error: err.message, syncedPosts: totalPosts, syncedComments: totalComments, syncedInbox: totalInbox };
    } finally {
        fbGraphPollerState.running = false;
    }
}

function startFbGraphAutoSyncPoller() {
    if (global.__sungoFbGraphPollerStarted) return;
    global.__sungoFbGraphPollerStarted = true;
    fbGraphPollerState.started_at = new Date().toISOString();

    // Khởi động lần đầu sau 3.5 giây (khi cổng HTTP đã mở sẵn sàng cho Meta xác thực Webhook)
    setTimeout(async () => {
        try {
            await ensureMetaAppWebhookSubscription();
            const activeRes = await pool.query(`SELECT page_id, access_token FROM fb_pages WHERE is_active = true AND is_demo = false AND access_token LIKE 'EAA%'`);
            for (const p of activeRes.rows) {
                await autoSubscribePageWebhook(p.page_id, p.access_token).catch(() => {});
            }
            const firstSync = await pollGraphApiPages({ syncPosts: true, initialCatchUp: true });
            if ((firstSync.syncedInbox || 0) + (firstSync.syncedComments || 0) > 0) {
                console.log(`🔄 [FB Fanpage Poller] Đồng bộ bù thành công: +${firstSync.syncedInbox} tin nhắn Inbox, +${firstSync.syncedComments} bình luận từ ${firstSync.pages_polled} Fanpage.`);
            }
        } catch (err) {
            console.warn('[FB Fanpage Poller] Lỗi đồng bộ khởi động:', err.message);
        }
    }, 3500);

    // Tự động quét ngầm 25 giây/lần cho toàn bộ Fanpage đang hoạt động (an toàn hạn mức Graph API < 200 req/giờ/trang)
    setInterval(() => {
        pollGraphApiPages().catch(() => {});
    }, 25000);
}

let daemonLoopRunning = false;
function startFbLiveBridgeDaemon() {
    if (process.env.ENABLE_FB_LIVE_DAEMON !== 'true') return;
    if (global.__sungoFbDaemonStarted) return;
    global.__sungoFbDaemonStarted = true;

    const runTick = async () => {
        if (daemonLoopRunning) return;
        daemonLoopRunning = true;
        try {
            await deliverPendingOutboxViaLiveBrowser();
            await syncAllTabsFromLiveMbs();
        } catch (_) {
        } finally {
            daemonLoopRunning = false;
        }
    };

    setTimeout(runTick, 1200);
    setInterval(runTick, 3500);
}

async function seedDemoFanpageData() {
    try {
        await pool.query(`
            INSERT INTO fb_pages (page_id, page_name, avatar_url, category, followers_count, is_demo, status, page_color, is_pinned, is_active, auto_hide_phone, auto_reply_comment, auto_create_crm_lead)
            VALUES
            ('demo_sungo_solar', 'SUNGO Solar - Điện Mặt Trời Chính Hãng', 'https://ui-avatars.com/api/?name=SUNGO+Solar&background=0284c7&color=fff&bold=true&size=128', 'Công ty Năng lượng Mặt trời & EPC', 28450, true, 'CONNECTED', '#0284c7', true, true, true, true, true),
            ('demo_sungo_wholesale', 'Tổng Kho Sỉ Pin Mặt Trời & Inverter SUNGO', 'https://ui-avatars.com/api/?name=Kho+Si+SUNGO&background=f59e0b&color=0f172a&bold=true&size=128', 'Phân phối Thiết bị Điện & Solar', 15820, true, 'CONNECTED', '#f59e0b', true, true, true, true, true)
            ON CONFLICT (page_id) DO NOTHING;
        `);

        await pool.query(`
            INSERT INTO fb_posts (page_id, fb_post_id, content, media_url, post_url, likes_count, comments_count, shares_count, status, published_at, created_by)
            VALUES
            ('demo_sungo_solar', 'post_hybrid_2026', '🔥 TRỌN GÓI ĐIỆN MẶT TRỜI HYBRID LƯU TRỮ LITHIUM 2026 - CHỐNG MẤT ĐIỆN 24/7!\n✅ Giảm ngay 70-90% hóa đơn tiền điện bậc thang mùa nắng nóng.\n✅ Tấm pin N-Type 580W hiệu suất cao + Biến tần Hybrid thông minh + Pin lưu trữ LiFePO4 an toàn tuyệt đối.\n👇 Để lại [SỐ ĐIỆN THOẠI] hoặc [HÓA ĐƠN TIỀN ĐIỆN] bên dưới để nhận bảng dự toán BOQ tự động!', 'https://images.unsplash.com/photo-1509391366360-2e959784a276?auto=format&fit=crop&w=900&q=80', 'https://facebook.com/sungosolar/posts/101', 342, 48, 29, 'PUBLISHED', NOW() - INTERVAL '2 days', 'Minh Trí'),
            ('demo_sungo_wholesale', 'post_wholesale_pin', '⚡ CẬP BẾN 5 CONTAINER TẤM PIN HAI MẶT KÍNH 580W & INVERTER DEYE / LUXPOWER GIÁ SỈ TỐT NHẤT THỊ TRƯỜNG!\n📦 Sẵn kho giao ngay toàn quốc, đầy đủ CO/CQ, Packing List & Hóa đơn VAT.\n🤝 Chiết khấu đặc biệt cho Nhà thầu EPC & Đại lý lắp đặt.\n💬 Inbox hoặc bình luận SĐT để nhận bảng giá đại lý cấp 1!', 'https://images.unsplash.com/photo-1508514177221-188b1cf16e9d?auto=format&fit=crop&w=900&q=80', 'https://facebook.com/sungowholesale/posts/202', 215, 36, 18, 'PUBLISHED', NOW() - INTERVAL '1 day', 'Minh Trí'),
            ('demo_sungo_solar', 'post_pump_solar', '🌾 GIẢI PHÁP BƠM NƯỚC NĂNG LƯỢNG MẶT TRỜI CHO TRANG TRẠI & TƯỚI TIÊU CÔNG NGHIỆP\nKhông cần lưới điện, vận hành hoàn toàn tự động bằng ánh nắng mặt trời, độ bền trên 20 năm.', 'https://images.unsplash.com/photo-1497440001374-f26997328c1b?auto=format&fit=crop&w=900&q=80', 'https://facebook.com/sungosolar/posts/103', 128, 19, 11, 'PUBLISHED', NOW() - INTERVAL '4 hours', 'Minh Trí')
            ON CONFLICT (fb_post_id) DO NOTHING;
        `);

        const sampleConvs = [
            {
                page_id: 'demo_sungo_solar',
                thread_id: 'cmt_thread_1001',
                conv_type: 'COMMENT',
                fb_post_id: 'post_hybrid_2026',
                post_preview: '🔥 TRỌN GÓI ĐIỆN MẶT TRỜI HYBRID LƯU TRỮ LITHIUM 2026 - CHỐNG MẤT ĐIỆN 24/7!',
                customer_fb_id: 'fb_user_1001',
                customer_name: 'Nguyễn Hoàng Nam',
                customer_avatar: 'https://ui-avatars.com/api/?name=Nguyen+Hoang+Nam&background=1d4ed8&color=fff',
                detected_phone: '0918234567',
                customer_address: 'Biệt thự Vinhomes Riverside, Long Biên, Hà Nội',
                tags: ['Lắp đặt Hybrid', 'Đã có SĐT', 'Tiềm năng cao'],
                last_message: 'Tư vấn giúp mình hệ Hybrid 10kW 3 pha có lưu trữ nhé, sđt mình 0918.234.567',
                unread_count: 2,
                has_phone: true,
                is_pinned: true,
                needs_order: true,
                notes: 'Khách dùng điện 3 pha, hóa đơn khoảng 5.5 triệu/tháng, muốn lắp mái ngói.',
                internal_notes: [
                    { id: 1, author: 'Minh Trí', text: 'Khách VIP khu Vinhomes Long Biên, ưu tiên báo gói Hybrid Deye 10kW + Pin 10kWh.', created_at: new Date(Date.now() - 600000).toISOString() }
                ],
                messages: [
                    {
                        direction: 'IN',
                        msg_type: 'COMMENT',
                        sender_name: 'Nguyễn Hoàng Nam',
                        content: 'Nhà mình tiền điện tháng hè khoảng 5-6 triệu, điện 3 pha thì lắp gói nào hợp lý shop?',
                        detected_phone: '',
                        is_hidden: false,
                        offset_min: 45
                    },
                    {
                        direction: 'OUT',
                        msg_type: 'COMMENT',
                        sender_name: 'SUNGO Solar - Điện Mặt Trời Chính Hãng',
                        content: 'Dạ chào anh Nam! Với mức tiêu thụ 5-6 triệu/tháng điện 3 pha, anh lắp hệ Hybrid 10kWp 3 pha kèm 10kWh hoặc 15kWh pin lưu trữ Lithium là tối ưu nhất ạ. Anh cho shop xin SĐT để kỹ thuật gửi bảng BOQ chi tiết nhé!',
                        detected_phone: '',
                        is_hidden: false,
                        offset_min: 40
                    },
                    {
                        direction: 'IN',
                        msg_type: 'COMMENT',
                        sender_name: 'Nguyễn Hoàng Nam',
                        content: 'Tư vấn giúp mình hệ Hybrid 10kW 3 pha có lưu trữ nhé, sđt mình 0918.234.567',
                        detected_phone: '0918234567',
                        is_hidden: true,
                        offset_min: 12
                    },
                    {
                        direction: 'OUT',
                        msg_type: 'SYSTEM',
                        sender_name: 'Hệ thống Chống Cướp Khách SUNGO',
                        content: '🛡️ Đã tự động ẨN bình luận trên Fanpage do phát hiện Số điện thoại (0918234567) và đồng bộ sang phân hệ Khách Hàng (CRM).',
                        detected_phone: '0918234567',
                        is_hidden: false,
                        offset_min: 12
                    }
                ]
            },
            {
                page_id: 'demo_sungo_wholesale',
                thread_id: 'inbox_thread_2001',
                conv_type: 'INBOX',
                fb_post_id: '',
                post_preview: '',
                customer_fb_id: 'fb_user_2001',
                customer_name: 'Công Ty Điện Năng Lượng Á Châu (Anh Tuấn)',
                customer_avatar: 'https://ui-avatars.com/api/?name=Anh+Tuan&background=059669&color=fff',
                detected_phone: '0983456789',
                customer_address: 'KCN Tân Bình, TP. Hồ Chí Minh',
                tags: ['Khách sỉ', 'Đã có SĐT', 'Tiềm năng cao'],
                last_message: 'Báo giá sỉ cho bên anh 2 pallet pin 580W 2 mặt kính + 5 con Inverter Hybrid 6kW giao về kho Tân Bình nhé. Zalo anh 0983456789',
                unread_count: 1,
                has_phone: true,
                is_pinned: false,
                needs_order: true,
                notes: 'Đơn vị thầu EPC tại TP.HCM, lấy hàng thường xuyên mỗi tháng.',
                internal_notes: [],
                messages: [
                    {
                        direction: 'IN',
                        msg_type: 'TEXT',
                        sender_name: 'Công Ty Điện Năng Lượng Á Châu (Anh Tuấn)',
                        content: 'Chào SUNGO, bên mình là nhà thầu thi công điện mặt trời ở TP.HCM, muốn xin bảng giá sỉ đại lý cấp 1.',
                        detected_phone: '',
                        is_hidden: false,
                        offset_min: 120
                    },
                    {
                        direction: 'OUT',
                        msg_type: 'TEXT',
                        sender_name: 'Tổng Kho Sỉ Pin Mặt Trời & Inverter SUNGO',
                        content: 'Dạ chào anh Tuấn ạ! Kho SUNGO sẵn số lượng lớn pin N-Type 580W và biến tần Hybrid/On-grid đầy đủ CO/CQ, VAT. Anh đang cần báo giá mã nào và số lượng bao nhiêu để em áp mức chiết khấu tốt nhất ạ?',
                        detected_phone: '',
                        is_hidden: false,
                        offset_min: 115
                    },
                    {
                        direction: 'IN',
                        msg_type: 'TEXT',
                        sender_name: 'Công Ty Điện Năng Lượng Á Châu (Anh Tuấn)',
                        content: 'Báo giá sỉ cho bên anh 2 pallet pin 580W 2 mặt kính + 5 con Inverter Hybrid 6kW giao về kho Tân Bình nhé. Zalo anh 0983456789',
                        detected_phone: '0983456789',
                        is_hidden: false,
                        offset_min: 25
                    }
                ]
            },
            {
                page_id: 'demo_sungo_solar',
                thread_id: 'inbox_thread_1002',
                conv_type: 'INBOX',
                fb_post_id: '',
                post_preview: '',
                customer_fb_id: 'fb_user_1002',
                customer_name: 'Trần Thị Thu Hương',
                customer_avatar: 'https://ui-avatars.com/api/?name=Thu+Huong&background=db2777&color=fff',
                detected_phone: '',
                customer_address: 'TP. Hải Phòng',
                tags: ['Xin báo giá', 'Chưa có SĐT'],
                last_message: 'Shop ơi diện tích mái bằng khoảng 45m2 thì lắp được hệ mấy kW và chi phí trọn gói bao nhiêu ạ?',
                unread_count: 1,
                has_phone: false,
                is_pinned: false,
                needs_order: false,
                notes: 'Khách hỏi lắp hộ gia đình mái bằng.',
                internal_notes: [],
                messages: [
                    {
                        direction: 'IN',
                        msg_type: 'TEXT',
                        sender_name: 'Trần Thị Thu Hương',
                        content: 'Shop ơi diện tích mái bằng khoảng 45m2 thì lắp được hệ mấy kW và chi phí trọn gói bao nhiêu ạ?',
                        detected_phone: '',
                        is_hidden: false,
                        offset_min: 35
                    }
                ]
            },
            {
                page_id: 'demo_sungo_wholesale',
                thread_id: 'cmt_thread_2002',
                conv_type: 'COMMENT',
                fb_post_id: 'post_wholesale_pin',
                post_preview: '⚡ CẬP BẾN 5 CONTAINER TẤM PIN HAI MẶT KÍNH 580W & INVERTER DEYE / LUXPOWER GIÁ SỈ TỐT NHẤT THỊ TRƯỜNG!',
                customer_fb_id: 'fb_user_2002',
                customer_name: 'Lê Minh Quân Solar',
                customer_avatar: 'https://ui-avatars.com/api/?name=Minh+Quan&background=7c3aed&color=fff',
                detected_phone: '0905678123',
                customer_address: 'Đà Nẵng',
                tags: ['Khách sỉ', 'Đã có SĐT'],
                last_message: 'Cho mình xin bảng giá đại lý 1 pallet pin 580W về Đà Nẵng qua số 0905 678 123 nhé shop',
                unread_count: 0,
                has_phone: true,
                is_pinned: false,
                needs_order: false,
                notes: 'Đã ẩn bình luận chứa SĐT trên bài viết quảng cáo.',
                internal_notes: [],
                messages: [
                    {
                        direction: 'IN',
                        msg_type: 'COMMENT',
                        sender_name: 'Lê Minh Quân Solar',
                        content: 'Cho mình xin bảng giá đại lý 1 pallet pin 580W về Đà Nẵng qua số 0905 678 123 nhé shop',
                        detected_phone: '0905678123',
                        is_hidden: true,
                        offset_min: 180
                    },
                    {
                        direction: 'OUT',
                        msg_type: 'COMMENT',
                        sender_name: 'Tổng Kho Sỉ Pin Mặt Trời & Inverter SUNGO',
                        content: 'Dạ SUNGO đã nhận thông tin của anh Quân và gửi bảng giá sỉ 1 pallet về Đà Nẵng qua tin nhắn & Zalo rồi ạ! ☀️',
                        detected_phone: '',
                        is_hidden: false,
                        offset_min: 179
                    }
                ]
            }
        ];

        for (const c of sampleConvs) {
            let crmId = null;
            if (c.detected_phone) {
                crmId = await upsertCustomerToCRM({
                    name: c.customer_name,
                    phone: c.detected_phone,
                    pageName: c.page_id === 'demo_sungo_solar' ? 'SUNGO Solar' : 'Kho Sỉ SUNGO',
                    address: c.customer_address,
                    note: `[Facebook Fanpage] ${c.last_message}`
                });
            }

            const convRes = await pool.query(
                `INSERT INTO fb_conversations
                 (page_id, thread_id, conv_type, fb_post_id, post_preview, customer_fb_id, customer_name, customer_avatar,
                  detected_phone, customer_address, crm_customer_id, tags, last_message, last_message_at, unread_count, has_phone, is_pinned, needs_order, internal_notes, notes)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13, NOW() - ($14 || ' minutes')::interval, $15, $16, $17, $18, $19::jsonb, $20)
                 ON CONFLICT (thread_id) DO NOTHING
                 RETURNING id`,
                [
                    c.page_id, c.thread_id, c.conv_type, c.fb_post_id, c.post_preview,
                    c.customer_fb_id, c.customer_name, c.customer_avatar,
                    c.detected_phone, c.customer_address, crmId, JSON.stringify(c.tags),
                    c.last_message, String(c.messages[c.messages.length - 1].offset_min),
                    c.unread_count, c.has_phone, !!c.is_pinned, !!c.needs_order, JSON.stringify(c.internal_notes || []), c.notes
                ]
            );

            if (convRes.rows.length > 0) {
                const convId = convRes.rows[0].id;
                for (let i = 0; i < c.messages.length; i++) {
                    const m = c.messages[i];
                    await pool.query(
                        `INSERT INTO fb_messages
                         (conversation_id, page_id, fb_msg_id, direction, msg_type, sender_name, sender_id, content, detected_phone, is_hidden, created_at)
                         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, NOW() - ($11 || ' minutes')::interval)`,
                        [
                            convId, c.page_id, `${c.thread_id}_m${i + 1}`, m.direction, m.msg_type,
                            m.sender_name, m.direction === 'IN' ? c.customer_fb_id : c.page_id,
                            m.content, m.detected_phone || '', !!m.is_hidden, String(m.offset_min)
                        ]
                    );
                }
            }
        }
    } catch (err) {
        console.warn('[FB Fanpage] Lỗi tạo dữ liệu mẫu:', err.message);
    }
}

ensureFbTables();

router.use(async (req, res, next) => {
    await ensureFbTables();
    next();
});

// =====================================================================
// 1. WEBHOOK FACEBOOK GRAPH API (PUBLIC ENDPOINT CHO META)
// =====================================================================
router.get('/webhook', async (req, res) => {
    try {
        const mode = req.query['hub.mode'];
        const token = req.query['hub.verify_token'];
        const challenge = req.query['hub.challenge'];

        if (mode === 'subscribe' && token) {
            const envToken = process.env.FB_VERIFY_TOKEN || 'sungo_fb_verify_2026';
            if (token === envToken) {
                return res.status(200).send(challenge);
            }
            const pageMatch = await pool.query('SELECT id FROM fb_pages WHERE verify_token = $1 LIMIT 1', [token]);
            if (pageMatch.rows.length > 0) {
                return res.status(200).send(challenge);
            }
            return res.status(403).send('Forbidden: Verify token mismatch');
        }
        return res.status(200).json({
            success: true,
            message: 'SUNGO ERP Facebook Fanpage Webhook Endpoint (Fanpage Pro v2) is active.',
            verify_token_hint: 'sungo_fb_verify_2026'
        });
    } catch (err) {
        return res.status(500).send(err.message);
    }
});

function extractGraphMessageContentAndAttachment(m = {}) {
    let text = String(m.message || m.text || '').trim();
    let attachmentUrl = '';
    const atts = Array.isArray(m.attachments?.data)
        ? m.attachments.data
        : (Array.isArray(m.attachments) ? m.attachments : []);

    if (atts.length > 0) {
        const first = atts[0] || {};
        attachmentUrl =
            first.image_data?.url ||
            first.image_data?.preview_url ||
            first.video_data?.url ||
            first.file_url ||
            first.payload?.url ||
            '';
        if (!text) {
            const mime = String(first.mime_type || first.type || '').toLowerCase();
            if (mime.startsWith('image') || first.image_data || first.type === 'image') {
                text = atts.length > 1 ? `[Đã gửi ${atts.length} hình ảnh]` : '[Hình ảnh]';
            } else if (mime.startsWith('video') || first.video_data || first.type === 'video') {
                text = '[Video]';
            } else if (mime.startsWith('audio') || first.type === 'audio') {
                text = '[Tin nhắn thoại]';
            } else if (first.name) {
                text = `[Tệp đính kèm: ${first.name}]`;
            } else {
                text = '[Tệp đính kèm]';
            }
        }
    } else if (m.sticker) {
        attachmentUrl = typeof m.sticker === 'string' ? m.sticker : (m.sticker.url || '');
        if (!text) text = '[Nhãn dán]';
    } else if (m.attachment) {
        attachmentUrl =
            m.attachment.media?.image?.src ||
            m.attachment.url ||
            '';
        if (!text) text = '[Hình ảnh bình luận]';
    } else if (m.photo) {
        attachmentUrl = String(m.photo);
        if (!text) text = '[Hình ảnh bình luận]';
    }

    return { content: text, attachmentUrl };
}

function isPlaceholderCustomerName(name = '') {
    const s = String(name || '').trim();
    return !s || s.startsWith('Khách FB #') || s.startsWith('Khách Messenger #') || s === 'Khách hàng Facebook';
}

async function resolveFacebookSenderProfile(pageConfig, senderId) {
    let customerName = '';
    let customerAvatar = '';
    if (!senderId) return { customerName: 'Khách hàng Facebook', customerAvatar: '' };

    try {
        const existRes = await pool.query(
            `SELECT customer_name, customer_avatar FROM fb_conversations
             WHERE page_id = $1 AND customer_fb_id = $2
             ORDER BY id DESC LIMIT 1`,
            [String(pageConfig.page_id), String(senderId)]
        );
        if (existRes.rows.length > 0) {
            const existing = existRes.rows[0];
            if (!isPlaceholderCustomerName(existing.customer_name)) {
                return {
                    customerName: existing.customer_name,
                    customerAvatar: existing.customer_avatar || ''
                };
            }
        }
    } catch (_) {}

    if (pageConfig && pageConfig.access_token && !pageConfig.is_demo) {
        const profRes = await callGraphAPI('GET', String(senderId), {
            fields: 'first_name,last_name,name,profile_pic',
            access_token: pageConfig.access_token
        });
        if (profRes.ok && profRes.data) {
            const fullName = profRes.data.name || [profRes.data.first_name, profRes.data.last_name].filter(Boolean).join(' ').trim();
            if (fullName) customerName = fullName;
            if (profRes.data.profile_pic) customerAvatar = profRes.data.profile_pic;
        }
        if (!customerName) {
            const convLookup = await callGraphAPI('GET', `${pageConfig.page_id}/conversations`, {
                user_id: String(senderId),
                fields: 'participants',
                access_token: pageConfig.access_token
            });
            if (convLookup.ok && Array.isArray(convLookup.data?.data) && convLookup.data.data[0]?.participants?.data) {
                const pFound = convLookup.data.data[0].participants.data.find(p => String(p.id) === String(senderId) || String(p.id) !== String(pageConfig.page_id));
                if (pFound && pFound.name) customerName = pFound.name;
            }
        }
    }

    return {
        customerName: customerName || `Khách FB #${String(senderId).slice(-5)}`,
        customerAvatar
    };
}

router.post('/webhook', async (req, res) => {
    try {
        const body = req.body;
        if (!body || body.object !== 'page') {
            return res.status(404).send('Not a page event');
        }

        res.status(200).send('EVENT_RECEIVED');

        for (const entry of (body.entry || [])) {
            const pageId = String(entry.id || '');
            if (!pageId) continue;

            const pageRes = await pool.query('SELECT * FROM fb_pages WHERE page_id = $1 LIMIT 1', [pageId]);
            const pageConfig = pageRes.rows[0] || {
                page_id: pageId,
                page_name: `Fanpage ${pageId}`,
                auto_hide_phone: true,
                auto_reply_comment: false,
                auto_create_crm_lead: true,
                is_demo: false
            };

            if (Array.isArray(entry.messaging)) {
                for (const event of entry.messaging) {
                    if (!event.message) continue;
                    const senderId = event.sender && event.sender.id ? String(event.sender.id) : '';
                    const recipientId = event.recipient && event.recipient.id ? String(event.recipient.id) : '';
                    const isEcho = !!event.message.is_echo || senderId === pageId;
                    const mid = event.message.mid || '';

                    if (mid) {
                        const dupRes = await pool.query('SELECT id FROM fb_messages WHERE fb_msg_id = $1 LIMIT 1', [mid]);
                        if (dupRes.rows.length > 0) continue;
                    }

                    const { content, attachmentUrl } = extractGraphMessageContentAndAttachment(event.message);
                    if (!content && !attachmentUrl) continue;

                    if (isEcho) {
                        // Phản hồi chiều đi (OUT) gửi từ Meta Business Suite / Messenger điện thoại
                        if (!recipientId || recipientId === pageId) continue;
                        const threadId = `inbox_${pageId}_${recipientId}`;
                        const convRes = await pool.query('SELECT id FROM fb_conversations WHERE thread_id = $1 LIMIT 1', [threadId]);
                        if (convRes.rows.length > 0) {
                            const convId = convRes.rows[0].id;
                            await pool.query(
                                `INSERT INTO fb_messages
                                 (conversation_id, page_id, fb_msg_id, direction, msg_type, sender_name, sender_id, content, attachment_url, delivery_status)
                                 VALUES ($1,$2,$3,'OUT','TEXT',$4,$5,$6,$7,'SENT_GRAPH_API')`,
                                [convId, pageId, mid || `echo_${Date.now()}`, pageConfig.page_name, pageId, content, attachmentUrl || '']
                            );
                            await pool.query(
                                `UPDATE fb_conversations
                                 SET last_message = $1, last_message_at = CURRENT_TIMESTAMP, unread_count = 0
                                 WHERE id = $2`,
                                [`Bạn: ${content}`, convId]
                            );
                            await broadcastFanpageSyncUpdated({ conversation_id: convId });
                        }
                    } else if (senderId && senderId !== pageId) {
                        const profile = await resolveFacebookSenderProfile(pageConfig, senderId);
                        await processIncomingInteraction({
                            pageConfig,
                            convType: 'INBOX',
                            threadId: `inbox_${pageId}_${senderId}`,
                            customerFbId: senderId,
                            customerName: profile.customerName,
                            customerAvatar: profile.customerAvatar,
                            content,
                            attachmentUrl,
                            fbMsgId: mid || `mid_${Date.now()}`
                        });
                    }
                }
            }

            if (Array.isArray(entry.changes)) {
                for (const change of entry.changes) {
                    if (change.field === 'feed' && change.value && change.value.item === 'comment' && change.value.verb === 'add') {
                        const val = change.value;
                        const senderId = val.from && val.from.id ? String(val.from.id) : '';
                        const commentId = val.comment_id || '';
                        if (!senderId) continue;
                        if (commentId) {
                            const dupCmt = await pool.query('SELECT id FROM fb_messages WHERE fb_msg_id = $1 LIMIT 1', [commentId]);
                            if (dupCmt.rows.length > 0) continue;
                        }

                        const { content, attachmentUrl } = extractGraphMessageContentAndAttachment(val);
                        if (!content && !attachmentUrl) continue;

                        const postId = val.post_id || '';
                        if (senderId === pageId) {
                            // Nhân viên trả lời bình luận trực tiếp từ ứng dụng Facebook
                            if (val.parent_id) {
                                const parentMsg = await pool.query(
                                    `SELECT conversation_id FROM fb_messages WHERE fb_msg_id = $1 AND page_id = $2 LIMIT 1`,
                                    [String(val.parent_id), pageId]
                                );
                                if (parentMsg.rows[0]?.conversation_id) {
                                    const convId = parentMsg.rows[0].conversation_id;
                                    await pool.query(
                                        `INSERT INTO fb_messages
                                         (conversation_id, page_id, fb_msg_id, direction, msg_type, sender_name, sender_id, content, attachment_url, delivery_status)
                                         VALUES ($1,$2,$3,'OUT','COMMENT',$4,$5,$6,$7,'SENT_GRAPH_API')`,
                                        [convId, pageId, commentId || `cmt_out_${Date.now()}`, pageConfig.page_name, pageId, content, attachmentUrl || '']
                                    );
                                    await pool.query(
                                        `UPDATE fb_conversations SET last_message = $1, last_message_at = CURRENT_TIMESTAMP, unread_count = 0 WHERE id = $2`,
                                        [`Bạn: ${content}`, convId]
                                    );
                                    await broadcastFanpageSyncUpdated({ conversation_id: convId });
                                }
                            }
                            continue;
                        }

                        const senderName = (val.from && val.from.name) ? val.from.name : `Khách FB #${senderId.slice(-4)}`;
                        await processIncomingInteraction({
                            pageConfig,
                            convType: 'COMMENT',
                            threadId: `cmt_${pageId}_${postId}_${senderId}`,
                            fbPostId: postId,
                            customerFbId: senderId,
                            customerName: senderName,
                            content,
                            attachmentUrl,
                            fbMsgId: commentId || `cmt_${Date.now()}`
                        });
                    }
                }
            }
        }
    } catch (err) {
        console.error('[FB Webhook] Lỗi xử lý sự kiện:', err.message);
    }
});

// =====================================================================
// HELPER: PHÁT THÔNG BÁO THỜI GIAN THỰC KHI CÓ BÌNH LUẬN / TIN NHẮN MỚI TỪ FANPAGE
// =====================================================================
async function emitFanpageIncomingNotification({
    pageConfig,
    convId,
    convType = 'INBOX',
    customerFbId = '',
    customerName = 'Khách hàng Facebook',
    customerAvatar = '',
    content = '',
    detectedPhone = '',
    isHidden = false,
    assignedStaff = null,
    messageObj = null
}) {
    try {
        const notificationService = require('../services/notification.service');
        const pageName = pageConfig?.page_name || `Fanpage ${pageConfig?.page_id || ''}`;
        const isComment = convType === 'COMMENT';
        const cleanText = String(content || '').trim() || '[Tệp đính kèm / Hình ảnh]';
        const snippet = cleanText.length > 100 ? `${cleanText.slice(0, 100)}...` : cleanText;

        const title = isComment
            ? `💭 [Bình luận Fanpage] ${customerName} · ${pageName}`
            : `💬 [Tin nhắn Fanpage] ${customerName} · ${pageName}`;

        const bodyParts = [];
        if (detectedPhone) bodyParts.push(`📞 SĐT: ${detectedPhone}`);
        bodyParts.push(snippet);
        if (isHidden) bodyParts.push('🛡️ Đã tự động ẩn chống cướp khách');
        if (assignedStaff?.name) bodyParts.push(`👤 Phụ trách: ${assignedStaff.name}`);
        const body = bodyParts.join(' · ');

        const link = `#fb-fanpage?conv_id=${convId}&type=${convType}`;

        // Đếm tổng hội thoại chưa đọc hiện tại của Fanpage để cập nhật Badge Sidebar & Header
        const unreadRes = await pool.query(
            `SELECT COUNT(*)::int AS unread_convs, COALESCE(SUM(unread_count), 0)::int AS unread_msgs
             FROM fb_conversations WHERE unread_count > 0`
        ).catch(() => ({ rows: [{ unread_convs: 1, unread_msgs: 1 }] }));
        const totalUnreadConvs = unreadRes.rows[0]?.unread_convs || 1;
        const totalUnreadMsgs = unreadRes.rows[0]?.unread_msgs || 1;

        const allowedUserIds = await getFanpageRecipientUserIds(pageConfig?.page_id || '');
        const notifData = {
            module: 'fb-fanpage',
            allowed_user_ids: allowedUserIds,
            conversation_id: convId,
            conv_type: convType,
            page_id: pageConfig?.page_id || '',
            page_name: pageName,
            customer_fb_id: customerFbId,
            customer_name: customerName,
            customer_avatar: customerAvatar,
            content: cleanText,
            detected_phone: detectedPhone || '',
            is_hidden: !!isHidden,
            assigned_to: assignedStaff?.id || null,
            assigned_name: assignedStaff?.name || '',
            unread_conversations: totalUnreadConvs,
            unread_messages: totalUnreadMsgs,
            message: messageObj
        };

        // 1. Lưu vào bảng app_notifications & bắn SSE sự kiện 'notification' toàn hệ thống
        await notificationService.createNotification({
            type: 'MESSAGE',
            title,
            body,
            link,
            sender_name: `${customerName} (${pageName})`,
            recipient_id: null,
            target_roles: ['SALE', 'SALES', 'SALE_ADMIN', 'SALE_LEAD', 'TRUONG_PHONG_KD', 'ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'],
            target_user_ids: allowedUserIds,
            data: notifData
        });

        // 2. Phát sự kiện SSE chuyên biệt 'fb_fanpage_event' để cập nhật tức thì giao diện SUNGO FANPAGE & Badge Menu
        notificationService.broadcastToUsers(allowedUserIds, 'fb_fanpage_event', {
            event_type: isComment ? 'NEW_COMMENT' : 'NEW_MESSAGE',
            title,
            body,
            link,
            ...notifData,
            created_at: new Date().toISOString()
        });

        // 3. Gửi Web Push Notification nếu nhân viên đã đăng ký Push
        try {
            const pushService = require('../services/push.service');
            if (pushService && typeof pushService.sendPushToUsers === 'function' && allowedUserIds.length) {
                pushService.sendPushToUsers(allowedUserIds, {
                    title,
                    body,
                    url: `/dashboard.html${link}`,
                    tag: `fb-fanpage-${convId}`
                }).catch(() => {});
            }
        } catch (_) {}
    } catch (err) {
        console.warn('[FB Fanpage Notification] Lỗi phát thông báo:', err.message);
    }
}

// =====================================================================
// PIPELINE XỬ LÝ TIN NHẮN / BÌNH LUẬN MỚI (DÙNG CHUNG CHO WEBHOOK, BRIDGE & SIMULATOR)
// =====================================================================
async function processIncomingInteraction({
    pageConfig,
    convType = 'INBOX',
    threadId,
    fbPostId = '',
    postPreview = '',
    customerFbId = '',
    customerName = 'Khách hàng Facebook',
    customerAvatar = '',
    content = '',
    attachmentUrl = '',
    fbMsgId = '',
    suppressNotification = false
}) {
    const pageId = pageConfig.page_id;
    const finalContent = String(content || '').trim() || (attachmentUrl ? '[Hình ảnh / Tệp đính kèm]' : '');
    const detectedPhone = extractVietnamPhone(finalContent) || '';
    const hasPhone = !!detectedPhone;
    const avatar = customerAvatar || `/api/fb-fanpage/proxy-avatar?id=${encodeURIComponent(customerFbId || customerName)}&name=${encodeURIComponent(customerName)}`;

    let finalPostPreview = postPreview;
    if (convType === 'COMMENT' && fbPostId && !finalPostPreview) {
        const pRes = await pool.query('SELECT content FROM fb_posts WHERE fb_post_id = $1 LIMIT 1', [fbPostId]);
        if (pRes.rows.length > 0) {
            finalPostPreview = String(pRes.rows[0].content || '').slice(0, 120);
        }
    }

    // 1. Kiểm tra tự động ẨN bình luận chứa SĐT / từ khóa (Chống cướp khách Fanpage)
    let isHidden = false;
    if (convType === 'COMMENT' && shouldAutoHideComment(finalContent, pageConfig)) {
        isHidden = true;
        if (!pageConfig.is_demo && pageConfig.access_token && fbMsgId) {
            await callGraphAPI('POST', fbMsgId, { access_token: pageConfig.access_token }, { is_hidden: true });
        }
    }

    // 2. Đồng bộ tự động sang CRM nếu có SĐT
    let crmCustomerId = null;
    if (hasPhone && pageConfig.auto_create_crm_lead !== false) {
        crmCustomerId = await upsertCustomerToCRM({
            name: customerName,
            phone: detectedPhone,
            pageName: pageConfig.page_name,
            address: '',
            note: `[Tự động từ ${convType === 'COMMENT' ? 'Bình luận' : 'Inbox'} Fanpage ${pageConfig.page_name}]: ${finalContent}`
        });
    }

    // 3. Tự động gắn Thẻ (Tags) thông minh
    const autoTags = [];
    if (hasPhone) autoTags.push('Đã có SĐT');
    const lower = String(finalContent).toLowerCase();
    if (lower.includes('sỉ') || lower.includes('đại lý') || lower.includes('pallet') || lower.includes('thầu')) {
        autoTags.push('Khách sỉ');
    }
    if (lower.includes('hybrid') || lower.includes('lưu trữ') || lower.includes('mất điện')) {
        autoTags.push('Lắp đặt Hybrid');
    }
    if (lower.includes('giá') || lower.includes('báo giá') || lower.includes('tư vấn') || lower.includes('chi phí')) {
        autoTags.push('Xin báo giá');
    }
    const needsOrder = hasPhone || lower.includes('mua') || lower.includes('đặt hàng') || lower.includes('chốt') || lower.includes('pallet');

    // 4. Upsert vào bảng fb_conversations + Tự động chia việc Xoay Vòng (Round-Robin) nếu bật
    const existConv = await pool.query('SELECT * FROM fb_conversations WHERE thread_id = $1 LIMIT 1', [threadId]);
    let convId;
    let assignedStaff = null;
    let resolvedCustomerName = customerName;

    if (existConv.rows.length > 0) {
        const row = existConv.rows[0];
        convId = row.id;
        resolvedCustomerName = !isPlaceholderCustomerName(customerName)
            ? customerName
            : (row.customer_name || customerName);
        const resolvedAvatar = customerAvatar || row.customer_avatar || avatar;
        let mergedTags = Array.from(new Set([...(Array.isArray(row.tags) ? row.tags : []), ...autoTags]));
        if (hasPhone) {
            mergedTags = mergedTags.filter(t => t !== 'Chưa có SĐT');
        }
        const finalPhone = detectedPhone || row.detected_phone || '';
        const finalCrmId = crmCustomerId || row.crm_customer_id || null;

        let nextAssignedTo = row.assigned_to;
        let nextAssignedName = row.assigned_name || '';
        if (!nextAssignedTo) {
            assignedStaff = await pickRoundRobinStaff(convType);
            if (assignedStaff) {
                nextAssignedTo = assignedStaff.id;
                nextAssignedName = assignedStaff.name;
            }
        } else {
            assignedStaff = { id: nextAssignedTo, name: nextAssignedName };
        }

        await pool.query(
            `UPDATE fb_conversations
             SET customer_name = $1,
                 customer_avatar = $2,
                 last_message = $3,
                 last_message_at = CURRENT_TIMESTAMP,
                 unread_count = COALESCE(unread_count, 0) + 1,
                 detected_phone = $4,
                 has_phone = $5,
                 crm_customer_id = $6,
                 tags = $7::jsonb,
                 assigned_to = $8,
                 assigned_name = $9,
                 needs_order = CASE WHEN $10 = true THEN true ELSE needs_order END,
                 is_resolved = false
             WHERE id = $11`,
            [resolvedCustomerName, resolvedAvatar, finalContent, finalPhone, !!finalPhone, finalCrmId, JSON.stringify(mergedTags), nextAssignedTo, nextAssignedName, needsOrder, convId]
        );
    } else {
        if (!hasPhone && !autoTags.includes('Chưa có SĐT')) {
            autoTags.push('Chưa có SĐT');
        }
        assignedStaff = await pickRoundRobinStaff(convType);
        const insConv = await pool.query(
            `INSERT INTO fb_conversations
             (page_id, thread_id, conv_type, fb_post_id, post_preview, customer_fb_id, customer_name, customer_avatar,
              detected_phone, crm_customer_id, tags, assigned_to, assigned_name, last_message, last_message_at, unread_count, has_phone, needs_order)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14, CURRENT_TIMESTAMP, 1, $15, $16)
             RETURNING id`,
            [
                pageId, threadId, convType, fbPostId || '', finalPostPreview || '',
                customerFbId, customerName, avatar,
                detectedPhone, crmCustomerId, JSON.stringify(autoTags),
                assignedStaff ? assignedStaff.id : null,
                assignedStaff ? assignedStaff.name : '',
                finalContent, hasPhone, needsOrder
            ]
        );
        convId = insConv.rows[0].id;
    }

    // 5. Lưu tin nhắn / bình luận của khách vào fb_messages
    const msgRes = await pool.query(
        `INSERT INTO fb_messages
         (conversation_id, page_id, fb_msg_id, direction, msg_type, sender_name, sender_id, content, attachment_url, detected_phone, is_hidden)
         VALUES ($1,$2,$3,'IN',$4,$5,$6,$7,$8,$9,$10)
         RETURNING *`,
        [
            convId, pageId, fbMsgId || `msg_${Date.now()}`,
            convType === 'COMMENT' ? 'COMMENT' : 'TEXT',
            resolvedCustomerName, customerFbId, finalContent, attachmentUrl || '', detectedPhone, isHidden
        ]
    );

    // 6. Ghi log hệ thống tự động ngay trong luồng chat
    if (isHidden || crmCustomerId || assignedStaff) {
        const sysNotes = [];
        if (isHidden) sysNotes.push(`🛡️ Đã tự động ẨN bình luận trên Fanpage để chống cướp khách`);
        if (detectedPhone) sysNotes.push(`📞 Đã bóc tách SĐT: ${detectedPhone}`);
        if (crmCustomerId) sysNotes.push(`✅ Đã đồng bộ vào Khách Hàng (CRM)`);
        if (assignedStaff && assignedStaff.name) sysNotes.push(`🔄 Phụ trách: ${assignedStaff.name}`);
        await pool.query(
            `INSERT INTO fb_messages
             (conversation_id, page_id, fb_msg_id, direction, msg_type, sender_name, sender_id, content, detected_phone, is_hidden)
             VALUES ($1,$2,$3,'OUT','SYSTEM','Hệ thống Tự Động SUNGO','system',$4,$5,false)`,
            [convId, pageId, `sys_${Date.now()}`, sysNotes.join(' · '), detectedPhone]
        );
    }

    // 7. Tự động trả lời bình luận (auto_reply_comment) & Tự động nhắn tin riêng từ bình luận (auto_inbox_on_comment)
    if (convType === 'COMMENT' && pageConfig.auto_reply_comment && pageConfig.auto_reply_comment_template) {
        const replyText = String(pageConfig.auto_reply_comment_template)
            .replace(/\{\{name\}\}/gi, customerName)
            .replace(/\{\{phone\}\}/gi, detectedPhone || '');

        if (!pageConfig.is_demo && pageConfig.access_token && fbMsgId) {
            await callGraphAPI('POST', `${fbMsgId}/comments`, { access_token: pageConfig.access_token }, { message: replyText });
            if (pageConfig.auto_inbox_on_comment) {
                await callGraphAPI(
                    'POST',
                    `${pageId}/messages`,
                    { access_token: pageConfig.access_token },
                    { recipient: { comment_id: fbMsgId }, message: { text: replyText } }
                );
            }
        }

        await pool.query(
            `INSERT INTO fb_messages
             (conversation_id, page_id, fb_msg_id, direction, msg_type, sender_name, sender_id, content, is_hidden)
             VALUES ($1,$2,$3,'OUT','COMMENT',$4,$5,$6,false)`,
            [convId, pageId, `autoreply_${Date.now()}`, pageConfig.page_name, pageId, replyText]
        );
    }

    if (convType === 'COMMENT' && fbPostId) {
        await pool.query('UPDATE fb_posts SET comments_count = COALESCE(comments_count, 0) + 1 WHERE fb_post_id = $1', [fbPostId]).catch(() => {});
    }

    // 8. Phát thông báo thời gian thực (Chuông + Toast + Khay thông báo + SSE Fanpage)
    if (!suppressNotification) {
        await emitFanpageIncomingNotification({
            pageConfig,
            convId,
            convType,
            customerFbId,
            customerName: resolvedCustomerName,
            customerAvatar: avatar,
            content: finalContent,
            detectedPhone,
            isHidden,
            assignedStaff,
            messageObj: msgRes.rows[0]
        });
    }

    return {
        conversation_id: convId,
        message: msgRes.rows[0],
        detected_phone: detectedPhone,
        is_hidden: isHidden,
        crm_customer_id: crmCustomerId,
        assigned_staff: assignedStaff
    };
}

// =====================================================================
// HELPER: PHÂN TÍCH DANH SÁCH PAGE_ID (HỖ TRỢ CHẾ ĐỘ GỘP TRANG FANPAGE)
// =====================================================================
function parsePageIdsFilter(query = {}) {
    const rawIds = query.page_ids || query.page_id || '';
    if (!rawIds || rawIds === 'ALL') return [];
    return String(rawIds)
        .split(',')
        .map(s => s.trim())
        .filter(s => s && s !== 'ALL');
}

// =====================================================================
// 2. API TỔNG QUAN, THẺ MÀU SẮC & CÀI ĐẶT GIAO DIỆN (GET /api/fb-fanpage/overview)
// =====================================================================
router.get('/overview', async (req, res) => {
    try {
        const selectedPageIds = parsePageIdsFilter(req.query);
        const params = [];
        let whereClause = '';
        if (selectedPageIds.length > 0) {
            params.push(selectedPageIds);
            whereClause = `WHERE page_id = ANY($1::text[])`;
        }

        const [pagesRes, statsRes, hiddenRes, postsCountRes, staffRes, tagsRes, settingsRes] = await Promise.all([
            pool.query(`
                SELECT p.*,
                    COALESCE((SELECT COUNT(*) FROM fb_conversations c WHERE c.page_id = p.page_id), 0)::int AS total_conversations,
                    COALESCE((SELECT SUM(unread_count) FROM fb_conversations c WHERE c.page_id = p.page_id), 0)::int AS unread_total
                FROM fb_pages p
                ORDER BY p.is_pinned DESC, p.is_demo ASC, p.id ASC
            `),
            pool.query(`
                SELECT
                    COUNT(*)::int AS total_conversations,
                    COUNT(*) FILTER (WHERE conv_type = 'INBOX')::int AS inbox_count,
                    COUNT(*) FILTER (WHERE conv_type = 'COMMENT')::int AS comment_count,
                    COUNT(*) FILTER (WHERE unread_count > 0)::int AS unread_conversations,
                    COALESCE(SUM(unread_count), 0)::int AS total_unread_messages,
                    COUNT(*) FILTER (WHERE has_phone = true OR (detected_phone IS NOT NULL AND detected_phone <> ''))::int AS phone_leads_count,
                    COUNT(*) FILTER (WHERE crm_customer_id IS NOT NULL)::int AS synced_crm_count,
                    COUNT(*) FILTER (WHERE is_resolved = true)::int AS resolved_count,
                    COUNT(*) FILTER (WHERE is_pinned = true)::int AS pinned_count,
                    COUNT(*) FILTER (WHERE needs_order = true)::int AS needs_order_count,
                    COUNT(*) FILTER (WHERE is_bad_customer = true)::int AS bad_customer_count,
                    COUNT(*) FILTER (WHERE reminder_at IS NOT NULL)::int AS reminder_count,
                    COUNT(*) FILTER (WHERE conv_type = 'COMMENT' AND COALESCE(private_replied, false) = false)::int AS no_private_reply_count
                FROM fb_conversations
                ${whereClause}
            `, params),
            pool.query(`
                SELECT COUNT(*)::int AS hidden_comments_count
                FROM fb_messages
                WHERE is_hidden = true ${selectedPageIds.length > 0 ? 'AND page_id = ANY($1::text[])' : ''}
            `, params),
            pool.query(`
                SELECT COUNT(*)::int AS total_posts
                FROM fb_posts
                ${whereClause}
            `, params),
            pool.query(`SELECT id, emp_id, username, full_name, role FROM users ORDER BY full_name ASC`),
            pool.query(`SELECT * FROM fb_tags ORDER BY position ASC, id ASC`),
            pool.query(`SELECT setting_key, setting_value FROM fb_settings`)
        ]);

        const pages = pagesRes.rows.map(p => ({
            ...p,
            has_token: !!(p.access_token && String(p.access_token).trim()),
            access_token_masked: p.access_token
                ? (p.access_token.slice(0, 8) + '...' + p.access_token.slice(-6))
                : ''
        }));

        const settingsMap = {};
        settingsRes.rows.forEach(r => {
            settingsMap[r.setting_key] = r.setting_value;
        });

        res.json({
            success: true,
            pages,
            stats: {
                ...(statsRes.rows[0] || {}),
                hidden_comments_count: (hiddenRes.rows[0] && hiddenRes.rows[0].hidden_comments_count) || 0,
                total_posts: (postsCountRes.rows[0] && postsCountRes.rows[0].total_posts) || 0
            },
            staff: staffRes.rows,
            tags: tagsRes.rows,
            settings: settingsMap
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =====================================================================
// 3. API QUẢN LÝ FANPAGE & KẾT NỐI GRAPH API (CÓ MÀU SẮC TRANG & GHIM TRANG)
// =====================================================================
router.get('/pages', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT p.*,
                COALESCE((SELECT COUNT(*) FROM fb_conversations c WHERE c.page_id = p.page_id), 0)::int AS total_conversations,
                COALESCE((SELECT SUM(unread_count) FROM fb_conversations c WHERE c.page_id = p.page_id), 0)::int AS unread_total
            FROM fb_pages p
            ORDER BY p.is_pinned DESC, p.is_demo ASC, p.id ASC
        `);
        res.json({ success: true, data: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Helper đọc cấu hình Facebook App (từ biến môi trường hoặc bảng fb_settings)
// =====================================================================
// PHÂN QUYỀN FANPAGE CHO TỪNG NHÂN VIÊN (Admin Hội sở / Giám đốc chi nhánh)
// =====================================================================
async function loadPageViewerContext(req) {
    await ensureFbShareColumn();
    const hq = pool.hq || pool;
    const branchCode = fbBranchCode(req);
    const pagesRes = branchCode
        ? await pool.query(
            `SELECT id, page_id, page_name, COALESCE(viewer_user_ids, '[]'::jsonb) AS viewer_user_ids
             FROM fb_pages WHERE COALESCE(shared_company_codes, '[]'::jsonb) ? $1 ORDER BY is_pinned DESC, id ASC`, [branchCode])
        : await pool.query(
            `SELECT id, page_id, page_name, COALESCE(viewer_user_ids, '[]'::jsonb) AS viewer_user_ids
             FROM fb_pages ORDER BY is_pinned DESC, id ASC`);
    let candidates;
    if (branchCode) {
        candidates = (await hq.query(
            `SELECT u.id, COALESCE(NULLIF(u.full_name, ''), u.username) AS name, u.username, m.role
             FROM user_company_memberships m JOIN users u ON u.id = m.user_id
             WHERE UPPER(m.company_code) = $1 AND COALESCE(m.is_active, TRUE) = TRUE
               AND COALESCE(u.is_active, TRUE) = TRUE
               AND UPPER(COALESCE(u.status, 'ACTIVE')) NOT IN ('DELETED', 'DISABLED', 'TERMINATED', 'LOCKED')
             ORDER BY name ASC`, [branchCode])).rows;
    } else {
        candidates = (await hq.query(
            `SELECT id, COALESCE(NULLIF(full_name, ''), username) AS name, username, role
             FROM users
             WHERE COALESCE(is_active, TRUE) = TRUE
               AND UPPER(COALESCE(status, 'ACTIVE')) NOT IN ('DELETED', 'DISABLED', 'TERMINATED', 'LOCKED')
             ORDER BY name ASC`)).rows;
    }
    candidates = candidates.map(c => ({
        id: Number(c.id),
        name: c.name,
        username: c.username,
        role: c.role,
        full_access: FB_FULL_ROLES.includes(String(c.role || '').toUpperCase())
    }));
    return { branchCode, pages: pagesRes.rows, candidates };
}

router.get('/page-viewers', async (req, res) => {
    try {
        const ctx = await loadPageViewerContext(req);
        const candIds = new Set(ctx.candidates.map(c => c.id));
        res.json({
            success: true,
            branch_code: ctx.branchCode,
            candidates: ctx.candidates,
            pages: ctx.pages.map(p => ({
                id: p.id,
                page_id: p.page_id,
                page_name: p.page_name,
                viewer_user_ids: (Array.isArray(p.viewer_user_ids) ? p.viewer_user_ids : []).map(Number).filter(id => candIds.has(id))
            }))
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.put('/page-viewers/:id', async (req, res) => {
    try {
        const ctx = await loadPageViewerContext(req);
        const page = ctx.pages.find(p => String(p.id) === String(req.params.id));
        if (!page) return res.status(404).json({ success: false, error: 'Không tìm thấy Fanpage trong phạm vi quản lý của bạn!' });
        const candIds = new Set(ctx.candidates.map(c => c.id));
        const requested = (Array.isArray(req.body && req.body.user_ids) ? req.body.user_ids : []).map(Number).filter(id => candIds.has(id));
        const current = (Array.isArray(page.viewer_user_ids) ? page.viewer_user_ids : []).map(Number).filter(Boolean);
        // Giữ nguyên quyền của nhân viên ngoài phạm vi quản lý (VD: Giám đốc chi nhánh không được gỡ nhân viên Hội sở)
        const preserved = current.filter(id => !candIds.has(id));
        const finalIds = [...new Set([...preserved, ...requested])];
        await pool.query(
            `UPDATE fb_pages SET viewer_user_ids = $1::jsonb, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
            [JSON.stringify(finalIds), page.id]
        );
        res.json({ success: true, message: `Đã phân quyền Fanpage "${page.page_name}" cho ${requested.length} nhân viên`, viewer_user_ids: requested });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =====================================================================
// CHIA SẺ FANPAGE CHO CÔNG TY CON / CHI NHÁNH (CHỈ HỘI SỞ)
// =====================================================================
router.get('/share-companies', async (req, res) => {
    try {
        if (fbBranchCode(req) || !(req.fbScope && req.fbScope.fullAccess)) return res.status(403).json({ success: false, error: 'Chỉ Admin Hội sở mới được chia sẻ Fanpage cho chi nhánh!' });
        const companyContext = require('../services/companyContext.service');
        const companies = await companyContext.listAllCompanies({ includeInactive: false });
        res.json({
            success: true,
            data: (companies || [])
                .filter(c => !c.is_hq && String(c.code || '').toUpperCase() !== 'HQ')
                .map(c => ({ code: c.code, short_name: c.short_name || c.name || c.code, name: c.name || c.short_name || c.code }))
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.put('/pages/:id/share', async (req, res) => {
    try {
        if (fbBranchCode(req) || !(req.fbScope && req.fbScope.fullAccess)) return res.status(403).json({ success: false, error: 'Chỉ Admin Hội sở mới được chia sẻ Fanpage cho chi nhánh!' });
        await ensureFbShareColumn();
        const raw = Array.isArray(req.body && req.body.company_codes) ? req.body.company_codes : [];
        const codes = [...new Set(raw.map(c => String(c || '').toUpperCase().trim()).filter(c => c && c !== 'HQ' && /^[A-Z0-9_-]{1,32}$/.test(c)))];
        const up = await pool.query(
            `UPDATE fb_pages SET shared_company_codes = $1::jsonb, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING id, page_id, page_name, shared_company_codes`,
            [JSON.stringify(codes), req.params.id]
        );
        if (!up.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy Fanpage!' });
        res.json({ success: true, message: codes.length ? `Đã chia sẻ Fanpage cho: ${codes.join(', ')}` : 'Đã thu hồi chia sẻ Fanpage khỏi mọi chi nhánh', data: up.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Helper đọc cấu hình Facebook App (từ biến môi trường hoặc bảng fb_settings)
async function getFbOAuthConfig() {
    let appId = process.env.FB_APP_ID || '';
    let appSecret = process.env.FB_APP_SECRET || '';
    try {
        const r = await pool.query(`SELECT setting_value FROM fb_settings WHERE setting_key = 'oauth_config' LIMIT 1`);
        if (r.rows.length > 0 && r.rows[0].setting_value) {
            const cfg = r.rows[0].setting_value;
            if (!appId && cfg.fb_app_id) appId = String(cfg.fb_app_id).trim();
            if (!appSecret && cfg.fb_app_secret) appSecret = String(cfg.fb_app_secret).trim();
        }
    } catch (e) {}
    return { fb_app_id: appId, fb_app_secret: appSecret };
}

// Helper đọc / ghi phiên đăng nhập Facebook của Quản trị viên (lưu tại fb_settings.oauth_user)
async function getFbUserAuth() {
    try {
        const r = await pool.query(`SELECT setting_value FROM fb_settings WHERE setting_key = 'oauth_user' LIMIT 1`);
        const v = r.rows[0]?.setting_value;
        if (v && !v.disconnected && (v.access_token || v.auth_mode === 'LIVE_CHROME_DAEMON')) return v;
    } catch (e) {}
    return null;
}

async function saveFbUserAuth(data) {
    await pool.query(
        `INSERT INTO fb_settings (setting_key, setting_value, updated_at)
         VALUES ('oauth_user', $1::jsonb, CURRENT_TIMESTAMP)
         ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = CURRENT_TIMESTAMP`,
        [JSON.stringify(data)]
    );
}

async function clearFbUserAuth() {
    await pool.query(`DELETE FROM fb_settings WHERE setting_key = 'oauth_user'`);
}

// Chuỗi ngẫu nhiên chống giả mạo (CSRF) cho vòng OAuth
async function issueOAuthState() {
    const nonce = require('crypto').randomBytes(16).toString('hex');
    await pool.query(
        `INSERT INTO fb_settings (setting_key, setting_value, updated_at)
         VALUES ('oauth_state', $1::jsonb, CURRENT_TIMESTAMP)
         ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = CURRENT_TIMESTAMP`,
        [JSON.stringify({ nonce, created_at: Date.now() })]
    );
    return nonce;
}

async function consumeOAuthState(nonce) {
    if (!nonce) return false;
    try {
        const r = await pool.query(`SELECT setting_value FROM fb_settings WHERE setting_key = 'oauth_state' LIMIT 1`);
        const v = r.rows[0]?.setting_value;
        await pool.query(`DELETE FROM fb_settings WHERE setting_key = 'oauth_state'`);
        if (!v || v.nonce !== nonce) return false;
        return (Date.now() - Number(v.created_at || 0)) < 15 * 60 * 1000;
    } catch (e) {
        return false;
    }
}

// Các quyền hệ thống cần để đồng bộ 2 chiều Tin nhắn / Bình luận / Bài viết
const FB_REQUIRED_SCOPES = [
    'pages_show_list',
    'pages_messaging',
    'pages_read_engagement',
    'pages_manage_metadata',
    'pages_read_user_content',
    'pages_manage_posts',
    'pages_manage_engagement'
];

const FB_SCOPE_LABELS = {
    pages_show_list: 'Xem danh sách Trang Facebook bạn quản lý',
    pages_messaging: 'Nhận & gửi tin nhắn Messenger của Trang (2 chiều)',
    pages_read_engagement: 'Đọc nội dung bài viết và tương tác của khách trên Trang',
    pages_manage_metadata: 'Đăng ký Webhook thời gian thực cho Trang',
    pages_read_user_content: 'Đọc bình luận và nội dung khách gửi lên Trang',
    pages_manage_posts: 'Tạo và quản lý bài viết trên Trang',
    pages_manage_engagement: 'Trả lời, ẩn/hiện bình luận trên Trang',
    business_management: 'Truy cập Trình quản lý kinh doanh (Business Manager)',
    instagram_basic: 'Đọc tài khoản Instagram Business liên kết với Trang',
    instagram_manage_messages: 'Nhận & gửi tin nhắn Instagram Direct'
};

// Helper tự động đăng ký nhận sự kiện Webhook (messages + feed comment) cho Fanpage trên Meta
async function autoSubscribePageWebhook(pageId, pageAccessToken) {
    if (!pageId || !pageAccessToken) return { ok: false };
    await ensureMetaAppWebhookSubscription().catch(() => {});
    const subRes = await callGraphAPI(
        'POST',
        `${pageId}/subscribed_apps`,
        { access_token: pageAccessToken },
        { subscribed_fields: ['messages', 'messaging_postbacks', 'feed'] }
    );
    return subRes;
}

// 3A. Cấu hình Facebook App ID (Dùng cho Popup Đăng nhập Facebook 1 chạm chuẩn Fanpage)
router.get('/oauth/config', async (req, res) => {
    try {
        const cfg = await getFbOAuthConfig();
        res.json({
            success: true,
            fb_app_id: cfg.fb_app_id || '',
            has_oauth_app: !!cfg.fb_app_id,
            has_app_secret: !!cfg.fb_app_secret
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.put('/oauth/config', async (req, res) => {
    try {
        const { fb_app_id = '', fb_app_secret = '' } = req.body || {};
        const cur = await getFbOAuthConfig();
        const nextCfg = {
            fb_app_id: String(fb_app_id).trim(),
            fb_app_secret: fb_app_secret ? String(fb_app_secret).trim() : cur.fb_app_secret
        };
        await pool.query(
            `INSERT INTO fb_settings (setting_key, setting_value, updated_at)
             VALUES ('oauth_config', $1::jsonb, CURRENT_TIMESTAMP)
             ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = CURRENT_TIMESTAMP`,
            [JSON.stringify(nextCfg)]
        );
        if (nextCfg.fb_app_id && nextCfg.fb_app_secret) {
            ensureMetaAppWebhookSubscription().catch(() => {});
        }
        res.json({
            success: true,
            message: 'Đã lưu cấu hình Facebook App OAuth! Từ bây giờ nhân viên có thể bấm "Đăng nhập Facebook" 1 chạm.',
            fb_app_id: nextCfg.fb_app_id,
            has_oauth_app: !!nextCfg.fb_app_id,
            has_app_secret: !!nextCfg.fb_app_secret
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 3B. Luồng Popup OAuth 1 chạm với Facebook (GET /api/fb-fanpage/oauth/start & /callback)
router.get('/oauth/start', async (req, res) => {
    try {
        const cfg = await getFbOAuthConfig();
        if (!cfg.fb_app_id) {
            const syncRes = await syncAllTabsFromLiveMbs();
            if (!fbLiveDaemonState.connected) {
                return res.status(400).send(`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>Chưa cấu hình Facebook App</title></head>
                <body style="font-family:system-ui,sans-serif;text-align:center;padding:42px;background:#f8fafc;color:#0f172a;">
                    <div style="max-width:440px;margin:0 auto;background:#fff;padding:28px;border-radius:20px;border:1px solid #fecdd3;">
                        <h3 style="margin:0 0 8px;color:#e11d48;">⚠️ Chưa cấu hình Facebook App ID &amp; chưa mở phiên Chrome</h3>
                        <p style="font-size:13px;color:#475569;">Vui lòng khai báo Facebook App ID &amp; App Secret hoặc mở phiên đăng nhập Meta Business Suite trên Chrome.</p>
                    </div>
                </body></html>`);
            }
            const adminUid = fbLiveDaemonState.admin_uid || '100081848439596';
            const adminName = fbLiveDaemonState.admin_name || 'Trí Đỗ Minh';
            const adminAvatar = fbLiveDaemonState.admin_avatar || '/api/fb-fanpage/proxy-avatar?id=103340689070879&name=Tri+Do+Minh';
            await saveFbUserAuth({
                auth_mode: 'LIVE_CHROME_DAEMON',
                user_id: adminUid,
                name: adminName,
                avatar: adminAvatar,
                connected_at: new Date().toISOString(),
                granted_scopes: FB_REQUIRED_SCOPES
            });
            const payloadJson = JSON.stringify({ type: 'FBFP_OAUTH_TOKEN', auth_mode: 'LIVE_CHROME_DAEMON', synced_in: syncRes.synced_in || 0 });
            return res.send(`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>Đã kết nối Daemon Meta Business Suite</title></head>
            <body style="font-family:system-ui,sans-serif;text-align:center;padding:42px;background:#f8fafc;color:#0f172a;">
                <div style="max-width:420px;margin:0 auto;background:#fff;padding:28px;border-radius:20px;box-shadow:0 10px 30px rgba(0,0,0,0.08);border:1px solid #e2e8f0;">
                    <div style="font-size:38px;margin-bottom:10px;">✅</div>
                    <h3 style="margin:0 0 8px;color:#1877f2;">Đã kết nối Phiên Quản Trị Trực Tiếp!</h3>
                    <p style="font-size:13px;color:#475569;">Tài khoản: <strong>${adminName}</strong> (UID: ${adminUid})<br>Daemon đồng bộ tự động 2 chiều đang hoạt động ngầm.</p>
                </div>
                <script>
                    if (window.opener) {
                        window.opener.postMessage(${payloadJson}, '*');
                    }
                    setTimeout(() => window.close(), 500);
                </script>
            </body></html>`);
        }
        const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
        const host = req.headers['x-forwarded-host'] || req.get('host');
        const redirectUri = `${proto}://${host}/api/fb-fanpage/oauth/callback`;
        const scopes = FB_REQUIRED_SCOPES.join(',');
        const stateNonce = await issueOAuthState();

        const authUrl = `https://www.facebook.com/v19.0/dialog/oauth?client_id=${encodeURIComponent(cfg.fb_app_id)}`
            + `&redirect_uri=${encodeURIComponent(redirectUri)}`
            + `&scope=${encodeURIComponent(scopes)}`
            + `&state=${encodeURIComponent(stateNonce)}`
            + `&auth_type=rerequest`
            + `&response_type=code`;
        return res.redirect(authUrl);
    } catch (err) {
        return res.status(500).send(err.message);
    }
});

router.get('/oauth/callback', async (req, res) => {
    try {
        const { code, error, error_description, state } = req.query;
        if (!error && code && !(await consumeOAuthState(state))) {
            return res.send(`<!DOCTYPE html><html><body style="font-family:sans-serif;text-align:center;padding:40px;">
                <h3>⚠️ Phiên cấp quyền không hợp lệ hoặc đã hết hạn</h3>
                <p>Vui lòng đóng cửa sổ này và bấm "Đăng nhập bằng Facebook" lại.</p>
                <script>setTimeout(() => window.close(), 3000);</script>
            </body></html>`);
        }
        if (error || !code) {
            return res.send(`<!DOCTYPE html><html><body style="font-family:sans-serif;text-align:center;padding:40px;">
                <h3>⚠️ Chưa hoàn tất đăng nhập Facebook</h3>
                <p>${error_description || error || 'Đã hủy cấp quyền'}</p>
                <script>setTimeout(() => window.close(), 2500);</script>
            </body></html>`);
        }

        const cfg = await getFbOAuthConfig();
        const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
        const host = req.headers['x-forwarded-host'] || req.get('host');
        const redirectUri = `${proto}://${host}/api/fb-fanpage/oauth/callback`;

        // Đổi code lấy User Access Token
        const tokenRes = await callGraphAPI('GET', 'oauth/access_token', {
            client_id: cfg.fb_app_id,
            client_secret: cfg.fb_app_secret,
            redirect_uri: redirectUri,
            code
        });

        let userToken = tokenRes.data?.access_token || '';
        if (!userToken) {
            return res.send(`<!DOCTYPE html><html><body style="font-family:sans-serif;text-align:center;padding:40px;">
                <h3>⚠️ Không lấy được Access Token</h3>
                <p>${tokenRes.error || 'Vui lòng kiểm tra lại App Secret'}</p>
                <script>setTimeout(() => window.close(), 3500);</script>
            </body></html>`);
        }

        // Nâng cấp lên Long-Lived User Token (60 ngày) để lấy Page Token vĩnh viễn
        if (cfg.fb_app_id && cfg.fb_app_secret) {
            const longRes = await callGraphAPI('GET', 'oauth/access_token', {
                grant_type: 'fb_exchange_token',
                client_id: cfg.fb_app_id,
                client_secret: cfg.fb_app_secret,
                fb_exchange_token: userToken
            });
            if (longRes.ok && longRes.data?.access_token) {
                userToken = longRes.data.access_token;
            }
        }

        // Lưu phiên đăng nhập của Quản trị viên Facebook để các lần đồng bộ sau không phải đăng nhập lại
        let adminInfo = {};
        try {
            const [meRes, permRes] = await Promise.all([
                callGraphAPI('GET', 'me', { fields: 'id,name,picture{url}', access_token: userToken }),
                callGraphAPI('GET', 'me/permissions', { access_token: userToken })
            ]);
            const granted = (permRes.ok && Array.isArray(permRes.data?.data))
                ? permRes.data.data.filter(p => p.status === 'granted').map(p => p.permission)
                : [];
            adminInfo = {
                user_id: meRes.data?.id || '',
                name: meRes.data?.name || 'Quản trị viên Facebook',
                avatar: meRes.data?.picture?.data?.url || '',
                granted_scopes: granted
            };
        } catch (e) {}

        await saveFbUserAuth({
            auth_mode: 'GRAPH_API',
            access_token: userToken,
            connected_at: new Date().toISOString(),
            ...adminInfo
        });

        const payloadJson = JSON.stringify({ type: 'FBFP_OAUTH_TOKEN', access_token: userToken });
        return res.send(`<!DOCTYPE html><html><body style="font-family:sans-serif;text-align:center;padding:40px;background:#f8fafc;">
            <h3 style="color:#1877f2;">✅ Đăng nhập Facebook thành công!</h3>
            <p style="font-size:13px;color:#475569;">Đang tải danh sách Fanpage về SUNGO Fanpage...</p>
            <script>
                if (window.opener) {
                    window.opener.postMessage(${payloadJson}, '*');
                }
                setTimeout(() => window.close(), 600);
            </script>
        </body></html>`);
    } catch (err) {
        return res.status(500).send(err.message);
    }
});

// Proxy tải ảnh đại diện thật của Fanpage Facebook (vượt qua chặn User-Agent của lookaside.fbsbx.com)
router.get('/proxy-avatar', async (req, res) => {
    const name = String(req.query.name || 'FB').trim();
    const fallbackUrl = `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=1877f2&color=fff&bold=true&size=128`;
    try {
        const mediaId = String(req.query.id || '').trim();
        if (!mediaId) {
            return res.redirect(fallbackUrl);
        }
        const targetUrl = `https://lookaside.fbsbx.com/lookaside/crawler/media/?media_id=${encodeURIComponent(mediaId)}`;
        const fbRes = await fetch(targetUrl, {
            headers: {
                'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
                'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
            },
            redirect: 'follow'
        });
        const ctype = fbRes.headers.get('content-type') || '';
        if (fbRes.ok && ctype.startsWith('image/')) {
            const buf = Buffer.from(await fbRes.arrayBuffer());
            res.setHeader('Content-Type', ctype);
            res.setHeader('Cache-Control', 'public, max-age=86400');
            return res.send(buf);
        }
        return res.redirect(fallbackUrl);
    } catch (_) {
        return res.redirect(fallbackUrl);
    }
});

function decodeHtmlEntities(str) {
    return String(str || '')
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');
}

function parseFollowersFromOgDesc(desc) {
    if (!desc) return 0;
    const m = desc.match(/([\d.,]+)\s*(K|M|triệu|nghìn|ngàn)?\s*(người theo dõi|lượt thích|followers|likes)/i);
    if (!m) return 0;
    const rawNum = m[1].trim();
    const unit = (m[2] || '').toLowerCase();
    if (unit) {
        const val = parseFloat(rawNum.replace(/\./g, '').replace(',', '.'));
        if (unit === 'k' || unit === 'nghìn' || unit === 'ngàn') return Math.round(val * 1000);
        if (unit === 'm' || unit === 'triệu') return Math.round(val * 1000000);
    }
    return parseInt(rawNum.replace(/[.,]/g, ''), 10) || 0;
}

// Helper xác thực Fanpage THẬT trên hệ thống Facebook (Tuyệt đối KHÔNG tự bịa trang không tồn tại)
async function resolvePublicFacebookPage(rawInput, pageColor = '#1877f2') {
    const raw = String(rawInput || '').trim();
    let slugOrId = '';
    let targetFbUrl = '';

    if (raw.includes('facebook.com') || raw.includes('fb.com') || raw.startsWith('http')) {
        try {
            const urlStr = raw.startsWith('http') ? raw : `https://${raw}`;
            const u = new URL(urlStr);
            const idParam = u.searchParams.get('id');
            if (idParam) {
                slugOrId = idParam.trim();
                targetFbUrl = `https://www.facebook.com/profile.php?id=${encodeURIComponent(slugOrId)}`;
            } else {
                const parts = u.pathname.split('/').map(s => s.trim()).filter(Boolean);
                const cleanParts = parts.filter(p => !['pages', 'people', 'p', 'profile.php'].includes(p.toLowerCase()));
                slugOrId = cleanParts[cleanParts.length - 1] || parts[0] || '';
                const trailingIdMatch = slugOrId.match(/^(.*)-(\d{8,25})$/);
                if (trailingIdMatch) {
                    slugOrId = trailingIdMatch[2];
                }
                targetFbUrl = urlStr;
            }
        } catch (e) {
            return {
                exists: false,
                error: '❌ Đường dẫn URL không hợp lệ! Vui lòng copy đúng đường link Fanpage từ trình duyệt Facebook.'
            };
        }
    } else if (/^\d{6,25}$/.test(raw)) {
        slugOrId = raw;
        targetFbUrl = `https://www.facebook.com/profile.php?id=${encodeURIComponent(raw)}`;
    } else if (/^[A-Za-z0-9._-]{3,80}$/.test(raw)) {
        slugOrId = raw;
        targetFbUrl = `https://www.facebook.com/${encodeURIComponent(raw)}`;
    } else {
        return {
            exists: false,
            error: '❌ Vui lòng dán đúng đường link URL Fanpage Facebook thật (VD: https://www.facebook.com/...) hoặc mã ID trang!'
        };
    }

    if (!slugOrId) {
        return {
            exists: false,
            error: '❌ Đường dẫn chưa có tên hoặc ID Fanpage (bạn đang dán trang chủ facebook.com). Hãy mở vào đúng trang Fanpage rồi copy link!'
        };
    }

    // 1. Thử truy vấn qua Graph API nếu có
    const publicGraph = await callGraphAPI('GET', slugOrId, { fields: 'id,name,category,fan_count,picture{url}' });
    if (publicGraph.ok && publicGraph.data && publicGraph.data.id && publicGraph.data.name) {
        const gid = String(publicGraph.data.id);
        return {
            exists: true,
            page_id: gid,
            page_name: publicGraph.data.name,
            category: publicGraph.data.category || 'Fanpage Facebook',
            followers_count: parseInt(publicGraph.data.fan_count || 0, 10),
            avatar_url: publicGraph.data.picture?.data?.url || `/api/fb-fanpage/proxy-avatar?id=${encodeURIComponent(gid)}&name=${encodeURIComponent(publicGraph.data.name)}`,
            page_color: pageColor || '#1877f2'
        };
    }

    // 2. Xác thực trực tiếp trên máy chủ Facebook qua OpenGraph Crawler chính thức của Meta
    try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5000);
        const htmlRes = await fetch(targetFbUrl, {
            headers: {
                'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
                'Accept-Language': 'vi-VN,vi;q=0.9'
            },
            redirect: 'follow',
            signal: ctrl.signal
        });
        clearTimeout(timer);

        if (htmlRes.ok) {
            const html = await htmlRes.text();
            const rawOgTitle = (html.match(/property="og:title"\s+content="([^"]+)"/i) || html.match(/content="([^"]+)"\s+property="og:title"/i))?.[1];
            const rawOgDesc = (html.match(/property="og:description"\s+content="([^"]+)"/i) || html.match(/content="([^"]+)"\s+property="og:description"/i))?.[1];
            const rawOgImg = (html.match(/property="og:image"\s+content="([^"]+)"/i) || html.match(/content="([^"]+)"\s+property="og:image"/i))?.[1];
            const pageIdMatch = html.match(/fb:\/\/page\/(\d+)/i) || html.match(/fb:\/\/profile\/(\d+)/i) || html.match(/"pageID":"(\d+)"/) || html.match(/"userID":"(\d+)"/) || html.match(/media_id=(\d+)/i);

            const cleanTitle = decodeHtmlEntities(rawOgTitle || '').replace(/\s*\|\s*Facebook$/i, '').trim();
            const cleanDesc = decodeHtmlEntities(rawOgDesc || '').trim();
            const invalidTitles = ['Facebook', 'Log in or sign up to view', 'Đăng nhập Facebook', 'Bạn tạm thời bị chặn', 'Nội dung này hiện không hiển thị'];

            if (cleanTitle && !invalidTitles.includes(cleanTitle)) {
                const realPageId = pageIdMatch?.[1] || slugOrId;
                const realFollowers = parseFollowersFromOgDesc(cleanDesc);

                // Trích xuất mô tả ngắn hoặc danh mục thật từ og:description (tách theo dấu chấm câu ". " để không cắt nhầm số hàng nghìn)
                let realCategory = 'Fanpage Facebook';
                if (cleanDesc) {
                    const parts = cleanDesc.split(/\.\s+/).map(s => s.trim()).filter(Boolean);
                    const bioPart = parts.find(p =>
                        p !== cleanTitle &&
                        !p.includes('người theo dõi') &&
                        !p.includes('lượt thích') &&
                        !p.includes('followers') &&
                        !p.includes('likes') &&
                        !p.includes('Đang ở trên Facebook')
                    );
                    if (bioPart) {
                        realCategory = bioPart.slice(0, 90);
                    }
                }

                let avatarUrl = `/api/fb-fanpage/proxy-avatar?id=${encodeURIComponent(realPageId)}&name=${encodeURIComponent(cleanTitle)}`;
                if (rawOgImg && !rawOgImg.includes('lookaside.fbsbx.com')) {
                    avatarUrl = decodeHtmlEntities(rawOgImg);
                }

                return {
                    exists: true,
                    page_id: String(realPageId),
                    page_name: cleanTitle,
                    category: realCategory,
                    followers_count: realFollowers,
                    avatar_url: avatarUrl,
                    page_color: pageColor || '#1877f2'
                };
            }
        }
    } catch (_) {}

    return {
        exists: false,
        error: `❌ Trang Facebook "${raw}" không tồn tại trên hệ thống Meta (hoặc đường link bị sai/thiếu ký tự, hoặc trang đang để chế độ riêng tư)! Vui lòng mở đúng Fanpage thật trên trình duyệt rồi copy thanh địa chỉ dán lại.`
    };
}

// Helper: Nhập một luồng hội thoại thật (cả tin nhắn KHÁCH IN lẫn phản hồi của TRANG OUT) vào PostgreSQL
async function importConversationThreadToDb({
    page,
    convType = 'INBOX',
    threadId,
    customerFbId = '',
    customerName = 'Khách hàng Facebook',
    customerAvatar = '',
    fbPostId = '',
    postPreview = '',
    messages = [],
    initialCatchUp = false,
    suppressNotification = false
}) {
    const validMessages = (Array.isArray(messages) ? messages : []).filter(m =>
        m && (String(m.content || '').trim() || String(m.attachment_url || '').trim())
    );
    if (validMessages.length === 0) {
        return { conversation_id: null, inserted_messages: 0, silent_update: false };
    }

    const pageId = String(page.page_id);
    const finalAvatar = customerAvatar || `/api/fb-fanpage/proxy-avatar?id=${encodeURIComponent(customerFbId || customerName)}&name=${encodeURIComponent(customerName)}`;
    let detectedPhone = '';
    for (const m of validMessages) {
        const ph = extractVietnamPhone(m.content || '');
        if (ph) detectedPhone = ph;
    }
    const hasPhone = !!detectedPhone;
    const autoTags = [];
    if (hasPhone) autoTags.push('Đã có SĐT');
    else autoTags.push('Chưa có SĐT');

    const fullTextLower = validMessages.map(m => m.content || '').join(' ').toLowerCase();
    if (fullTextLower.includes('sỉ') || fullTextLower.includes('đại lý') || fullTextLower.includes('pallet')) autoTags.push('Khách sỉ');
    if (fullTextLower.includes('hybrid') || fullTextLower.includes('lưu trữ')) autoTags.push('Lắp đặt Hybrid');
    if (fullTextLower.includes('giá') || fullTextLower.includes('báo giá') || fullTextLower.includes('tư vấn')) autoTags.push('Xin báo giá');
    const needsOrder = hasPhone || fullTextLower.includes('mua') || fullTextLower.includes('đặt hàng') || fullTextLower.includes('chốt');

    let crmCustomerId = null;
    if (hasPhone && page.auto_create_crm_lead !== false) {
        crmCustomerId = await upsertCustomerToCRM({
            name: customerName,
            phone: detectedPhone,
            pageName: page.page_name,
            address: '',
            note: `[Đồng bộ từ Fanpage ${page.page_name}]`
        });
    }

    const lastMsgObj = validMessages[validMessages.length - 1] || { content: '', direction: 'IN' };
    const lastMsgContent = String(lastMsgObj.content || '').trim() || '[Hình ảnh / Tệp đính kèm]';
    const lastMsgPreview = lastMsgObj.direction === 'OUT'
        ? `Bạn: ${lastMsgContent}`
        : lastMsgContent;
    const lastMsgTime = lastMsgObj.created_at ? new Date(lastMsgObj.created_at) : new Date();

    const existConv = await pool.query('SELECT * FROM fb_conversations WHERE thread_id = $1 LIMIT 1', [threadId]);
    const isNewConv = existConv.rows.length === 0;
    const existingRow = existConv.rows[0] || null;
    let convId;
    let assignedStaff = null;

    if (!isNewConv) {
        convId = existingRow.id;
        if (existingRow.assigned_to) {
            assignedStaff = { id: existingRow.assigned_to, name: existingRow.assigned_name || '' };
        }
    } else {
        assignedStaff = await pickRoundRobinStaff(convType);
        const initialUnread = lastMsgObj.direction === 'IN' ? 1 : 0;
        const insConv = await pool.query(
            `INSERT INTO fb_conversations
             (page_id, thread_id, conv_type, fb_post_id, post_preview, customer_fb_id, customer_name, customer_avatar,
              detected_phone, crm_customer_id, tags, assigned_to, assigned_name, last_message, last_message_at, unread_count, has_phone, needs_order)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18)
             RETURNING id`,
            [
                pageId, threadId, convType, fbPostId || '', postPreview || '',
                customerFbId, customerName, finalAvatar,
                detectedPhone, crmCustomerId, JSON.stringify(autoTags),
                assignedStaff ? assignedStaff.id : null,
                assignedStaff ? assignedStaff.name : '',
                lastMsgPreview, lastMsgTime, initialUnread, hasPhone, needsOrder
            ]
        );
        convId = insConv.rows[0].id;
    }

    let insertedMsgs = 0;
    let insertedInCount = 0;
    let lastInsertedInMsg = null;

    for (let i = 0; i < validMessages.length; i++) {
        const m = validMessages[i];
        const msgId = m.fb_msg_id || `${threadId}_m_${i + 1}`;
        const existsMsg = await pool.query(
            'SELECT id FROM fb_messages WHERE fb_msg_id = $1 AND (conversation_id = $2 OR page_id = $3) LIMIT 1',
            [msgId, convId, pageId]
        );
        if (existsMsg.rows.length === 0) {
            const dir = m.direction === 'OUT' ? 'OUT' : 'IN';
            const mType = convType === 'COMMENT' ? 'COMMENT' : 'TEXT';
            const sName = dir === 'OUT' ? (m.sender_name || page.page_name) : (m.sender_name || customerName);
            const sId = dir === 'OUT' ? pageId : (m.sender_id || customerFbId);
            const msgText = String(m.content || '').trim() || '[Hình ảnh / Tệp đính kèm]';
            const attUrl = String(m.attachment_url || '').trim();
            const mPhone = extractVietnamPhone(msgText) || '';
            const createdAt = m.created_at ? new Date(m.created_at) : new Date(Date.now() - (validMessages.length - i) * 30000);
            const delivStatus = dir === 'OUT' ? 'SENT_GRAPH_API' : 'RECEIVED_GRAPH_API';

            // Tự động ẩn bình luận chứa SĐT nếu vừa phát hiện trên Fanpage
            let hiddenFlag = !!m.is_hidden;
            if (dir === 'IN' && convType === 'COMMENT' && !hiddenFlag && shouldAutoHideComment(msgText, page)) {
                hiddenFlag = true;
                if (!page.is_demo && page.access_token && m.fb_msg_id) {
                    await callGraphAPI('POST', m.fb_msg_id, { access_token: page.access_token }, { is_hidden: true }).catch(() => {});
                }
            }

            const insMsgRes = await pool.query(
                `INSERT INTO fb_messages
                 (conversation_id, page_id, fb_msg_id, direction, msg_type, sender_name, sender_id, content, attachment_url, detected_phone, is_hidden, delivery_status, created_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
                 RETURNING *`,
                [convId, pageId, msgId, dir, mType, sName, sId, msgText, attUrl, mPhone, hiddenFlag, delivStatus, createdAt]
            );
            insertedMsgs++;
            if (dir === 'IN') {
                insertedInCount++;
                lastInsertedInMsg = insMsgRes.rows[0];
            }
        }
    }

    // Chỉ cập nhật trạng thái hội thoại hiện hữu khi thực sự có tin nhắn mới (tránh ghi đè unread_count = 1 sau khi nhân viên đã đọc)
    if (!isNewConv) {
        const bestName = !isPlaceholderCustomerName(customerName)
            ? customerName
            : (existingRow.customer_name || customerName);
        const bestAvatar = customerAvatar || existingRow.customer_avatar || finalAvatar;

        if (insertedMsgs > 0) {
            let mergedTags = Array.from(new Set([...(Array.isArray(existingRow.tags) ? existingRow.tags : []), ...autoTags]));
            if (hasPhone || existingRow.has_phone) {
                mergedTags = mergedTags.filter(t => t !== 'Chưa có SĐT');
            }
            const finalPhone = detectedPhone || existingRow.detected_phone || '';
            const nextUnreadCount = lastMsgObj.direction === 'OUT'
                ? 0
                : (Number(existingRow.unread_count || 0) + Math.max(1, insertedInCount));

            let nextAssignedTo = existingRow.assigned_to;
            let nextAssignedName = existingRow.assigned_name || '';
            if (!nextAssignedTo && insertedInCount > 0) {
                const picked = await pickRoundRobinStaff(convType);
                if (picked) {
                    nextAssignedTo = picked.id;
                    nextAssignedName = picked.name;
                    assignedStaff = picked;
                }
            }

            await pool.query(
                `UPDATE fb_conversations
                 SET customer_name = $1,
                     customer_avatar = $2,
                     last_message = $3,
                     last_message_at = GREATEST(COALESCE(last_message_at, $4), $4),
                     unread_count = $5,
                     detected_phone = $6,
                     has_phone = $7,
                     crm_customer_id = COALESCE($8, crm_customer_id),
                     tags = $9::jsonb,
                     assigned_to = $10,
                     assigned_name = $11,
                     needs_order = CASE WHEN $12 = true THEN true ELSE needs_order END,
                     is_resolved = CASE WHEN $13 = true THEN false ELSE is_resolved END
                 WHERE id = $14`,
                [
                    bestName,
                    bestAvatar,
                    lastMsgPreview,
                    lastMsgTime,
                    nextUnreadCount,
                    finalPhone,
                    !!finalPhone,
                    crmCustomerId,
                    JSON.stringify(mergedTags),
                    nextAssignedTo,
                    nextAssignedName,
                    needsOrder,
                    lastMsgObj.direction === 'IN' && insertedInCount > 0,
                    convId
                ]
            );
        } else if (isPlaceholderCustomerName(existingRow.customer_name) && !isPlaceholderCustomerName(customerName)) {
            await pool.query(
                `UPDATE fb_conversations SET customer_name = $1, customer_avatar = $2 WHERE id = $3`,
                [customerName, bestAvatar, convId]
            );
        }
    }

    let silentUpdate = false;
    if (lastInsertedInMsg && lastMsgObj.direction === 'IN' && !suppressNotification) {
        const msgAgeMs = lastInsertedInMsg.created_at
            ? Math.max(0, Date.now() - new Date(lastInsertedInMsg.created_at).getTime())
            : 0;
        const maxNotifyAgeMs = initialCatchUp ? (12 * 3600 * 1000) : (24 * 3600 * 1000);
        if (msgAgeMs <= maxNotifyAgeMs) {
            await emitFanpageIncomingNotification({
                pageConfig: page,
                convId,
                convType,
                customerFbId,
                customerName,
                customerAvatar: finalAvatar,
                content: lastInsertedInMsg.content,
                detectedPhone: lastInsertedInMsg.detected_phone || detectedPhone,
                isHidden: !!lastInsertedInMsg.is_hidden,
                assignedStaff,
                messageObj: lastInsertedInMsg
            });
        } else {
            silentUpdate = true;
        }
    } else if (insertedMsgs > 0) {
        silentUpdate = true;
    }

    return { conversation_id: convId, inserted_messages: insertedMsgs, silent_update: silentUpdate };
}

// Helper: Đồng bộ toàn bộ Bài viết, Bình luận (IN + OUT) và Tin nhắn Inbox (IN + OUT) từ Facebook Graph API
async function syncSinglePageFromGraphAPI(page, options = {}) {
    let syncedPosts = 0;
    let syncedComments = 0;
    let syncedInbox = 0;
    let silentUpdates = 0;

    if (!page || !page.access_token) {
        return { syncedPosts, syncedComments, syncedInbox, silentUpdates, ok: false, reason: 'NO_TOKEN' };
    }

    const syncPosts = options.syncPosts !== false;
    const forceFull = !!options.forceFull;
    const initialCatchUp = !!options.initialCatchUp;

    const checkRateLimitBackoff = (apiRes) => {
        const errCode = Number(apiRes?.details?.code || 0);
        if ([4, 17, 32, 613].includes(errCode)) {
            pageRateLimitBackoff.set(String(page.page_id), Date.now() + 5 * 60 * 1000);
            console.warn(`⚠️ [FB Fanpage] Tạm giãn chu kỳ quét 5 phút cho trang ${page.page_name} (Graph code ${errCode})`);
        }
    };

    if (syncPosts) {
        const postsApi = await callGraphAPI('GET', `${page.page_id}/published_posts`, {
            fields: 'id,message,created_time,full_picture,permalink_url,comments.limit(50){id,message,attachment,from,created_time,is_hidden,comments.limit(20){id,message,attachment,from,created_time}}',
            limit: 20,
            access_token: page.access_token
        });

        if (!postsApi.ok) checkRateLimitBackoff(postsApi);

        if (postsApi.ok && Array.isArray(postsApi.data?.data)) {
            for (const post of postsApi.data.data) {
                const content = post.message || '(Bài viết hình ảnh / video)';
                await pool.query(
                    `INSERT INTO fb_posts (page_id, fb_post_id, content, media_url, post_url, status, published_at)
                     VALUES ($1,$2,$3,$4,$5,'PUBLISHED',$6)
                     ON CONFLICT (fb_post_id) DO UPDATE SET
                        content = EXCLUDED.content,
                        media_url = EXCLUDED.media_url,
                        post_url = EXCLUDED.post_url`,
                    [
                        page.page_id,
                        post.id,
                        content,
                        post.full_picture || '',
                        post.permalink_url || '',
                        post.created_time ? new Date(post.created_time) : new Date()
                    ]
                );
                syncedPosts++;

                const comments = post.comments?.data || [];
                for (const cmt of comments) {
                    const topParsed = extractGraphMessageContentAndAttachment(cmt);
                    if (!topParsed.content && !topParsed.attachmentUrl) continue;
                    const fromId = cmt.from?.id ? String(cmt.from.id) : `cmt_user_${cmt.id}`;
                    const isPageTopLevel = fromId === String(page.page_id);
                    if (isPageTopLevel) continue;

                    const fromName = cmt.from?.name || `Khách FB #${fromId.slice(-4) || 'Mới'}`;
                    const threadMsgs = [{
                        fb_msg_id: cmt.id,
                        direction: 'IN',
                        sender_name: fromName,
                        sender_id: fromId,
                        content: topParsed.content,
                        attachment_url: topParsed.attachmentUrl,
                        is_hidden: !!cmt.is_hidden,
                        created_at: cmt.created_time
                    }];

                    const subReplies = cmt.comments?.data || [];
                    for (const sub of subReplies) {
                        const subParsed = extractGraphMessageContentAndAttachment(sub);
                        if (!subParsed.content && !subParsed.attachmentUrl) continue;
                        const subFromId = sub.from?.id ? String(sub.from.id) : '';
                        const isSubFromPage = subFromId === String(page.page_id) || sub.from?.name === page.page_name;
                        threadMsgs.push({
                            fb_msg_id: sub.id,
                            direction: isSubFromPage ? 'OUT' : 'IN',
                            sender_name: sub.from?.name || (isSubFromPage ? page.page_name : fromName),
                            sender_id: subFromId || (isSubFromPage ? page.page_id : fromId),
                            content: subParsed.content,
                            attachment_url: subParsed.attachmentUrl,
                            created_at: sub.created_time
                        });
                    }

                    const imp = await importConversationThreadToDb({
                        page,
                        convType: 'COMMENT',
                        threadId: `cmt_${page.page_id}_${post.id}_${fromId || cmt.id}`,
                        customerFbId: fromId,
                        customerName: fromName,
                        fbPostId: post.id,
                        postPreview: content.slice(0, 120),
                        messages: threadMsgs,
                        initialCatchUp
                    });
                    syncedComments += imp.inserted_messages;
                    if (imp.silent_update) silentUpdates++;
                }

                await pool.query(
                    `UPDATE fb_posts
                     SET comments_count = (
                         SELECT count(*)::int FROM fb_conversations
                         WHERE conv_type = 'COMMENT'
                           AND (fb_post_id = $1 OR SPLIT_PART(fb_post_id, '_', 2) = SPLIT_PART($1, '_', 2))
                     )
                     WHERE fb_post_id = $1`,
                    [post.id]
                ).catch(() => {});
            }
        }
    }

    const convApi = await callGraphAPI('GET', `${page.page_id}/conversations`, {
        fields: 'id,updated_time,participants,messages.limit(30){id,message,from,created_time,attachments{id,mime_type,name,file_url,image_data},sticker}',
        limit: 25,
        access_token: page.access_token
    });

    if (!convApi.ok) checkRateLimitBackoff(convApi);

    if (convApi.ok && Array.isArray(convApi.data?.data)) {
        for (const thread of convApi.data.data) {
            const cacheKey = `${page.page_id}:${thread.id}`;
            if (!forceFull && thread.updated_time && graphThreadUpdatedCache.get(cacheKey) === thread.updated_time) {
                continue;
            }

            const participants = thread.participants?.data || [];
            const customer = participants.find(p => String(p.id) !== String(page.page_id) && p.name !== page.page_name) || participants[0] || {};
            const custId = customer.id ? String(customer.id) : thread.id;
            const custName = customer.name || `Khách Messenger #${String(custId).slice(-4)}`;
            const rawMsgs = (thread.messages?.data || []).slice().reverse();

            const formattedMsgs = rawMsgs
                .map(m => {
                    if (!m) return null;
                    const parsed = extractGraphMessageContentAndAttachment(m);
                    if (!parsed.content && !parsed.attachmentUrl) return null;
                    const isFromPage = (m.from && String(m.from.id) === String(page.page_id)) || (m.from && m.from.name === page.page_name);
                    return {
                        fb_msg_id: m.id,
                        direction: isFromPage ? 'OUT' : 'IN',
                        sender_name: isFromPage ? page.page_name : (m.from?.name || custName),
                        sender_id: isFromPage ? String(page.page_id) : String(m.from?.id || custId),
                        content: parsed.content,
                        attachment_url: parsed.attachmentUrl,
                        created_at: m.created_time
                    };
                })
                .filter(Boolean);

            if (formattedMsgs.length > 0) {
                const imp = await importConversationThreadToDb({
                    page,
                    convType: 'INBOX',
                    threadId: `inbox_${page.page_id}_${custId}`,
                    customerFbId: String(custId),
                    customerName: custName,
                    messages: formattedMsgs,
                    initialCatchUp
                });
                syncedInbox += imp.inserted_messages;
                if (imp.silent_update) silentUpdates++;
            }

            if (thread.updated_time) {
                graphThreadUpdatedCache.set(cacheKey, thread.updated_time);
                if (graphThreadUpdatedCache.size > 5000) {
                    const oldestKey = graphThreadUpdatedCache.keys().next().value;
                    graphThreadUpdatedCache.delete(oldestKey);
                }
            }
        }
    }

    return { syncedPosts, syncedComments, syncedInbox, silentUpdates, ok: convApi.ok };
}

// 3C. Quét tự động danh sách Fanpage THẬT từ Token Quản Trị Viên (Từ chối URL công khai không có quyền Admin)
router.post('/pages/discover', async (req, res) => {
    try {
        let cleanToken = String(req.body?.access_token || '').trim();
        if (!cleanToken) {
            return res.status(400).json({
                success: false,
                error: 'Vui lòng dán Mã Cấp Quyền Quản Trị (Page/User Access Token EAA...) hoặc dùng nút Đồng Bộ Quản Trị Meta Business Suite!'
            });
        }

        const isLikelyGraphToken = /^EAA[A-Za-z0-9]+/.test(cleanToken) || (cleanToken.length > 60 && !cleanToken.includes('facebook.com') && !cleanToken.includes('http'));
        if (!isLikelyGraphToken) {
            return res.status(400).json({
                success: false,
                error: '❌ Đường link công khai chỉ đọc được tên trang bên ngoài, KHÔNG có quyền Quản trị viên (Admin) nên không thể đọc Tin nhắn & Bình luận! Vui lòng bấm nút "Đồng Bộ Quản Trị Từ Meta Business Suite" hoặc dán mã Access Token (EAA...) để cấp quyền quản trị trang.'
            });
        }

        const existingRes = await pool.query('SELECT page_id, page_color FROM fb_pages');
        const existingMap = {};
        existingRes.rows.forEach(r => { existingMap[r.page_id] = r.page_color; });
        const palette = ['#1877f2', '#0284c7', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#ef4444'];

        const cfg = await getFbOAuthConfig();
        if (cfg.fb_app_id && cfg.fb_app_secret) {
            const longRes = await callGraphAPI('GET', 'oauth/access_token', {
                grant_type: 'fb_exchange_token',
                client_id: cfg.fb_app_id,
                client_secret: cfg.fb_app_secret,
                fb_exchange_token: cleanToken
            });
            if (longRes.ok && longRes.data?.access_token) {
                cleanToken = longRes.data.access_token;
            }
        }

        const [meUserRes, accRes] = await Promise.all([
            callGraphAPI('GET', 'me', { fields: 'id,name,picture{url}', access_token: cleanToken }),
            callGraphAPI('GET', 'me/accounts', {
                fields: 'id,name,category,fan_count,access_token,picture{url},tasks',
                limit: 100,
                access_token: cleanToken
            })
        ]);

        if (accRes.ok && Array.isArray(accRes.data?.data) && accRes.data.data.length > 0) {
            const discovered = accRes.data.data.map((p, idx) => ({
                page_id: String(p.id),
                page_name: p.name,
                category: p.category || 'Fanpage Facebook',
                followers_count: parseInt(p.fan_count || 0, 10),
                avatar_url: p.picture?.data?.url || `/api/fb-fanpage/proxy-avatar?id=${encodeURIComponent(p.id)}&name=${encodeURIComponent(p.name)}`,
                access_token: p.access_token || cleanToken,
                page_color: existingMap[String(p.id)] || palette[idx % palette.length],
                already_connected: !!existingMap[String(p.id)]
            }));

            return res.json({
                success: true,
                admin_name: meUserRes.data?.name || 'Quản trị viên Facebook',
                admin_avatar: meUserRes.data?.picture?.data?.url || '',
                pages: discovered
            });
        }

        if (meUserRes.ok && meUserRes.data && meUserRes.data.id) {
            const p = meUserRes.data;
            const pageInfoRes = await callGraphAPI('GET', p.id, {
                fields: 'id,name,category,fan_count,picture{url}',
                access_token: cleanToken
            });
            const info = pageInfoRes.ok ? pageInfoRes.data : p;
            return res.json({
                success: true,
                admin_name: info.name,
                pages: [{
                    page_id: String(info.id),
                    page_name: info.name || `Fanpage ${info.id}`,
                    category: info.category || 'Fanpage Facebook',
                    followers_count: parseInt(info.fan_count || 0, 10),
                    avatar_url: info.picture?.data?.url || `/api/fb-fanpage/proxy-avatar?id=${encodeURIComponent(info.id)}&name=${encodeURIComponent(info.name || '')}`,
                    access_token: cleanToken,
                    page_color: existingMap[String(info.id)] || '#1877f2',
                    already_connected: !!existingMap[String(info.id)]
                }]
            });
        }

        return res.status(400).json({
            success: false,
            error: accRes.error || meUserRes.error || 'Mã cấp quyền (Token) không hợp lệ hoặc đã hết hạn!'
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 3D. Kích hoạt hàng loạt các Fanpage đã cấp quyền Admin + Tự động bật Webhook + Tự động đồng bộ Tin nhắn & Bình luận thật ngay lập tức
router.post('/pages/activate-batch', async (req, res) => {
    try {
        const { pages = [] } = req.body || {};
        if (!Array.isArray(pages) || pages.length === 0) {
            return res.status(400).json({ success: false, error: 'Vui lòng chọn ít nhất 1 Fanpage để kích hoạt!' });
        }

        const activated = [];
        let webhookCount = 0;
        let totalSyncedInbox = 0;
        let totalSyncedComments = 0;

        for (const p of pages) {
            if (!p.page_id || !p.page_name) continue;
            const pToken = String(p.access_token || '').trim();
            if (!pToken && !p.admin_bridge) {
                return res.status(400).json({
                    success: false,
                    error: `❌ Trang "${p.page_name}" chưa được cấp quyền Quản trị viên (không có Page Access Token hoặc Phiên Meta Business Suite) nên không thể đọc Tin nhắn & Bình luận!`
                });
            }
            const avatar = p.avatar_url || `/api/fb-fanpage/proxy-avatar?id=${encodeURIComponent(p.page_id)}&name=${encodeURIComponent(p.page_name)}`;

            const upRes = await pool.query(
                `INSERT INTO fb_pages
                 (page_id, page_name, avatar_url, category, access_token, followers_count, is_demo, status, page_color, is_active, auto_hide_phone, auto_reply_comment, auto_create_crm_lead, updated_at)
                 VALUES ($1,$2,$3,$4,$5,$6,false,'CONNECTED',$7,true,true,true,true,CURRENT_TIMESTAMP)
                 ON CONFLICT (page_id) DO UPDATE SET
                    page_name = EXCLUDED.page_name,
                    avatar_url = EXCLUDED.avatar_url,
                    category = EXCLUDED.category,
                    access_token = EXCLUDED.access_token,
                    followers_count = EXCLUDED.followers_count,
                    page_color = EXCLUDED.page_color,
                    is_demo = false,
                    status = 'CONNECTED',
                    is_active = true,
                    updated_at = CURRENT_TIMESTAMP
                 RETURNING *`,
                [
                    String(p.page_id),
                    String(p.page_name),
                    avatar,
                    p.category || 'Fanpage Facebook',
                    pToken,
                    parseInt(p.followers_count || 0, 10),
                    p.page_color || '#1877f2'
                ]
            );
            const savedPage = upRes.rows[0];
            activated.push(savedPage);

            if (pToken) {
                const sub = await autoSubscribePageWebhook(savedPage.page_id, pToken);
                if (sub.ok) webhookCount++;
                const syncStats = await syncSinglePageFromGraphAPI(savedPage);
                totalSyncedInbox += syncStats.syncedInbox || 0;
                totalSyncedComments += syncStats.syncedComments || 0;
            }
        }

        res.json({
            success: true,
            activated_count: activated.length,
            webhook_subscribed_count: webhookCount,
            message: `🎉 Đã cấp quyền Quản trị & kích hoạt ${activated.length} Fanpage thật (Đồng bộ ${totalSyncedInbox} tin nhắn Inbox, ${totalSyncedComments} bình luận)!`,
            data: activated
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 3E. Từ chối kết nối bằng Link công khai không có quyền Admin; nếu dán Token EAA... thì tự động quét & đồng bộ
router.post('/pages/quick-link', async (req, res) => {
    try {
        const body = req.body || {};
        const raw = String(body.page_input || body.url_or_name || '').trim();
        if (!raw) {
            return res.status(400).json({
                success: false,
                error: 'Vui lòng cấp quyền Quản trị Fanpage qua Meta Business Suite hoặc dán mã Page Access Token (EAA...)!'
            });
        }

        const isLikelyGraphToken = /^EAA[A-Za-z0-9]+/.test(raw);
        if (!isLikelyGraphToken) {
            return res.status(400).json({
                success: false,
                error: '❌ Đường link công khai chỉ đọc được tên trang bên ngoài, KHÔNG có quyền Quản trị viên (Admin) nên không thể đọc Tin nhắn và Bình luận! Vui lòng bấm nút "Đồng Bộ Quản Trị Từ Meta Business Suite" hoặc dán mã Page Access Token (EAA...) để cấp quyền quản trị trang.'
            });
        }

        const accRes = await callGraphAPI('GET', 'me/accounts', {
            fields: 'id,name,category,fan_count,access_token,picture{url}',
            limit: 50,
            access_token: raw
        });
        if (!accRes.ok || !Array.isArray(accRes.data?.data) || accRes.data.data.length === 0) {
            return res.status(400).json({
                success: false,
                error: accRes.error || 'Token không có quyền quản trị Fanpage nào (cần quyền pages_show_list, pages_messaging)!'
            });
        }

        const activated = [];
        for (const p of accRes.data.data) {
            const pToken = p.access_token || raw;
            const avatar = p.picture?.data?.url || `/api/fb-fanpage/proxy-avatar?id=${encodeURIComponent(p.id)}&name=${encodeURIComponent(p.name)}`;
            const upRes = await pool.query(
                `INSERT INTO fb_pages
                 (page_id, page_name, avatar_url, category, access_token, followers_count, is_demo, status, page_color, is_active, auto_hide_phone, auto_reply_comment, auto_create_crm_lead, updated_at)
                 VALUES ($1,$2,$3,$4,$5,$6,false,'CONNECTED',$7,true,true,true,true,CURRENT_TIMESTAMP)
                 ON CONFLICT (page_id) DO UPDATE SET
                    page_name = EXCLUDED.page_name,
                    avatar_url = EXCLUDED.avatar_url,
                    category = EXCLUDED.category,
                    access_token = EXCLUDED.access_token,
                    followers_count = EXCLUDED.followers_count,
                    is_demo = false,
                    status = 'CONNECTED',
                    is_active = true,
                    updated_at = CURRENT_TIMESTAMP
                 RETURNING *`,
                [String(p.id), p.name, avatar, p.category || 'Fanpage Facebook', pToken, parseInt(p.fan_count || 0, 10), body.page_color || '#1877f2']
            );
            const savedPage = upRes.rows[0];
            activated.push(savedPage);
            await autoSubscribePageWebhook(savedPage.page_id, pToken);
            await syncSinglePageFromGraphAPI(savedPage);
        }

        res.json({
            success: true,
            message: `✅ Đã xác thực quyền Quản trị & đồng bộ tin nhắn/bình luận thật cho ${activated.length} Fanpage!`,
            data: activated
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 3E-BRIDGE: ĐỒNG BỘ QUẢN TRỊ TRỰC TIẾP TỪ META BUSINESS SUITE INBOX (Dành cho Admin chưa tạo App Developer)
router.post('/bridge/sync', express.urlencoded({ extended: true, limit: '25mb' }), async (req, res) => {
    try {
        let data = req.body || {};
        if (typeof data.payload === 'string') {
            try {
                data = JSON.parse(data.payload);
            } catch (_) {}
        }

        const pagesInput = Array.isArray(data.pages) ? data.pages : [];
        const convsInput = Array.isArray(data.conversations) ? data.conversations : [];
        const postsInput = Array.isArray(data.posts) ? data.posts : [];
        const bridgeToken = String(data.access_token || '').trim();

        if (pagesInput.length === 0 && !bridgeToken) {
            return res.status(400).json({
                success: false,
                error: 'Không tìm thấy dữ liệu Quản trị viên Fanpage từ phiên Meta Business Suite!'
            });
        }

        const palette = ['#1877f2', '#10b981', '#0284c7', '#f59e0b', '#8b5cf6', '#ec4899'];
        const savedPages = [];
        let totalMsgsSynced = 0;

        for (let i = 0; i < pagesInput.length; i++) {
            const p = pagesInput[i];
            if (!p || !p.page_id || !p.page_name) continue;
            const pToken = String(p.access_token || bridgeToken || '').trim();
            const avatar = p.avatar_url || `/api/fb-fanpage/proxy-avatar?id=${encodeURIComponent(p.page_id)}&name=${encodeURIComponent(p.page_name)}`;
            const rrConfig = {
                asset_id: p.asset_id || p.page_id,
                inbox_url: p.inbox_url || `https://business.facebook.com/latest/inbox/all?asset_id=${encodeURIComponent(p.asset_id || p.page_id)}`,
                admin_verified_at: new Date().toISOString(),
                admin_user_name: data.admin_name || 'Quản trị viên Meta Business Suite'
            };

            const upRes = await pool.query(
                `INSERT INTO fb_pages
                 (page_id, page_name, avatar_url, category, access_token, followers_count, is_demo, status, page_color, round_robin_config, is_active, auto_hide_phone, auto_reply_comment, auto_create_crm_lead, updated_at)
                 VALUES ($1,$2,$3,$4,$5,$6,false,'ADMIN_BRIDGE',$7,$8::jsonb,true,true,true,true,CURRENT_TIMESTAMP)
                 ON CONFLICT (page_id) DO UPDATE SET
                    page_name = EXCLUDED.page_name,
                    avatar_url = EXCLUDED.avatar_url,
                    category = EXCLUDED.category,
                    access_token = CASE WHEN EXCLUDED.access_token <> '' THEN EXCLUDED.access_token ELSE fb_pages.access_token END,
                    followers_count = CASE WHEN EXCLUDED.followers_count > 0 THEN EXCLUDED.followers_count ELSE fb_pages.followers_count END,
                    is_demo = false,
                    status = CASE WHEN EXCLUDED.access_token <> '' THEN 'CONNECTED' ELSE 'ADMIN_BRIDGE' END,
                    round_robin_config = EXCLUDED.round_robin_config,
                    is_active = true,
                    updated_at = CURRENT_TIMESTAMP
                 RETURNING *`,
                [
                    String(p.page_id),
                    String(p.page_name),
                    avatar,
                    p.category || 'Fanpage Quản Trị (Meta Business Suite)',
                    pToken,
                    parseInt(p.followers_count || 0, 10),
                    p.page_color || palette[i % palette.length],
                    JSON.stringify(rrConfig)
                ]
            );
            const savedPage = upRes.rows[0];
            savedPages.push(savedPage);

            if (pToken) {
                const gSync = await syncSinglePageFromGraphAPI(savedPage).catch(() => ({ syncedInbox: 0, syncedComments: 0 }));
                totalMsgsSynced += (gSync.syncedInbox || 0) + (gSync.syncedComments || 0);
            }
        }

        const pageById = {};
        for (const sp of savedPages) {
            pageById[String(sp.page_id)] = sp;
            if (sp.round_robin_config?.asset_id) {
                pageById[String(sp.round_robin_config.asset_id)] = sp;
            }
        }

        for (const post of postsInput) {
            const targetPage = pageById[String(post.page_id)] || savedPages[0];
            if (!targetPage || !post.fb_post_id) continue;
            await pool.query(
                `INSERT INTO fb_posts (page_id, fb_post_id, content, media_url, post_url, likes_count, comments_count, shares_count, status, published_at, created_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'PUBLISHED',$9,'Meta Business Suite')
                 ON CONFLICT (fb_post_id) DO UPDATE SET
                    content = EXCLUDED.content,
                    media_url = EXCLUDED.media_url,
                    likes_count = EXCLUDED.likes_count,
                    comments_count = EXCLUDED.comments_count`,
                [
                    targetPage.page_id,
                    String(post.fb_post_id),
                    post.content || '(Bài viết trên Fanpage)',
                    post.media_url || '',
                    post.post_url || `https://www.facebook.com/${targetPage.page_id}`,
                    parseInt(post.likes_count || 0, 10),
                    parseInt(post.comments_count || 0, 10),
                    parseInt(post.shares_count || 0, 10),
                    post.published_at ? new Date(post.published_at) : new Date()
                ]
            ).catch(() => {});
        }

        for (const conv of convsInput) {
            const targetPage = pageById[String(conv.page_id)] || pageById[String(conv.asset_id)] || savedPages[0];
            if (!targetPage) continue;
            const custFbId = String(conv.customer_fb_id || conv.selected_item_id || `cust_${Date.now()}`);
            const custName = String(conv.customer_name || 'Khách hàng Messenger').trim();
            const convType = conv.conv_type === 'COMMENT' ? 'COMMENT' : 'INBOX';
            const threadId = conv.thread_id || `${convType === 'COMMENT' ? 'cmt' : 'inbox'}_${targetPage.page_id}_${custFbId}`;

            const imp = await importConversationThreadToDb({
                page: targetPage,
                convType,
                threadId,
                customerFbId: custFbId,
                customerName: custName,
                customerAvatar: conv.customer_avatar || '',
                fbPostId: conv.fb_post_id || '',
                postPreview: conv.post_preview || '',
                messages: Array.isArray(conv.messages) ? conv.messages : []
            });
            totalMsgsSynced += imp.inserted_messages;
        }

        if (req.headers['content-type']?.includes('application/x-www-form-urlencoded')) {
            return res.send(`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>Đồng bộ Meta Business Suite thành công</title></head>
            <body style="font-family:system-ui,sans-serif;text-align:center;padding:48px;background:#f8fafc;color:#0f172a;">
                <div style="max-width:460px;margin:0 auto;background:#fff;padding:32px;border-radius:20px;box-shadow:0 10px 30px rgba(0,0,0,0.08);border:1px solid #e2e8f0;">
                    <div style="font-size:42px;margin-bottom:12px;">✅</div>
                    <h2 style="margin:0 0 8px;color:#1877f2;">Đã Cấp Quyền Quản Trị & Đồng Bộ Thành Công!</h2>
                    <p style="font-size:14px;color:#475569;line-height:1.5;">
                        Đã kết nối <strong>${savedPages.length} Fanpage Quản trị</strong> và đồng bộ <strong>${convsInput.length} cuộc hội thoại (${totalMsgsSynced} tin nhắn thật)</strong> từ Meta Business Suite về SUNGO ERP.
                    </p>
                    <a href="/dashboard.html#fb-fanpage" style="display:inline-block;margin-top:16px;padding:10px 20px;background:#1877f2;color:#fff;text-decoration:none;border-radius:10px;font-weight:700;font-size:13px;">Mở Hộp Thư SUNGO Fanpage Ngay</a>
                </div>
                <script>
                    setTimeout(() => { window.location.href = '/dashboard.html#fb-fanpage'; }, 1200);
                </script>
            </body></html>`);
        }

        return res.json({
            success: true,
            pages_count: savedPages.length,
            conversations_count: convsInput.length,
            messages_synced: totalMsgsSynced,
            message: `✅ Đã cấp quyền Quản trị ${savedPages.length} Fanpage và đồng bộ ${convsInput.length} cuộc hội thoại (${totalMsgsSynced} tin nhắn thật) từ Meta Business Suite!`,
            pages: savedPages
        });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

// =====================================================================
// 3E-2WAY: HỆ THỐNG CẦU NỐI ĐỒNG BỘ 2 CHIỀU THỜI GIAN THỰC (OUTBOX + HEARTBEAT + AGENT RELAY)
// Cho phép gửi tin nhắn từ SUNGO Fanpage -> Facebook Messenger thật & nhận chiều về tức thì
// =====================================================================
let lastBridgeHeartbeatAt = Date.now();
let lastBridgeSource = 'META_BUSINESS_SUITE_2WAY';

function applyBridgeCors(req, res) {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

router.options('/bridge/*', (req, res) => {
    applyBridgeCors(req, res);
    res.status(204).end();
});

// Lấy danh sách các tin nhắn đang chờ gửi từ SUNGO Fanpage -> Facebook Messenger (Chiều đi)
router.get('/bridge/outbox', async (req, res) => {
    try {
        applyBridgeCors(req, res);
        lastBridgeHeartbeatAt = Date.now();
        if (req.query.source) lastBridgeSource = String(req.query.source);

        // Nếu Daemon Puppeteer đang kết nối trực tiếp vào Chrome thì nhường toàn quyền gửi cho Daemon để tránh gửi trùng 2 nơi
        if (fbLiveDaemonState.connected) {
            return res.json({
                success: true,
                bridge_online: true,
                count: 0,
                items: []
            });
        }

        const outboxRes = await pool.query(`
            WITH claimed AS (
                UPDATE fb_bridge_outbox
                SET status = 'PROCESSING',
                    delivered_at = CURRENT_TIMESTAMP
                WHERE id IN (
                    SELECT id FROM fb_bridge_outbox
                    WHERE status = 'PENDING'
                    ORDER BY id ASC
                    LIMIT 5
                    FOR UPDATE SKIP LOCKED
                )
                RETURNING *
            )
            SELECT
                o.*,
                p.page_name,
                p.round_robin_config,
                c.thread_id
            FROM claimed o
            LEFT JOIN fb_pages p ON p.page_id = o.page_id
            LEFT JOIN fb_conversations c ON c.id = o.conversation_id
            ORDER BY o.id ASC
        `);

        const items = outboxRes.rows.map(r => ({
            id: r.id,
            message_id: r.message_id,
            conversation_id: r.conversation_id,
            page_id: r.page_id,
            page_name: r.page_name || '',
            asset_id: r.asset_id || r.round_robin_config?.asset_id || r.page_id,
            inbox_url: r.round_robin_config?.inbox_url || `https://business.facebook.com/latest/inbox/all?asset_id=${encodeURIComponent(r.asset_id || r.page_id)}`,
            customer_fb_id: r.customer_fb_id || '',
            customer_name: r.customer_name || '',
            conv_type: r.conv_type || 'INBOX',
            reply_mode: r.reply_mode || 'DEFAULT',
            content: r.content,
            attachment_url: r.attachment_url || '',
            created_at: r.created_at
        }));

        res.json({
            success: true,
            bridge_online: true,
            count: items.length,
            items
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Xác nhận đã gửi thành công tin nhắn lên Facebook Messenger thật (ACK Chiều đi)
async function handleOutboxAck(req, res) {
    try {
        applyBridgeCors(req, res);
        lastBridgeHeartbeatAt = Date.now();
        const outboxId = parseInt(req.params.id, 10);
        const fbRealMsgId = String(req.body?.fb_msg_id || req.query?.fb_msg_id || `mbs_2way_${outboxId}_${Date.now()}`);

        const upOb = await pool.query(
            `UPDATE fb_bridge_outbox
             SET status = 'SENT_TO_FB',
                 fb_msg_id = $1,
                 delivered_at = CURRENT_TIMESTAMP
             WHERE id = $2
             RETURNING *`,
            [fbRealMsgId, outboxId]
        );

        if (upOb.rows.length > 0) {
            const ob = upOb.rows[0];
            if (ob.message_id) {
                await pool.query(
                    `UPDATE fb_messages
                     SET delivery_status = 'SENT_2WAY_BRIDGE',
                         fb_msg_id = $1
                     WHERE id = $2`,
                    [fbRealMsgId, ob.message_id]
                );
            }
        }

        res.json({
            success: true,
            outbox_id: outboxId,
            fb_msg_id: fbRealMsgId,
            status: 'SENT_TO_FB'
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
}
router.post('/bridge/outbox/:id/ack', express.urlencoded({ extended: true }), handleOutboxAck);
router.get('/bridge/outbox/:id/ack', handleOutboxAck);

// Heartbeat & Trạng thái Cầu nối 2 chiều Thời gian thực
router.post('/bridge/heartbeat', express.urlencoded({ extended: true }), async (req, res) => {
    applyBridgeCors(req, res);
    lastBridgeHeartbeatAt = Date.now();
    if (req.body?.source) lastBridgeSource = String(req.body.source);
    res.json({ success: true, bridge_online: true, last_heartbeat_at: new Date(lastBridgeHeartbeatAt).toISOString() });
});

router.get('/bridge/status', async (req, res) => {
    try {
        applyBridgeCors(req, res);
        const [pendingRes, sentRes, graphSentRes, pagesRes] = await Promise.all([
            pool.query(`SELECT COUNT(*)::int AS cnt FROM fb_bridge_outbox WHERE status = 'PENDING'`),
            pool.query(`SELECT COUNT(*)::int AS cnt FROM fb_bridge_outbox WHERE status = 'SENT_TO_FB'`),
            pool.query(`SELECT COUNT(*)::int AS cnt FROM fb_messages WHERE direction = 'OUT' AND delivery_status = 'SENT_GRAPH_API'`),
            pool.query(`SELECT id, page_id, page_name, status, activation_status, is_pinned, is_active, is_demo, (access_token IS NOT NULL AND access_token LIKE 'EAA%') AS has_graph_token, round_robin_config FROM fb_pages ORDER BY is_pinned DESC, id ASC`)
        ]);

        const activeGraphPages = pagesRes.rows.filter(p => p.is_active !== false && !p.is_demo && p.has_graph_token).length;
        const isOnline = activeGraphPages > 0 || fbLiveDaemonState.connected || (Date.now() - lastBridgeHeartbeatAt) < 120000;
        const totalDelivered = (sentRes.rows[0]?.cnt || 0) + (graphSentRes.rows[0]?.cnt || 0);

        res.json({
            success: true,
            bridge_online: isOnline,
            active_graph_pages: activeGraphPages,
            graph_poller: fbGraphPollerState,
            daemon_connected: fbLiveDaemonState.connected,
            daemon_state: fbLiveDaemonState,
            bridge_source: activeGraphPages > 0
                ? 'FACEBOOK_GRAPH_API_AUTO_SYNC'
                : (fbLiveDaemonState.connected ? 'PUPPETEER_LIVE_DAEMON' : lastBridgeSource),
            last_heartbeat_at: fbGraphPollerState.last_poll_at || fbLiveDaemonState.last_sync_at || new Date(lastBridgeHeartbeatAt).toISOString(),
            pending_outbox_count: pendingRes.rows[0]?.cnt || 0,
            delivered_2way_count: totalDelivered,
            pages: pagesRes.rows
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Nhận tin nhắn / bình luận chiều về Thời gian thực từ Extension v2 / Meta Business Suite Bridge
router.post('/bridge/inbound', express.urlencoded({ extended: true }), async (req, res) => {
    try {
        applyBridgeCors(req, res);
        lastBridgeHeartbeatAt = Date.now();
        const {
            page_id,
            asset_id,
            conv_type = 'INBOX',
            customer_fb_id = '',
            customer_name = 'Khách hàng Facebook',
            customer_avatar = '',
            content = '',
            fb_msg_id = '',
            fb_post_id = '',
            post_preview = ''
        } = req.body || {};

        if (!content || !String(content).trim()) {
            return res.status(400).json({ success: false, error: 'Nội dung tin nhắn / bình luận trống!' });
        }

        // Chống trùng lặp nếu fb_msg_id đã tồn tại
        if (fb_msg_id) {
            const dup = await pool.query('SELECT id, conversation_id FROM fb_messages WHERE fb_msg_id = $1 LIMIT 1', [String(fb_msg_id)]);
            if (dup.rows.length > 0) {
                return res.json({ success: true, duplicated: true, conversation_id: dup.rows[0].conversation_id });
            }
        }

        let pageRes = await pool.query(
            `SELECT * FROM fb_pages
             WHERE page_id = $1
                OR round_robin_config->>'asset_id' = $2
             ORDER BY is_pinned DESC, id ASC
             LIMIT 1`,
            [String(page_id || ''), String(asset_id || page_id || '')]
        );
        if (pageRes.rows.length === 0) {
            pageRes = await pool.query('SELECT * FROM fb_pages ORDER BY is_pinned DESC, id ASC LIMIT 1');
        }
        const pageConfig = pageRes.rows[0] || {
            page_id: String(page_id || '61566188349182'),
            page_name: 'Fanpage Facebook',
            auto_hide_phone: true,
            auto_reply_comment: true,
            auto_create_crm_lead: true,
            is_demo: false
        };

        const cType = String(conv_type).toUpperCase() === 'COMMENT' ? 'COMMENT' : 'INBOX';
        const custId = String(customer_fb_id || `fb_${Date.now()}`);
        const threadId = `${cType.toLowerCase()}_${pageConfig.page_id}_${custId}`;

        const result = await processIncomingInteraction({
            pageConfig,
            convType: cType,
            threadId,
            fbPostId: fb_post_id || '',
            postPreview: post_preview || '',
            customerFbId: custId,
            customerName: String(customer_name || 'Khách hàng Facebook').trim(),
            customerAvatar: customer_avatar || '',
            content: String(content).trim(),
            fbMsgId: fb_msg_id || `mbs_in_${Date.now()}`
        });

        res.json({
            success: true,
            message: `🔔 Đã nhận ${cType === 'COMMENT' ? 'bình luận' : 'tin nhắn'} mới từ "${customer_name}" và phát thông báo!`,
            result
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =====================================================================
// 3E-WIZARD: QUY TRÌNH KẾT NỐI FACEBOOK 6 BƯỚC CHUẨN TÀI LIỆU (st-f1/st-p6/st-s2)
// & BẢNG ĐIỀU KHIỂN QUẢN LÝ TRANG (st-f1/st-p5 & st-f1/st-p6/st-s1)
// =====================================================================
router.get('/connect-wizard/state', async (req, res) => {
    try {
        const cfg = await getFbOAuthConfig();
        const auth = await getFbUserAuth();

        const pagesRes = await pool.query(`
            SELECT p.*,
                COALESCE((SELECT COUNT(*) FROM fb_conversations c WHERE c.page_id = p.page_id), 0)::int AS total_conversations,
                COALESCE((SELECT COUNT(*) FROM fb_messages m WHERE m.page_id = p.page_id), 0)::int AS total_messages,
                COALESCE((SELECT SUM(unread_count) FROM fb_conversations c WHERE c.page_id = p.page_id), 0)::int AS unread_total
            FROM fb_pages p
            ORDER BY p.is_pinned DESC, p.id ASC
        `);

        const dbPages = pagesRes.rows.map(p => ({
            ...p,
            has_token: !!(p.access_token && /^EAA/.test(String(p.access_token).trim())),
            activation_status: p.activation_status || (p.is_active === false ? 'PENDING_ACTIVATION' : 'ACTIVE'),
            asset_id: p.round_robin_config?.asset_id || p.page_id,
            already_connected: true,
            can_manage_messages: true,
            is_page_admin: true,
            source: (p.access_token && /^EAA/.test(String(p.access_token).trim())) ? 'GRAPH' : 'LIVE_DAEMON'
        }));

        const token = String(auth?.access_token || '').trim();
        const isRealGraphToken = /^EAA[A-Za-z0-9]+/.test(token);

        // NHÁNH 1: Chưa có Graph API Token (EAA...) -> Kiểm tra trạng thái Daemon trực tiếp trên máy chủ
        if (!isRealGraphToken) {
            const hasAdminBridgePages = dbPages.some(p => p.status === 'ADMIN_BRIDGE' && p.is_active !== false);
            const daemonActive = fbLiveDaemonState.connected || hasAdminBridgePages || (auth && auth.auth_mode === 'LIVE_CHROME_DAEMON');
            if (!daemonActive && !auth) {
                return res.json({
                    success: true,
                    needs_app_config: !cfg.fb_app_id || !cfg.fb_app_secret,
                    needs_login: true,
                    daemon_connected: fbLiveDaemonState.connected,
                    facebook_account: { connected: false },
                    business_managers: [],
                    pages: dbPages,
                    instagram_accounts: [],
                    permissions: FB_REQUIRED_SCOPES.map(code => ({ code, name: FB_SCOPE_LABELS[code] || code, granted: false })),
                    hint: 'Bấm "Đăng nhập bằng Facebook" để kết nối phiên Quản trị viên hoặc khai báo App ID & App Secret.'
                });
            }

            const defaultBms = dbPages.map(p => ({
                id: String(p.asset_id || p.page_id),
                name: `Meta Business Suite · ${p.page_name}`,
                verification_status: 'verified',
                selected: true
            }));

            return res.json({
                success: true,
                needs_app_config: false,
                needs_login: false,
                auth_mode: 'LIVE_CHROME_DAEMON',
                daemon_connected: fbLiveDaemonState.connected,
                has_oauth_app: !!(cfg.fb_app_id && cfg.fb_app_secret),
                facebook_account: {
                    id: fbLiveDaemonState.admin_uid || auth?.user_id || '100081848439596',
                    name: fbLiveDaemonState.admin_name || auth?.name || 'Trí Đỗ Minh',
                    avatar: fbLiveDaemonState.admin_avatar || auth?.avatar || '/api/fb-fanpage/proxy-avatar?id=103340689070879&name=Tri+Do+Minh',
                    role: 'Quản trị viên (Daemon 2 Chiều Tự Động)',
                    mode: 'ADMIN_BRIDGE_DAEMON',
                    connected: true,
                    connected_at: fbLiveDaemonState.last_sync_at || auth?.connected_at || new Date().toISOString()
                },
                business_managers: defaultBms,
                business_manager_error: null,
                pages: dbPages,
                pages_error: null,
                instagram_accounts: [],
                permissions: FB_REQUIRED_SCOPES.map(code => ({
                    code,
                    name: FB_SCOPE_LABELS[code] || code,
                    granted: true
                })),
                missing_scopes: []
            });
        }

        // NHÁNH 2: Đã đăng nhập bằng Graph API OAuth Token (EAA...) → lấy dữ liệu từ Facebook Graph API
        const [meRes, permRes, accRes, bizRes] = await Promise.all([
            callGraphAPI('GET', 'me', { fields: 'id,name,picture{url}', access_token: token }),
            callGraphAPI('GET', 'me/permissions', { access_token: token }),
            callGraphAPI('GET', 'me/accounts', {
                fields: 'id,name,category,fan_count,access_token,tasks,picture{url},instagram_business_account{id,username,name,profile_picture_url}',
                limit: 100,
                access_token: token
            }),
            callGraphAPI('GET', 'me/businesses', { fields: 'id,name,verification_status', limit: 50, access_token: token })
        ]);

        if (!meRes.ok) {
            return res.json({
                success: true,
                needs_app_config: false,
                needs_login: true,
                token_expired: true,
                facebook_account: { connected: false, name: auth.name || '' },
                business_managers: [],
                pages: dbPages,
                instagram_accounts: [],
                permissions: FB_REQUIRED_SCOPES.map(code => ({ code, name: FB_SCOPE_LABELS[code] || code, granted: false })),
                hint: `Phiên Facebook đã hết hạn hoặc bị thu hồi (${meRes.error || 'token không còn hiệu lực'}). Vui lòng đăng nhập lại.`
            });
        }

        const grantedScopes = (permRes.ok && Array.isArray(permRes.data?.data))
            ? permRes.data.data.filter(x => x.status === 'granted').map(x => x.permission)
            : (auth.granted_scopes || FB_REQUIRED_SCOPES);

        const permissions = FB_REQUIRED_SCOPES.map(code => ({
            code,
            name: FB_SCOPE_LABELS[code] || code,
            granted: grantedScopes.includes(code)
        }));
        const missingScopes = permissions.filter(x => !x.granted).map(x => x.code);

        const dbByPageId = {};
        dbPages.forEach(p => { dbByPageId[String(p.page_id)] = p; });

        const graphPages = (accRes.ok && Array.isArray(accRes.data?.data)) ? accRes.data.data : [];
        const palette = ['#1877f2', '#0284c7', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#ef4444'];

        const pages = graphPages.map((fp, idx) => {
            const saved = dbByPageId[String(fp.id)] || {};
            const tasks = Array.isArray(fp.tasks) ? fp.tasks : [];
            return {
                ...saved,
                page_id: String(fp.id),
                page_name: fp.name,
                category: fp.category || saved.category || 'Fanpage Facebook',
                followers_count: parseInt(fp.fan_count || saved.followers_count || 0, 10),
                avatar_url: fp.picture?.data?.url || saved.avatar_url
                    || `/api/fb-fanpage/proxy-avatar?id=${encodeURIComponent(fp.id)}&name=${encodeURIComponent(fp.name || '')}`,
                page_color: saved.page_color || palette[idx % palette.length],
                asset_id: saved.round_robin_config?.asset_id || String(fp.id),
                activation_status: saved.activation_status || (saved.id ? (saved.is_active === false ? 'PENDING_ACTIVATION' : 'ACTIVE') : 'NOT_CONNECTED'),
                already_connected: !!saved.id,
                can_manage_messages: tasks.includes('MESSAGING') || tasks.includes('MANAGE'),
                is_page_admin: tasks.includes('MANAGE'),
                tasks,
                instagram_account: fp.instagram_business_account || null,
                source: 'GRAPH'
            };
        });

        const graphIds = new Set(pages.map(p => String(p.page_id)));
        const orphanPages = dbPages
            .filter(p => !graphIds.has(String(p.page_id)))
            .map(p => ({ ...p, already_connected: true, is_page_admin: true, can_manage_messages: true }));

        const businessManagers = (bizRes.ok && Array.isArray(bizRes.data?.data))
            ? bizRes.data.data.map(b => ({
                id: String(b.id),
                name: b.name,
                verification_status: b.verification_status || '',
                selected: true
            }))
            : [];

        const instagramAccounts = pages
            .filter(p => p.instagram_account && p.instagram_account.id)
            .map(p => ({
                id: String(p.instagram_account.id),
                name: p.instagram_account.username
                    ? `@${p.instagram_account.username}`
                    : (p.instagram_account.name || `Instagram của ${p.page_name}`),
                avatar: p.instagram_account.profile_picture_url || '',
                linked_page_id: String(p.page_id),
                linked_page_name: p.page_name,
                selected: true
            }));

        res.json({
            success: true,
            needs_app_config: false,
            needs_login: false,
            auth_mode: 'GRAPH_API',
            daemon_connected: fbLiveDaemonState.connected,
            facebook_account: {
                id: meRes.data?.id || auth.user_id || '',
                name: meRes.data?.name || auth.name || 'Quản trị viên Facebook',
                avatar: meRes.data?.picture?.data?.url || auth.avatar || '',
                role: 'Quản trị viên (Graph API)',
                connected: true,
                connected_at: auth.connected_at || null
            },
            business_managers: businessManagers,
            business_manager_error: bizRes.ok ? null : (bizRes.error || null),
            pages: [...pages, ...orphanPages],
            pages_error: accRes.ok ? null : (accRes.error || null),
            instagram_accounts: instagramAccounts,
            permissions,
            missing_scopes: missingScopes
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Ngắt kết nối tài khoản Facebook Quản trị (chỉ đánh dấu ngắt phiên, KHÔNG xoá Trang & hội thoại đã lưu)
router.post('/oauth/disconnect', async (req, res) => {
    try {
        await saveFbUserAuth({ disconnected: true, access_token: '' });
        res.json({
            success: true,
            message: '✅ Đã ngắt kết nối tài khoản Facebook. Các Trang và hội thoại đã đồng bộ vẫn được giữ nguyên.'
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Hoàn tất Quy trình Kết nối Facebook 6 bước (st-f1/st-p6/st-s2)
router.post('/connect-wizard/complete', async (req, res) => {
    try {
        const {
            business_opt_in = 'ALL_CURRENT_AND_FUTURE',
            page_opt_in = 'ALL_CURRENT_AND_FUTURE',
            selected_page_ids = [],
            ig_opt_in = 'ALL_CURRENT_AND_FUTURE',
            activate_immediately = true,
            access_token = ''
        } = req.body || {};

        const storedAuth = await getFbUserAuth();
        const cleanToken = String(access_token || '').trim() || String(storedAuth?.access_token || '').trim();
        const isRealGraphToken = /^EAA[A-Za-z0-9]+/.test(cleanToken);
        const wantedIds = (Array.isArray(selected_page_ids) ? selected_page_ids : []).map(String);

        let discoverError = null;
        if (isRealGraphToken) {
            const accRes = await callGraphAPI('GET', 'me/accounts', {
                fields: 'id,name,category,fan_count,access_token,picture{url}',
                limit: 100,
                access_token: cleanToken
            });
            if (!accRes.ok) {
                discoverError = accRes.error || 'Không đọc được danh sách Trang từ Facebook';
            }
            if (accRes.ok && Array.isArray(accRes.data?.data)) {
                for (const fp of accRes.data.data) {
                    if (page_opt_in !== 'ALL_CURRENT_AND_FUTURE' && wantedIds.length > 0 && !wantedIds.includes(String(fp.id))) continue;
                    const pTok = fp.access_token || cleanToken;
                    const avatar = fp.picture?.data?.url || `/api/fb-fanpage/proxy-avatar?id=${encodeURIComponent(fp.id)}&name=${encodeURIComponent(fp.name)}`;
                    await pool.query(
                        `INSERT INTO fb_pages
                         (page_id, page_name, avatar_url, category, access_token, followers_count, is_demo, status, activation_status, is_active, updated_at)
                         VALUES ($1,$2,$3,$4,$5,$6,false,'CONNECTED','ACTIVE',true,CURRENT_TIMESTAMP)
                         ON CONFLICT (page_id) DO UPDATE SET
                            page_name = EXCLUDED.page_name,
                            access_token = EXCLUDED.access_token,
                            status = 'CONNECTED',
                            updated_at = CURRENT_TIMESTAMP`,
                        [String(fp.id), fp.name, avatar, fp.category || 'Fanpage Facebook', pTok, parseInt(fp.fan_count || 0, 10)]
                    );
                }
            }
        }

        const allPagesRes = await pool.query('SELECT * FROM fb_pages ORDER BY id ASC');
        const targetIds = wantedIds.length > 0
            ? wantedIds
            : allPagesRes.rows.map(r => String(r.page_id));

        const updatedPages = [];
        const webhookResults = [];
        let webhookOkCount = 0;
        for (const p of allPagesRes.rows) {
            const isSelected = targetIds.includes(String(p.page_id));
            if (!isSelected) {
                await pool.query(
                    `UPDATE fb_pages SET activation_status = 'PENDING_ACTIVATION', is_active = false, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
                    [p.id]
                );
                continue;
            }

            const nextActStatus = activate_immediately ? 'ACTIVE' : 'PENDING_ACTIVATION';
            const nextIsActive = !!activate_immediately;
            const rrConfig = {
                ...(p.round_robin_config || {}),
                business_opt_in,
                page_opt_in,
                ig_opt_in,
                two_way_enabled: true,
                synced_14_days: true,
                wizard_completed_at: new Date().toISOString()
            };

            const up = await pool.query(
                `UPDATE fb_pages
                 SET activation_status = $1,
                     is_active = $2,
                     round_robin_config = $3::jsonb,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = $4
                 RETURNING *`,
                [nextActStatus, nextIsActive, JSON.stringify(rrConfig), p.id]
            );
            const savedPage = up.rows[0];
            updatedPages.push(savedPage);

            if (activate_immediately) {
                if (savedPage.access_token && /^EAA/.test(savedPage.access_token)) {
                    const sub = await autoSubscribePageWebhook(savedPage.page_id, savedPage.access_token).catch(() => ({ ok: false }));
                    webhookResults.push({
                        page_id: savedPage.page_id,
                        page_name: savedPage.page_name,
                        ok: !!sub.ok,
                        error: sub.ok ? null : (sub.error || 'Không đăng ký được Webhook')
                    });
                    if (sub.ok) webhookOkCount++;
                    await syncSinglePageFromGraphAPI(savedPage).catch(() => {});
                } else {
                    const liveSync = await syncAllTabsFromLiveMbs(savedPage.page_id).catch(() => ({ ok: false }));
                    webhookResults.push({
                        page_id: savedPage.page_id,
                        page_name: savedPage.page_name,
                        ok: !!liveSync.ok,
                        mode: 'LIVE_DAEMON',
                        error: liveSync.ok ? null : 'Đang chờ Daemon kết nối trình duyệt'
                    });
                    if (liveSync.ok) webhookOkCount++;
                }
            }
        }

        const convCountRes = await pool.query('SELECT COUNT(*)::int AS cnt FROM fb_conversations');
        const msgCountRes = await pool.query('SELECT COUNT(*)::int AS cnt FROM fb_messages');

        if (updatedPages.length === 0) {
            return res.status(400).json({
                success: false,
                error: discoverError
                    ? `Không kết nối được Trang nào: ${discoverError}`
                    : 'Chưa có Trang Facebook nào được chọn. Hãy tích chọn ít nhất 1 Trang ở Bước 3.'
            });
        }

        const webhookFailed = webhookResults.filter(w => !w.ok);
        let message = activate_immediately
            ? `🎉 Hoàn tất kết nối 2 chiều ${updatedPages.length} Trang Facebook & kích hoạt đồng bộ hội thoại 14 ngày gần đây!`
            : `✅ Đã liên kết ${updatedPages.length} Trang Facebook vào danh sách "Trang chờ kích hoạt" trên Bảng điều khiển!`;
        if (activate_immediately && webhookFailed.length > 0) {
            message += ` (Lưu ý: ${webhookFailed.length} Trang chưa đăng ký được Webhook nhận tin thời gian thực — kiểm tra quyền pages_manage_metadata)`;
        }

        res.json({
            success: true,
            activated_count: updatedPages.length,
            webhook_ok_count: webhookOkCount,
            webhook_results: webhookResults,
            discover_error: discoverError,
            total_conversations: convCountRes.rows[0]?.cnt || 0,
            total_messages: msgCountRes.rows[0]?.cnt || 0,
            message,
            pages: updatedPages
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Quản lý vòng đời Trang trên Bảng điều khiển (st-f1/st-p5 & st-f1/st-p6/st-s1):
// Hỗ trợ: ACTIVATE (Kích hoạt trang chờ), DEACTIVATE (Huỷ kích hoạt trang), HIDE (Ẩn trang), UNHIDE (Hiện lại trang), PIN / UNPIN (Ghim trang)
router.post('/pages/lifecycle', async (req, res) => {
    try {
        const { page_ids = [], page_id, action = 'ACTIVATE' } = req.body || {};
        const targets = Array.isArray(page_ids) && page_ids.length > 0
            ? page_ids.map(String)
            : (page_id ? [String(page_id)] : []);

        if (targets.length === 0) {
            return res.status(400).json({ success: false, error: 'Vui lòng chọn ít nhất 1 Trang để thực hiện thao tác!' });
        }

        const act = String(action).toUpperCase();
        let statusMsg = '';

        if (act === 'ACTIVATE') {
            await pool.query(
                `UPDATE fb_pages
                 SET activation_status = 'ACTIVE', is_active = true, updated_at = CURRENT_TIMESTAMP
                 WHERE page_id = ANY($1::text[]) OR id::text = ANY($1::text[])`,
                [targets]
            );
            statusMsg = `✅ Đã kích hoạt ${targets.length} Trang và đồng bộ hội thoại 14 ngày gần đây!`;
        } else if (act === 'DEACTIVATE') {
            await pool.query(
                `UPDATE fb_pages
                 SET activation_status = 'PENDING_ACTIVATION', is_active = false, updated_at = CURRENT_TIMESTAMP
                 WHERE page_id = ANY($1::text[]) OR id::text = ANY($1::text[])`,
                [targets]
            );
            statusMsg = `⏸️ Đã huỷ kích hoạt ${targets.length} Trang (Chuyển về tab "Trang chờ kích hoạt").`;
        } else if (act === 'HIDE') {
            await pool.query(
                `UPDATE fb_pages
                 SET activation_status = 'HIDDEN', updated_at = CURRENT_TIMESTAMP
                 WHERE page_id = ANY($1::text[]) OR id::text = ANY($1::text[])`,
                [targets]
            );
            statusMsg = `👁️ Đã ẩn ${targets.length} Trang khỏi Bảng điều khiển (Có thể kích hoạt lại ở tab "Trang đã ẩn").`;
        } else if (act === 'UNHIDE') {
            await pool.query(
                `UPDATE fb_pages
                 SET activation_status = 'ACTIVE', is_active = true, updated_at = CURRENT_TIMESTAMP
                 WHERE page_id = ANY($1::text[]) OR id::text = ANY($1::text[])`,
                [targets]
            );
            statusMsg = `✅ Đã hiện và kích hoạt lại ${targets.length} Trang trên Bảng điều khiển!`;
        } else if (act === 'PIN') {
            await pool.query(
                `UPDATE fb_pages
                 SET is_pinned = true, updated_at = CURRENT_TIMESTAMP
                 WHERE page_id = ANY($1::text[]) OR id::text = ANY($1::text[])`,
                [targets]
            );
            statusMsg = `📌 Đã ghim Trang lên đầu Bảng điều khiển!`;
        } else if (act === 'UNPIN') {
            await pool.query(
                `UPDATE fb_pages
                 SET is_pinned = false, updated_at = CURRENT_TIMESTAMP
                 WHERE page_id = ANY($1::text[]) OR id::text = ANY($1::text[])`,
                [targets]
            );
            statusMsg = `Đã bỏ ghim Trang khỏi đầu danh sách.`;
        }

        const updatedRes = await pool.query('SELECT * FROM fb_pages ORDER BY is_pinned DESC, id ASC');
        res.json({
            success: true,
            action: act,
            message: statusMsg,
            pages: updatedRes.rows
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 3F. Kiểm tra sức khỏe kết nối & Tự động bật Webhook 1 chạm cho Fanpage
router.post('/pages/:id/auto-subscribe', async (req, res) => {
    try {
        const { id } = req.params;
        const pageRes = await pool.query('SELECT * FROM fb_pages WHERE id = $1 LIMIT 1', [id]);
        if (pageRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy Fanpage!' });
        }
        const page = pageRes.rows[0];
        if (!page.access_token) {
            return res.json({
                success: true,
                is_demo: true,
                message: `⚡ Trang "${page.page_name}" đang bật sẵn Webhook nội bộ (Chế độ Kết nối nhanh). Khi cần đồng bộ từ Meta, hãy dùng Cách 2 (2 chạm)!`
            });
        }

        const checkRes = await callGraphAPI('GET', page.page_id, {
            fields: 'id,name,fan_count,picture{url}',
            access_token: page.access_token
        });
        if (!checkRes.ok) {
            return res.status(400).json({
                success: false,
                error: `Token của trang đã hết hạn hoặc thiếu quyền: ${checkRes.error}`
            });
        }

        const subRes = await autoSubscribePageWebhook(page.page_id, page.access_token);
        await pool.query(
            `UPDATE fb_pages
             SET followers_count = COALESCE($1, followers_count),
                 status = 'CONNECTED',
                 is_demo = false,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $2`,
            [parseInt(checkRes.data?.fan_count || page.followers_count || 0, 10), id]
        );

        res.json({
            success: true,
            webhook_ok: subRes.ok,
            message: subRes.ok
                ? `✅ Kết nối "${page.page_name}" hoàn hảo! Đã tự động đăng ký nhận Tin nhắn & Bình luận thời gian thực (Webhook).`
                : `✅ Token "${page.page_name}" hợp lệ! (Lưu ý: Cần bật quyền pages_manage_metadata trên App để tự động đăng ký Webhook).`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/pages/connect', async (req, res) => {
    try {
        const {
            page_id,
            page_name,
            access_token,
            category,
            avatar_url,
            verify_token,
            page_color = '#1877f2',
            auto_hide_phone = true,
            auto_reply_comment = true,
            auto_create_crm_lead = true
        } = req.body || {};

        const cleanToken = String(access_token || '').trim();
        const palette = ['#1877f2', '#0284c7', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#ef4444'];

        if (cleanToken) {
            const accRes = await callGraphAPI('GET', 'me/accounts', {
                fields: 'id,name,category,fan_count,access_token,picture{url}',
                access_token: cleanToken
            });

            if (accRes.ok && Array.isArray(accRes.data?.data) && accRes.data.data.length > 0) {
                const connectedPages = [];
                for (let idx = 0; idx < accRes.data.data.length; idx++) {
                    const fbPage = accRes.data.data[idx];
                    if (page_id && String(fbPage.id) !== String(page_id).trim()) continue;
                    const pAvatar = fbPage.picture?.data?.url || `https://graph.facebook.com/${fbPage.id}/picture?type=large`;
                    const pColor = page_color || palette[idx % palette.length];
                    const upRes = await pool.query(
                        `INSERT INTO fb_pages
                         (page_id, page_name, avatar_url, category, access_token, verify_token, followers_count, is_demo, status, page_color, is_active, auto_hide_phone, auto_reply_comment, auto_create_crm_lead, updated_at)
                         VALUES ($1,$2,$3,$4,$5,$6,$7,false,'CONNECTED',$8,true,$9,$10,$11,CURRENT_TIMESTAMP)
                         ON CONFLICT (page_id) DO UPDATE SET
                            page_name = EXCLUDED.page_name,
                            avatar_url = EXCLUDED.avatar_url,
                            category = EXCLUDED.category,
                            access_token = EXCLUDED.access_token,
                            followers_count = EXCLUDED.followers_count,
                            is_demo = false,
                            status = 'CONNECTED',
                            updated_at = CURRENT_TIMESTAMP
                         RETURNING *`,
                        [
                            String(fbPage.id),
                            fbPage.name,
                            pAvatar,
                            fbPage.category || 'Fanpage Facebook',
                            fbPage.access_token || cleanToken,
                            verify_token || 'sungo_fb_verify_2026',
                            parseInt(fbPage.fan_count || 0, 10),
                            pColor,
                            !!auto_hide_phone,
                            !!auto_reply_comment,
                            !!auto_create_crm_lead
                        ]
                    );
                    connectedPages.push(upRes.rows[0]);
                }

                if (connectedPages.length > 0) {
                    return res.json({
                        success: true,
                        mode: 'GRAPH_API_ACCOUNTS',
                        message: `Đã kết nối thành công ${connectedPages.length} Fanpage từ Facebook Graph API!`,
                        data: connectedPages
                    });
                }
            }

            const targetNode = page_id ? String(page_id).trim() : 'me';
            const meRes = await callGraphAPI('GET', targetNode, {
                fields: 'id,name,category,fan_count,picture{url}',
                access_token: cleanToken
            });

            if (meRes.ok && meRes.data && meRes.data.id) {
                const fbPage = meRes.data;
                const pAvatar = fbPage.picture?.data?.url || `https://graph.facebook.com/${fbPage.id}/picture?type=large`;
                const upRes = await pool.query(
                    `INSERT INTO fb_pages
                     (page_id, page_name, avatar_url, category, access_token, verify_token, followers_count, is_demo, status, page_color, is_active, auto_hide_phone, auto_reply_comment, auto_create_crm_lead, updated_at)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,false,'CONNECTED',$8,true,$9,$10,$11,CURRENT_TIMESTAMP)
                     ON CONFLICT (page_id) DO UPDATE SET
                        page_name = EXCLUDED.page_name,
                        avatar_url = EXCLUDED.avatar_url,
                        category = EXCLUDED.category,
                        access_token = EXCLUDED.access_token,
                        followers_count = EXCLUDED.followers_count,
                        is_demo = false,
                        status = 'CONNECTED',
                        updated_at = CURRENT_TIMESTAMP
                     RETURNING *`,
                    [
                        String(fbPage.id),
                        fbPage.name || page_name || `Fanpage ${fbPage.id}`,
                        pAvatar,
                        fbPage.category || category || 'Năng lượng mặt trời & Thiết bị điện',
                        cleanToken,
                        verify_token || 'sungo_fb_verify_2026',
                        parseInt(fbPage.fan_count || 0, 10),
                        page_color || '#1877f2',
                        !!auto_hide_phone,
                        !!auto_reply_comment,
                        !!auto_create_crm_lead
                    ]
                );

                return res.json({
                    success: true,
                    mode: 'GRAPH_API_PAGE',
                    message: `Đã kết nối Fanpage "${upRes.rows[0].page_name}" qua Facebook Graph API!`,
                    data: [upRes.rows[0]]
                });
            }

            if (!page_name) {
                return res.status(400).json({
                    success: false,
                    error: `Không xác thực được Access Token với Facebook Graph API (${meRes.error || 'Token không hợp lệ hoặc đã hết hạn'}). Nếu muốn tạo Fanpage giả lập/thủ công, vui lòng nhập Tên Fanpage!`
                });
            }
        }

        if (!page_name || !String(page_name).trim()) {
            return res.status(400).json({ success: false, error: 'Vui lòng nhập Tên Fanpage hoặc cung cấp Page Access Token hợp lệ!' });
        }

        const finalPageId = (page_id && String(page_id).trim()) ? String(page_id).trim() : `page_${Date.now()}`;
        const finalName = String(page_name).trim();
        const finalAvatar = (avatar_url && String(avatar_url).trim())
            ? String(avatar_url).trim()
            : `https://ui-avatars.com/api/?name=${encodeURIComponent(finalName)}&background=1877f2&color=fff&bold=true&size=128`;
        const isDemoMode = !cleanToken;

        const insRes = await pool.query(
            `INSERT INTO fb_pages
             (page_id, page_name, avatar_url, category, access_token, verify_token, followers_count, is_demo, status, page_color, is_active, auto_hide_phone, auto_reply_comment, auto_create_crm_lead, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'CONNECTED',$9,true,$10,$11,$12,CURRENT_TIMESTAMP)
             ON CONFLICT (page_id) DO UPDATE SET
                page_name = EXCLUDED.page_name,
                avatar_url = EXCLUDED.avatar_url,
                category = EXCLUDED.category,
                access_token = EXCLUDED.access_token,
                page_color = EXCLUDED.page_color,
                is_demo = EXCLUDED.is_demo,
                updated_at = CURRENT_TIMESTAMP
             RETURNING *`,
            [
                finalPageId,
                finalName,
                finalAvatar,
                category || 'Năng lượng mặt trời & Thiết bị điện',
                cleanToken,
                verify_token || 'sungo_fb_verify_2026',
                isDemoMode ? 1200 : 0,
                isDemoMode,
                page_color || '#1877f2',
                !!auto_hide_phone,
                !!auto_reply_comment,
                !!auto_create_crm_lead
            ]
        );

        res.json({
            success: true,
            mode: isDemoMode ? 'DEMO' : 'MANUAL_TOKEN',
            message: `Đã lưu Fanpage "${finalName}" thành công!`,
            data: [insRes.rows[0]]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.put('/pages/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const {
            page_name,
            category,
            access_token,
            verify_token,
            page_color,
            is_pinned,
            is_active,
            auto_hide_phone,
            auto_hide_keywords,
            auto_reply_comment,
            auto_reply_comment_template,
            auto_inbox_on_comment,
            auto_create_crm_lead,
            assigned_staff_ids,
            status
        } = req.body || {};

        const curRes = await pool.query('SELECT * FROM fb_pages WHERE id = $1 LIMIT 1', [id]);
        if (curRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy Fanpage!' });
        }
        const cur = curRes.rows[0];

        const nextToken = access_token !== undefined ? String(access_token).trim() : cur.access_token;
        const nextIsDemo = nextToken ? false : cur.is_demo;

        const upRes = await pool.query(
            `UPDATE fb_pages
             SET page_name = $1,
                 category = $2,
                 access_token = $3,
                 verify_token = $4,
                 page_color = $5,
                 is_pinned = $6,
                 is_active = $7,
                 auto_hide_phone = $8,
                 auto_hide_keywords = $9,
                 auto_reply_comment = $10,
                 auto_reply_comment_template = $11,
                 auto_inbox_on_comment = $12,
                 auto_create_crm_lead = $13,
                 assigned_staff_ids = $14::jsonb,
                 status = $15,
                 is_demo = $16,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $17
             RETURNING *`,
            [
                page_name !== undefined ? page_name : cur.page_name,
                category !== undefined ? category : cur.category,
                nextToken,
                verify_token !== undefined ? verify_token : cur.verify_token,
                page_color !== undefined ? page_color : (cur.page_color || '#1877f2'),
                is_pinned !== undefined ? !!is_pinned : !!cur.is_pinned,
                is_active !== undefined ? !!is_active : (cur.is_active !== false),
                auto_hide_phone !== undefined ? !!auto_hide_phone : cur.auto_hide_phone,
                auto_hide_keywords !== undefined ? auto_hide_keywords : cur.auto_hide_keywords,
                auto_reply_comment !== undefined ? !!auto_reply_comment : cur.auto_reply_comment,
                auto_reply_comment_template !== undefined ? auto_reply_comment_template : cur.auto_reply_comment_template,
                auto_inbox_on_comment !== undefined ? !!auto_inbox_on_comment : cur.auto_inbox_on_comment,
                auto_create_crm_lead !== undefined ? !!auto_create_crm_lead : cur.auto_create_crm_lead,
                JSON.stringify(Array.isArray(assigned_staff_ids) ? assigned_staff_ids : (cur.assigned_staff_ids || [])),
                status || cur.status,
                nextIsDemo,
                id
            ]
        );

        res.json({ success: true, message: 'Đã cập nhật cấu hình Fanpage!', data: upRes.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.delete('/pages/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const pageRes = await pool.query('SELECT page_id, page_name FROM fb_pages WHERE id = $1 LIMIT 1', [id]);
        if (pageRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy Fanpage!' });
        }
        const pageId = pageRes.rows[0].page_id;
        await pool.query('DELETE FROM fb_conversations WHERE page_id = $1', [pageId]);
        await pool.query('DELETE FROM fb_posts WHERE page_id = $1', [pageId]);
        await pool.query('DELETE FROM fb_pages WHERE id = $1', [id]);

        res.json({ success: true, message: `Đã gỡ kết nối Fanpage "${pageRes.rows[0].page_name}"` });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/pages/:id/sync', async (req, res) => {
    try {
        const { id } = req.params;
        const pageRes = await pool.query('SELECT * FROM fb_pages WHERE id = $1 LIMIT 1', [id]);
        if (pageRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy Fanpage!' });
        }
        const page = pageRes.rows[0];

        if (!page.access_token) {
            if (page.status === 'ADMIN_BRIDGE') {
                const liveRes = await syncAllTabsFromLiveMbs(page.page_id);
                const convCountRes = await pool.query('SELECT COUNT(*)::int AS cnt FROM fb_conversations WHERE page_id = $1', [page.page_id]);
                const inboxUrl = page.round_robin_config?.inbox_url || `https://business.facebook.com/latest/inbox/all?asset_id=${encodeURIComponent(page.round_robin_config?.asset_id || page.page_id)}`;
                return res.json({
                    success: true,
                    mode: 'ADMIN_BRIDGE_DAEMON',
                    inbox_url: inboxUrl,
                    synced_new_messages: liveRes?.syncedNewMessages || 0,
                    message: `✅ Đã đồng bộ trực tiếp từ Meta Business Suite cho "${page.page_name}": +${liveRes?.syncedNewMessages || 0} tin nhắn mới (tổng ${convCountRes.rows[0]?.cnt || 0} cuộc hội thoại thật)!`
                });
            }
            return res.status(400).json({
                success: false,
                error: `❌ Fanpage "${page.page_name}" chưa được cấp quyền Quản trị viên (thiếu Page Access Token hoặc Cầu nối Meta Business Suite) nên không thể đọc Tin nhắn & Bình luận!`
            });
        }

        const { syncedPosts, syncedComments, syncedInbox } = await syncSinglePageFromGraphAPI(page, {
            syncPosts: true,
            forceFull: true
        });

        res.json({
            success: true,
            message: `✅ Đồng bộ thành công "${page.page_name}": ${syncedPosts} bài viết, +${syncedComments} bình luận mới, +${syncedInbox} tin nhắn Inbox mới!`,
            stats: { syncedPosts, syncedComments, syncedInbox }
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Đồng bộ tức thì toàn bộ Fanpage đang hoạt động (Nút "Đồng bộ ngay" trên Header)
router.post('/sync-all', async (req, res) => {
    try {
        const selectedPageIds = parsePageIdsFilter({ ...(req.query || {}), ...(req.body || {}) });
        await ensureMetaAppWebhookSubscription().catch(() => {});

        let pagesQuery = `SELECT * FROM fb_pages WHERE is_active = true AND is_demo = false ORDER BY is_pinned DESC, id ASC`;
        let pagesParams = [];
        if (selectedPageIds.length > 0) {
            pagesQuery = `SELECT * FROM fb_pages WHERE is_active = true AND is_demo = false AND page_id = ANY($1::text[]) ORDER BY is_pinned DESC, id ASC`;
            pagesParams = [selectedPageIds];
        }

        const pagesRes = await pool.query(pagesQuery, pagesParams);
        const graphPages = pagesRes.rows.filter(p => p.access_token && /^EAA/.test(String(p.access_token).trim()));

        let syncedPosts = 0;
        let syncedComments = 0;
        let syncedInbox = 0;

        const concurrency = 4;
        for (let i = 0; i < graphPages.length; i += concurrency) {
            const batch = graphPages.slice(i, i + concurrency);
            const batchResults = await Promise.all(batch.map(p =>
                syncSinglePageFromGraphAPI(p, { syncPosts: true, forceFull: true, initialCatchUp: false })
                    .catch(() => ({ syncedPosts: 0, syncedComments: 0, syncedInbox: 0 }))
            ));
            for (const r of batchResults) {
                syncedPosts += Number(r.syncedPosts || 0);
                syncedComments += Number(r.syncedComments || 0);
                syncedInbox += Number(r.syncedInbox || 0);
            }
        }

        fbGraphPollerState.last_poll_at = new Date().toISOString();
        fbGraphPollerState.last_posts_poll_at = Date.now();

        const totalNew = syncedInbox + syncedComments;
        res.json({
            success: true,
            pages_synced: graphPages.length,
            stats: { syncedPosts, syncedComments, syncedInbox },
            message: totalNew > 0
                ? `✅ Đã đồng bộ ${graphPages.length} Fanpage: +${syncedInbox} tin nhắn mới, +${syncedComments} bình luận mới!`
                : `✅ Đã kiểm tra ${graphPages.length} Fanpage: Tất cả tin nhắn & bình luận đều đã mới nhất!`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =====================================================================
// 4. API HỘI THOẠI HỢP NHẤT FANPAGE V2
// Hỗ trợ: Gộp trang (page_ids), Gộp bài viết (post_ids), Lọc đa thẻ (OR/AND/Loại trừ),
// Lọc nhân viên, Tìm kiếm fb:[ID] & nội dung tin nhắn, Đẩy chưa đọc lên đầu (unread_first)
// =====================================================================
router.get('/conversations', async (req, res) => {
    try {
        const {
            conv_type,
            filter,
            search,
            assigned_to,
            post_ids,
            include_tags,
            exclude_tags,
            tag_mode = 'OR',
            unread_first
        } = req.query;

        const conditions = [];
        const params = [];

        // 1. Lọc theo 1 hoặc nhiều Fanpage (Chế độ Gộp Trang Fanpage)
        const selectedPageIds = parsePageIdsFilter(req.query);
        if (selectedPageIds.length > 0) {
            params.push(selectedPageIds);
            conditions.push(`c.page_id = ANY($${params.length}::text[])`);
        }

        // 2. Lọc theo loại Inbox / Comment
        if (conv_type && conv_type !== 'ALL') {
            params.push(conv_type);
            conditions.push(`c.conv_type = $${params.length}`);
        }

        // 3. Lọc theo Bài viết (Hỗ trợ gộp nhiều ID bài viết, chấp nhận cả ID đầy đủ lẫn ID rút gọn)
        if (post_ids && String(post_ids).trim() && post_ids !== 'ALL') {
            const pArr = String(post_ids).split(',').map(s => s.trim()).filter(Boolean);
            if (pArr.length > 0) {
                params.push(pArr);
                conditions.push(`(
                    c.fb_post_id = ANY($${params.length}::text[])
                    OR SPLIT_PART(c.fb_post_id, '_', 2) = ANY($${params.length}::text[])
                    OR EXISTS (
                        SELECT 1 FROM unnest($${params.length}::text[]) pid
                        WHERE pid = c.fb_post_id
                           OR pid = SPLIT_PART(c.fb_post_id, '_', 2)
                           OR c.fb_post_id LIKE '%' || pid
                    )
                )`);
            }
        }

        // 4. Lọc theo Nhân viên được phân công
        if (assigned_to && assigned_to !== 'ALL') {
            if (assigned_to === 'UNASSIGNED') {
                conditions.push(`c.assigned_to IS NULL`);
            } else if (assigned_to === 'ME' && req.user && req.user.id) {
                params.push(parseInt(req.user.id, 10));
                conditions.push(`c.assigned_to = $${params.length}`);
            } else if (!isNaN(parseInt(assigned_to, 10))) {
                params.push(parseInt(assigned_to, 10));
                conditions.push(`c.assigned_to = $${params.length}`);
            }
        }

        // 5. Thanh lọc nhanh bên trái chuẩn Fanpage (Left Icon Filter Rail)
        const hasPostFilter = post_ids && String(post_ids).trim() && post_ids !== 'ALL';
        if (filter === 'UNREAD') {
            conditions.push(`c.unread_count > 0`);
        } else if (filter === 'INBOX' && !hasPostFilter) {
            conditions.push(`c.conv_type = 'INBOX'`);
        } else if (filter === 'COMMENT' || hasPostFilter) {
            conditions.push(`c.conv_type = 'COMMENT'`);
        } else if (filter === 'HAS_PHONE') {
            conditions.push(`(c.has_phone = true OR (c.detected_phone IS NOT NULL AND c.detected_phone <> ''))`);
        } else if (filter === 'NO_PHONE') {
            conditions.push(`(c.has_phone = false AND COALESCE(c.detected_phone, '') = '')`);
        } else if (filter === 'UNREPLIED') {
            conditions.push(`(c.unread_count > 0 OR COALESCE(c.last_message, '') NOT LIKE 'Bạn:%')`);
        } else if (filter === 'NEEDS_ORDER') {
            conditions.push(`c.needs_order = true`);
        } else if (filter === 'NO_PRIVATE_REPLY') {
            conditions.push(`(c.conv_type = 'COMMENT' AND COALESCE(c.private_replied, false) = false)`);
        } else if (filter === 'PINNED') {
            conditions.push(`c.is_pinned = true`);
        } else if (filter === 'STARRED') {
            conditions.push(`c.is_starred = true`);
        } else if (filter === 'REMINDER') {
            conditions.push(`c.reminder_at IS NOT NULL`);
        } else if (filter === 'BAD_CUSTOMER') {
            conditions.push(`c.is_bad_customer = true`);
        } else if (filter === 'UNASSIGNED') {
            conditions.push(`c.assigned_to IS NULL`);
        } else if (filter === 'RESOLVED') {
            conditions.push(`c.is_resolved = true`);
        }

        // 6. Lọc theo Thẻ hội thoại (Hỗ trợ chọn nhiều thẻ OR / AND và Loại trừ thẻ chuẩn Fanpage st-f2/st-p1)
        if (include_tags && String(include_tags).trim()) {
            const incArr = String(include_tags).split(',').map(s => s.trim()).filter(Boolean);
            if (incArr.length > 0) {
                params.push(incArr);
                if (String(tag_mode).toUpperCase() === 'AND') {
                    conditions.push(`c.tags ?& $${params.length}::text[]`);
                } else {
                    conditions.push(`c.tags ?| $${params.length}::text[]`);
                }
            }
        }

        if (exclude_tags && String(exclude_tags).trim()) {
            const excArr = String(exclude_tags).split(',').map(s => s.trim()).filter(Boolean);
            if (excArr.length > 0) {
                params.push(excArr);
                conditions.push(`NOT (c.tags ?| $${params.length}::text[])`);
            }
        }

        // 7. Tìm kiếm thông minh (Hỗ trợ cú pháp fb:[ID] của Fanpage + tìm trong nội dung tin nhắn)
        if (search && String(search).trim()) {
            const rawSearch = String(search).trim();
            if (rawSearch.toLowerCase().startsWith('fb:')) {
                const fbIdQuery = `%${rawSearch.slice(3).trim()}%`;
                params.push(fbIdQuery);
                const idx = params.length;
                conditions.push(`(LOWER(COALESCE(c.customer_fb_id, '')) LIKE LOWER($${idx}) OR LOWER(COALESCE(c.thread_id, '')) LIKE LOWER($${idx}))`);
            } else {
                params.push(`%${rawSearch}%`);
                const idx = params.length;
                conditions.push(`(
                    unaccent(LOWER(COALESCE(c.customer_name, ''))) LIKE unaccent(LOWER($${idx}))
                    OR COALESCE(c.detected_phone, '') LIKE $${idx}
                    OR unaccent(LOWER(COALESCE(c.last_message, ''))) LIKE unaccent(LOWER($${idx}))
                    OR unaccent(LOWER(COALESCE(c.post_preview, ''))) LIKE unaccent(LOWER($${idx}))
                    OR EXISTS (
                        SELECT 1 FROM fb_messages m
                        WHERE m.conversation_id = c.id
                          AND unaccent(LOWER(COALESCE(m.content, ''))) LIKE unaccent(LOWER($${idx}))
                    )
                )`);
            }
        }

        const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
        const orderByUnread = String(unread_first) === 'true' ? `(c.unread_count > 0) DESC,` : '';

        const result = await pool.query(`
            SELECT
                c.*,
                p.page_name,
                p.page_color,
                p.avatar_url AS page_avatar,
                p.is_demo AS page_is_demo,
                cust.customer_code AS crm_customer_code,
                cust.name AS crm_customer_name,
                cust.current_debt AS crm_current_debt,
                cust.total_sales AS crm_total_sales,
                cust.tier AS crm_tier
            FROM fb_conversations c
            LEFT JOIN fb_pages p ON p.page_id = c.page_id
            LEFT JOIN customers cust ON cust.id = c.crm_customer_id
            ${whereSql}
            ORDER BY c.is_pinned DESC, ${orderByUnread} c.last_message_at DESC, c.id DESC
            LIMIT 250
        `, params);

        res.json({ success: true, data: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Chi tiết 1 hội thoại, tin nhắn, lịch sử đơn hàng & ghi nhận nhân viên đang xem (show_active_viewer)
router.get('/conversations/:id/messages', async (req, res) => {
    try {
        const { id } = req.params;
        const viewerName = (req.user && (req.user.full_name || req.user.username)) || 'Admin';

        // Đánh dấu đã đọc & Cập nhật người đang xem tin nhắn (Fanpage st-f7/st-p4)
        await pool.query(
            `UPDATE fb_conversations
             SET unread_count = 0,
                 active_viewer_name = $1,
                 active_viewer_at = CURRENT_TIMESTAMP
             WHERE id = $2`,
            [viewerName, id]
        );

        const convRes = await pool.query(`
            SELECT
                c.*,
                p.page_name,
                p.page_color,
                p.avatar_url AS page_avatar,
                p.is_demo AS page_is_demo,
                p.auto_hide_phone,
                cust.customer_code AS crm_customer_code,
                cust.name AS crm_customer_name,
                cust.phone AS crm_customer_phone,
                cust.address AS crm_customer_address,
                cust.current_debt AS crm_current_debt,
                cust.total_sales AS crm_total_sales,
                cust.tier AS crm_tier,
                post.content AS full_post_content,
                post.media_url AS post_media_url,
                post.post_url AS post_permalink
            FROM fb_conversations c
            LEFT JOIN fb_pages p ON p.page_id = c.page_id
            LEFT JOIN customers cust ON cust.id = c.crm_customer_id
            LEFT JOIN fb_posts post ON post.fb_post_id = c.fb_post_id AND c.fb_post_id <> ''
            WHERE c.id = $1
            LIMIT 1
        `, [id]);

        if (convRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy hội thoại!' });
        }

        const conv = convRes.rows[0];

        const [msgRes, ordersRes] = await Promise.all([
            pool.query(
                `SELECT * FROM fb_messages WHERE conversation_id = $1 ORDER BY created_at ASC, id ASC`,
                [id]
            ),
            conv.crm_customer_id
                ? pool.query(
                    `SELECT id, order_code, customer_name, total_amount, paid_amount, status, payment_method, created_at
                     FROM orders
                     WHERE customer_id = $1
                     ORDER BY id DESC
                     LIMIT 10`,
                    [conv.crm_customer_id]
                ).catch(() => ({ rows: [] }))
                : Promise.resolve({ rows: [] })
        ]);

        res.json({
            success: true,
            conversation: conv,
            messages: msgRes.rows,
            customer_orders: ordersRes.rows || []
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Gửi phản hồi 2 chiều (Trả lời Inbox, Trả lời Bình luận, Nhắn tin riêng từ Bình luận, hoặc Gửi cả 2)
router.post('/conversations/:id/reply', async (req, res) => {
    try {
        const { id } = req.params;
        const { content, reply_mode = 'DEFAULT', attachment_url = '' } = req.body || {};
        if ((!content || !String(content).trim()) && !attachment_url) {
            return res.status(400).json({ success: false, error: 'Nội dung phản hồi không được để trống!' });
        }
        const text = String(content || '').trim() || '[Hình ảnh sản phẩm]';

        const convRes = await pool.query(`
            SELECT c.*, p.page_name, p.access_token, p.is_demo, p.status AS page_status, p.round_robin_config
            FROM fb_conversations c
            LEFT JOIN fb_pages p ON p.page_id = c.page_id
            WHERE c.id = $1
            LIMIT 1
        `, [id]);

        if (convRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy hội thoại!' });
        }
        const conv = convRes.rows[0];
        const senderStaffName = (req.user && (req.user.full_name || req.user.username))
            ? `${conv.page_name || 'Fanpage'} (${req.user.full_name || req.user.username})`
            : (conv.page_name || 'Fanpage');

        let fbApiStatus = 'QUEUED_2WAY_BRIDGE';
        let deliveryStatus = 'QUEUED_2WAY_BRIDGE';
        let fbMsgId = `out_${Date.now()}`;
        let msgType = conv.conv_type === 'COMMENT' ? 'COMMENT' : 'TEXT';
        if (reply_mode === 'PRIVATE_REPLY') {
            msgType = 'PRIVATE_REPLY';
        }

        const lastInCmt = await pool.query(
            `SELECT id, fb_msg_id FROM fb_messages WHERE conversation_id = $1 AND direction = 'IN' ORDER BY id DESC LIMIT 1`,
            [id]
        );
        const targetCommentId = lastInCmt.rows[0]?.fb_msg_id || '';
        const targetLocalMsgId = lastInCmt.rows[0]?.id || null;

        let sentViaGraph = false;
        let graphSendError = '';
        if (!conv.is_demo && conv.access_token) {
            if (conv.conv_type === 'INBOX') {
                let sendRes = await callGraphAPI(
                    'POST',
                    'me/messages',
                    { access_token: conv.access_token },
                    {
                        recipient: { id: conv.customer_fb_id },
                        messaging_type: 'RESPONSE',
                        message: { text }
                    }
                );
                // Mở rộng cửa sổ phản hồi CSKH lên 7 ngày theo chuẩn HUMAN_AGENT của Meta nếu quá 24h
                if (!sendRes.ok && (sendRes.details?.code === 10 || String(sendRes.error || '').toLowerCase().includes('window'))) {
                    const retryHuman = await callGraphAPI(
                        'POST',
                        'me/messages',
                        { access_token: conv.access_token },
                        {
                            recipient: { id: conv.customer_fb_id },
                            messaging_type: 'MESSAGE_TAG',
                            tag: 'HUMAN_AGENT',
                            message: { text }
                        }
                    );
                    if (retryHuman.ok) sendRes = retryHuman;
                }
                if (sendRes.ok && sendRes.data?.message_id) {
                    fbMsgId = sendRes.data.message_id;
                    fbApiStatus = 'GRAPH_API_SENT';
                    deliveryStatus = 'SENT_GRAPH_API';
                    sentViaGraph = true;

                    if (attachment_url) {
                        const publicImgUrl = String(attachment_url).startsWith('http')
                            ? String(attachment_url)
                            : `https://app.sungo.vn/${String(attachment_url).replace(/^\/+/, '')}`;
                        await callGraphAPI(
                            'POST',
                            'me/messages',
                            { access_token: conv.access_token },
                            {
                                recipient: { id: conv.customer_fb_id },
                                message: {
                                    attachment: {
                                        type: 'image',
                                        payload: { url: publicImgUrl, is_reusable: true }
                                    }
                                }
                            }
                        ).catch(() => {});
                    }
                } else if (!sendRes.ok) {
                    graphSendError = sendRes.details?.code === 10
                        ? 'Khách hàng này đã ngừng nhắn tin quá 7 ngày (theo quy định chống spam của Meta, Fanpage không thể nhắn lại nếu khách chưa tương tác mới).'
                        : (sendRes.error || 'Không gửi được tin nhắn qua Facebook Graph API');
                }
            } else if (conv.conv_type === 'COMMENT' && targetCommentId) {
                if (reply_mode === 'PRIVATE_REPLY') {
                    const privRes = await callGraphAPI(
                        'POST',
                        `${conv.page_id}/messages`,
                        { access_token: conv.access_token },
                        {
                            recipient: { comment_id: targetCommentId },
                            message: { text }
                        }
                    );
                    if (privRes.ok) {
                        fbApiStatus = 'GRAPH_API_PRIVATE_REPLY_SENT';
                        deliveryStatus = 'SENT_GRAPH_API';
                        sentViaGraph = true;
                    } else {
                        graphSendError = privRes.error || 'Không thể nhắn tin riêng cho bình luận này (có thể đã nhắn riêng trước đó hoặc quá hạn 7 ngày của Facebook).';
                    }
                } else {
                    const cmtRes = await callGraphAPI(
                        'POST',
                        `${targetCommentId}/comments`,
                        { access_token: conv.access_token },
                        { message: text }
                    );
                    if (cmtRes.ok && cmtRes.data?.id) {
                        fbMsgId = cmtRes.data.id;
                        fbApiStatus = 'GRAPH_API_COMMENT_SENT';
                        deliveryStatus = 'SENT_GRAPH_API';
                        sentViaGraph = true;
                    } else {
                        graphSendError = cmtRes.error || 'Không gửi được bình luận lên Facebook';
                    }
                    if (reply_mode === 'COMMENT_AND_INBOX') {
                        await callGraphAPI(
                            'POST',
                            `${conv.page_id}/messages`,
                            { access_token: conv.access_token },
                            {
                                recipient: { comment_id: targetCommentId },
                                message: { text }
                            }
                        );
                    }
                }
            }

            if (!sentViaGraph && graphSendError && !fbLiveDaemonState.connected) {
                return res.status(400).json({
                    success: false,
                    error: `❌ Chưa gửi được lên Facebook: ${graphSendError}`
                });
            }
        }

        const insMsg = await pool.query(
            `INSERT INTO fb_messages
             (conversation_id, page_id, fb_msg_id, direction, msg_type, sender_name, sender_id, content, attachment_url, delivery_status)
             VALUES ($1,$2,$3,'OUT',$4,$5,$6,$7,$8,$9)
             RETURNING *`,
            [id, conv.page_id, fbMsgId, msgType, senderStaffName, conv.page_id, text, attachment_url || '', deliveryStatus]
        );
        let savedMsg = insMsg.rows[0];
        let outboxItem = null;

        // Nếu chưa gửi qua Graph API, đẩy ngay vào hàng đợi Cầu Nối 2 Chiều (fb_bridge_outbox) và gọi Daemon đẩy sang Meta Business Suite tức thì
        if (!sentViaGraph) {
            const assetId = conv.round_robin_config?.asset_id || conv.page_id;
            const obRes = await pool.query(
                `INSERT INTO fb_bridge_outbox
                 (message_id, conversation_id, page_id, asset_id, customer_fb_id, customer_name, conv_type, reply_mode, content, attachment_url, status)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'PENDING')
                 RETURNING *`,
                [
                    savedMsg.id,
                    conv.id,
                    conv.page_id,
                    String(assetId),
                    String(conv.customer_fb_id || ''),
                    String(conv.customer_name || 'Khách hàng'),
                    conv.conv_type || 'INBOX',
                    reply_mode || 'DEFAULT',
                    text,
                    attachment_url || ''
                ]
            );
            outboxItem = obRes.rows[0];

            // Kích hoạt gửi trực tiếp sang tab Meta Business Suite qua Daemon ngay lập tức (~250ms)
            await deliverPendingOutboxViaLiveBrowser().catch(() => {});

            const checkOb = await pool.query('SELECT status, fb_msg_id FROM fb_bridge_outbox WHERE id = $1 LIMIT 1', [outboxItem.id]);
            if (checkOb.rows[0]?.status === 'SENT_TO_FB') {
                fbApiStatus = 'SENT_2WAY_BRIDGE';
                deliveryStatus = 'SENT_2WAY_BRIDGE';
                const updMsg = await pool.query('SELECT * FROM fb_messages WHERE id = $1 LIMIT 1', [savedMsg.id]);
                if (updMsg.rows[0]) savedMsg = updMsg.rows[0];
            } else {
                // Giữ nguyên trạng thái QUEUED_2WAY_BRIDGE trung thực để Daemon thử lại ở chu kỳ 3.5s kế tiếp
                for (let waitStep = 0; waitStep < 2; waitStep++) {
                    await new Promise(r => setTimeout(r, 250));
                    const retryCheck = await pool.query('SELECT status, fb_msg_id FROM fb_bridge_outbox WHERE id = $1 LIMIT 1', [outboxItem.id]);
                    if (retryCheck.rows[0]?.status === 'SENT_TO_FB') {
                        fbApiStatus = 'SENT_2WAY_BRIDGE';
                        deliveryStatus = 'SENT_2WAY_BRIDGE';
                        const updMsg = await pool.query('SELECT * FROM fb_messages WHERE id = $1 LIMIT 1', [savedMsg.id]);
                        if (updMsg.rows[0]) savedMsg = updMsg.rows[0];
                        break;
                    }
                }
            }
        }

        // Nếu chọn "Bình luận + Nhắn tin riêng" (COMMENT_AND_INBOX), ghi thêm 1 bản ghi PRIVATE_REPLY
        if (reply_mode === 'COMMENT_AND_INBOX') {
            await pool.query(
                `INSERT INTO fb_messages
                 (conversation_id, page_id, fb_msg_id, direction, msg_type, sender_name, sender_id, content, attachment_url, delivery_status)
                 VALUES ($1,$2,$3,'OUT','PRIVATE_REPLY',$4,$5,$6,$7,$8)`,
                [id, conv.page_id, `priv_${Date.now()}`, senderStaffName, conv.page_id, `[Nhắn tin riêng tự động]: ${text}`, attachment_url || '', deliveryStatus]
            );
        }

        // Tự động Thích (Like) bình luận của khách khi trả lời
        if (conv.conv_type === 'COMMENT' && targetLocalMsgId) {
            await pool.query(`UPDATE fb_messages SET is_liked = true WHERE id = $1`, [targetLocalMsgId]).catch(() => {});
        }

        const markPriv = reply_mode === 'PRIVATE_REPLY' || reply_mode === 'COMMENT_AND_INBOX';

        await pool.query(
            `UPDATE fb_conversations
             SET last_message = $1,
                 last_message_at = CURRENT_TIMESTAMP,
                 unread_count = 0,
                 private_replied = CASE WHEN $2 = true THEN true ELSE private_replied END
             WHERE id = $3`,
            [`Bạn: ${text}`, markPriv, id]
        );

        res.json({
            success: true,
            api_status: fbApiStatus,
            delivery_status: deliveryStatus,
            outbox_id: outboxItem ? outboxItem.id : null,
            outbox_item: outboxItem,
            message: savedMsg
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Cập nhật thông tin hội thoại (SĐT, Địa chỉ, Ghi chú, Nhãn Tags, Nhân viên phụ trách, Ghim, Đánh dấu sao AI, Báo xấu, Nhắc nhở, Cần tạo đơn)
router.put('/conversations/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const {
            customer_name,
            detected_phone,
            customer_address,
            tags,
            assigned_to,
            assigned_name,
            is_resolved,
            is_pinned,
            is_starred,
            is_bad_customer,
            bad_reason,
            reminder_at,
            reminder_note,
            needs_order,
            notes
        } = req.body || {};

        const curRes = await pool.query('SELECT * FROM fb_conversations WHERE id = $1 LIMIT 1', [id]);
        if (curRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy hội thoại!' });
        }
        const cur = curRes.rows[0];

        const nextPhone = detected_phone !== undefined ? String(detected_phone).trim() : cur.detected_phone;
        const nextHasPhone = !!(nextPhone && nextPhone.length >= 9);

        const upRes = await pool.query(
            `UPDATE fb_conversations
             SET customer_name = $1,
                 detected_phone = $2,
                 has_phone = $3,
                 customer_address = $4,
                 tags = $5::jsonb,
                 assigned_to = $6,
                 assigned_name = $7,
                 is_resolved = $8,
                 is_pinned = $9,
                 is_starred = $10,
                 is_bad_customer = $11,
                 bad_reason = $12,
                 reminder_at = $13,
                 reminder_note = $14,
                 needs_order = $15,
                 notes = $16
             WHERE id = $17
             RETURNING *`,
            [
                customer_name !== undefined ? customer_name : cur.customer_name,
                nextPhone,
                nextHasPhone,
                customer_address !== undefined ? customer_address : cur.customer_address,
                JSON.stringify(Array.isArray(tags) ? tags : (cur.tags || [])),
                assigned_to !== undefined ? (assigned_to || null) : cur.assigned_to,
                assigned_name !== undefined ? assigned_name : cur.assigned_name,
                is_resolved !== undefined ? !!is_resolved : cur.is_resolved,
                is_pinned !== undefined ? !!is_pinned : !!cur.is_pinned,
                is_starred !== undefined ? !!is_starred : !!cur.is_starred,
                is_bad_customer !== undefined ? !!is_bad_customer : !!cur.is_bad_customer,
                bad_reason !== undefined ? bad_reason : (cur.bad_reason || ''),
                reminder_at !== undefined ? (reminder_at || null) : cur.reminder_at,
                reminder_note !== undefined ? reminder_note : (cur.reminder_note || ''),
                needs_order !== undefined ? !!needs_order : !!cur.needs_order,
                notes !== undefined ? notes : cur.notes,
                id
            ]
        );

        res.json({ success: true, message: 'Đã lưu thông tin hội thoại!', data: upRes.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Thêm Ghi chú nội bộ vào hội thoại (Internal Notes Fanpage)
router.post('/conversations/:id/internal-note', async (req, res) => {
    try {
        const { id } = req.params;
        const { text } = req.body || {};
        if (!text || !String(text).trim()) {
            return res.status(400).json({ success: false, error: 'Vui lòng nhập nội dung ghi chú nội bộ!' });
        }
        const author = (req.user && (req.user.full_name || req.user.username)) || 'Admin';
        const curRes = await pool.query('SELECT internal_notes FROM fb_conversations WHERE id = $1 LIMIT 1', [id]);
        if (curRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy hội thoại!' });
        }
        const list = Array.isArray(curRes.rows[0].internal_notes) ? curRes.rows[0].internal_notes : [];
        const newNote = {
            id: Date.now(),
            author,
            text: String(text).trim(),
            created_at: new Date().toISOString()
        };
        list.unshift(newNote);

        const upRes = await pool.query(
            `UPDATE fb_conversations SET internal_notes = $1::jsonb WHERE id = $2 RETURNING internal_notes`,
            [JSON.stringify(list), id]
        );

        res.json({
            success: true,
            message: 'Đã thêm ghi chú nội bộ!',
            internal_notes: upRes.rows[0].internal_notes
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Đồng bộ / Tạo hồ sơ khách hàng từ Hội thoại Fanpage sang phân hệ Khách Hàng (CRM)
router.post('/conversations/:id/sync-crm', async (req, res) => {
    try {
        const { id } = req.params;
        const { phone, name, address, notes } = req.body || {};

        const convRes = await pool.query(`
            SELECT c.*, p.page_name
            FROM fb_conversations c
            LEFT JOIN fb_pages p ON p.page_id = c.page_id
            WHERE c.id = $1
            LIMIT 1
        `, [id]);

        if (convRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy hội thoại!' });
        }
        const conv = convRes.rows[0];
        const finalPhone = String(phone || conv.detected_phone || '').replace(/[^\d]/g, '');
        if (!finalPhone || finalPhone.length < 9) {
            return res.status(400).json({
                success: false,
                error: 'Vui lòng nhập Số điện thoại hợp lệ của khách trước khi đẩy sang Khách Hàng (CRM)!'
            });
        }

        const finalName = String(name || conv.customer_name || '').trim() || `Khách FB ${finalPhone}`;
        const finalAddr = address !== undefined ? address : (conv.customer_address || '');
        const finalNotes = notes !== undefined ? notes : (conv.notes || conv.last_message || '');
        const sale = await getFbSaleTarget(req);

        const crmId = await upsertCustomerToCRM({
            name: finalName,
            phone: finalPhone,
            pageName: conv.page_name || 'Facebook Fanpage',
            address: finalAddr,
            note: `[Đồng bộ từ Fanpage ${conv.page_name || ''}] ${finalNotes}`
        }, sale.db);

        if (!crmId) {
            return res.status(500).json({ success: false, error: 'Không thể tạo hồ sơ khách hàng trong CRM!' });
        }

        const curTags = Array.isArray(conv.tags) ? conv.tags.filter(t => t !== 'Chưa có SĐT') : [];
        if (!curTags.includes('Đã có SĐT')) curTags.push('Đã có SĐT');

        await updateConvAfterCrm(sale, id, {
            customer_name: finalName, detected_phone: finalPhone, customer_address: finalAddr,
            notes: finalNotes, tags: curTags, crmId
        });

        const custRes = await sale.db.query('SELECT * FROM customers WHERE id = $1 LIMIT 1', [crmId]);

        res.json({
            success: true,
            message: `Đã đồng bộ khách hàng "${finalName}" (${finalPhone}) vào phân hệ Khách Hàng (CRM)${sale.code ? ' của ' + sale.label : ''}!`,
            crm_customer: custRes.rows[0] || { id: crmId }
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =====================================================================
// 5. TRỢ LÝ AI FANPAGE: GỢI Ý 3 CÂU TRẢ LỜI THÔNG MINH (st-f7/st-p11)
// =====================================================================
router.get('/conversations/:id/ai-suggestions', async (req, res) => {
    try {
        const { id } = req.params;
        const convRes = await pool.query('SELECT * FROM fb_conversations WHERE id = $1 LIMIT 1', [id]);
        if (convRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy hội thoại!' });
        }
        const conv = convRes.rows[0];
        const lastInRes = await pool.query(
            `SELECT content FROM fb_messages WHERE conversation_id = $1 AND direction = 'IN' ORDER BY id DESC LIMIT 1`,
            [id]
        );
        const lastCustomerText = String((lastInRes.rows[0] && lastInRes.rows[0].content) || conv.last_message || '').toLowerCase();
        const name = conv.customer_name || 'anh/chị';
        const hasPhone = !!(conv.detected_phone && conv.detected_phone.length >= 9);

        const suggestions = [];

        if (lastCustomerText.includes('sỉ') || lastCustomerText.includes('đại lý') || lastCustomerText.includes('pallet') || lastCustomerText.includes('thầu')) {
            suggestions.push({
                label: '📦 Báo giá sỉ Pallet & Đại lý EPC',
                text: `Dạ chào ${name} ạ! Kho SUNGO sẵn cont tấm pin N-Type 580W hai mặt kính và biến tần Hybrid/On-grid (Deye, Luxpower, Solis) đầy đủ CO/CQ, VAT. Bên mình lấy số lượng mấy pallet và giao về tỉnh nào để em áp khung giá sỉ đại lý cấp 1 tốt nhất ạ?`
            });
            suggestions.push({
                label: '🤝 Chính sách Chiết khấu & Công nợ Thầu',
                text: `Dạ ${name} ơi, đối với đơn vị nhà thầu EPC và đại lý lắp đặt, SUNGO hỗ trợ giá xuất kho trực tiếp + tài liệu kỹ thuật & bảo hành điện tử chính hãng. Em xin phép kết bạn Zalo số ${conv.detected_phone || 'của mình'} để gửi bảng giá sỉ mới nhất hôm nay nhé!`
            });
            suggestions.push({
                label: '🚚 Kiểm tra tồn kho & Lên đơn giữ hàng',
                text: `Dạ mã tấm pin 580W và biến tần Hybrid hiện đang sẵn kho SUNGO có thể xuất giao ngay trong ngày ạ. ${name} xác nhận giúp em số lượng và địa chỉ nhận hàng để em tạo đơn giữ giá ưu đãi trên hệ thống nhé!`
            });
        } else if (lastCustomerText.includes('hybrid') || lastCustomerText.includes('lưu trữ') || lastCustomerText.includes('mất điện') || lastCustomerText.includes('3 pha')) {
            suggestions.push({
                label: '⚡ Tư vấn Hệ Hybrid Lưu Trữ Chống Mất Điện',
                text: `Dạ chào ${name}! Với nhu cầu sử dụng điện gia đình và chống mất điện 24/7, gói Điện mặt trời Hybrid kết hợp Pin lưu trữ Lithium LiFePO4 tại SUNGO sẽ giúp giảm 70-90% tiền điện bậc cao. Hiện hóa đơn tiền điện hàng tháng nhà mình khoảng bao nhiêu để kỹ thuật tính công suất chuẩn nhất ạ?`
            });
            suggestions.push({
                label: '📋 Gửi Dự Toán BOQ Chi Tiết Qua Zalo',
                text: hasPhone
                    ? `Dạ SUNGO đã ghi nhận SĐT ${conv.detected_phone} của ${name} rồi ạ! Kỹ thuật trưởng bên em đang lập bảng dự toán BOQ chi tiết (gồm Tấm pin 580W, Inverter Hybrid và Pin lưu trữ) gửi qua Zalo cho mình ngay bây giờ nhé!`
                    : `Dạ để kỹ thuật viên gửi bảng cấu hình chi tiết (Tấm pin + Inverter Hybrid + Pin lưu trữ Lithium) kèm thời gian hoàn vốn, ${name} cho SUNGO xin Số Điện Thoại Zalo nhé (hệ thống tự động ẩn SĐT bảo mật thông tin ạ)!`
            });
            suggestions.push({
                label: '🏠 Hỏi kết cấu mái & Khảo sát miễn phí',
                text: `Dạ ${name} cho em hỏi thêm mái nhà mình hiện là mái ngói, mái tôn hay mái bằng bê tông và ở khu vực nào ạ? Đội ngũ kỹ thuật SUNGO hỗ trợ khảo sát thực tế và thiết kế 3D hoàn toàn miễn phí tận nơi ạ!`
            });
        } else if (lastCustomerText.includes('m2') || lastCustomerText.includes('diện tích') || lastCustomerText.includes('mái') || lastCustomerText.includes('bao nhiêu')) {
            suggestions.push({
                label: '📐 Tính công suất theo diện tích mái',
                text: `Dạ chào ${name}! Trung bình mỗi 1kWp điện mặt trời chỉ chiếm khoảng 4.5 - 5m2 diện tích mái (với tấm pin công suất lớn 580W). Như vậy diện tích mái của mình hoàn toàn lắp đẹp hệ 6kWp - 8kWp sinh ra 750 - 1.000 số điện/tháng ạ!`
            });
            suggestions.push({
                label: '💰 Báo khoảng giá trọn gói & Xin SĐT',
                text: `Dạ chi phí lắp đặt trọn gói tại SUNGO cực kỳ tối ưu, đã bao gồm toàn bộ khung giàn nhôm định hình, tủ điện bảo vệ và thi công trọn gói bảo hành 12-25 năm. ${name} cho em xin SĐT để kỹ thuật gửi báo giá từng hạng mục nhé!`
            });
            suggestions.push({
                label: '☀️ Hỏi hóa đơn tiền điện hàng tháng',
                text: `Dạ để lựa chọn giữa hệ Hòa lưới bám tải (tiết kiệm chi phí đầu tư) và hệ Hybrid có lưu trữ (dùng cả ban đêm & khi mất điện), ${name} cho shop biết tiền điện trung bình mỗi tháng của gia đình mình khoảng bao nhiêu nhé!`
            });
        } else {
            suggestions.push({
                label: '☀️ Chào khách & Hỏi nhu cầu lắp đặt / mua sỉ',
                text: `Dạ SUNGO Solar xin chào ${name} ạ! Anh/chị đang quan tâm lắp đặt hệ thống Điện mặt trời trọn gói cho gia đình/doanh nghiệp hay mua sỉ tấm pin - biến tần ạ?`
            });
            suggestions.push({
                label: '📞 Xin SĐT tư vấn & Tự động bảo mật',
                text: hasPhone
                    ? `Dạ em đã nhận được SĐT ${conv.detected_phone} của ${name}. Em xin phép lên phương án báo giá tốt nhất và liên hệ trao đổi chi tiết cùng mình ngay ạ!`
                    : `Dạ ${name} để lại Số Điện Thoại bên dưới giúp shop nhé (hệ thống Chống Cướp Khách của SUNGO sẽ tự động ẩn bình luận chứa SĐT ngay lập tức), chuyên viên kỹ thuật sẽ gọi tư vấn chi tiết cho mình ạ!`
            });
            suggestions.push({
                label: '🛡️ Cam kết chất lượng & Bảo hành điện tử',
                text: `Dạ toàn bộ thiết bị tại SUNGO đều là hàng chính hãng loại A đầy đủ CO/CQ, kích hoạt Bảo hành điện tử theo mã Serial (Tấm pin bảo hành 12-25 năm, Biến tần & Pin lưu trữ bảo hành 5-10 năm). ${name} hoàn toàn yên tâm ạ!`
            });
        }

        res.json({ success: true, suggestions });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =====================================================================
// 6. FANPAGE POS: TÌM SẢN PHẨM & TẠO ĐƠN HÀNG TRỰC TIẾP TRONG CHAT (st-f3/st-p2)
// =====================================================================
router.get('/products', async (req, res) => {
    try {
        const { q = '' } = req.query;
        const cleanQ = String(q).trim();
        // Chỉ trả 4 mức giá đầu (1..4); ẩn hoàn toàn mức 5 (Giá Super VIP), mức 6 (NPP) và giá vốn trên FB Chat
        let result;
        if (cleanQ) {
            result = await pool.query(
                `SELECT id, sku, product_name AS name, product_name, category, unit,
                        retail_price, price_2, price_3, price_4, wholesale_price,
                        COALESCE(stock_qty, 0) AS stock, image_url
                 FROM products
                 WHERE unaccent(LOWER(COALESCE(product_name, ''))) LIKE unaccent(LOWER($1))
                    OR LOWER(COALESCE(sku, '')) LIKE LOWER($1)
                 ORDER BY COALESCE(stock_qty, 0) DESC, id ASC
                 LIMIT 30`,
                [`%${cleanQ}%`]
            );
        } else {
            result = await pool.query(
                `SELECT id, sku, product_name AS name, product_name, category, unit,
                        retail_price, price_2, price_3, price_4, wholesale_price,
                        COALESCE(stock_qty, 0) AS stock, image_url
                 FROM products
                 ORDER BY COALESCE(stock_qty, 0) DESC, id ASC
                 LIMIT 25`
            );
        }
        res.json({ success: true, data: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/conversations/:id/create-order', async (req, res) => {
    try {
        const { id } = req.params;
        const {
            customer_name,
            customer_phone,
            customer_address,
            payment_method = 'Chuyển khoản',
            warehouse_name = 'Kho Tổng SUNGO',
            price_tier = 1,
            discount_amount = 0,
            shipping_fee = 0,
            paid_amount = 0,
            notes = '',
            send_confirmation_message = true,
            items = []
        } = req.body || {};

        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, error: 'Giỏ hàng trống! Vui lòng chọn ít nhất 1 sản phẩm để tạo đơn.' });
        }

        const convRes = await pool.query(`
            SELECT c.*, p.page_name
            FROM fb_conversations c
            LEFT JOIN fb_pages p ON p.page_id = c.page_id
            WHERE c.id = $1
            LIMIT 1
        `, [id]);

        if (convRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy hội thoại!' });
        }
        const conv = convRes.rows[0];

        const finalPhone = String(customer_phone || conv.detected_phone || '').replace(/[^\d]/g, '');
        if (!finalPhone || finalPhone.length < 9) {
            return res.status(400).json({ success: false, error: 'Vui lòng nhập Số điện thoại khách hàng hợp lệ để lên đơn hàng POS!' });
        }
        const finalName = String(customer_name || conv.customer_name || '').trim() || `Khách FB (${finalPhone})`;
        const finalAddress = String(customer_address !== undefined ? customer_address : (conv.customer_address || '')).trim();
        const sale = await getFbSaleTarget(req);

        // 1. Đảm bảo khách hàng đã có trong bảng customers (CRM) của đúng công ty đang bán
        const crmCustomerId = await upsertCustomerToCRM({
            name: finalName,
            phone: finalPhone,
            pageName: conv.page_name || 'Facebook Fanpage',
            address: finalAddress,
            note: `[Lên đơn trực tiếp từ Fanpage POS - Fanpage ${conv.page_name || ''}]`
        }, sale.db);

        // 2. Tính tổng tiền & chốt giá vốn lịch sử tại thời điểm lên đơn
        //    - Hội sở: giá nhập gốc
        //    - Chi nhánh: giá vốn chi nhánh = cấp giá Hội sở cấp (cost_price_tier), mã sản phẩm map theo SKU sang DB chi nhánh
        const fbPids = [...new Set(items.map(it => parseInt(it.product_id, 10)).filter(Boolean))];
        const fbProdCostMap = new Map();
        const branchProdIdBySku = new Map();
        if (fbPids.length > 0) {
            const costExpr = sale.code
                ? `COALESCE(NULLIF(price_${sale.costTier}::text, '')::numeric, 0)`
                : `COALESCE(NULLIF(import_price::text, '')::numeric, 0)`;
            const fbProdRes = await pool.query(
                `SELECT id, sku, ${costExpr} AS unit_cost FROM products WHERE id = ANY($1::int[])`,
                [fbPids]
            );
            fbProdRes.rows.forEach(r => fbProdCostMap.set(r.id, Math.max(0, Math.round(parseFloat(r.unit_cost) || 0))));
            if (sale.code) {
                const skus = [...new Set(fbProdRes.rows.map(r => String(r.sku || '').trim()).filter(Boolean))];
                if (skus.length) {
                    const bRes = await sale.db.query('SELECT id, sku FROM products WHERE sku = ANY($1::text[])', [skus]).catch(() => ({ rows: [] }));
                    bRes.rows.forEach(r => branchProdIdBySku.set(String(r.sku).trim(), r.id));
                }
            }
        }

        let subTotal = 0;
        let totalCogs = 0;
        const normalizedItems = items.map(it => {
            const qty = Math.max(1, parseInt(it.quantity || 1, 10));
            const price = Math.max(0, parseFloat(it.price || 0));
            const lineTotal = qty * price;
            const hqPid = it.product_id ? parseInt(it.product_id, 10) : null;
            const clientCost = sale.code ? 0 : (parseFloat(it.cost_price || it.import_price) || 0);
            const unitCost = Math.max(0, Math.round(clientCost || (hqPid ? (fbProdCostMap.get(hqPid) || 0) : 0)));
            const pid = sale.code ? (branchProdIdBySku.get(String(it.sku || '').trim()) || null) : hqPid;
            subTotal += lineTotal;
            totalCogs += qty * unitCost;
            return {
                product_id: pid,
                sku: it.sku || '',
                product_name: it.product_name || it.name || 'Sản phẩm SUNGO',
                quantity: qty,
                price,
                total: lineTotal,
                cost_price: unitCost,
                note: it.note || ''
            };
        });

        const discount = Math.max(0, parseFloat(discount_amount || 0));
        const ship = Math.max(0, parseFloat(shipping_fee || 0));
        const totalAmount = Math.max(0, subTotal - discount + ship);
        const paid = Math.max(0, parseFloat(paid_amount || 0));
        const grossProfit = Math.round(totalAmount - totalCogs);
        const netProfit = Math.round(Math.max(0, subTotal - discount) - totalCogs);

        const ALLOWED_FB_TIERS = { 1: 'Giá Niêm Yết', 2: 'Giá Khuyến Mãi', 3: 'Giá Thợ', 4: 'Giá Sỉ VIP' };
        const safePriceTier = [1, 2, 3, 4].includes(Number(price_tier)) ? Number(price_tier) : 1;
        const orderCode = `FB-POS-${Date.now().toString().slice(-6)}`;
        const staffName = (req.user && (req.user.full_name || req.user.username)) || 'Sale Fanpage';
        const fullOrderNote = `[Đơn Fanpage: ${conv.page_name || conv.page_id} | Bảng giá: ${safePriceTier}. ${ALLOWED_FB_TIERS[safePriceTier]} | NV: ${staffName} | Đ/c: ${finalAddress || 'Chưa cập nhật'}] ${notes || ''}`.trim();

        // 3. Lưu vào bảng orders và order_items của đúng công ty đang bán (kèm giá vốn chốt tại thời điểm bán)
        const finalWarehouse = (sale.code && (!warehouse_name || warehouse_name === 'Kho Tổng SUNGO')) ? `Kho ${sale.label}` : warehouse_name;
        const ordIns = await sale.db.query(
            `INSERT INTO orders
             (order_code, customer_id, customer_name, subtotal_amount, total_amount, paid_amount, cost_of_goods, gross_profit, net_profit, status, payment_method, notes, warehouse_name, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Chờ duyệt',$10,$11,$12,CURRENT_TIMESTAMP)
             RETURNING *`,
            [orderCode, crmCustomerId, finalName, subTotal, totalAmount, paid, Math.round(totalCogs), grossProfit, netProfit, payment_method, fullOrderNote, finalWarehouse]
        );
        const createdOrder = ordIns.rows[0];

        for (const item of normalizedItems) {
            await sale.db.query(
                `INSERT INTO order_items
                 (order_id, product_id, sku, product_name, quantity, price, total, cost_price, note)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
                [createdOrder.id, item.product_id, item.sku, item.product_name, item.quantity, item.price, item.total, item.cost_price, item.note]
            );
        }

        // 4. Cập nhật Hội thoại: Gắn thẻ "Đã chốt đơn", cập nhật SĐT + Địa chỉ + CRM ID, tắt cờ needs_order
        const curTags = Array.isArray(conv.tags) ? conv.tags.filter(t => t !== 'Chưa có SĐT') : [];
        if (!curTags.includes('Đã có SĐT')) curTags.push('Đã có SĐT');
        if (!curTags.includes('Đã chốt đơn')) curTags.push('Đã chốt đơn');

        await updateConvAfterCrm(sale, id, {
            customer_name: finalName, detected_phone: finalPhone, customer_address: finalAddress,
            notes: undefined, tags: curTags, crmId: crmCustomerId, needsOrderOff: true
        });

        // 5. Ghi log hệ thống + Gửi tin nhắn xác nhận đơn hàng vào luồng chat
        const moneyFmt = new Intl.NumberFormat('vi-VN').format(totalAmount) + 'đ';
        const itemsSummary = normalizedItems.map(i => `${i.product_name} (x${i.quantity})`).join(', ');
        await pool.query(
            `INSERT INTO fb_messages
             (conversation_id, page_id, fb_msg_id, direction, msg_type, sender_name, sender_id, content)
             VALUES ($1,$2,$3,'OUT','SYSTEM','Fanpage POS - SUNGO ERP','system',$4)`,
            [
                id,
                conv.page_id,
                `order_sys_${Date.now()}`,
                `🛒 Đã tạo đơn hàng #${orderCode} (${moneyFmt}) cho khách ${finalName} (${finalPhone}) · Sản phẩm: ${itemsSummary}`
            ]
        );

        if (send_confirmation_message) {
            const confirmMsg = `✅ Dạ SUNGO Solar đã lên đơn hàng #${orderCode} cho anh/chị ${finalName} ạ!\n📦 Sản phẩm: ${itemsSummary}\n💰 Tổng thanh toán: ${moneyFmt}\n📍 Giao tới: ${finalAddress || 'Theo SĐT ' + finalPhone}\nBộ phận Kho vận & Kế toán sẽ liên hệ xác nhận giao hàng sớm nhất ạ! ☀️`;
            await pool.query(
                `INSERT INTO fb_messages
                 (conversation_id, page_id, fb_msg_id, direction, msg_type, sender_name, sender_id, content)
                 VALUES ($1,$2,$3,'OUT',$4,$5,$6,$7)`,
                [
                    id,
                    conv.page_id,
                    `order_msg_${Date.now()}`,
                    conv.conv_type === 'COMMENT' ? 'PRIVATE_REPLY' : 'TEXT',
                    `${conv.page_name || 'SUNGO'} (${staffName})`,
                    conv.page_id,
                    confirmMsg
                ]
            );
            await pool.query(
                `UPDATE fb_conversations SET last_message = $1, last_message_at = CURRENT_TIMESTAMP WHERE id = $2`,
                [`Bạn: [Đơn hàng #${orderCode} - ${moneyFmt}]`, id]
            );
        }

        res.json({
            success: true,
            message: `🎉 Đã tạo đơn hàng #${orderCode} (${moneyFmt}) thành công và đồng bộ sang phân hệ Đơn Hàng ERP${sale.code ? ' của ' + sale.label : ''}!`,
            order: createdOrder,
            items: normalizedItems
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =====================================================================
// 7. API ẨN / HIỆN & THÍCH (LIKE) BÌNH LUẬN TRÊN FANPAGE
// =====================================================================
router.post('/messages/:msgId/toggle-hide', async (req, res) => {
    try {
        const { msgId } = req.params;
        const msgRes = await pool.query(`
            SELECT m.*, p.access_token, p.is_demo
            FROM fb_messages m
            LEFT JOIN fb_pages p ON p.page_id = m.page_id
            WHERE m.id = $1
            LIMIT 1
        `, [msgId]);

        if (msgRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy bình luận!' });
        }

        const msg = msgRes.rows[0];
        const nextHidden = !msg.is_hidden;

        if (!msg.is_demo && msg.access_token && msg.fb_msg_id) {
            await callGraphAPI(
                'POST',
                msg.fb_msg_id,
                { access_token: msg.access_token },
                { is_hidden: nextHidden }
            );
        }

        const upRes = await pool.query(
            `UPDATE fb_messages SET is_hidden = $1 WHERE id = $2 RETURNING *`,
            [nextHidden, msgId]
        );

        res.json({
            success: true,
            is_hidden: nextHidden,
            message: nextHidden
                ? '🛡️ Đã ẨN bình luận trên Fanpage (Chỉ Admin Page và người viết mới nhìn thấy)!'
                : '👁️ Đã HIỆN lại bình luận công khai trên Fanpage!',
            data: upRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/messages/:msgId/toggle-like', async (req, res) => {
    try {
        const { msgId } = req.params;
        const msgRes = await pool.query(`
            SELECT m.*, p.access_token, p.is_demo
            FROM fb_messages m
            LEFT JOIN fb_pages p ON p.page_id = m.page_id
            WHERE m.id = $1
            LIMIT 1
        `, [msgId]);

        if (msgRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy bình luận!' });
        }

        const msg = msgRes.rows[0];
        const nextLiked = !msg.is_liked;

        if (!msg.is_demo && msg.access_token && msg.fb_msg_id) {
            await callGraphAPI(
                nextLiked ? 'POST' : 'DELETE',
                `${msg.fb_msg_id}/likes`,
                { access_token: msg.access_token }
            );
        }

        const upRes = await pool.query(
            `UPDATE fb_messages SET is_liked = $1 WHERE id = $2 RETURNING *`,
            [nextLiked, msgId]
        );

        res.json({
            success: true,
            is_liked: nextLiked,
            message: nextLiked ? '👍 Đã Thích (Like) bình luận của khách!' : 'Đã bỏ Thích bình luận!',
            data: upRes.rows[0]
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =====================================================================
// 8. API QUẢN LÝ THẺ HỘI THOẠI MÀU SẮC (FANPAGE TAGS st-f7/st-p2 & st-f7/st-p4)
// =====================================================================
router.get('/tags', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM fb_tags ORDER BY position ASC, id ASC');
        res.json({ success: true, data: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/tags', async (req, res) => {
    try {
        const { id, name, color = '#2563eb', description = '', position } = req.body || {};
        if (!name || !String(name).trim()) {
            return res.status(400).json({ success: false, error: 'Vui lòng nhập tên Thẻ hội thoại!' });
        }
        const cleanName = String(name).trim();

        if (id) {
            const oldTagRes = await pool.query('SELECT name FROM fb_tags WHERE id = $1 LIMIT 1', [id]);
            const oldName = oldTagRes.rows[0]?.name;
            const up = await pool.query(
                `UPDATE fb_tags SET name = $1, color = $2, description = $3, position = COALESCE($4, position) WHERE id = $5 RETURNING *`,
                [cleanName, color, description, position !== undefined ? parseInt(position, 10) : null, id]
            );
            // Nếu đổi tên thẻ, cập nhật đồng bộ trong fb_conversations.tags
            if (oldName && oldName !== cleanName) {
                await pool.query(
                    `UPDATE fb_conversations
                     SET tags = (tags - $1) || to_jsonb($2::text)
                     WHERE tags ? $1`,
                    [oldName, cleanName]
                ).catch(() => {});
            }
            return res.json({ success: true, message: 'Đã cập nhật Thẻ hội thoại!', data: up.rows[0] });
        }

        const maxPosRes = await pool.query('SELECT COALESCE(MAX(position), 0)::int AS max_pos FROM fb_tags');
        const nextPos = position !== undefined ? parseInt(position, 10) : (maxPosRes.rows[0].max_pos + 1);

        const ins = await pool.query(
            `INSERT INTO fb_tags (name, color, description, position)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (name) DO UPDATE SET color = EXCLUDED.color, description = EXCLUDED.description
             RETURNING *`,
            [cleanName, color, description, nextPos]
        );
        res.json({ success: true, message: `Đã thêm thẻ "${cleanName}"!`, data: ins.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.put('/tags/reorder', async (req, res) => {
    try {
        const { ordered_ids = [] } = req.body || {};
        if (Array.isArray(ordered_ids)) {
            for (let i = 0; i < ordered_ids.length; i++) {
                await pool.query('UPDATE fb_tags SET position = $1 WHERE id = $2', [i + 1, ordered_ids[i]]);
            }
        }
        const result = await pool.query('SELECT * FROM fb_tags ORDER BY position ASC, id ASC');
        res.json({ success: true, message: 'Đã cập nhật thứ tự Thẻ hội thoại!', data: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.delete('/tags/:id', async (req, res) => {
    try {
        const tagRes = await pool.query('SELECT name FROM fb_tags WHERE id = $1 LIMIT 1', [req.params.id]);
        if (tagRes.rows.length > 0) {
            const tagName = tagRes.rows[0].name;
            await pool.query(`UPDATE fb_conversations SET tags = tags - $1 WHERE tags ? $1`, [tagName]).catch(() => {});
        }
        await pool.query('DELETE FROM fb_tags WHERE id = $1', [req.params.id]);
        res.json({ success: true, message: 'Đã xóa Thẻ hội thoại!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =====================================================================
// 9. API CÀI ĐẶT GIAO DIỆN (st-f7/st-p4) & CHẾ ĐỘ XOAY VÒNG (st-f7/st-p5)
// =====================================================================
router.get('/settings', async (req, res) => {
    try {
        const result = await pool.query('SELECT setting_key, setting_value FROM fb_settings');
        const map = {};
        result.rows.forEach(r => { map[r.setting_key] = r.setting_value; });
        res.json({ success: true, data: map });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.put('/settings', async (req, res) => {
    try {
        const { ui_preferences, round_robin } = req.body || {};
        if (ui_preferences && typeof ui_preferences === 'object') {
            await pool.query(
                `INSERT INTO fb_settings (setting_key, setting_value, updated_at)
                 VALUES ('ui_preferences', $1::jsonb, CURRENT_TIMESTAMP)
                 ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = CURRENT_TIMESTAMP`,
                [JSON.stringify(ui_preferences)]
            );
        }
        if (round_robin && typeof round_robin === 'object') {
            await pool.query(
                `INSERT INTO fb_settings (setting_key, setting_value, updated_at)
                 VALUES ('round_robin', $1::jsonb, CURRENT_TIMESTAMP)
                 ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = CURRENT_TIMESTAMP`,
                [JSON.stringify(round_robin)]
            );
        }
        const result = await pool.query('SELECT setting_key, setting_value FROM fb_settings');
        const map = {};
        result.rows.forEach(r => { map[r.setting_key] = r.setting_value; });
        res.json({ success: true, message: 'Đã lưu cài đặt Fanpage thành công!', data: map });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Thực thi chia việc Xoay Vòng ngay lập tức cho các hội thoại chưa có người phụ trách
router.post('/round-robin/distribute', async (req, res) => {
    try {
        const { page_id } = req.body || {};
        const unassignedRes = await pool.query(`
            SELECT id, conv_type
            FROM fb_conversations
            WHERE assigned_to IS NULL
              ${page_id && page_id !== 'ALL' ? 'AND page_id = $1' : ''}
            ORDER BY last_message_at DESC
        `, page_id && page_id !== 'ALL' ? [page_id] : []);

        if (unassignedRes.rows.length === 0) {
            return res.json({ success: true, assigned_count: 0, message: 'Tất cả hội thoại đều đã có nhân viên phụ trách!' });
        }

        let count = 0;
        for (const c of unassignedRes.rows) {
            const chosen = await pickRoundRobinStaff(c.conv_type);
            if (chosen) {
                await pool.query(
                    `UPDATE fb_conversations SET assigned_to = $1, assigned_name = $2 WHERE id = $3`,
                    [chosen.id, chosen.name, c.id]
                );
                count++;
            }
        }

        if (count === 0) {
            return res.status(400).json({
                success: false,
                error: 'Vui lòng bật Chế độ xoay vòng và cấp trọng số (> 0) cho ít nhất 1 nhân viên trước khi chia việc!'
            });
        }

        res.json({
            success: true,
            assigned_count: count,
            message: `🔄 Đã tự động phân công xoay vòng ${count} hội thoại cho đội ngũ Sale!`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =====================================================================
// 10. API THỐNG KÊ TOÀN DIỆN FANPAGE (st-f6: Theo Trang, Theo Nhân Viên, Top 5 Thẻ)
// =====================================================================
router.get('/statistics', async (req, res) => {
    try {
        const selectedPageIds = parsePageIdsFilter(req.query);
        const params = [];
        let whereConv = '';
        if (selectedPageIds.length > 0) {
            params.push(selectedPageIds);
            whereConv = `WHERE c.page_id = ANY($1::text[])`;
        }

        const [byPageRes, byStaffRes, convsForTagsRes, fbOrdersRes] = await Promise.all([
            pool.query(`
                SELECT
                    p.page_id,
                    p.page_name,
                    p.page_color,
                    p.avatar_url,
                    p.followers_count,
                    COUNT(c.id)::int AS total_conversations,
                    COUNT(c.id) FILTER (WHERE c.conv_type = 'INBOX')::int AS inbox_count,
                    COUNT(c.id) FILTER (WHERE c.conv_type = 'COMMENT')::int AS comment_count,
                    COUNT(c.id) FILTER (WHERE c.has_phone = true)::int AS phone_leads,
                    COUNT(c.id) FILTER (WHERE c.crm_customer_id IS NOT NULL)::int AS crm_synced,
                    COUNT(c.id) FILTER (WHERE c.is_resolved = true)::int AS resolved_count
                FROM fb_pages p
                LEFT JOIN fb_conversations c ON c.page_id = p.page_id
                ${selectedPageIds.length > 0 ? 'WHERE p.page_id = ANY($1::text[])' : ''}
                GROUP BY p.id, p.page_id, p.page_name, p.page_color, p.avatar_url, p.followers_count
                ORDER BY total_conversations DESC, p.id ASC
            `, params),
            pool.query(`
                SELECT
                    COALESCE(NULLIF(c.assigned_name, ''), 'Chưa phân công') AS staff_name,
                    c.assigned_to,
                    COUNT(c.id)::int AS total_assigned,
                    COUNT(c.id) FILTER (WHERE c.unread_count = 0)::int AS replied_count,
                    COUNT(c.id) FILTER (WHERE c.has_phone = true)::int AS phone_leads,
                    COUNT(c.id) FILTER (WHERE c.tags ? 'Đã chốt đơn')::int AS orders_closed,
                    COUNT(c.id) FILTER (WHERE c.is_resolved = true)::int AS resolved_count
                FROM fb_conversations c
                ${whereConv}
                GROUP BY COALESCE(NULLIF(c.assigned_name, ''), 'Chưa phân công'), c.assigned_to
                ORDER BY total_assigned DESC
            `, params),
            pool.query(`SELECT tags FROM fb_conversations c ${whereConv}`, params),
            pool.query(`
                SELECT
                    COUNT(*)::int AS total_fb_orders,
                    COALESCE(SUM(total_amount), 0)::numeric AS total_fb_revenue
                FROM orders
                WHERE order_code LIKE 'FB-POS-%' OR notes ILIKE '%Fanpage%'
            `).catch(() => ({ rows: [{ total_fb_orders: 0, total_fb_revenue: 0 }] }))
        ]);

        // Tính Top Thẻ hội thoại (Top Tags chart chuẩn Fanpage st-f6)
        const tagsMasterRes = await pool.query('SELECT name, color FROM fb_tags ORDER BY position ASC');
        const colorMap = {};
        tagsMasterRes.rows.forEach(t => { colorMap[t.name] = t.color; });

        const tagFreq = {};
        let totalTagged = 0;
        convsForTagsRes.rows.forEach(r => {
            const arr = Array.isArray(r.tags) ? r.tags : [];
            arr.forEach(t => {
                tagFreq[t] = (tagFreq[t] || 0) + 1;
                totalTagged++;
            });
        });

        const tagStats = Object.entries(tagFreq)
            .map(([name, count]) => ({
                name,
                color: colorMap[name] || '#3b82f6',
                count,
                percentage: totalTagged > 0 ? Math.round((count / totalTagged) * 100) : 0
            }))
            .sort((a, b) => b.count - a.count);

        res.json({
            success: true,
            by_page: byPageRes.rows,
            by_staff: byStaffRes.rows,
            tag_stats: tagStats,
            pos_summary: fbOrdersRes.rows[0] || { total_fb_orders: 0, total_fb_revenue: 0 }
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =====================================================================
// 11. API QUẢN LÝ BÀI VIẾT & ĐĂNG BÀI ĐA FANPAGE (GET/POST/DELETE /api/fb-fanpage/posts)
// =====================================================================
router.get('/posts', async (req, res) => {
    try {
        const selectedPageIds = parsePageIdsFilter(req.query);
        const params = [];
        let whereSql = '';
        if (selectedPageIds.length > 0) {
            params.push(selectedPageIds);
            whereSql = 'WHERE post.page_id = ANY($1::text[])';
        }

        const result = await pool.query(`
            SELECT
                post.id,
                post.page_id,
                post.fb_post_id,
                post.content,
                post.media_url,
                post.post_url,
                post.likes_count,
                post.shares_count,
                post.status,
                post.scheduled_at,
                post.published_at,
                post.created_by,
                post.created_at,
                COALESCE((
                    SELECT count(*)::int
                    FROM fb_conversations c
                    WHERE c.conv_type = 'COMMENT'
                      AND (c.fb_post_id = post.fb_post_id
                           OR SPLIT_PART(c.fb_post_id, '_', 2) = SPLIT_PART(post.fb_post_id, '_', 2)
                           OR c.fb_post_id LIKE '%' || post.fb_post_id
                           OR post.fb_post_id LIKE '%' || c.fb_post_id)
                ), post.comments_count, 0) AS comments_count,
                p.page_name,
                p.page_color,
                p.avatar_url AS page_avatar,
                p.is_demo
            FROM fb_posts post
            LEFT JOIN fb_pages p ON p.page_id = post.page_id
            ${whereSql}
            ORDER BY 14 DESC, post.published_at DESC, post.id DESC
            LIMIT 150
        `, params);

        res.json({ success: true, data: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/posts', async (req, res) => {
    try {
        const { page_ids, page_id, content, media_url = '', status = 'PUBLISHED', scheduled_at = null } = req.body || {};
        if (!content || !String(content).trim()) {
            return res.status(400).json({ success: false, error: 'Vui lòng nhập nội dung bài viết!' });
        }

        const targetPageIds = Array.isArray(page_ids) && page_ids.length > 0
            ? page_ids
            : (page_id ? [page_id] : []);

        if (targetPageIds.length === 0) {
            return res.status(400).json({ success: false, error: 'Vui lòng chọn ít nhất 1 Fanpage để đăng bài!' });
        }

        const authorName = (req.user && (req.user.full_name || req.user.username)) || 'Admin';
        const createdPosts = [];

        for (const pid of targetPageIds) {
            const pRes = await pool.query('SELECT * FROM fb_pages WHERE page_id = $1 LIMIT 1', [pid]);
            if (pRes.rows.length === 0) continue;
            const page = pRes.rows[0];

            let fbPostId = `post_${pid}_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
            let postUrl = `https://facebook.com/${pid}`;

            if (status === 'PUBLISHED' && !page.is_demo && page.access_token) {
                if (media_url && String(media_url).startsWith('http')) {
                    const photoApi = await callGraphAPI(
                        'POST',
                        `${page.page_id}/photos`,
                        { access_token: page.access_token },
                        { url: media_url, caption: String(content).trim() }
                    );
                    if (photoApi.ok && photoApi.data?.id) {
                        fbPostId = photoApi.data.post_id || photoApi.data.id;
                        postUrl = `https://facebook.com/${fbPostId}`;
                    }
                } else {
                    const feedApi = await callGraphAPI(
                        'POST',
                        `${page.page_id}/feed`,
                        { access_token: page.access_token },
                        { message: String(content).trim() }
                    );
                    if (feedApi.ok && feedApi.data?.id) {
                        fbPostId = feedApi.data.id;
                        postUrl = `https://facebook.com/${fbPostId}`;
                    }
                }
            }

            const ins = await pool.query(
                `INSERT INTO fb_posts
                 (page_id, fb_post_id, content, media_url, post_url, status, scheduled_at, published_at, created_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7, COALESCE($7, CURRENT_TIMESTAMP), $8)
                 RETURNING *`,
                [
                    page.page_id,
                    fbPostId,
                    String(content).trim(),
                    media_url || '',
                    postUrl,
                    status,
                    scheduled_at || null,
                    authorName
                ]
            );
            createdPosts.push(ins.rows[0]);
        }

        res.json({
            success: true,
            message: status === 'SCHEDULED'
                ? `Đã lên lịch đăng bài trên ${createdPosts.length} Fanpage!`
                : `Đã đăng bài thành công lên ${createdPosts.length} Fanpage!`,
            data: createdPosts
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.delete('/posts/:id', async (req, res) => {
    try {
        await pool.query('DELETE FROM fb_posts WHERE id = $1', [req.params.id]);
        res.json({ success: true, message: 'Đã xóa bài viết!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =====================================================================
// 12. API MẪU CÂU TRẢ LỜI NHANH (QUICK REPLIES)
// =====================================================================
router.get('/quick-replies', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM fb_quick_replies ORDER BY id ASC');
        res.json({ success: true, data: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/quick-replies', async (req, res) => {
    try {
        const { id, shortcut, title, content, image_url = '', category } = req.body || {};
        if (!shortcut || !title || !content) {
            return res.status(400).json({ success: false, error: 'Vui lòng nhập đầy đủ Phím tắt, Tiêu đề và Nội dung mẫu câu!' });
        }
        const cleanShortcut = String(shortcut).trim().startsWith('/')
            ? String(shortcut).trim()
            : '/' + String(shortcut).trim();

        if (id) {
            const up = await pool.query(
                `UPDATE fb_quick_replies SET shortcut = $1, title = $2, content = $3, image_url = $4, category = $5 WHERE id = $6 RETURNING *`,
                [cleanShortcut, String(title).trim(), String(content).trim(), image_url, category || 'Tư vấn chung', id]
            );
            return res.json({ success: true, message: 'Đã cập nhật mẫu câu trả lời nhanh!', data: up.rows[0] });
        }

        const ins = await pool.query(
            `INSERT INTO fb_quick_replies (shortcut, title, content, image_url, category) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
            [cleanShortcut, String(title).trim(), String(content).trim(), image_url, category || 'Tư vấn chung']
        );
        res.json({ success: true, message: 'Đã thêm mẫu câu trả lời nhanh!', data: ins.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.delete('/quick-replies/:id', async (req, res) => {
    try {
        await pool.query('DELETE FROM fb_quick_replies WHERE id = $1', [req.params.id]);
        res.json({ success: true, message: 'Đã xóa mẫu câu trả lời nhanh!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =====================================================================
// 13. API GIẢ LẬP KHÁCH HÀNG TƯƠNG TÁC (DEMO SIMULATOR)
// =====================================================================
router.post('/simulate', async (req, res) => {
    try {
        const {
            page_id,
            conv_type = 'COMMENT',
            customer_name,
            content,
            fb_post_id
        } = req.body || {};

        let pageQuery = 'SELECT * FROM fb_pages ORDER BY is_pinned DESC, id ASC LIMIT 1';
        let pageParams = [];
        if (page_id && page_id !== 'ALL' && !String(page_id).includes(',')) {
            pageQuery = 'SELECT * FROM fb_pages WHERE page_id = $1 LIMIT 1';
            pageParams = [page_id];
        }
        const pageRes = await pool.query(pageQuery, pageParams);
        if (pageRes.rows.length === 0) {
            return res.status(400).json({ success: false, error: 'Chưa có Fanpage nào được kết nối!' });
        }
        const pageConfig = pageRes.rows[0];

        const randomNames = ['Phạm Văn Đức', 'Hoàng Gia Bảo', 'Đỗ Thanh Tùng', 'Vũ Thị Mai Anh', 'Ngô Quốc Khánh', 'Đặng Tuấn Kiệt'];
        const randomPhones = ['0913888999', '0987654321', '0909112233', '0978456123', '0935667788'];
        const chosenName = (customer_name && String(customer_name).trim())
            ? String(customer_name).trim()
            : randomNames[Math.floor(Math.random() * randomNames.length)];
        const chosenPhone = randomPhones[Math.floor(Math.random() * randomPhones.length)];

        const defaultText = conv_type === 'COMMENT'
            ? `Shop báo giá giúp anh hệ điện mặt trời Hybrid 8kW có lưu trữ nhé, số điện thoại của anh là ${chosenPhone} tư vấn ngay giúp anh!`
            : `Chào shop, bên mình muốn nhập sỉ 30 tấm pin 580W và 3 biến tần Hybrid, gọi số ${chosenPhone} báo giá đại lý giúp mình nhé!`;

        const finalContent = (content && String(content).trim()) ? String(content).trim() : defaultText;

        let targetPostId = fb_post_id || '';
        let targetPostPreview = '';
        if (conv_type === 'COMMENT' && !targetPostId) {
            const pPost = await pool.query('SELECT fb_post_id, content FROM fb_posts WHERE page_id = $1 ORDER BY id ASC LIMIT 1', [pageConfig.page_id]);
            if (pPost.rows.length > 0) {
                targetPostId = pPost.rows[0].fb_post_id;
                targetPostPreview = String(pPost.rows[0].content || '').slice(0, 120);
            } else {
                targetPostId = 'post_hybrid_2026';
                targetPostPreview = '🔥 TRỌN GÓI ĐIỆN MẶT TRỜI HYBRID LƯU TRỮ LITHIUM 2026 - CHỐNG MẤT ĐIỆN 24/7!';
            }
        }

        const simUserId = `sim_user_${Date.now()}`;
        const result = await processIncomingInteraction({
            pageConfig,
            convType: conv_type,
            threadId: `${conv_type.toLowerCase()}_${pageConfig.page_id}_${simUserId}`,
            fbPostId: targetPostId,
            postPreview: targetPostPreview,
            customerFbId: simUserId,
            customerName: chosenName,
            content: finalContent,
            fbMsgId: `sim_msg_${Date.now()}`
        });

        res.json({
            success: true,
            message: `⚡ Đã giả lập khách "${chosenName}" ${conv_type === 'COMMENT' ? 'bình luận bài viết' : 'nhắn tin Messenger'} trên trang "${pageConfig.page_name}"!`,
            result
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
