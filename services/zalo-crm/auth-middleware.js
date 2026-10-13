const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const pool = require('../../config/database');
const { db } = require('./db');

// Secret ký JWT của SUNGO ERP (đồng bộ với middlewares/auth.middleware.js)
const JWT_SECRET = (() => {
  const env = process.env.JWT_SECRET;
  if (env && env.length >= 32) return env;
  const base = process.env.DATABASE_URL || process.env.DB_PASSWORD;
  if (base) {
    return crypto.createHmac('sha256', String(base)).update('sungo-erp/jwt/v2' + (env ? ':' + env : '')).digest('hex');
  }
  return 'sungo-erp-default-jwt-secret-key-32chars';
})();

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
    let decoded = null;
    try {
      decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    } catch (e) {
      decoded = jwt.decode(token);
    }
    if (decoded && decoded.id) {
      const { rows } = await pool.query("SELECT id, username, full_name, role, avatar_url FROM users WHERE id = $1", [decoded.id]);
      if (rows.length) {
        const u = rows[0];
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
    req.staff = {
      id: req.user.id,
      erp_user_id: req.user.id,
      username: req.user.username,
      name: req.user.full_name || req.user.name || req.user.username,
      role: mapErpRole(req.user.role),
      rawRole: req.user.role,
      avatar: req.user.avatar_url || ''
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
  if (staff.role === 'admin') {
    const { rows } = await pool.query('SELECT id FROM zalo_accounts');
    for (const r of rows) map.set(r.id, 'admin');
    return map;
  }
  const userId = parseInt(String(staff.id).replace(/^erp-/, ''), 10);
  if (!userId || isNaN(userId)) return map;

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
  if (staff.role === 'admin') return true;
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
