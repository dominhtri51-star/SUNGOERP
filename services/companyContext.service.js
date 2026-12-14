const { execFile } = require('child_process');
const { promisify } = require('util');
const pool = require('../config/database');
const warehousePricing = require('./warehousePricing.service');

const execFileAsync = promisify(execFile);

const HOLDING_ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'];
const CACHE_TTL_MS = 30 * 1000;

let _schemaReadyPromise = null;
let _companiesCache = { at: 0, rows: null };
const _membershipCache = new Map(); // userId -> { at, map: Map<companyCode, row> }

function isHoldingAdminRole(role) {
    return HOLDING_ADMIN_ROLES.includes(String(role || '').toUpperCase().trim());
}

function safeNum(v) {
    if (v === null || v === undefined || v === '') return 0;
    const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : 0;
}

function normalizeStringArray(v) {
    if (!v) return [];
    let arr = v;
    if (typeof arr === 'string') {
        try { arr = JSON.parse(arr); } catch (_) { arr = []; }
    }
    if (!Array.isArray(arr)) return [];
    return [...new Set(arr.map(x => String(x || '').trim()).filter(Boolean))];
}

function invalidateCompaniesCache() {
    _companiesCache = { at: 0, rows: null };
}

function invalidateMembershipCache(userId) {
    if (userId === undefined || userId === null) {
        _membershipCache.clear();
    } else {
        _membershipCache.delete(String(userId));
    }
}

function isDedicatedSubsidiaryProcess() {
    const code = String(process.env.COMPANY_CODE || 'HQ').toUpperCase().trim();
    return String(process.env.IS_SUBSIDIARY || '').toLowerCase() === 'true' || code !== 'HQ';
}

async function ensureSchema() {
    if (isDedicatedSubsidiaryProcess()) return;
    if (_schemaReadyPromise) return _schemaReadyPromise;

    _schemaReadyPromise = (async () => {
        try {
            await pool.hq.query(`
                CREATE TABLE IF NOT EXISTS holding_subsidiaries (
                    id SERIAL PRIMARY KEY,
                    code VARCHAR(40) UNIQUE NOT NULL,
                    name VARCHAR(255) NOT NULL,
                    short_name VARCHAR(100) NOT NULL,
                    domain VARCHAR(255) NOT NULL DEFAULT '',
                    internal_url VARCHAR(255) NOT NULL DEFAULT '',
                    db_name VARCHAR(120) DEFAULT '',
                    color VARCHAR(30) DEFAULT '#059669',
                    pricing_source_warehouse_id VARCHAR(80) DEFAULT 'DEFAULT',
                    notes TEXT DEFAULT '',
                    is_active BOOLEAN DEFAULT TRUE,
                    last_sync_at TIMESTAMPTZ,
                    created_at TIMESTAMPTZ DEFAULT NOW()
                );

                ALTER TABLE holding_subsidiaries ADD COLUMN IF NOT EXISTS logo_url TEXT DEFAULT '';
                ALTER TABLE holding_subsidiaries ADD COLUMN IF NOT EXISTS tax_code VARCHAR(60) DEFAULT '';
                ALTER TABLE holding_subsidiaries ADD COLUMN IF NOT EXISTS address TEXT DEFAULT '';
                ALTER TABLE holding_subsidiaries ADD COLUMN IF NOT EXISTS phone VARCHAR(60) DEFAULT '';
                ALTER TABLE holding_subsidiaries ADD COLUMN IF NOT EXISTS default_warehouse_id VARCHAR(80) DEFAULT '';
                ALTER TABLE holding_subsidiaries ADD COLUMN IF NOT EXISTS default_warehouse_name VARCHAR(150) DEFAULT '';

                CREATE TABLE IF NOT EXISTS user_company_memberships (
                    id SERIAL PRIMARY KEY,
                    user_id INTEGER NOT NULL,
                    company_code VARCHAR(40) NOT NULL,
                    role VARCHAR(50) NOT NULL DEFAULT 'SALE',
                    custom_modules JSONB DEFAULT '[]'::jsonb,
                    primary_warehouse_id VARCHAR(80),
                    allowed_warehouses JSONB DEFAULT '[]'::jsonb,
                    is_active BOOLEAN DEFAULT TRUE,
                    updated_by INTEGER,
                    created_at TIMESTAMPTZ DEFAULT NOW(),
                    updated_at TIMESTAMPTZ DEFAULT NOW(),
                    UNIQUE (user_id, company_code)
                );
                CREATE INDEX IF NOT EXISTS idx_ucm_user ON user_company_memberships (user_id);
                CREATE INDEX IF NOT EXISTS idx_ucm_company ON user_company_memberships (company_code);

                -- Chuẩn hóa liên kết Kho mặc định hợp nhất cho Gia Lai & BMT (nếu chưa điền)
                UPDATE holding_subsidiaries
                SET default_warehouse_id = 'W_1793366963070',
                    default_warehouse_name = 'Kho Gia Lai',
                    pricing_source_warehouse_id = 'W_1793366963070'
                WHERE UPPER(code) = 'GIALAI' AND COALESCE(default_warehouse_id, '') = '';

                UPDATE holding_subsidiaries
                SET default_warehouse_id = 'W_1787299591212',
                    default_warehouse_name = 'Kho Buôn Mê Thuột',
                    pricing_source_warehouse_id = 'W_1787299591212'
                WHERE UPPER(code) = 'BMT' AND COALESCE(default_warehouse_id, '') = '';
            `);
        } catch (err) {
            console.warn('[CompanyContext] ensureSchema warning:', err.message);
            _schemaReadyPromise = null;
        }
    })();

    return _schemaReadyPromise;
}

ensureSchema().catch(() => {});

