const jwt = require("jsonwebtoken");
const crypto = require("crypto");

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
let _pool = null;
function dbPool() {
    if (_pool === null) { try { _pool = require("../config/database"); } catch (e) { _pool = false; } }
    return _pool || null;
}
const ACCOUNT_CACHE_MS = 60 * 1000;
const accountCache = new Map(); // id -> { at, row|null }
async function loadAccount(id) {
    const key = String(id);
    const hit = accountCache.get(key);
    if (hit && Date.now() - hit.at < ACCOUNT_CACHE_MS) return hit.row;
    const pool = dbPool();
    if (!pool) return undefined; // không kiểm tra được → giữ nguyên hành vi cũ
    try {
        const r = await pool.query("SELECT to_jsonb(u) - 'password' AS u FROM users u WHERE u.id = $1", [parseInt(id, 10) || 0]);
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
function clearAccountCache(id) { if (id === undefined) accountCache.clear(); else accountCache.delete(String(id)); }
function isAccountDisabled(row, decoded) {
    if (!row) return true; // tài khoản đã bị xoá
    // "Đăng xuất mọi thiết bị" / "Không phải tôi": token cấp trước mốc này bị vô hiệu
    if (row.tokens_valid_after && decoded && decoded.iat) {
        const t = Date.parse(row.tokens_valid_after);
        if (Number.isFinite(t) && decoded.iat < Math.floor(t / 1000)) return true;
    }
    if (row.is_active === false) return true;
    const st = String(row.status || "").toUpperCase();
    return ["INACTIVE", "DISABLED", "LOCKED", "BLOCKED", "DELETED", "NGHI_VIEC", "TERMINATED"].includes(st);
}

/**
 * Danh sách các đường dẫn công khai (Public Endpoints)
 * Cho phép khách hàng hoặc hệ thống bên ngoài gọi mà không cần JWT người dùng nội bộ
 */
const PUBLIC_PREFIXES = [
    "/api/portal",
    "/api/users/login",
    "/api/warranties/lookup",
    "/api/warranties/public",
    "/api/contracts/public",
    "/api/orders/public-quote",
    "/api/quotations/public",
    "/api/backup/run",
    "/api/upload",          // route tự kiểm tra: khách chỉ được tải ẢNH bảo hành (giới hạn dung lượng & tần suất)
    "/api/ai",              // route tự kiểm tra: khách chỉ dùng chức năng công khai, có giới hạn tần suất
    "/api/workplace/proxy-image",
    "/api/zalo-crm",
    "/api/zalo",
    "/api/fb-fanpage",
    "/api/vattusolar-gateway" // Cổng API chỉ đọc cho vattusolar.com (tự xác thực bằng X-VattuSolar-Key SHA-256 + Rate Limit)
];

/**
 * Middleware xác thực token JWT
 */
async function authMiddleware(req, res, next) {
    const reqPath = req.originalUrl.split("?")[0];

    // Lấy token từ Authorization header (Bearer <token>) hoặc cookie/query nếu có
    const authHeader = req.headers["authorization"] || req.headers["Authorization"];
    let token = null;

    if (authHeader && authHeader.startsWith("Bearer ")) {
        token = authHeader.slice(7).trim();
    } else if (req.query && req.query.token) {
        token = req.query.token;
    } else if (req.cookies && req.cookies.token) {
        token = req.cookies.token;
    }

    // Giải mã token nếu có (kể cả trên public route) để phục vụ phân quyền
    if (token) {
        try {
            const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] });
            // Token của khách hàng cổng portal (bản cũ ký chung khoá này) KHÔNG được coi là nhân viên
            if (decoded && decoded.type !== "customer" && decoded.id) {
                const acc = await loadAccount(decoded.id);
                if (acc === undefined) {
                    req.user = decoded;                       // không kiểm tra được CSDL → tin token
                } else if (!isAccountDisabled(acc, decoded)) {
                    // Vai trò & quyền lấy theo CSDL hiện tại (đổi quyền có hiệu lực ngay)
                    req.user = Object.assign({}, decoded, {
                        role: acc.role || decoded.role,
                        custom_modules: normalizeModules(acc.custom_modules, decoded.custom_modules)
                    });
                }
            }
        } catch (err) {
            // Token không hợp lệ / hết hạn
        }
    }

    // Bỏ qua xác thực bắt buộc cho các route công khai
    for (const prefix of PUBLIC_PREFIXES) {
        if (reqPath.startsWith(prefix)) {
            return next();
        }
    }

    // Cho phép GET /api/products công khai (chỉ phục vụ tra cứu bảo hành: route tự lọc danh sách trắng, TUYỆT ĐỐI KHÔNG chứa giá hay thông tin nội bộ)
    if (req.method === "GET" && reqPath === "/api/products") {
        return next();
    }

    if (!token || !req.user) {
        return res.status(401).json({
            success: false,
            code: "UNAUTHORIZED",
            error: "Yêu cầu đăng nhập để truy cập tài nguyên này!"
        });
    }

    next();
}

/**
 * Middleware kiểm tra phân quyền vai trò (Role-Based Access Control)
 * @param {string[]} allowedRoles - Mảng các vai trò được phép (ví dụ: ["ADMIN", "SUPER_ADMIN"])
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
    let customMods = [];
    if (userPayload.custom_modules) {
        if (Array.isArray(userPayload.custom_modules)) {
            customMods = userPayload.custom_modules;
        } else if (typeof userPayload.custom_modules === 'string') {
            try { customMods = JSON.parse(userPayload.custom_modules); } catch(e) { customMods = []; }
        }
    }
    return jwt.sign(
        {
            id: userPayload.id,
            emp_id: userPayload.emp_id,
            username: userPayload.username,
            full_name: userPayload.full_name,
            role: userPayload.role,
            custom_modules: customMods
        },
        JWT_SECRET,
        { expiresIn: "7d", algorithm: "HS256" } // Có hiệu lực trong 7 ngày
    );
}

module.exports = {
    authMiddleware,
    requireRole,
    generateToken,
    clearAccountCache,
    JWT_SECRET
};
