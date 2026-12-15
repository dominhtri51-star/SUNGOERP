const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const { generateToken, requireRole, clearAccountCache } = require('../middlewares/auth.middleware');
const loginSecurity = require('../services/loginSecurity.service');
const companyContext = require('../services/companyContext.service');
loginSecurity.ensureSchema().catch(e => console.error('[LOGIN-SECURITY] schema:', e.message));

// Thay đổi tài khoản (sửa quyền / khoá / xoá) → xoá bộ nhớ đệm kiểm tra tài khoản để có hiệu lực ngay
router.use((req, res, next) => {
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE' || req.method === 'PATCH') {
        res.on('finish', () => { try { clearAccountCache(); } catch (e) {} });
    }
    next();
});

// Chống dò mật khẩu theo TỪNG tài khoản (bổ sung cho giới hạn theo IP): 8 lần sai / 15 phút
const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_FAIL_MAX = 8;
const loginFails = new Map(); // username -> { count, first }
function loginLocked(u) {
    const r = loginFails.get(u);
    if (!r) return false;
    if (Date.now() - r.first > LOGIN_FAIL_WINDOW_MS) { loginFails.delete(u); return false; }
    return r.count >= LOGIN_FAIL_MAX;
}
function loginFailed(u) {
    const r = loginFails.get(u);
    if (!r || Date.now() - r.first > LOGIN_FAIL_WINDOW_MS) loginFails.set(u, { count: 1, first: Date.now() });
    else r.count++;
    if (loginFails.size > 10000) loginFails.clear();
}

const uploadAvatar = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 }
});

const usersFile = path.join(__dirname, '../data/users.json');

// (Đã bỏ danh sách tài khoản mẫu mật khẩu mặc định khỏi mã nguồn vì lý do bảo mật)

// Đảm bảo bảng users luôn tồn tại
const initUsers = async () => {
    try {
        const dataDir = path.join(__dirname, '../data');
        if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

        if (pool && typeof pool.query === 'function') {
            await pool.query(`
                CREATE TABLE IF NOT EXISTS users (
                    id SERIAL PRIMARY KEY,
                    emp_id VARCHAR(50),
                    username VARCHAR(100) UNIQUE NOT NULL,
                    password VARCHAR(255) NOT NULL,
                    full_name VARCHAR(255),
                    role VARCHAR(50) DEFAULT 'ADMIN',
                    custom_modules JSONB DEFAULT '[]'::jsonb,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );
            `);

            await pool.query(`
                DO $$ 
                BEGIN 
                    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='custom_modules') THEN
                        ALTER TABLE users ADD COLUMN custom_modules JSONB DEFAULT '[]'::jsonb;
                    END IF;
                    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='avatar_url') THEN
                        ALTER TABLE users ADD COLUMN avatar_url TEXT;
                    END IF;
                    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='signature_url') THEN
                        ALTER TABLE users ADD COLUMN signature_url TEXT;
                    END IF;
                    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='primary_warehouse_id') THEN
                        ALTER TABLE users ADD COLUMN primary_warehouse_id VARCHAR(50);
                    END IF;
                    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='allowed_warehouses') THEN
                        ALTER TABLE users ADD COLUMN allowed_warehouses JSONB DEFAULT '[]'::jsonb;
                    END IF;
                    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='is_active') THEN
                        ALTER TABLE users ADD COLUMN is_active BOOLEAN DEFAULT TRUE;
                    END IF;
                    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='status') THEN
                        ALTER TABLE users ADD COLUMN status VARCHAR(30) DEFAULT 'ACTIVE';
                    END IF;
                    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='tokens_valid_after') THEN
                        ALTER TABLE users ADD COLUMN tokens_valid_after TIMESTAMPTZ;
                    END IF;
                END $$;
            `);
        }
    } catch(e) {
        console.error("Lỗi init users DB:", e.message);
    }
};
initUsers();

function parseStringArrayField(rawVal) {
    if (!rawVal) return [];
    let arr = [];
    if (Array.isArray(rawVal)) {
        arr = rawVal;
    } else if (typeof rawVal === 'string') {
        try { arr = JSON.parse(rawVal); } catch(e) { arr = []; }
    }
    if (!Array.isArray(arr)) return [];
    return [...new Set(arr.map(x => String(x || '').trim()).filter(Boolean))];
}