async function listAllCompanies({ includeInactive = false, forceRefresh = false } = {}) {
    await ensureSchema();

    if (!forceRefresh && _companiesCache.rows && (Date.now() - _companiesCache.at < CACHE_TTL_MS)) {
        return includeInactive
            ? _companiesCache.rows
            : _companiesCache.rows.filter(c => c.is_active !== false);
    }

    // Nếu chạy trên process công ty con độc lập cũ -> chỉ trả về chính nó
    if (isDedicatedSubsidiaryProcess()) {
        const code = String(process.env.COMPANY_CODE || 'SUB').toUpperCase().trim();
        const single = [{
            id: 0,
            code,
            name: process.env.COMPANY_NAME || `SUNGO ${code}`,
            short_name: process.env.COMPANY_SHORT || `SUNGO ${code}`,
            domain: process.env.COMPANY_DOMAIN || '',
            internal_url: '',
            db_name: pool.hqDbName,
            color: process.env.COMPANY_COLOR || '#059669',
            logo_url: '',
            tax_code: '',
            address: '',
            phone: '',
            pricing_source_warehouse_id: 'DEFAULT',
            notes: '',
            is_hq: false,
            is_subsidiary: true,
            is_active: true
        }];
        _companiesCache = { at: Date.now(), rows: single };
        return single;
    }

    const [hqSetRes, subRes] = await Promise.all([
        pool.hq.query(`
            SELECT setting_key, setting_value
            FROM system_settings
            WHERE setting_key IN (
                'company_name', 'quote_store_name', 'store_name',
                'tax_code', 'quote_store_tax', 'company_address',
                'company_hotline', 'store_logo',
                'hq_short_name', 'hq_brand_color', 'hq_notes',
                'hq_default_warehouse_id', 'hq_default_warehouse_name'
            )
        `).catch(() => ({ rows: [] })),
        pool.hq.query(`SELECT * FROM holding_subsidiaries ORDER BY id ASC`).catch(() => ({ rows: [] }))
    ]);

    const sm = {};
    for (const r of hqSetRes.rows || []) sm[r.setting_key] = r.setting_value;

    const hqCompany = {
        id: 0,
        code: 'HQ',
        name: sm.quote_store_name || sm.company_name || sm.store_name || 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO',
        short_name: sm.hq_short_name || 'SUNGO Hội Sở',
        domain: process.env.COMPANY_DOMAIN || 'app.sungo.vn',
        internal_url: 'http://127.0.0.1:' + (process.env.PORT || 3000),
        db_name: pool.hqDbName,
        color: sm.hq_brand_color || '#f59e0b',
        logo_url: sm.store_logo || 'https://w.ladicdn.com/59c7c20ca47ab2ec0ae66b42/logo-slogan-sungo-20240730095349-sow7b.png',
        tax_code: sm.tax_code || sm.quote_store_tax || '0315614349',
        address: sm.company_address || 'TP.HCM',
        phone: sm.company_hotline || '0855959656',
        default_warehouse_id: sm.hq_default_warehouse_id || 'W_1787251173853',
        default_warehouse_name: sm.hq_default_warehouse_name || 'Kho Tổng Biên Hoà',
        pricing_source_warehouse_id: sm.hq_default_warehouse_id || 'W_1787251173853',
        notes: sm.hq_notes !== undefined ? sm.hq_notes : 'Trụ sở chính & Kho Tổng Biên Hoà',
        is_hq: true,
        is_subsidiary: false,
        is_active: true,
        last_sync_at: null
    };

    const subs = (subRes.rows || []).map(row => ({
        id: row.id,
        code: String(row.code || '').toUpperCase().trim(),
        name: row.name || `SUNGO ${row.code}`,
        short_name: row.short_name || row.name || row.code,
        domain: row.domain || '',
        internal_url: row.internal_url || '',
        db_name: String(row.db_name || '').trim(),
        color: row.color || '#059669',
        logo_url: row.logo_url || '',
        tax_code: row.tax_code || '',
        address: row.address || '',
        phone: row.phone || '',
        default_warehouse_id: row.default_warehouse_id || '',
        default_warehouse_name: row.default_warehouse_name || '',
        pricing_source_warehouse_id: row.pricing_source_warehouse_id || 'DEFAULT',
        notes: row.notes || '',
        is_hq: false,
        is_subsidiary: true,
        is_active: row.is_active !== false,
        last_sync_at: row.last_sync_at || null
    })).filter(c => c.code && c.code !== 'HQ');

    const all = [hqCompany, ...subs];
    _companiesCache = { at: Date.now(), rows: all };

    return includeInactive ? all : all.filter(c => c.is_active !== false);
}

async function getCompanyByCode(code) {
    const clean = String(code || '').toUpperCase().trim();
    if (!clean) return null;
    const all = await listAllCompanies({ includeInactive: false });
    return all.find(c => c.code === clean) || null;
}

async function getCompanyByHost(hostHeader) {
    const host = String(hostHeader || '').toLowerCase().split(':')[0].trim();
    if (!host || host === 'localhost' || host === '127.0.0.1' || host === 'app.sungo.vn') {
        return null;
    }
    const all = await listAllCompanies({ includeInactive: false });
    const exact = all.find(c => c.domain && c.domain.toLowerCase() === host);
    if (exact) return exact;
    const subPrefix = host.split('.')[0];
    if (subPrefix) {
        const byPrefix = all.find(c => c.code.toLowerCase() === subPrefix);
        if (byPrefix) return byPrefix;
    }
    return null;
}

async function getUserMembershipsMap(userId) {
    const uid = parseInt(userId, 10);
    if (!uid) return new Map();
    const hit = _membershipCache.get(String(uid));
    if (hit && (Date.now() - hit.at < CACHE_TTL_MS)) {
        return hit.map;
    }
    await ensureSchema();
    const res = await pool.hq.query(
        `SELECT * FROM user_company_memberships WHERE user_id = $1`,
        [uid]
    ).catch(() => ({ rows: [] }));

    const map = new Map();
    for (const row of res.rows || []) {
        const code = String(row.company_code || '').toUpperCase().trim();
        if (!code) continue;
        map.set(code, {
            id: row.id,
            user_id: row.user_id,
            company_code: code,
            role: String(row.role || 'SALE').toUpperCase().trim(),
            custom_modules: normalizeStringArray(row.custom_modules),
            primary_warehouse_id: row.primary_warehouse_id ? String(row.primary_warehouse_id).trim() : null,
            allowed_warehouses: normalizeStringArray(row.allowed_warehouses),
            is_active: row.is_active !== false
        });
    }
    _membershipCache.set(String(uid), { at: Date.now(), map });
    if (_membershipCache.size > 5000) _membershipCache.clear();
    return map;
}

/**
 * Tính toán toàn bộ danh sách công ty/shop mà 1 user được phép truy cập
 * cùng vai trò & phạm vi kho hiệu lực tại từng shop.
 */
