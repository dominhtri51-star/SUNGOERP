const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const pool = require('../../config/database');
const { db } = require('./db');

// Dùng đúng khoá ký JWT của SUNGO ERP (một nguồn duy nhất, có fallback an toàn cho standalone VPS worker)
let JWT_SECRET = process.env.JWT_SECRET || 'sungo_jwt_secret_standalone_worker';
try {
  const authMid = require('../../middlewares/auth.middleware');
  if (authMid && authMid.JWT_SECRET) JWT_SECRET = authMid.JWT_SECRET;
} catch (e) {
  // Bỏ qua khi chạy trên VPS worker độc lập (không có thư mục middlewares)
}

const DISABLED_STATUS = ['INACTIVE', 'DISABLED', 'LOCKED', 'BLOCKED', 'DELETED', 'NGHI_VIEC', 'TERMINATED'];

/* ------------------------------ Rate limiting ----------------------------- */
const buckets = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of buckets) if (v.resetAt < now) buckets.delete(k);
}, 60000).unref();

function hit(key, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.resetAt < now) {
    b = { count: 0, resetAt: now + windowMs };
    buckets.set(key, b);
  }
  b.count++;
  return b;
}

function rateLimiter({ name, windowMs = 60000, max = 60, message = 'Thao tác quá nhanh, vui lòng thử lại sau.' }) {
  return (req, res, next) => {
    const who = req.staff ? `staff:${req.staff.id}` : `ip:${req.ip}`;
    if (hit(`${name}:${who}`, windowMs).count > max) {
      return res.status(429).json({ success: false, error: message });
    }
    next();
  };
}

const loginGuard = {
  WINDOW: 15 * 60000,
  MAX_USER: 8,
  MAX_IP: 50,
  isLocked(ip, username) {
    const now = Date.now();
    const ub = buckets.get(`lf:u:${username}`);
    if (ub && ub.resetAt > now && ub.count >= this.MAX_USER) return true;
    const ipb = buckets.get(`lf:ip:${ip}`);
    if (ipb && ipb.resetAt > now && ipb.count >= this.MAX_IP) return true;
    return false;
  },
  fail(ip, username) {
    hit(`lf:ip:${ip}`, this.WINDOW);
    hit(`lf:u:${username}`, this.WINDOW);
  },
  reset(username) {
    buckets.delete(`lf:u:${username}`);
  }
};