// Helper đọc và xử lý custom_modules + phạm vi kho chi nhánh
function formatUserRow(row) {
    if (!row) return null;
    const customMods = parseStringArrayField(row.custom_modules);
    const allowedWhs = parseStringArrayField(row.allowed_warehouses);
    const primaryWh = row.primary_warehouse_id ? String(row.primary_warehouse_id).trim() : null;
    return {
        id: row.id,
        emp_id: row.emp_id,
        username: row.username,
        full_name: row.full_name,
        role: row.role,
        custom_modules: customMods,
        primary_warehouse_id: primaryWh || null,
        allowed_warehouses: allowedWhs,
        avatar_url: row.avatar_url || null,
        signature_url: row.signature_url || null
    };
}

// Lấy thông tin tài khoản hiện tại của người dùng đang đăng nhập (GET /api/users/me)
router.get('/me', async (req, res) => {
    try {
        let currentUserId = req.user ? req.user.id : null;
        let currentUsername = req.user ? req.user.username : null;
        if (!currentUserId && !currentUsername) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }
        if (pool && typeof pool.query === 'function') {
            let rows = [];
            if (currentUserId && !isNaN(parseInt(currentUserId, 10))) {
                const dbRes = await pool.query(
                    "SELECT id, emp_id, username, full_name, role, custom_modules, primary_warehouse_id, allowed_warehouses, avatar_url, signature_url FROM users WHERE id = $1",
                    [parseInt(currentUserId, 10)]
                );
                rows = dbRes.rows;
            }
            if ((!rows || rows.length === 0) && currentUsername) {
                const dbRes = await pool.query(
                    "SELECT id, emp_id, username, full_name, role, custom_modules, primary_warehouse_id, allowed_warehouses, avatar_url, signature_url FROM users WHERE LOWER(username) = LOWER($1)",
                    [currentUsername]
                );
                rows = dbRes.rows;
            }
            if (rows && rows.length > 0) {
                const formatted = formatUserRow(rows[0]);
                const activeComp = req.company || null;
                const companies = (req.user && Array.isArray(req.user.accessible_companies))
                    ? req.user.accessible_companies.map(c => ({
                        code: c.code,
                        name: c.name,
                        short_name: c.short_name,
                        color: c.color || (c.is_hq ? '#f59e0b' : '#059669'),
                        logo_url: c.logo_url || '',
                        tax_code: c.tax_code || '',
                        domain: c.domain || '',
                        is_hq: Boolean(c.is_hq),
                        is_subsidiary: !c.is_hq,
                        my_role: c.my_role || formatted.role
                    }))
                    : [];
                return res.json({
                    success: true,
                    data: {
                        ...formatted,
                        role: (req.user && req.user.role) ? req.user.role : formatted.role,
                        hq_role: (req.user && req.user.hq_role) ? req.user.hq_role : formatted.role,
                        is_holding_admin: Boolean(req.user && req.user.is_holding_admin),
                        custom_modules: (req.user && Array.isArray(req.user.custom_modules)) ? req.user.custom_modules : formatted.custom_modules,
                        primary_warehouse_id: (req.user && req.user.primary_warehouse_id !== undefined) ? req.user.primary_warehouse_id : formatted.primary_warehouse_id,
                        allowed_warehouses: (req.user && Array.isArray(req.user.allowed_warehouses)) ? req.user.allowed_warehouses : formatted.allowed_warehouses,
                        active_company: activeComp ? {
                            code: activeComp.code,
                            name: activeComp.name,
                            short_name: activeComp.short_name,
                            color: activeComp.color || (activeComp.is_hq ? '#f59e0b' : '#059669'),
                            logo_url: activeComp.logo_url || '',
                            tax_code: activeComp.tax_code || '',
                            domain: activeComp.domain || '',
                            is_hq: Boolean(activeComp.is_hq),
                            is_subsidiary: !activeComp.is_hq,
                            my_role: activeComp.my_role || formatted.role
                        } : null,
                        companies
                    }
                });
            }
        }
        if (fs.existsSync(usersFile)) {
            const fileUsers = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
            const u = fileUsers.find(x => (currentUserId && x.id === currentUserId) || (currentUsername && (x.username || '').toLowerCase() === currentUsername.toLowerCase()));
            if (u) return res.json({ success: true, data: formatUserRow(u) });
        }
        return res.status(404).json({ success: false, error: 'Không tìm thấy người dùng' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Cập nhật ảnh đại diện người dùng hiện tại (POST /api/users/me/avatar)
router.post('/me/avatar', uploadAvatar.single('avatar'), async (req, res) => {
    try {
        let currentUserId = req.user ? req.user.id : null;
        let currentUsername = req.user ? req.user.username : null;
        if (!currentUserId && !currentUsername) {
            return res.status(401).json({ success: false, error: 'Chưa xác thực người dùng!' });
        }

        if (pool && typeof pool.query === 'function' && (!currentUserId || isNaN(parseInt(currentUserId, 10))) && currentUsername) {
            const uRes = await pool.query("SELECT id FROM users WHERE LOWER(username) = LOWER($1)", [currentUsername]);
            if (uRes.rows.length > 0) currentUserId = uRes.rows[0].id;
        }

        let avatarUrl = req.body.avatar_url ? String(req.body.avatar_url).trim() : null;

        if (req.file) {
            const googleDriveService = require('../services/googleDrive.service');
            const uploadRes = await googleDriveService.uploadFile({
                buffer: req.file.buffer,
                originalname: req.file.originalname || `avatar_user_${currentUserId || 'me'}.jpg`,
                mimetype: req.file.mimetype || 'image/jpeg',
                subfolder: 'avatars'
            });
            avatarUrl = uploadRes.url;
        }

        if (!avatarUrl) {
            return res.status(400).json({ success: false, error: 'Vui lòng cung cấp link ảnh hoặc tải lên file ảnh đại diện!' });
        }

        if (pool && typeof pool.query === 'function') {
            if (currentUserId && !isNaN(parseInt(currentUserId, 10))) {
                await pool.query("UPDATE users SET avatar_url = $1 WHERE id = $2", [avatarUrl, parseInt(currentUserId, 10)]);
                companyContext.syncUserProfileAcrossSubsidiaries(currentUserId).catch(() => {});
            } else if (currentUsername) {
                await pool.query("UPDATE users SET avatar_url = $1 WHERE LOWER(username) = LOWER($2)", [avatarUrl, currentUsername]);
            }
        }

        // Đồng bộ file fallback nếu có
        try {
            if (fs.existsSync(usersFile)) {
                const fileUsers = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
                const idx = fileUsers.findIndex(u => (currentUserId && u.id === currentUserId) || (currentUsername && (u.username || '').toLowerCase() === currentUsername.toLowerCase()));
                if (idx !== -1) {
                    fileUsers[idx].avatar_url = avatarUrl;
                    fs.writeFileSync(usersFile, JSON.stringify(fileUsers, null, 2), 'utf8');
                }
            }
        } catch(e) {}

        // Gửi broadcast SSE để cập nhật avatar thời gian thực
        try {
            const notificationService = require('../services/notification.service');
            notificationService.broadcastToUsers(null, 'user_avatar_updated', {
                user_id: currentUserId,
                avatar_url: avatarUrl
            });
        } catch(e) {}

        res.json({
            success: true,
            avatar_url: avatarUrl,
            message: 'Cập nhật ảnh đại diện thành công!'
        });
    } catch (err) {
        console.error('Lỗi POST /api/users/me/avatar:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// Cập nhật chữ ký điện tử cá nhân người dùng hiện tại (POST /api/users/me/signature)
router.post('/me/signature', uploadAvatar.single('signature'), async (req, res) => {
    try {
        let currentUserId = req.user ? req.user.id : null;
        let currentUsername = req.user ? req.user.username : null;
        if (!currentUserId && !currentUsername) {
            return res.status(401).json({ success: false, error: 'Chưa xác thực người dùng!' });
        }

        if (pool && typeof pool.query === 'function' && (!currentUserId || isNaN(parseInt(currentUserId, 10))) && currentUsername) {
            const uRes = await pool.query("SELECT id FROM users WHERE LOWER(username) = LOWER($1)", [currentUsername]);
            if (uRes.rows.length > 0) currentUserId = uRes.rows[0].id;
        }

        let signatureUrl = req.body.signature_base64 || req.body.signature_url || null;

        if (req.file) {
            const googleDriveService = require('../services/googleDrive.service');
            const uploadRes = await googleDriveService.uploadFile({
                buffer: req.file.buffer,
                originalname: req.file.originalname || `signature_user_${currentUserId || 'me'}.png`,
                mimetype: req.file.mimetype || 'image/png',
                subfolder: 'signatures'
            });
            signatureUrl = uploadRes.url;
        }

        if (!signatureUrl || typeof signatureUrl !== 'string' || (!signatureUrl.startsWith('data:image') && !signatureUrl.startsWith('http') && !signatureUrl.startsWith('/'))) {
            return res.status(400).json({ success: false, error: 'Dữ liệu chữ ký không hợp lệ!' });
        }

        if (pool && typeof pool.query === 'function') {
            if (currentUserId && !isNaN(parseInt(currentUserId, 10))) {
                await pool.query("UPDATE users SET signature_url = $1 WHERE id = $2", [signatureUrl, parseInt(currentUserId, 10)]);
                companyContext.syncUserProfileAcrossSubsidiaries(currentUserId).catch(() => {});
            } else if (currentUsername) {
                await pool.query("UPDATE users SET signature_url = $1 WHERE LOWER(username) = LOWER($2)", [signatureUrl, currentUsername]);
            }
        }

        // Đồng bộ file fallback nếu có
        try {
            if (fs.existsSync(usersFile)) {
                const fileUsers = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
                const idx = fileUsers.findIndex(u => (currentUserId && u.id === currentUserId) || (currentUsername && (u.username || '').toLowerCase() === currentUsername.toLowerCase()));
                if (idx !== -1) {
                    fileUsers[idx].signature_url = signatureUrl;
                    fs.writeFileSync(usersFile, JSON.stringify(fileUsers, null, 2), 'utf8');
                }
            }
        } catch(e) {}

        res.json({
            success: true,
            signature_url: signatureUrl,
            message: '✅ Đã lưu chữ ký cá nhân thành công!'
        });
    } catch (err) {
        console.error('Lỗi POST /api/users/me/signature:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// Xóa chữ ký điện tử cá nhân (DELETE /api/users/me/signature)
router.delete('/me/signature', async (req, res) => {
    try {
        let currentUserId = req.user ? req.user.id : null;
        let currentUsername = req.user ? req.user.username : null;
        if (!currentUserId && !currentUsername) {
            return res.status(401).json({ success: false, error: 'Chưa xác thực người dùng!' });
        }

        if (pool && typeof pool.query === 'function') {
            if (currentUserId && !isNaN(parseInt(currentUserId, 10))) {
                await pool.query("UPDATE users SET signature_url = NULL WHERE id = $1", [parseInt(currentUserId, 10)]);
                companyContext.syncUserProfileAcrossSubsidiaries(currentUserId).catch(() => {});
            } else if (currentUsername) {
                await pool.query("UPDATE users SET signature_url = NULL WHERE LOWER(username) = LOWER($1)", [currentUsername]);
            }
        }

        res.json({ success: true, message: 'Đã xóa chữ ký cá nhân!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Lấy danh sách tài khoản (Chỉ Admin được phép xem)
router.get('/', async (req, res) => {
    try {
        if (!req.user || !['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'].includes(String(req.user.role || '').toUpperCase())) {
            return res.status(403).json({ success: false, error: 'Chỉ Quản trị viên mới có quyền xem danh sách người dùng!' });
        }
        if (pool && typeof pool.query === 'function') {
            const { rows } = await pool.query("SELECT id, emp_id, username, full_name, role, custom_modules, primary_warehouse_id, allowed_warehouses, avatar_url, signature_url FROM users ORDER BY id DESC");
            if (rows) {
                let memByUser = new Map();
                try {
                    const mRes = await pool.hq.query("SELECT user_id, company_code, role, is_active FROM user_company_memberships");
                    for (const m of mRes.rows || []) {
                        const k = String(m.user_id);
                        if (!memByUser.has(k)) memByUser.set(k, []);
                        memByUser.get(k).push(m);
                    }
                } catch (_) {}
                return res.json({
                    success: true,
                    data: rows.map(r => ({
                        ...formatUserRow(r),
                        company_memberships: memByUser.get(String(r.id)) || []
                    }))
                });
            }
        }
    } catch(e) {}
    
    // Fallback file
    try {
        if (fs.existsSync(usersFile)) {
            const fileUsers = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
            return res.json({ success: true, data: fileUsers.map(formatUserRow) });
        }
    } catch(e) {}
    return res.json({ success: true, data: [] });
});

// Kiểm tra Đăng nhập (POST /api/users/login)
router.post('/login', async (req, res) => {
    try {
        const { username, password } = req.body;
        const cleanUser = (username || '').trim().toLowerCase();
        const rawPass = String(password || '');
        if (!cleanUser || !rawPass) {
            return res.status(400).json({ success: false, error: "Vui lòng nhập tên đăng nhập và mật khẩu!" });
        }
        if (await loginSecurity.isIpBlocked(req)) {
            loginSecurity.recordFailure(req, cleanUser, null, 'BLOCKED_IP');
            return res.status(403).json({ success: false, error: "⛔ Địa chỉ IP của bạn đã bị chặn đăng nhập. Vui lòng liên hệ quản trị viên." });
        }
        if (loginLocked(cleanUser)) {
            loginSecurity.recordFailure(req, cleanUser, null, 'LOCKED_TOO_MANY_FAILS');
            return res.status(429).json({ success: false, error: "⚠️ Tài khoản này nhập sai mật khẩu quá nhiều lần. Vui lòng thử lại sau 15 phút." });
        }
        
        // 1. Xác thực trực tiếp qua CSDL PostgreSQL
        let dbQueried = false;
        let failedUserId = null;
        try {
            if (pool && typeof pool.query === 'function') {
                const { rows } = await pool.query(
                    "SELECT u.id, u.emp_id, u.username, u.password, u.full_name, u.role, u.custom_modules, u.primary_warehouse_id, u.allowed_warehouses, u.avatar_url, u.signature_url, (to_jsonb(u)->>'is_active')::boolean AS is_active, to_jsonb(u)->>'status' AS status FROM users u WHERE LOWER(u.username) = $1",
                    [cleanUser]
                );
                dbQueried = true;
                if (rows && rows.length > 0) {
                    const uRow = rows[0];
                    failedUserId = uRow.id;
                    let isMatch = false;

                    // Kiểm tra mật khẩu bằng bcrypt hoặc plaintext
                    if (uRow.password && (uRow.password.startsWith('$2a$') || uRow.password.startsWith('$2b$'))) {
                        isMatch = await bcrypt.compare(rawPass, uRow.password);
                    } else if (uRow.password === rawPass) {
                        isMatch = true;
                        // Tự động nâng cấp mã hóa sang bcrypt cho tài khoản cũ (Lazy Migration)
                        try {
                            const salt = await bcrypt.genSalt(10);
                            const hashed = await bcrypt.hash(rawPass, salt);
                            await pool.query("UPDATE users SET password = $1 WHERE id = $2", [hashed, uRow.id]);
                            console.log(`🔒 [Security] Đã tự động nâng cấp mã hóa bcrypt cho tài khoản: ${cleanUser}`);
                        } catch(hErr) {}
                    }

                    if (isMatch && (uRow.is_active === false || ['INACTIVE', 'DISABLED', 'LOCKED'].includes(String(uRow.status || '').toUpperCase()))) {
                        loginSecurity.recordFailure(req, cleanUser, uRow.id, 'ACCOUNT_DISABLED');
                        return res.status(403).json({ success: false, error: "Tài khoản đã bị khoá. Vui lòng liên hệ quản trị viên." });
                    }
                    if (isMatch) {
                        loginFails.delete(cleanUser);
                        await loginSecurity.recordSuccess(req, uRow);
                        const token = generateToken(uRow);
                        let companies = [];
                        let defaultCompanyCode = 'HQ';
                        let effectiveRole = uRow.role;
                        try {
                            const hostComp = await companyContext.getCompanyByHost(req.headers['x-forwarded-host'] || req.headers.host);
                            const access = await companyContext.resolveUserCompanyAccess(uRow, hostComp ? hostComp.code : null);
                            companies = (access.accessibleCompanies || []).map(c => ({
                                code: c.code,
                                name: c.name,
                                short_name: c.short_name,
                                color: c.color || (c.is_hq ? '#f59e0b' : '#059669'),
                                logo_url: c.logo_url || '',
                                is_hq: Boolean(c.is_hq),
                                is_subsidiary: !c.is_hq,
                                my_role: c.my_role || uRow.role
                            }));
                            const defComp = access.activeCompany || access.accessibleCompanies[0] || null;
                            if (defComp) {
                                defaultCompanyCode = defComp.code;
                                effectiveRole = defComp.my_role || uRow.role;
                            }
                        } catch (_) {}
                        const formattedUser = formatUserRow(uRow);
                        return res.json({ 
                            success: true, 
                            token,
                            default_company: defaultCompanyCode,
                            companies,
                            user: {
                                ...formattedUser,
                                role: effectiveRole,
                                hq_role: formattedUser.role,
                                is_holding_admin: companyContext.isHoldingAdminRole(formattedUser.role),
                                active_company_code: defaultCompanyCode
                            }
                        });
                    }
                }
            }
        } catch(dbErr) {
            console.warn("DB login fallback sang local data:", dbErr.message);
        }

        if (!dbQueried) {
            // Không còn đăng nhập dự phòng bằng file data/users.json (tài khoản cũ, không quản lý được)
            return res.status(503).json({ success: false, error: "Máy chủ dữ liệu đang bận, vui lòng thử lại sau ít phút." });
        }

        loginFailed(cleanUser);
        loginSecurity.recordFailure(req, cleanUser, failedUserId, failedUserId ? 'WRONG_PASSWORD' : 'UNKNOWN_USER');
        return res.status(401).json({ success: false, error: "Sai tên đăng nhập hoặc mật khẩu!" });
    } catch(e) { 
        console.error("Lỗi API LOGIN:", e.message);
        res.status(500).json({ success: false, error: "Lỗi đăng nhập: " + e.message }); 
    }
});

// Cập nhật riêng quyền bổ sung (PUT /api/users/:id/permissions - Chỉ Admin)
router.put('/:id/permissions', async (req, res) => {
    try {
        if (!req.user || !['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'].includes(String(req.user.role || '').toUpperCase())) {
            return res.status(403).json({ success: false, error: 'Chỉ Quản trị viên mới có quyền phân quyền truy cập!' });
        }
        const { id } = req.params;
        const { custom_modules } = req.body;
        const customMods = Array.isArray(custom_modules) ? custom_modules : [];

        // 1. Cập nhật DB nếu có
        let updatedInDb = false;
        if (pool && typeof pool.query === 'function') {
            try {
                await pool.query(
                    "UPDATE users SET custom_modules = $1 WHERE id = $2",
                    [JSON.stringify(customMods), id]
                );
                updatedInDb = true;
            } catch(dbErr) {
                console.warn("DB update permissions fallback:", dbErr.message);
            }
        }

        // 2. Đồng bộ file JSON
        try {
            if (fs.existsSync(usersFile)) {
                const fileUsers = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
                const targetIdx = fileUsers.findIndex(u => String(u.id) === String(id));
                if (targetIdx !== -1) {
                    fileUsers[targetIdx].custom_modules = customMods;
                    fs.writeFileSync(usersFile, JSON.stringify(fileUsers, null, 2), 'utf8');
                }
            }
        } catch(fErr) {}

        res.json({ success: true, custom_modules: customMods });
    } catch(e) {
        console.error("Lỗi API PUT /api/users/:id/permissions:", e.message);
        res.status(500).json({ success: false, error: e.message });
    }
});

// Tạo tài khoản mới (POST) - Chỉ Admin được phép tạo & Tự động băm mật khẩu bcrypt
router.post('/', async (req, res) => {
    try {
        if (!req.user || !['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'].includes(String(req.user.role || '').toUpperCase())) {
            return res.status(403).json({ success: false, error: 'Chỉ Quản trị viên cấp cao mới có quyền tạo tài khoản người dùng!' });
        }

        const { emp_id, username, password, full_name, role, custom_modules, primary_warehouse_id, allowed_warehouses } = req.body;
        const cleanUser = (username || '').trim().toLowerCase();
        if (!cleanUser) return res.status(400).json({ success: false, error: 'Tên đăng nhập không được để trống!' });

        const finalEmpId = (emp_id || '').trim().toUpperCase();
        const customMods = Array.isArray(custom_modules) ? custom_modules : [];
        const finalPrimaryWh = primary_warehouse_id ? String(primary_warehouse_id).trim() : null;
        const finalAllowedWhs = parseStringArrayField(allowed_warehouses);
        const rawPassword = String(password || '123456');
        const hashedPassword = await bcrypt.hash(rawPassword, 10);
        
        let newUser = null;
        if (pool && typeof pool.query === 'function') {
            const userRes = await pool.query(
                "INSERT INTO users (emp_id, username, password, full_name, role, custom_modules, primary_warehouse_id, allowed_warehouses) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb) RETURNING *",
                [finalEmpId, cleanUser, hashedPassword, full_name, role || 'SALE', JSON.stringify(customMods), finalPrimaryWh, JSON.stringify(finalAllowedWhs)]
            );
            newUser = formatUserRow(userRes.rows[0]);

            // Tự động liên kết với bảng employees nếu có mã nhân viên trùng khớp
            if (finalEmpId) {
                try {
                    await pool.query(
                        "UPDATE employees SET user_id = $1 WHERE UPPER(emp_code) = $2",
                        [newUser.id, finalEmpId]
                    );
                } catch(empErr) {}
            }
        }

        // Cập nhật file fallback
        try {
            let fileUsers = fs.existsSync(usersFile) ? JSON.parse(fs.readFileSync(usersFile, 'utf8')) : [];
            const newId = (fileUsers.length > 0 ? Math.max(...fileUsers.map(u => u.id || 0)) : 0) + 1;
            const newLocalUser = {
                id: newUser ? newUser.id : newId,
                emp_id: finalEmpId,
                username: cleanUser,
                password: hashedPassword,
                full_name,
                role: role || 'SALE',
                custom_modules: customMods,
                primary_warehouse_id: finalPrimaryWh,
                allowed_warehouses: finalAllowedWhs
            };
            fileUsers.push(newLocalUser);
            fs.writeFileSync(usersFile, JSON.stringify(fileUsers, null, 2), 'utf8');
            if (!newUser) newUser = formatUserRow(newLocalUser);
        } catch(fErr) {}

        res.json({ success: true, user: newUser });
    } catch(e) { 
        console.error("Lỗi API POST /api/users:", e.message);
        res.status(500).json({ success: false, error: "Tên đăng nhập đã tồn tại hoặc lỗi DB: " + e.message }); 
    }
});

// Cập nhật tài khoản / Đổi mật khẩu (PUT) - Kiểm tra quyền và băm mật khẩu
router.put('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const targetId = parseInt(id, 10);
        const isAdmin = req.user && ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'].includes(String(req.user.role || '').toUpperCase());
        const isSelf = req.user && req.user.id === targetId;

        if (!isAdmin && !isSelf) {
            return res.status(403).json({ success: false, error: 'Bạn không có quyền chỉnh sửa thông tin của tài khoản này!' });
        }

        const { emp_id, username, password, full_name, role, custom_modules, primary_warehouse_id, allowed_warehouses } = req.body;
        const finalEmpId = (emp_id || '').trim().toUpperCase();
        // Không cho phép non-admin tự nâng role của mình
        const finalRole = isAdmin ? (role || req.user.role) : undefined;

        let hashedPassword = null;
        if (password && String(password).trim()) {
            hashedPassword = await bcrypt.hash(String(password).trim(), 10);
        }

        if (pool && typeof pool.query === 'function') {
            const setClauses = ['emp_id = $1', 'username = $2', 'full_name = $3', 'role = COALESCE($4, role)'];
            const vals = [finalEmpId, username, full_name, finalRole];
            if (hashedPassword) {
                vals.push(hashedPassword);
                setClauses.push(`password = $${vals.length}`);
            }
            if (isAdmin && custom_modules !== undefined) {
                vals.push(JSON.stringify(Array.isArray(custom_modules) ? custom_modules : []));
                setClauses.push(`custom_modules = $${vals.length}::jsonb`);
            }
            if (isAdmin && primary_warehouse_id !== undefined) {
                const pWh = primary_warehouse_id ? String(primary_warehouse_id).trim() : null;
                vals.push(pWh || null);
                setClauses.push(`primary_warehouse_id = $${vals.length}`);
            }
            if (isAdmin && allowed_warehouses !== undefined) {
                const aWhs = parseStringArrayField(allowed_warehouses);
                vals.push(JSON.stringify(aWhs));
                setClauses.push(`allowed_warehouses = $${vals.length}::jsonb`);
            }
            vals.push(targetId);
            await pool.query(`UPDATE users SET ${setClauses.join(', ')} WHERE id = $${vals.length}`, vals);
            companyContext.syncUserProfileAcrossSubsidiaries(targetId).catch(() => {});

            // Đồng bộ liên kết với bảng employees
            if (finalEmpId) {
                try {
                    await pool.query(
                        "UPDATE employees SET user_id = $1 WHERE UPPER(emp_code) = $2",
                        [targetId, finalEmpId]
                    );
                } catch(empErr) {}
            }
        }

        // Cập nhật file fallback
        try {
            if (fs.existsSync(usersFile)) {
                const fileUsers = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
                const targetIdx = fileUsers.findIndex(u => String(u.id) === String(id));
                if (targetIdx !== -1) {
                    fileUsers[targetIdx].emp_id = finalEmpId;
                    fileUsers[targetIdx].username = username;
                    fileUsers[targetIdx].full_name = full_name;
                    if (finalRole) fileUsers[targetIdx].role = finalRole;
                    if (hashedPassword) fileUsers[targetIdx].password = hashedPassword;
                    if (isAdmin && custom_modules !== undefined) fileUsers[targetIdx].custom_modules = custom_modules;
                    if (isAdmin && primary_warehouse_id !== undefined) {
                        fileUsers[targetIdx].primary_warehouse_id = primary_warehouse_id ? String(primary_warehouse_id).trim() : null;
                    }
                    if (isAdmin && allowed_warehouses !== undefined) {
                        fileUsers[targetIdx].allowed_warehouses = parseStringArrayField(allowed_warehouses);
                    }
                    fs.writeFileSync(usersFile, JSON.stringify(fileUsers, null, 2), 'utf8');
                }
            }
        } catch(fErr) {}

        // Quản trị đặt lại mật khẩu cho người khác → đăng xuất mọi phiên cũ của tài khoản đó
        if (hashedPassword && !isSelf) {
            try { await loginSecurity.revokeAllSessions(targetId); } catch (rErr) {}
        }

        res.json({ success: true, message: 'Cập nhật tài khoản thành công!' });
    } catch(e) { 
        console.error("Lỗi API PUT /api/users:", e.message);
        res.status(500).json({ success: false, error: e.message }); 
    }
});

// Xóa tài khoản (Chỉ Admin được phép & Không cho phép tự xóa chính mình)
router.delete('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const numId = parseInt(id, 10) || -1;
        const isAdmin = req.user && ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'].includes(String(req.user.role || '').toUpperCase());

        if (!isAdmin) {
            return res.status(403).json({ success: false, error: 'Chỉ Quản trị viên mới có quyền xóa tài khoản!' });
        }
        if (req.user.id === numId) {
            return res.status(400).json({ success: false, error: 'Bạn không thể tự xóa tài khoản đang đăng nhập của chính mình!' });
        }

        if (pool && typeof pool.query === 'function') {
            try {
                await pool.query("UPDATE employees SET user_id = NULL WHERE user_id = $1", [numId]);
            } catch(empErr) {}
            await pool.query("DELETE FROM users WHERE id = $1 OR username = $2", [numId, id]);
        }
        try {
            if (fs.existsSync(usersFile)) {
                let fileUsers = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
                fileUsers = fileUsers.filter(u => String(u.id) !== String(id) && u.username !== id);
                fs.writeFileSync(usersFile, JSON.stringify(fileUsers, null, 2), 'utf8');
            }
        } catch(fErr) {}

        res.json({ success: true, message: 'Đã xóa tài khoản thành công!' });
    } catch(e) { 
        console.error("Lỗi API DELETE /api/users:", e.message);
        res.status(500).json({ success: false, error: e.message }); 
    }
});

// Tự vô hiệu hóa / xóa tài khoản truy cập cá nhân (Đáp ứng Apple App Store Guideline 5.1.1(v))
router.post('/me/deactivate', async (req, res) => {
    try {
        const uid = req.user ? parseInt(req.user.id, 10) : 0;
        const { password } = req.body || {};
        if (!uid || uid <= 0) {
            return res.status(401).json({ success: false, error: 'Chưa xác thực người dùng!' });
        }
        if (!password || String(password).length < 1) {
            return res.status(400).json({ success: false, error: 'Vui lòng nhập mật khẩu hiện tại để xác nhận xóa/vô hiệu hóa tài khoản!' });
        }

        if (!pool || typeof pool.query !== 'function') {
            return res.status(503).json({ success: false, error: 'Cơ sở dữ liệu hiện không khả dụng.' });
        }

        const uRes = await pool.query('SELECT * FROM users WHERE id = $1', [uid]);
        const userRow = uRes.rows[0];
        if (!userRow) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy tài khoản.' });
        }

        // Bảo vệ tài khoản Quản trị Gốc duy nhất của hệ thống để tránh khóa trắng toàn công ty
        if (String(userRow.username || '').toLowerCase() === 'admin') {
            return res.status(400).json({
                success: false,
                error: 'Tài khoản Quản trị gốc hệ thống (admin) không thể tự xóa. Vui lòng chuyển giao quyền quản trị trước.'
            });
        }
        const roleUpper = String(userRow.role || '').toUpperCase();
        if (['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'].includes(roleUpper)) {
            const adminCountRes = await pool.query(
                `SELECT COUNT(*)::int AS cnt FROM users
                 WHERE UPPER(COALESCE(role, '')) IN ('ADMIN', 'SUPER_ADMIN', 'GIAM_DOC')
                   AND COALESCE(is_active, TRUE) = TRUE
                   AND UPPER(COALESCE(status, 'ACTIVE')) NOT IN ('INACTIVE', 'DISABLED', 'LOCKED', 'DELETED')
                   AND id != $1`,
                [uid]
            );
            if ((adminCountRes.rows[0]?.cnt || 0) < 1) {
                return res.status(400).json({
                    success: false,
                    error: 'Đây là tài khoản Quản trị viên duy nhất đang hoạt động. Vui lòng chỉ định quản trị viên kế nhiệm trước khi xóa.'
                });
            }
        }

        const storedHash = String(userRow.password || '');
        const passOk = storedHash.startsWith('$2')
            ? await bcrypt.compare(String(password), storedHash)
            : String(password) === storedHash;
        if (!passOk) {
            return res.status(400).json({ success: false, error: 'Mật khẩu xác nhận không chính xác!' });
        }

        await pool.query(
            `UPDATE users
             SET is_active = FALSE,
                 status = 'DELETED',
                 avatar_url = NULL,
                 signature_url = NULL,
                 tokens_valid_after = NOW()
             WHERE id = $1`,
            [uid]
        );

        try {
            const pushService = require('../services/push.service');
            await pushService.removeSubscription(null, uid);
            await pushService.removeApnsToken(null, uid);
            await pushService.removeFcmToken(null, uid);
        } catch (_) {}

        try { await loginSecurity.revokeAllSessions(uid); } catch (_) {}
        clearAccountCache(uid);

        res.json({
            success: true,
            message: 'Tài khoản của bạn đã được xóa / vô hiệu hóa và thu hồi toàn bộ phiên đăng nhập trên mọi thiết bị.'
        });
    } catch (err) {
        console.error('Lỗi POST /api/users/me/deactivate:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;