async function resolveUserCompanyAccess(hqUser, requestedCode = null) {
    const allCompanies = await listAllCompanies({ includeInactive: false });
    const hqRole = String(hqUser?.role || 'SALE').toUpperCase().trim();
    const usernameLower = String(hqUser?.username || '').toLowerCase().trim();
    const isSuperOwner = usernameLower === 'admin' || usernameLower === 'admin_tong' || hqRole === 'SUPER_ADMIN';
    const isHoldingAdmin = isHoldingAdminRole(hqRole);

    const mMap = await getUserMembershipsMap(hqUser?.id);
    const accessible = [];

    for (const comp of allCompanies) {
        const explicit = mMap.get(comp.code) || null;

        if (comp.is_hq) {
            if (isSuperOwner) {
                accessible.push({
                    ...comp,
                    my_role: hqRole,
                    my_custom_modules: normalizeStringArray(hqUser.custom_modules),
                    my_primary_warehouse_id: hqUser.primary_warehouse_id || null,
                    my_allowed_warehouses: normalizeStringArray(hqUser.allowed_warehouses),
                    explicit: Boolean(explicit)
                });
            } else if (explicit) {
                if (explicit.is_active) {
                    accessible.push({
                        ...comp,
                        my_role: explicit.role || hqRole,
                        my_custom_modules: explicit.custom_modules.length > 0 ? explicit.custom_modules : normalizeStringArray(hqUser.custom_modules),
                        my_primary_warehouse_id: explicit.primary_warehouse_id !== null ? explicit.primary_warehouse_id : (hqUser.primary_warehouse_id || null),
                        my_allowed_warehouses: explicit.allowed_warehouses.length > 0 ? explicit.allowed_warehouses : normalizeStringArray(hqUser.allowed_warehouses),
                        explicit: true
                    });
                }
            } else {
                // Tương thích ngược 100%: nhân sự cũ trên HQ mặc định vẫn vào được HQ trừ khi Admin tắt quyền HQ rõ ràng
                accessible.push({
                    ...comp,
                    my_role: hqRole,
                    my_custom_modules: normalizeStringArray(hqUser.custom_modules),
                    my_primary_warehouse_id: hqUser.primary_warehouse_id || null,
                    my_allowed_warehouses: normalizeStringArray(hqUser.allowed_warehouses),
                    explicit: false
                });
            }
            continue;
        }

        // Công ty thành viên / Chi nhánh (GIALAI, BMT, ...)
        if (isSuperOwner) {
            accessible.push({
                ...comp,
                my_role: (explicit && explicit.is_active && explicit.role) ? explicit.role : hqRole,
                my_custom_modules: explicit ? explicit.custom_modules : [],
                my_primary_warehouse_id: explicit ? explicit.primary_warehouse_id : null,
                my_allowed_warehouses: explicit ? explicit.allowed_warehouses : [],
                explicit: Boolean(explicit)
            });
        } else if (isHoldingAdmin) {
            if (!explicit || explicit.is_active) {
                accessible.push({
                    ...comp,
                    my_role: (explicit && explicit.role) ? explicit.role : hqRole,
                    my_custom_modules: explicit ? explicit.custom_modules : [],
                    my_primary_warehouse_id: explicit ? explicit.primary_warehouse_id : null,
                    my_allowed_warehouses: explicit ? explicit.allowed_warehouses : [],
                    explicit: Boolean(explicit)
                });
            }
        } else if (explicit && explicit.is_active) {
            accessible.push({
                ...comp,
                my_role: explicit.role || hqRole,
                my_custom_modules: explicit.custom_modules || [],
                my_primary_warehouse_id: explicit.primary_warehouse_id || null,
                my_allowed_warehouses: explicit.allowed_warehouses || [],
                explicit: true
            });
        }
    }

    const reqUpper = requestedCode ? String(requestedCode).toUpperCase().trim() : '';
    let activeCompany = null;
    let isAuthorized = true;

    if (reqUpper) {
        activeCompany = accessible.find(c => c.code === reqUpper) || null;
        if (!activeCompany) {
            // Nếu mã công ty yêu cầu có tồn tại nhưng user không có quyền -> đánh dấu unauthorized
            const existsInSystem = allCompanies.some(c => c.code === reqUpper);
            if (existsInSystem) {
                isAuthorized = false;
            }
        }
    }

    // Fallback về shop đầu tiên user có quyền nếu không gửi header hoặc mã shop không còn tồn tại
    if (!activeCompany && isAuthorized) {
        activeCompany = accessible[0] || allCompanies[0] || null;
        if (accessible.length === 0) {
            isAuthorized = false;
        }
    }

    return {
        isHoldingAdmin,
        isSuperOwner,
        accessibleCompanies: accessible,
        activeCompany,
        isAuthorized
    };
}

/**
 * Đồng bộ hồ sơ bóng (shadow profile) của nhân sự HQ sang bảng users của CSDL Shop con
 * với ĐÚNG CÙNG `id` để mọi câu `LEFT JOIN users`, `created_by_user_id`, chữ ký PDF,
 * tên người xuất kho hoạt động 100% tự nhiên.
 */
async function syncUserShadowToCompany(hqUser, company, membership = null) {
    if (!hqUser || !hqUser.id || !company || company.is_hq || !company.db_name) return;
    const subPool = pool.getPoolForDb(company.db_name);
    const uid = parseInt(hqUser.id, 10);
    const username = String(hqUser.username || '').trim();
    if (!uid || !username) return;

    const effRole = (membership && membership.role) ? membership.role : (hqUser.role || 'SALE');
    const effModules = membership && Array.isArray(membership.custom_modules)
        ? membership.custom_modules
        : normalizeStringArray(hqUser.custom_modules);
    const effPrimaryWh = membership && membership.primary_warehouse_id !== undefined
        ? membership.primary_warehouse_id
        : null;
    const effAllowedWhs = membership && Array.isArray(membership.allowed_warehouses)
        ? membership.allowed_warehouses
        : [];
    const effActive = membership ? (membership.is_active !== false) : true;

    const client = await subPool.connect();
    try {
        await client.query('BEGIN');

        // Xử lý trùng username với ID cũ (ví dụ bản clone cũ có admin_tong id=3 trong khi HQ là id=10)
        const conflictByName = await client.query(
            `SELECT id FROM users WHERE LOWER(username) = LOWER($1) AND id != $2 LIMIT 1`,
            [username, uid]
        );
        if (conflictByName.rows.length > 0) {
            const oldId = conflictByName.rows[0].id;
            // Nếu ID đích chưa tồn tại -> dịch chuyển an toàn sang ID chuẩn của HQ
            const targetExist = await client.query(`SELECT id FROM users WHERE id = $1 LIMIT 1`, [uid]);
            if (targetExist.rows.length === 0) {
                await client.query(`UPDATE users SET username = $1 WHERE id = $2`, [`__legacy_${oldId}_${username}`, oldId]);
                await client.query(
                    `INSERT INTO users (id, emp_id, username, password, full_name, role, custom_modules, primary_warehouse_id, allowed_warehouses, avatar_url, signature_url, is_active, status)
                     VALUES ($1, $2, $3, '__SSO_HQ_MANAGED__', $4, $5, $6::jsonb, $7, $8::jsonb, $9, $10, $11, $12)`,
                    [
                        uid,
                        hqUser.emp_id || '',
                        username,
                        hqUser.full_name || username,
                        effRole,
                        JSON.stringify(effModules),
                        effPrimaryWh,
                        JSON.stringify(effAllowedWhs),
                        hqUser.avatar_url || null,
                        hqUser.signature_url || null,
                        effActive,
                        effActive ? 'ACTIVE' : 'INACTIVE'
                    ]
                );
                // Cập nhật lại tham chiếu created_by_user_id (nếu có) về đúng HQ user id
                await client.query(`UPDATE orders SET created_by_user_id = $1 WHERE created_by_user_id = $2`, [uid, oldId]).catch(() => {});
                await client.query(`DELETE FROM users WHERE id = $1`, [oldId]).catch(() => {});
            } else {
                // Cả 2 ID đều tồn tại: đổi tên bản cũ để giải phóng unique username
                await client.query(`UPDATE users SET username = $1, is_active = FALSE WHERE id = $2`, [`__legacy_${oldId}_${username}`, oldId]);
            }
        }

        await client.query(
            `INSERT INTO users (id, emp_id, username, password, full_name, role, custom_modules, primary_warehouse_id, allowed_warehouses, avatar_url, signature_url, is_active, status)
             VALUES ($1, $2, $3, '__SSO_HQ_MANAGED__', $4, $5, $6::jsonb, $7, $8::jsonb, $9, $10, $11, $12)
             ON CONFLICT (id) DO UPDATE SET
                emp_id = EXCLUDED.emp_id,
                username = EXCLUDED.username,
                full_name = EXCLUDED.full_name,
                role = EXCLUDED.role,
                custom_modules = EXCLUDED.custom_modules,
                primary_warehouse_id = EXCLUDED.primary_warehouse_id,
                allowed_warehouses = EXCLUDED.allowed_warehouses,
                avatar_url = EXCLUDED.avatar_url,
                signature_url = EXCLUDED.signature_url,
                is_active = EXCLUDED.is_active,
                status = EXCLUDED.status`,
            [
                uid,
                hqUser.emp_id || '',
                username,
                hqUser.full_name || username,
                effRole,
                JSON.stringify(effModules),
                effPrimaryWh,
                JSON.stringify(effAllowedWhs),
                hqUser.avatar_url || null,
                hqUser.signature_url || null,
                effActive,
                effActive ? 'ACTIVE' : 'INACTIVE'
            ]
        );

        await client.query(
            `SELECT setval(pg_get_serial_sequence('users', 'id'), GREATEST(COALESCE((SELECT MAX(id) FROM users), 1), $1), true)`,
            [uid]
        ).catch(() => {});

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        console.warn(`[CompanyContext] syncUserShadowToCompany(${company.code}, user=${uid}) warning:`, err.message);
    } finally {
        client.release();
    }
}

