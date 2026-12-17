const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const pool = require("../config/database");
const companyContext = require("../services/companyContext.service");

/**
 * Khoá ký token nhân viên.
 * - Ưu tiên biến môi trường JWT_SECRET (≥ 32 ký tự ngẫu nhiên, đặt trên Cloud Run / Secret Manager).
 * - Nếu chưa đặt: suy ra từ chuỗi kết nối CSDL (là bí mật, không nằm trong mã nguồn, giống nhau trên mọi instance)
 *   để KHÔNG BAO GIỜ dùng khoá viết cứng trong code (khoá cũ đã lộ theo mã nguồn → ai cũng giả được token ADMIN).
 */
const JWT_SECRET = (() => {
    const env = process.env.JWT_SECRET;
    if (env && env.length >= 32) return env;
    const base = process.env.DATABASE_URL || process.env.DB_PASSWORD;
    if (env) console.error("[AUTH] ⚠️ JWT_SECRET quá ngắn (< 32 ký tự) – hãy đặt khoá dài ngẫu nhiên.");
    if (base) {
        if (!env) console.error("[AUTH] ⚠️ Chưa đặt JWT_SECRET – đang dùng khoá suy ra từ cấu hình CSDL. Nên đặt JWT_SECRET riêng.");
        return crypto.createHmac("sha256", String(base)).update("sungo-erp/jwt/v2" + (env ? ":" + env : "")).digest("hex");
    }
    console.error("[AUTH] ⚠️ Không có JWT_SECRET lẫn cấu hình CSDL – dùng khoá ngẫu nhiên tạm thời (đăng nhập mất khi khởi động lại).");
    return crypto.randomBytes(48).toString("hex");
})();

// ------------------------------------------------------------------ kiểm tra tài khoản còn hoạt động
// Token có hạn 7 ngày; nếu tài khoản bị khoá/xoá hoặc đổi vai trò thì phải có hiệu lực ngay (không chờ token hết hạn).
const ACCOUNT_CACHE_MS = 60 * 1000;
const accountCache = new Map(); // id -> { at, row|null }
const shadowSyncedPairs = new Set(); // `${userId}:${companyCode}`

async function loadAccount(id) {
    const key = String(id);
    const hit = accountCache.get(key);
    if (hit && Date.now() - hit.at < ACCOUNT_CACHE_MS) return hit.row;
    const hq = pool && pool.hq ? pool.hq : pool;
    if (!hq || typeof hq.query !== "function") return undefined;
    try {
        const r = await hq.query("SELECT to_jsonb(u) - 'password' AS u FROM users u WHERE u.id = $1", [parseInt(id, 10) || 0]);
        const row = r.rows[0] ? r.rows[0].u : null;
        accountCache.set(key, { at: Date.now(), row });
        if (accountCache.size > 5000) accountCache.clear();
        return row;
    } catch (e) {
        return undefined; // lỗi CSDL tạm thời: không chặn người dùng
    }
}

function normalizeModules(v, fallback) {
    if (Array.isArray(v)) return v;
    if (typeof v === "string" && v.trim()) { try { const p = JSON.parse(v); if (Array.isArray(p)) return p; } catch (e) {} }
    if (v === null || v === undefined) return Array.isArray(fallback) ? fallback : [];
    return Array.isArray(fallback) ? fallback : [];
}

function clearAccountCache(id) {
    if (id === undefined) {
        accountCache.clear();
        shadowSyncedPairs.clear();
        companyContext.invalidateMembershipCache();
    } else {
        accountCache.delete(String(id));
        for (const k of Array.from(shadowSyncedPairs)) {
            if (k.startsWith(`${id}:`)) shadowSyncedPairs.delete(k);
        }
        companyContext.invalidateMembershipCache(id);
    }
}

function isAccountDisabled(row, decoded) {
    if (!row) return true; // tài khoản đã bị xoá
    if (row.tokens_valid_after && decoded && decoded.iat) {
        const t = Date.parse(row.tokens_valid_after);
        if (Number.isFinite(t) && decoded.iat < Math.floor(t / 1000)) return true;
    }
    if (row.is_active === false) return true;
    const st = String(row.status || "").toUpperCase();
    return ["INACTIVE", "DISABLED", "LOCKED", "BLOCKED", "DELETED", "NGHI_VIEC", "TERMINATED"].includes(st);
}