/* ----------------------------- Authentication ----------------------------- */
function mapErpRole(erpRole) {
  const r = String(erpRole || '').toUpperCase();
  if (['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'DIRECTOR'].includes(r)) return 'admin';
  if (['KE_TOAN', 'KE_TOAN_TRUONG'].includes(r)) return 'accountant';
  return 'sales';
}

function maskPhone(phone, role) {
  if (!phone || typeof phone !== 'string') return '';
  if (role === 'admin' || role === 'accountant') return phone;
  const p = phone.trim();
  if (p.length <= 6) return p;
  return p.slice(0, 3) + '****' + p.slice(-3);
}

async function resolveSession(token) {
  if (typeof token !== 'string' || !token) return null;
  try {
    // Chỉ chấp nhận token có chữ ký hợp lệ – TUYỆT ĐỐI không "decode không kiểm chữ ký"
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    if (decoded && decoded.type !== 'customer' && decoded.id) {
      // to_jsonb: chịu được việc bảng users thiếu cột status/is_active/tokens_valid_after
      const { rows } = await pool.query(
        "SELECT to_jsonb(x) - 'password' AS u FROM users x WHERE x.id = $1",
        [parseInt(decoded.id, 10) || 0]
      );
      if (rows.length) {
        const u = rows[0].u;
        if (u.is_active === false || DISABLED_STATUS.includes(String(u.status || '').toUpperCase())) return null;
        if (u.tokens_valid_after && decoded.iat) {
          const t = Date.parse(u.tokens_valid_after);
          if (Number.isFinite(t) && decoded.iat < Math.floor(t / 1000)) return null;
        }
        return {
          id: u.id,
          erp_user_id: u.id,
          username: u.username,
          name: u.full_name || u.username,
          role: mapErpRole(u.role),
          rawRole: u.role,
          avatar: u.avatar_url || ''
        };
      }
    }
  } catch (e) {}
  return null;
}

async function authenticate(req, res, next) {
  // 1. Đã qua middleware ERP và có req.user
  if (req.user && req.user.id) {
    const activeCompanyCode = String(req.user.active_company_code || (req.company && req.company.code) || 'HQ').toUpperCase().trim() || 'HQ';
    req.staff = {
      id: req.user.id,
      erp_user_id: req.user.id,
      username: req.user.username,
      name: req.user.full_name || req.user.name || req.user.username,
      role: mapErpRole(req.user.role),
      rawRole: req.user.role,
      avatar: req.user.avatar_url || '',
      company_code: activeCompanyCode,
      is_holding_admin: Boolean(req.user.is_holding_admin)
    };
    return next();
  }

  // 2. Token từ header hoặc query
  const header = req.headers.authorization || req.headers.Authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : (req.query.token || null);
  const session = await resolveSession(token);
  if (!session) {
    return res.status(401).json({ success: false, error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' });
  }

  req.staff = session;
  next();
}

function requirePasswordChanged(req, res, next) {
  next();
}

function requireRole(roles) {
  return (req, res, next) => {
    if (!req.staff || !roles.includes(req.staff.role)) {
      return res.status(403).json({ success: false, error: 'Bạn không có quyền thực hiện thao tác này.' });
    }
    next();
  };
}

/* ----------------------------- Authorization ------------------------------ */
const LEVEL_RANK = { view: 1, chat: 2, owner: 3, admin: 4 };

async function zaloAccessMap(staff) {
  const map = new Map();
  if (!staff) return map;
  const userId = parseInt(String(staff.id).replace(/^erp-/, ''), 10);
  if (!userId || isNaN(userId)) return map;

  const staffCompany = String(staff.company_code || 'HQ').toUpperCase().trim() || 'HQ';
  const isHoldingAdmin = Boolean(staff.is_holding_admin);

  if (!isHoldingAdmin) {
    // 1. Tài khoản Zalo được phân quyền đích danh cho nhân viên: ĐI THEO NHÂN VIÊN ở mọi công ty con / chi nhánh
    const { rows } = await pool.query(
      'SELECT zalo_account_id, level FROM zalo_staff_access WHERE user_id = $1',
      [userId]
    );
    for (const r of rows) {
      map.set(r.zalo_account_id, r.level);
    }
    // 2. Giám đốc chi nhánh: toàn quyền các tài khoản Zalo thuộc chính công ty mình
    //    (KHÔNG tự thấy tài khoản Zalo của Hội sở / chi nhánh khác nếu không được phân quyền đích danh)
    if (staff.role === 'admin') {
      const { rows: ownAccs } = await pool.query(`
        SELECT id FROM zalo_accounts WHERE UPPER(COALESCE(company_code, 'HQ')) = $1
      `, [staffCompany]);
      for (const a of ownAccs) {
        map.set(a.id, 'owner');
      }
    }
    return map;
  }

  // Holding Admin: nếu đang đứng ở chi nhánh khác HQ thì hiện tài khoản Zalo của chi nhánh đó + tài khoản được phân quyền đích danh
  if (staffCompany !== 'HQ') {
    const { rows: own } = await pool.query('SELECT zalo_account_id, level FROM zalo_staff_access WHERE user_id = $1', [userId]);
    for (const r of own) map.set(r.zalo_account_id, r.level);
    const { rows } = await pool.query(`
      SELECT id FROM zalo_accounts WHERE UPPER(COALESCE(company_code, 'HQ')) = $1
    `, [staffCompany]);
    for (const r of rows) {
      map.set(r.id, 'admin');
    }
    return map;
  }

  const { rows } = await pool.query('SELECT zalo_account_id, level FROM zalo_staff_access WHERE user_id = $1', [userId]);
  for (const r of rows) {
    map.set(r.zalo_account_id, r.level);
  }
  return map;
}

async function zaloLevel(staff, accountId) {
  const map = await zaloAccessMap(staff);
  return map.get(accountId) || null;
}

async function hasZaloLevel(staff, accountId, need = 'view') {
  const lv = await zaloLevel(staff, accountId);
  return !!lv && LEVEL_RANK[lv] >= LEVEL_RANK[need];
}

async function canAccessCustomer(staff, customerId, need = 'view') {
  if (!staff) return false;
  const { rows } = await pool.query('SELECT zalo_account_id FROM zalo_customers WHERE id = $1', [customerId]);
  if (!rows.length) return false;
  return hasZaloLevel(staff, rows[0].zalo_account_id, need);
}

async function staffIdsForZalo(accountId) {
  const { rows } = await pool.query(`
    SELECT user_id FROM zalo_staff_access WHERE zalo_account_id = $1
  `, [accountId]);
  return rows.map(r => r.user_id);
}

function maskDeep(data, role) {
  if (role === 'admin' || role === 'accountant') return data;
  const walk = v => {
    if (v instanceof Date) return v.toISOString();
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out = {};
      for (const [k, val] of Object.entries(v)) {
        out[k] = (k === 'phone' || k === 'customer_phone') && typeof val === 'string' ? maskPhone(val, role) : walk(val);
      }
      return out;
    }
    return v;
  };
  return walk(data);
}

module.exports = {
  resolveSession,
  authenticate,
  requirePasswordChanged,
  requireRole,
  zaloAccessMap,
  zaloLevel,
  hasZaloLevel,
  canAccessCustomer,
  staffIdsForZalo,
  maskDeep,
  rateLimiter,
  loginGuard,
  mapErpRole,
  maskPhone
};