async function syncUserProfileAcrossSubsidiaries(userId) {
    try {
        const uRes = await pool.hq.query(
            `SELECT id, emp_id, username, full_name, role, custom_modules, primary_warehouse_id, allowed_warehouses, avatar_url, signature_url FROM users WHERE id = $1`,
            [parseInt(userId, 10)]
        );
        const hqUser = uRes.rows[0];
        if (!hqUser) return;
        const access = await resolveUserCompanyAccess(hqUser);
        for (const comp of access.accessibleCompanies) {
            if (!comp.is_hq && comp.db_name) {
                await syncUserShadowToCompany(hqUser, comp, {
                    role: comp.my_role,
                    custom_modules: comp.my_custom_modules,
                    primary_warehouse_id: comp.my_primary_warehouse_id,
                    allowed_warehouses: comp.my_allowed_warehouses,
                    is_active: true
                });
            }
        }
    } catch (err) {
        console.warn('[CompanyContext] syncUserProfileAcrossSubsidiaries warning:', err.message);
    }
}

/**
 * Truy vấn KPI tổng hợp trực tiếp từ DB của bất kỳ Công ty nào (không cần HTTP port phụ)
 */
async function queryCompanySummaryDirect(company) {
    if (!company || !company.db_name) {
        return { online: false, error: 'Chưa cấu hình DB' };
    }
    try {
        const db = pool.getPoolForDb(company.db_name);
        const targetWhId = company.default_warehouse_id || company.pricing_source_warehouse_id || (company.is_hq ? 'W_1787251173853' : '');
        const [setRes, ordRes, custRes, prodRes, empRes, cashRes] = await Promise.all([
            db.query(`
                SELECT setting_key, setting_value
                FROM system_settings
                WHERE setting_key IN (
                    'quote_store_name', 'company_name', 'store_name',
                    'quote_store_tax', 'tax_code', 'store_tax',
                    'quote_bank_code', 'quote_bank_name', 'quote_bank_account_number', 'quote_bank_account_holder',
                    'company_hotline', 'quote_store_phone', 'company_address', 'quote_store_address',
                    'store_logo', 'quote_store_logo', 'vininvoice_api_config', 'warehouses'
                )
            `).catch(() => ({ rows: [] })),
            db.query(`
                SELECT
                    COUNT(*) FILTER (WHERE DATE(created_at) = CURRENT_DATE AND UPPER(COALESCE(status,'')) NOT IN ('CANCELLED','HUY','DA_HUY'))::int AS orders_today,
                    COALESCE(SUM(CASE WHEN DATE(created_at) = CURRENT_DATE AND UPPER(COALESCE(status,'')) NOT IN ('CANCELLED','HUY','DA_HUY') THEN COALESCE(total_amount,0) ELSE 0 END), 0) AS revenue_today,
                    COUNT(*) FILTER (WHERE DATE_TRUNC('month', created_at) = DATE_TRUNC('month', CURRENT_DATE) AND UPPER(COALESCE(status,'')) NOT IN ('CANCELLED','HUY','DA_HUY'))::int AS orders_month,
                    COALESCE(SUM(CASE WHEN DATE_TRUNC('month', created_at) = DATE_TRUNC('month', CURRENT_DATE) AND UPPER(COALESCE(status,'')) NOT IN ('CANCELLED','HUY','DA_HUY') THEN COALESCE(total_amount,0) ELSE 0 END), 0) AS revenue_month,
                    COALESCE(SUM(CASE WHEN DATE_TRUNC('month', created_at) = DATE_TRUNC('month', CURRENT_DATE) AND UPPER(COALESCE(status,'')) NOT IN ('CANCELLED','HUY','DA_HUY') THEN COALESCE(NULLIF(net_profit::text,'')::numeric, 0) ELSE 0 END), 0) AS profit_month,
                    COUNT(*) FILTER (WHERE UPPER(COALESCE(status,'')) = 'PENDING')::int AS pending_orders,
                    COUNT(*) FILTER (WHERE UPPER(COALESCE(status,'')) NOT IN ('CANCELLED','HUY','DA_HUY'))::int AS total_orders
                FROM orders
            `).catch(() => ({ rows: [{}] })),
            db.query(`
                SELECT
                    COUNT(*)::int AS total_customers,
                    COALESCE(SUM(GREATEST(0, COALESCE(current_debt, 0))), 0) AS total_receivable_debt
                FROM customers
            `).catch(() => ({ rows: [{}] })),
            // Đọc tồn kho trực tiếp từ Kho hợp nhất trên HQ theo đúng kho của Công ty/Chi nhánh này (tránh đếm trùng)
            (targetWhId && targetWhId !== 'DEFAULT')
                ? pool.hq.query(`
                    SELECT
                        COUNT(*)::int AS total_products,
                        COALESCE(SUM(COALESCE(NULLIF(COALESCE(stocks, '{}'::jsonb)->>$1, '')::numeric, 0)), 0) AS total_stock_qty
                    FROM products
                `, [targetWhId]).catch(() => ({ rows: [{}] }))
                : pool.hq.query(`
                    SELECT
                        COUNT(*)::int AS total_products,
                        COALESCE(SUM(COALESCE(stock_qty, 0)), 0) AS total_stock_qty
                    FROM products
                `).catch(() => ({ rows: [{}] })),
            db.query(`SELECT COUNT(*)::int AS total_employees FROM employees`).catch(() => ({ rows: [{ total_employees: 0 }] })),
            db.query(`
                SELECT
                    COALESCE(SUM(CASE WHEN UPPER(COALESCE(type,'')) = 'THU' THEN COALESCE(amount,0) ELSE 0 END), 0) -
                    COALESCE(SUM(CASE WHEN UPPER(COALESCE(type,'')) = 'CHI' THEN COALESCE(amount,0) ELSE 0 END), 0) AS cash_balance
                FROM cash_transactions
            `).catch(() => ({ rows: [{ cash_balance: 0 }] }))
        ]);

        const sm = {};
        for (const r of setRes.rows || []) sm[r.setting_key] = r.setting_value;
        const o = ordRes.rows[0] || {};
        const c = custRes.rows[0] || {};
        const p = prodRes.rows[0] || {};
        const e = empRes.rows[0] || {};
        const ca = cashRes.rows[0] || {};

        let warehouses = [];
        try {
            const rawWh = sm.warehouses;
            warehouses = Array.isArray(rawWh) ? rawWh : JSON.parse(rawWh || '[]');
        } catch (_) { warehouses = []; }

        let vinCfg = null;
        try {
            if (sm.vininvoice_api_config) {
                vinCfg = typeof sm.vininvoice_api_config === 'string'
                    ? JSON.parse(sm.vininvoice_api_config)
                    : sm.vininvoice_api_config;
            }
        } catch (_) {}

        const taxVal = String(sm.tax_code || sm.quote_store_tax || company.tax_code || '').trim();
        const bankAcc = String(sm.quote_bank_account_number || '').trim();
        const bankName = String(sm.quote_bank_name || '').trim();
        const bankCode = String(sm.quote_bank_code || '').trim();
        const hasVin = Boolean(vinCfg && vinCfg.username && vinCfg.password);

        return {
            code: company.code,
            company_name: sm.quote_store_name || sm.company_name || company.name,
            short_name: company.short_name,
            tax_code: taxVal,
            address: sm.company_address || sm.quote_store_address || company.address || '',
            logo_url: company.logo_url || sm.store_logo || sm.quote_store_logo || '',
            bank_code: bankCode,
            bank_name: bankName,
            bank_account: bankAcc,
            bank_holder: sm.quote_bank_account_holder || '',
            hotline: sm.company_hotline || sm.quote_store_phone || company.phone || '',
            domain: company.domain || 'app.sungo.vn',
            default_warehouse_id: targetWhId || '',
            default_warehouse_name: company.default_warehouse_name || '',
            setup_status: {
                has_tax_code: Boolean(taxVal),
                has_bank: Boolean(bankAcc && (bankCode || bankName)),
                has_vininvoice: hasVin,
                vininvoice_serial: vinCfg?.invoiceFormSerial || (vinCfg?.invoiceSerial ? `${vinCfg.invoiceForm || '1'}${vinCfg.invoiceSerial}` : '')
            },
            warehouses,
            online: true,
            metrics: {
                orders_today: parseInt(o.orders_today, 10) || 0,
                revenue_today: Math.round(safeNum(o.revenue_today)),
                orders_month: parseInt(o.orders_month, 10) || 0,
                revenue_month: Math.round(safeNum(o.revenue_month)),
                profit_month: Math.round(safeNum(o.profit_month)),
                pending_orders: parseInt(o.pending_orders, 10) || 0,
                total_orders: parseInt(o.total_orders, 10) || 0,
                total_customers: parseInt(c.total_customers, 10) || 0,
                total_receivable_debt: Math.round(safeNum(c.total_receivable_debt)),
                total_products: parseInt(p.total_products, 10) || 0,
                total_stock_qty: Number(safeNum(p.total_stock_qty).toFixed(2)),
                total_employees: parseInt(e.total_employees, 10) || 0,
                cash_balance: Math.round(safeNum(ca.cash_balance))
            }
        };
    } catch (err) {
        return {
            code: company.code,
            online: false,
            error: err.message
        };
    }
}