function parseCookieHeader(cookieStr) {
    const out = {};
    if (!cookieStr || typeof cookieStr !== "string") return out;
    for (const part of cookieStr.split(";")) {
        const idx = part.indexOf("=");
        if (idx === -1) continue;
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k) {
            try { out[k] = decodeURIComponent(v); } catch (_) { out[k] = v; }
        }
    }
    return out;
}

/**
 * Danh sách các đường dẫn công khai (Public Endpoints)
 */
const PUBLIC_PREFIXES = [
    "/api/portal",
    "/api/users/login",
    "/api/warranties/lookup",
    "/api/warranties/public",
    "/api/contracts/public",
    "/api/orders/public-quote",
    "/api/quotations/public",
    "/api/boq-combos/ai-style",
    "/api/boq-combos/style-catalog",
    "/api/backup/run",
    "/api/upload",
    "/api/ai",
    "/api/workplace/proxy-image",
    "/api/workplace/push-unsubscribe",
    "/api/notifications/apns-unregister",
    "/api/zalo-crm",
    "/api/zalo",
    "/api/fb-fanpage",
    "/api/vattusolar-gateway",
    "/api/open",
    "/api/v1/external",
    "/api/company-info",
    "/api/holding/internal"
];

/**
 * Các phân hệ Trung tâm Tập đoàn (LUÔN chạy trên DB Hội sở `pool.hq` để hợp nhất
 * tài khoản đăng nhập, phân quyền shop, chat Workplace, chuông thông báo, nhân sự/lương & CRM mạng xã hội).
 * Các phân hệ nghiệp vụ & kế toán còn lại (orders, inventory, accounting, invoices, purchases,
 * customers, products, vault, settings, branch-pos, price-list, reports...) tự động định tuyến
 * vào DB độc lập của Shop đang chọn!
 */
const CENTRAL_HUB_PREFIXES = [
    "/api/users",
    "/api/workspaces",
    "/api/holding",
    "/api/workplace",
    "/api/notifications",
    "/api/products",
    "/api/categories",
    "/api/inventory",
    "/api/price-list",
    "/api/boq-combos",
    "/api/security",
    "/api/ui-prefs",
    "/api/zalo",
    "/api/zalo-crm",
    "/api/fb-fanpage",
    "/api/portal",
    "/api/portal-settings",
    "/api/vattusolar-admin",
    "/api/vattusolar-gateway",
    "/api/open",
    "/api/v1/external",
    "/api/me",
    "/api/hr",
    "/api/department-kpi",
    "/api/debt-kpi"
];

// Các route luôn cho phép đi qua kể cả khi header X-Company-Code cũ bị thu hồi quyền (để UI tự chuyển về shop hợp lệ)
const SAFE_RECOVERY_PREFIXES = [
    "/api/users/me",
    "/api/workspaces/my",
    "/api/company-info",
    "/api/notifications",
    "/api/workplace",
    "/api/ui-prefs"
];

function matchesPrefix(reqPath, list) {
    for (const prefix of list) {
        if (reqPath === prefix || reqPath.startsWith(prefix + "/") || reqPath.startsWith(prefix)) {
            return true;
        }
    }
    return false;
}

/**
 * Middleware xác thực token JWT + Định tuyến Đa Công Ty / Shop (Multi-Workspace)
 */
