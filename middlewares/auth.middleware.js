const jwt = require("jsonwebtoken");

const JWT_SECRET = process.env.JWT_SECRET || "SUNGO_ERP_JWT_SUPER_SECRET_KEY_2026_@#!$";

// Cảnh báo: khoá mặc định ở trên đã nằm trong mã nguồn, ai có code đều tự tạo được token nhân viên.
// Giữ nguyên để không làm đăng xuất hàng loạt; hãy đặt biến môi trường JWT_SECRET thật trên server.
if (!process.env.JWT_SECRET) {
    console.error("[AUTH] ⚠️ CHƯA ĐẶT JWT_SECRET – đang dùng khoá mặc định viết trong code. Hãy đặt biến môi trường JWT_SECRET!");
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
    "/api/upload",
    "/api/ai",
    "/api/workplace/proxy-image"
];

/**
 * Middleware xác thực token JWT
 */
function authMiddleware(req, res, next) {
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
            const decoded = jwt.verify(token, JWT_SECRET);
            // Token của khách hàng cổng portal (bản cũ ký chung khoá này) KHÔNG được coi là nhân viên
            if (decoded && decoded.type !== "customer") {
                req.user = decoded;
            }
        } catch (err) {
            // Token không hợp lệ
        }
    }

    // Bỏ qua xác thực bắt buộc cho các route công khai
    for (const prefix of PUBLIC_PREFIXES) {
        if (reqPath.startsWith(prefix)) {
            return next();
        }
    }

    // Cho phép GET /api/products công khai (để tra cứu bảo hành, giá vốn đã được ẩn)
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
        { expiresIn: "7d" } // Có hiệu lực trong 7 ngày
    );
}

module.exports = {
    authMiddleware,
    requireRole,
    generateToken,
    JWT_SECRET
};