/**
 * Đồng bộ Danh mục + Sản phẩm 1 chiều từ HQ -> DB Công ty Con trực tiếp qua SQL
 * (TUYỆT ĐỐI KHÔNG LỘ GIÁ VỐN GỐC: đặt import_price của Công ty Con = Mức 4 của Tổng)
 */
async function syncCatalogToCompanyDirect(subCompany, { overwriteExistingPrices = false } = {}) {
    if (!subCompany || subCompany.is_hq || !subCompany.db_name) {
        throw new Error('Công ty đích không hợp lệ để đồng bộ danh mục.');
    }

    const [catRes, prodRes] = await Promise.all([
        pool.hq.query(`SELECT id, name, parent_id, sort_order, description FROM categories ORDER BY parent_id NULLS FIRST, id ASC`),
        pool.hq.query(`
            SELECT id, sku, product_name, category, category_id, category_ids, unit, vat_rate, brand,
                   short_desc, description, image_url, doc_cocq, doc_datasheet, doc_catalog, doc_manual,
                   retail_price, price_2, price_3, price_4, wholesale_price, warehouse_prices
            FROM products
            ORDER BY id ASC
        `)
    ]);

    const whSourceId = (subCompany.pricing_source_warehouse_id && subCompany.pricing_source_warehouse_id !== 'DEFAULT')
        ? subCompany.pricing_source_warehouse_id
        : null;
    const categories = catRes.rows || [];
    const products = (prodRes.rows || []).map(p => {
        const eff = warehousePricing.resolveProductEffectivePricing(p, {
            warehouseId: whSourceId,
            sourceType: 'WAREHOUSE'
        });
        const p1 = Math.max(0, Math.round(safeNum(eff.retail_price)));
        const p2 = Math.max(0, Math.round(safeNum(eff.price_2))) || p1;
        const p3 = Math.max(0, Math.round(safeNum(eff.price_3))) || p2;
        const p4 = Math.max(0, Math.round(safeNum(eff.price_4))) || p3;
        return { ...p, retail_price: p1, price_2: p2, price_3: p3, price_4: p4, transfer_cost: p4 };
    });

    const subPool = pool.getPoolForDb(subCompany.db_name);
    const client = await subPool.connect();
    try {
        await client.query('BEGIN');

        let catSynced = 0;
        for (const cat of categories) {
            if (!cat || !cat.id || !cat.name) continue;
            const cid = parseInt(cat.id, 10);
            const cExist = await client.query('SELECT 1 FROM categories WHERE id = $1 LIMIT 1', [cid]);
            if (cExist.rows.length > 0) {
                await client.query(`
                    UPDATE categories
                    SET name = $2,
                        parent_id = $3,
                        sort_order = $4,
                        description = COALESCE(NULLIF($5, ''), description)
                    WHERE id = $1
                `, [cid, String(cat.name).trim(), cat.parent_id ? parseInt(cat.parent_id, 10) : null, parseInt(cat.sort_order, 10) || 0, String(cat.description || '')]);
            } else {
                await client.query(`
                    INSERT INTO categories (id, name, parent_id, sort_order, description)
                    VALUES ($1, $2, $3, $4, $5)
                `, [cid, String(cat.name).trim(), cat.parent_id ? parseInt(cat.parent_id, 10) : null, parseInt(cat.sort_order, 10) || 0, String(cat.description || '')]);
            }
            catSynced++;
        }
        if (catSynced > 0) {
            await client.query(`SELECT setval(pg_get_serial_sequence('categories', 'id'), COALESCE((SELECT MAX(id) FROM categories), 1), true)`).catch(() => {});
        }

        let insertedCount = 0;
        let updatedCount = 0;

        for (const p of products) {
            if (!p || !p.id || !p.product_name) continue;
            const pid = parseInt(p.id, 10);
            const sku = String(p.sku || '').trim();
            const transferCost = Math.max(0, Math.round(safeNum(p.transfer_cost)));
            const p1 = p.retail_price;
            const p2 = p.price_2;
            const p3 = p.price_3;
            const p4 = p.price_4;
            const p5 = p4;
            const p6 = p4;

            let existId = null;
            const byId = await client.query('SELECT id FROM products WHERE id = $1 LIMIT 1', [pid]);
            if (byId.rows.length > 0) {
                existId = byId.rows[0].id;
            } else if (sku) {
                const bySku = await client.query(`SELECT id FROM products WHERE UPPER(TRIM(COALESCE(sku,''))) = UPPER($1) LIMIT 1`, [sku]);
                if (bySku.rows.length > 0) existId = bySku.rows[0].id;
            }

            const catIdsArr = Array.isArray(p.category_ids) ? p.category_ids.map(x => parseInt(x, 10)).filter(n => !isNaN(n)) : null;

            if (existId) {
                if (overwriteExistingPrices) {
                    await client.query(`
                        UPDATE products
                        SET sku = COALESCE(NULLIF($2, ''), sku),
                            product_name = $3,
                            category = $4,
                            category_id = $5,
                            category_ids = $6,
                            unit = $7,
                            vat_rate = $8,
                            brand = $9,
                            short_desc = COALESCE(NULLIF($10, ''), short_desc),
                            description = COALESCE(NULLIF($11, ''), description),
                            image_url = COALESCE(NULLIF($12, ''), image_url),
                            doc_cocq = COALESCE(NULLIF($13, ''), doc_cocq),
                            doc_datasheet = COALESCE(NULLIF($14, ''), doc_datasheet),
                            doc_catalog = COALESCE(NULLIF($15, ''), doc_catalog),
                            doc_manual = COALESCE(NULLIF($16, ''), doc_manual),
                            import_price = $17,
                            retail_price = $18,
                            price_2 = $19,
                            price_3 = $20,
                            price_4 = $21,
                            price_5 = $22,
                            price_6 = $23,
                            wholesale_price = $24
                        WHERE id = $1
                    `, [
                        existId, sku, p.product_name, p.category || 'Khác', p.category_id || null, catIdsArr,
                        p.unit || 'Bộ', safeNum(p.vat_rate), p.brand || '', p.short_desc || '', p.description || '',
                        p.image_url || '', p.doc_cocq || '', p.doc_datasheet || '', p.doc_catalog || '', p.doc_manual || '',
                        transferCost, p1, p2, p3, p4, p5, p6, String(p4)
                    ]);
                } else {
                    await client.query(`
                        UPDATE products
                        SET product_name = $2,
                            category = $3,
                            category_id = $4,
                            category_ids = $5,
                            unit = $6,
                            brand = $7,
                            short_desc = COALESCE(NULLIF($8, ''), short_desc),
                            description = COALESCE(NULLIF($9, ''), description),
                            image_url = COALESCE(NULLIF($10, ''), image_url),
                            doc_cocq = COALESCE(NULLIF($11, ''), doc_cocq),
                            doc_datasheet = COALESCE(NULLIF($12, ''), doc_datasheet),
                            doc_catalog = COALESCE(NULLIF($13, ''), doc_catalog),
                            doc_manual = COALESCE(NULLIF($14, ''), doc_manual),
                            import_price = $15
                        WHERE id = $1
                    `, [
                        existId, p.product_name, p.category || 'Khác', p.category_id || null, catIdsArr,
                        p.unit || 'Bộ', p.brand || '', p.short_desc || '', p.description || '',
                        p.image_url || '', p.doc_cocq || '', p.doc_datasheet || '', p.doc_catalog || '', p.doc_manual || '',
                        transferCost
                    ]);
                }
                updatedCount++;
            } else {
                await client.query(`
                    INSERT INTO products (
                        id, sku, product_name, category, category_id, category_ids, unit, vat_rate, brand,
                        short_desc, description, image_url, doc_cocq, doc_datasheet, doc_catalog, doc_manual,
                        import_price, retail_price, price_2, price_3, price_4, price_5, price_6, wholesale_price,
                        stock_qty, virtual_stock, stocks, supplier_stocks, warehouse_prices, created_at
                    ) VALUES (
                        $1, $2, $3, $4, $5, $6, $7, $8, $9,
                        $10, $11, $12, $13, $14, $15, $16,
                        $17, $18, $19, $20, $21, $22, $23, $24,
                        0, 0, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, NOW()
                    )
                `, [
                    pid, sku, p.product_name, p.category || 'Khác', p.category_id || null, catIdsArr,
                    p.unit || 'Bộ', safeNum(p.vat_rate), p.brand || '',
                    p.short_desc || '', p.description || '', p.image_url || '',
                    p.doc_cocq || '', p.doc_datasheet || '', p.doc_catalog || '', p.doc_manual || '',
                    transferCost, p1, p2, p3, p4, p5, p6, String(p4)
                ]);
                insertedCount++;
            }
        }

        if (insertedCount > 0) {
            await client.query(`SELECT setval(pg_get_serial_sequence('products', 'id'), COALESCE((SELECT MAX(id) FROM products), 1), true)`).catch(() => {});
        }

        await client.query('COMMIT');
        await pool.hq.query(`UPDATE holding_subsidiaries SET last_sync_at = NOW() WHERE code = $1`, [subCompany.code]).catch(() => {});
        invalidateCompaniesCache();

        return {
            categories_synced: catSynced,
            products_inserted: insertedCount,
            products_updated: updatedCount,
            total_received: products.length
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Tạo Công ty / Chi nhánh mới ngay trên giao diện (+ Thêm):
 * - Tạo DB PostgreSQL độc lập mới (clone cấu trúc bảng từ HQ bằng pg_dump --schema-only)
 * - Khởi tạo thông tin pháp nhân, kho chính, quyền module & đồng bộ sẵn danh mục sản phẩm chuẩn
 * - Đăng ký vào holding_subsidiaries để xuất hiện ngay trên thanh chuyển Shop
 */
async function createNewCompany(payload, creatorUser) {
    await ensureSchema();
    const rawCode = String(payload?.code || '').toUpperCase().replace(/[^A-Z0-9_]/g, '').trim();
    const name = String(payload?.name || '').trim();
    const shortName = String(payload?.short_name || '').trim() || (rawCode ? `SUNGO ${rawCode}` : '');
    const taxCode = String(payload?.tax_code || '').trim();
    const address = String(payload?.address || '').trim();
    const phone = String(payload?.phone || '').trim();
    const color = String(payload?.color || '#059669').trim();
    const logoUrl = String(payload?.logo_url || '').trim();
    const domain = String(payload?.domain || `${rawCode.toLowerCase()}.sungo.vn`).trim().toLowerCase();
    const pricingWh = String(payload?.pricing_source_warehouse_id || 'DEFAULT').trim() || 'DEFAULT';
    const notes = String(payload?.notes || '').trim();
    const whName = String(payload?.warehouse_name || `Kho ${shortName}`).trim();
    const whCode = String(payload?.warehouse_code || `K${rawCode.slice(0, 4)}`).toUpperCase().replace(/[^A-Z0-9]/g, '');

    if (!rawCode || rawCode.length < 2 || rawCode.length > 24 || rawCode === 'HQ') {
        throw new Error('Mã Công ty/Chi nhánh phải từ 2–24 ký tự (chữ in hoa/số, không trùng HQ).');
    }
    if (!name) {
        throw new Error('Vui lòng nhập Tên đầy đủ của Công ty / Chi nhánh.');
    }

    const existCheck = await pool.hq.query(`SELECT id FROM holding_subsidiaries WHERE UPPER(code) = $1 LIMIT 1`, [rawCode]);
    if (existCheck.rows.length > 0) {
        throw new Error(`Mã công ty "${rawCode}" đã tồn tại trong hệ thống!`);
    }

    const dbName = `sungo_${rawCode.toLowerCase()}`;
    if (!pool.isSafeDbName(dbName)) {
        throw new Error(`Tên CSDL sinh ra không hợp lệ: ${dbName}`);
    }

    // 1. Tạo Database PostgreSQL nếu chưa tồn tại
    const dbExists = await pool.hq.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [dbName]);
    if (dbExists.rows.length === 0) {
        await pool.hq.query(`CREATE DATABASE "${dbName}"`);

        // Clone schema sạch (không dữ liệu) từ HQ DB sang DB mới
        const srcUrl = process.env.DATABASE_URL
            ? process.env.DATABASE_URL
            : `postgresql://${encodeURIComponent(process.env.DB_USER || 'postgres')}:${encodeURIComponent(process.env.DB_PASSWORD || '')}@${process.env.DB_HOST || '127.0.0.1'}:${process.env.DB_PORT || 5432}/${pool.hqDbName}`;
        const dstUrl = pool.replaceDbNameInUrl(srcUrl, dbName);

        const dumpRes = await execFileAsync('pg_dump', ['--schema-only', '--no-owner', '--no-privileges', srcUrl], {
            maxBuffer: 20 * 1024 * 1024,
            timeout: 30000
        });
        await new Promise((resolve, reject) => {
            const child = execFile('psql', ['-v', 'ON_ERROR_STOP=0', '-q', dstUrl], {
                maxBuffer: 20 * 1024 * 1024,
                timeout: 45000
            }, (err, stdout, stderr) => {
                if (err) return reject(new Error(stderr || err.message));
                resolve(stdout);
            });
            child.stdin.write(dumpRes.stdout);
            child.stdin.end();
        });
    }

    // 2. Khởi tạo system_settings & bổ sung Kho mới vào Danh sách Kho Hợp Nhất trên HQ
    const subPool = pool.getPoolForDb(dbName);
    const defaultWhId = `W_${rawCode}_MAIN`;
    const newWhEntry = {
        id: defaultWhId,
        code: whCode || `K${rawCode.slice(0, 3)}`,
        name: whName,
        address,
        manager: ''
    };
    try {
        const hqWhRes = await pool.hq.query(`SELECT setting_value FROM system_settings WHERE setting_key = 'warehouses' LIMIT 1`);
        let hqWhList = [];
        if (hqWhRes.rows[0]?.setting_value) {
            const raw = hqWhRes.rows[0].setting_value;
            hqWhList = Array.isArray(raw) ? raw : JSON.parse(raw || '[]');
        }
        if (!Array.isArray(hqWhList)) hqWhList = [];
        if (!hqWhList.some(w => w && String(w.id) === defaultWhId)) {
            hqWhList.push(newWhEntry);
            await pool.hq.query(
                `INSERT INTO system_settings (setting_key, setting_value) VALUES ('warehouses', $1)
                 ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
                [JSON.stringify(hqWhList)]
            );
            try {
                const sr = require('../api/settings.route');
                if (sr && typeof sr.invalidateSettingsCache === 'function') sr.invalidateSettingsCache('*');
            } catch (_) {}
        }
    } catch (_) {}

    const warehousesJson = JSON.stringify([newWhEntry]);

    // Lấy role_permissions chuẩn từ HQ để shop mới kế thừa ngay cấu hình phân quyền module
    const rpRes = await pool.hq.query(`SELECT setting_value FROM system_settings WHERE setting_key = 'role_permissions' LIMIT 1`).catch(() => ({ rows: [] }));
    const hqRolePerms = rpRes.rows[0]?.setting_value || null;

    const initialSettings = [
        ['company_name', name],
        ['quote_store_name', name],
        ['store_name', name],
        ['tax_code', taxCode],
        ['quote_store_tax', taxCode],
        ['store_tax', taxCode],
        ['company_address', address],
        ['quote_store_address', address],
        ['store_address', address],
        ['company_hotline', phone],
        ['quote_store_phone', phone],
        ['store_phone', phone],
        ['quote_primary_color', color],
        ['quote_right_sign_title', name],
        ['quote_bank_account_holder', name],
        ['quote_bank_code', ''],
        ['quote_bank_name', ''],
        ['quote_bank_account_number', ''],
        ['warehouses', warehousesJson],
        ['supplier_statement_config', JSON.stringify({
            company_name: name,
            tax_code: taxCode,
            address,
            phone,
            email: 'contact@sungo.vn',
            brand_name: 'SUNGO ERP',
            logo_url: logoUrl || 'https://w.ladicdn.com/59c7c20ca47ab2ec0ae66b42/logo-slogan-sungo-20240730095349-sow7b.png',
            show_logo: true,
            sign_title_a: `ĐẠI DIỆN ${name}`,
            sign_sub_a: '(Người lập bảng & Kế toán trưởng)',
            sign_dept_a: 'Bộ Phận Kế Toán Tài Chính',
            sign_title_b: 'ĐẠI DIỆN NHÀ CUNG CẤP',
            sign_sub_b: '(Ký, ghi rõ họ tên và đóng dấu)',
            footer_note: '* Biên bản đối chiếu công nợ này là cơ sở để hai bên đối chiếu và xác nhận số liệu thanh toán tiền hàng.'
        })]
    ];
    if (logoUrl) {
        initialSettings.push(['store_logo', logoUrl]);
        initialSettings.push(['quote_store_logo', logoUrl]);
    }
    if (hqRolePerms) initialSettings.push(['role_permissions', hqRolePerms]);

    for (const [k, v] of initialSettings) {
        await subPool.query(
            `INSERT INTO system_settings (setting_key, setting_value) VALUES ($1, $2)
             ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
            [k, String(v ?? '')]
        ).catch(() => {});
    }

    // 3. Đăng ký vào holding_subsidiaries trên HQ
    const ins = await pool.hq.query(`
        INSERT INTO holding_subsidiaries (
            code, name, short_name, domain, internal_url, db_name, color,
            logo_url, tax_code, address, phone, default_warehouse_id, default_warehouse_name,
            pricing_source_warehouse_id, notes, is_active
        )
        VALUES ($1, $2, $3, $4, '', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, TRUE)
        RETURNING *
    `, [
        rawCode, name, shortName, domain, dbName, color,
        logoUrl, taxCode, address, phone, defaultWhId, whName,
        pricingWh === 'DEFAULT' ? defaultWhId : pricingWh, notes || `Công ty thành viên ${shortName} — Kế toán & Hóa đơn VAT độc lập`
    ]);

    invalidateCompaniesCache();
    const createdCompany = await getCompanyByCode(rawCode);

    // 4. Đồng bộ danh mục + sản phẩm chuẩn (không lộ giá vốn gốc)
    let syncResult = null;
    try {
        syncResult = await syncCatalogToCompanyDirect(createdCompany, { overwriteExistingPrices: true });
    } catch (syncErr) {
        console.warn(`[CompanyContext] Initial catalog sync warning for ${rawCode}:`, syncErr.message);
    }

    // 5. Đồng bộ shadow profile cho các Admin/Giám đốc vào DB mới
    try {
        const adminsRes = await pool.hq.query(
            `SELECT id, emp_id, username, full_name, role, custom_modules, primary_warehouse_id, allowed_warehouses, avatar_url, signature_url
             FROM users
             WHERE UPPER(COALESCE(role,'')) IN ('ADMIN', 'SUPER_ADMIN', 'GIAM_DOC') AND COALESCE(is_active, TRUE) = TRUE`
        );
        for (const adm of adminsRes.rows || []) {
            await syncUserShadowToCompany(adm, createdCompany, { role: adm.role, is_active: true });
        }
    } catch (_) {}

    return {
        company: createdCompany || ins.rows[0],
        sync_result: syncResult
    };
}

/**
 * Tự động phản chiếu nhẹ 1 dòng metadata sản phẩm sang các DB công ty con khi thêm/sửa sản phẩm tại HQ
 * (chạy nền ~2ms, TUYỆT ĐỐI KHÔNG gửi import_price gốc — chỉ để mọi lệnh LEFT JOIN products trên
 * báo cáo/hóa đơn/bảo hành của công ty con luôn khớp tên SP, SKU, tên kế toán, ảnh ngay lập tức).
 */
async function mirrorSingleProductMetadata(prodRow) {
    if (!prodRow || !prodRow.id) return;
    try {
        const all = await listAllCompanies({ includeInactive: false });
        const subs = all.filter(c => !c.is_hq && c.db_name);
        if (subs.length === 0) return;

        const pid = parseInt(prodRow.id, 10);
        const sku = String(prodRow.sku || '').trim();
        const p1 = Math.max(0, Math.round(safeNum(prodRow.retail_price)));
        const p2 = Math.max(0, Math.round(safeNum(prodRow.price_2))) || p1;
        const p3 = Math.max(0, Math.round(safeNum(prodRow.price_3))) || p2;
        const p4 = Math.max(0, Math.round(safeNum(prodRow.price_4))) || p3;

        await Promise.all(subs.map(async (sub) => {
            try {
                const subDb = pool.getPoolForDb(sub.db_name);
                await subDb.query(`
                    INSERT INTO products (
                        id, sku, product_name, category, category_id, unit, vat_rate, brand,
                        accounting_code, accounting_name, image_url,
                        import_price, retail_price, price_2, price_3, price_4, price_5, price_6, wholesale_price,
                        stock_qty, virtual_stock, stocks, supplier_stocks, warehouse_prices, created_at
                    ) VALUES (
                        $1, $2, $3, $4, $5, $6, $7, $8,
                        $9, $10, $11,
                        $12, $13, $14, $15, $16, $16, $16, $17,
                        0, 0, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, NOW()
                    )
                    ON CONFLICT (id) DO UPDATE SET
                        sku = COALESCE(NULLIF(EXCLUDED.sku, ''), products.sku),
                        product_name = EXCLUDED.product_name,
                        category = EXCLUDED.category,
                        category_id = EXCLUDED.category_id,
                        unit = EXCLUDED.unit,
                        vat_rate = EXCLUDED.vat_rate,
                        brand = EXCLUDED.brand,
                        accounting_code = COALESCE(NULLIF(EXCLUDED.accounting_code, ''), products.accounting_code),
                        accounting_name = COALESCE(NULLIF(EXCLUDED.accounting_name, ''), products.accounting_name),
                        image_url = COALESCE(NULLIF(EXCLUDED.image_url, ''), products.image_url),
                        retail_price = EXCLUDED.retail_price,
                        price_2 = EXCLUDED.price_2,
                        price_3 = EXCLUDED.price_3,
                        price_4 = EXCLUDED.price_4
                `, [
                    pid, sku || `SP${pid}`, prodRow.product_name || '', prodRow.category || 'Khác',
                    prodRow.category_id ? parseInt(prodRow.category_id, 10) : null,
                    prodRow.unit || 'Bộ', safeNum(prodRow.vat_rate), prodRow.brand || '',
                    prodRow.accounting_code || '', prodRow.accounting_name || '', prodRow.image_url || '',
                    p4, p1, p2, p3, p4, String(p4)
                ]);
            } catch (_) {}
        }));
    } catch (_) {}
}

module.exports = {
    HOLDING_ADMIN_ROLES,
    isHoldingAdminRole,
    ensureSchema,
    listAllCompanies,
    getCompanyByCode,
    getCompanyByHost,
    getUserMembershipsMap,
    resolveUserCompanyAccess,
    syncUserShadowToCompany,
    syncUserProfileAcrossSubsidiaries,
    queryCompanySummaryDirect,
    syncCatalogToCompanyDirect,
    createNewCompany,
    mirrorSingleProductMetadata,
    invalidateCompaniesCache,
    invalidateMembershipCache
};