async function authMiddleware(req, res, next) {
    const reqPath = req.originalUrl.split("?")[0];
    const cookies = req.cookies || parseCookieHeader(req.headers.cookie);

    const authHeader = req.headers["authorization"] || req.headers["Authorization"];
    let token = null;

    if (authHeader && authHeader.startsWith("Bearer ")) {
        token = authHeader.slice(7).trim();
    } else if (req.query && req.query.token) {
        token = req.query.token;
    } else if (cookies && cookies.token) {
        token = cookies.token;
    }

    let rawHqAccount = null;

    // Giải mã token nếu có (kể cả trên public route) để phục vụ phân quyền
    if (token) {
        try {
            const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] });
            if (decoded && decoded.type !== "customer" && decoded.id) {
                const acc = await loadAccount(decoded.id);
                if (acc === undefined) {
                    req.user = decoded;
                    rawHqAccount = decoded;
                } else if (!isAccountDisabled(acc, decoded)) {
                    rawHqAccount = acc;
                    req.user = Object.assign({}, decoded, {
                        role: acc.role || decoded.role,
                        hq_role: acc.role || decoded.role,
                        emp_id: acc.emp_id !== undefined ? acc.emp_id : decoded.emp_id,
                        full_name: acc.full_name || decoded.full_name,
                        avatar_url: acc.avatar_url || null,
                        signature_url: acc.signature_url || null,
                        custom_modules: normalizeModules(acc.custom_modules, decoded.custom_modules),
                        primary_warehouse_id: ("primary_warehouse_id" in acc) ? (acc.primary_warehouse_id || null) : (decoded.primary_warehouse_id || null),
                        allowed_warehouses: ("allowed_warehouses" in acc) ? normalizeModules(acc.allowed_warehouses, []) : normalizeModules(decoded.allowed_warehouses, [])
                    });
                }
            }
        } catch (err) {
            // Token không hợp lệ / hết hạn
        }
    }

    // Xác định mã Shop/Công ty được yêu cầu (Header -> Query -> Cookie -> Subdomain)
    let requestedCompanyCode =
        req.headers["x-company-code"] ||
        (req.query && req.query.company_code) ||
        (cookies && cookies.sungo_company) ||
        "";
    requestedCompanyCode = String(requestedCompanyCode || "").toUpperCase().trim();

    if (!requestedCompanyCode) {
        try {
            const hostComp = await companyContext.getCompanyByHost(req.headers["x-forwarded-host"] || req.headers.host);
            if (hostComp) requestedCompanyCode = hostComp.code;
        } catch (_) {}
    }

    const isPublic = matchesPrefix(reqPath, PUBLIC_PREFIXES) || (req.method === "GET" && reqPath === "/api/products");

    if (!isPublic && (!token || !req.user)) {
        return res.status(401).json({
            success: false,
            code: "UNAUTHORIZED",
            error: "Yêu cầu đăng nhập để truy cập tài nguyên này!"
        });
    }

    // Nếu đã đăng nhập: kiểm tra & nạp quyền riêng của nhân sự tại Shop đang chọn
    if (req.user) {
        try {
            const access = await companyContext.resolveUserCompanyAccess(req.user, requestedCompanyCode || null);
            const isRecovery = matchesPrefix(reqPath, SAFE_RECOVERY_PREFIXES);

            if (!access.isAuthorized && !isRecovery && !isPublic) {
                return res.status(403).json({
                    success: false,
                    code: "COMPANY_ACCESS_DENIED",
                    error: "Bạn chưa được cấp quyền truy cập công ty / chi nhánh này!",
                    accessible_companies: (access.accessibleCompanies || []).map(c => ({
                        code: c.code,
                        short_name: c.short_name,
                        my_role: c.my_role
                    }))
                });
            }

            // Nếu route recovery bị yêu cầu shop không có quyền -> tự rơi về shop hợp lệ đầu tiên
            const activeComp = access.activeCompany || access.accessibleCompanies[0] || null;
            req.company = activeComp;
            req.user.hq_role = req.user.hq_role || req.user.role;
            req.user.is_holding_admin = Boolean(access.isHoldingAdmin);
            req.user.is_super_owner = Boolean(access.isSuperOwner);
            req.user.accessible_companies = access.accessibleCompanies || [];
            req.user.active_company_code = activeComp ? activeComp.code : "HQ";

            if (activeComp) {
                req.user.role = activeComp.my_role || req.user.role;
                req.user.custom_modules = Array.isArray(activeComp.my_custom_modules) ? activeComp.my_custom_modules : [];
                req.user.primary_warehouse_id = activeComp.my_primary_warehouse_id || null;
                req.user.allowed_warehouses = Array.isArray(activeComp.my_allowed_warehouses) ? activeComp.my_allowed_warehouses : [];

                // Đồng bộ shadow profile (1 lần / phiên server) sang DB Shop con để JOIN users & chữ ký PDF khớp 100%
                if (!activeComp.is_hq && activeComp.db_name && rawHqAccount && req.user.id) {
                    const pairKey = `${req.user.id}:${activeComp.code}`;
                    if (!shadowSyncedPairs.has(pairKey)) {
                        shadowSyncedPairs.add(pairKey);
                        companyContext.syncUserShadowToCompany(rawHqAccount, activeComp, {
                            role: req.user.role,
                            custom_modules: req.user.custom_modules,
                            primary_warehouse_id: req.user.primary_warehouse_id,
                            allowed_warehouses: req.user.allowed_warehouses,
                            is_active: true
                        }).catch(() => shadowSyncedPairs.delete(pairKey));
                    }
                }
            }
        } catch (ctxErr) {
            console.warn("[AUTH] Company context resolution warning:", ctxErr.message);
        }
    } else if (requestedCompanyCode) {
        // Public route có chỉ định company (vd public quote hoặc company-info)
        try {
            const pubComp = await companyContext.getCompanyByCode(requestedCompanyCode);
            if (pubComp) req.company = pubComp;
        } catch (_) {}
    }

    const isCentralHub = matchesPrefix(reqPath, CENTRAL_HUB_PREFIXES);
    if (!isCentralHub && req.company && !req.company.is_hq && req.company.db_name) {
        return pool.runWithCompany(
            { code: req.company.code, dbName: req.company.db_name, company: req.company },
            () => next()
        );
    }

    return next();
}

/**
 * Middleware kiểm tra phân quyền vai trò (Role-Based Access Control)
 */
function requireRole(allowedRoles = []) {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({ success: false, error: "Chưa xác thực người dùng!" });
        }

        const userRole = String(req.user.role || "").toUpperCase().trim();
        const upperRoles = allowedRoles.map(r => String(r).toUpperCase().trim());

        if (userRole === "ADMIN" || userRole === "SUPER_ADMIN" || upperRoles.includes(userRole)) {
            return next();
        }

        return res.status(403).json({
            success: false,
            code: "FORBIDDEN",
            error: "Bạn không có quyền thực hiện thao tác này!"
        });
    };
}

/**
 * Tạo token JWT khi đăng nhập thành công
 */
function generateToken(userPayload) {
    const customMods = normalizeModules(userPayload.custom_modules, []);
    const allowedWhs = normalizeModules(userPayload.allowed_warehouses, []);
    return jwt.sign(
        {
            id: userPayload.id,
            emp_id: userPayload.emp_id,
            username: userPayload.username,
            full_name: userPayload.full_name,
            role: userPayload.role,
            custom_modules: customMods,
            primary_warehouse_id: userPayload.primary_warehouse_id || null,
            allowed_warehouses: allowedWhs
        },
        JWT_SECRET,
        { expiresIn: "90d", algorithm: "HS256" }
    );
}

const ADMIN_ROLE_SET = new Set(["ADMIN", "SUPER_ADMIN", "GIAM_DOC", "TONG_GIAM_DOC", "DIRECTOR"]);

function isHoldingAdmin(req) {
    return Boolean(req && req.user && req.user.is_holding_admin);
}

function isBranchDirector(req) {
    if (!req || !req.user || req.user.is_holding_admin) return false;
    const activeCode = String(req.user.active_company_code || (req.company && req.company.code) || "HQ").toUpperCase().trim();
    if (!activeCode || activeCode === "HQ") return false;
    const role = String(req.user.role || "").toUpperCase().trim();
    return ADMIN_ROLE_SET.has(role);
}

function requireHoldingAdmin(req, res, next) {
    if (!req.user) {
        return res.status(401).json({ success: false, error: "Chưa xác thực người dùng!" });
    }
    if (isHoldingAdmin(req)) return next();
    return res.status(403).json({
        success: false,
        code: "HOLDING_ADMIN_REQUIRED",
        error: "Chỉ Quản trị viên Hội sở mới có quyền thực hiện thao tác này!"
    });
}

module.exports = {
    authMiddleware,
    requireRole,
    requireHoldingAdmin,
    isHoldingAdmin,
    isBranchDirector,
    generateToken,
    clearAccountCache,
    JWT_SECRET
};
