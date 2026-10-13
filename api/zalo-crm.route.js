const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const multer = require('multer');
const pool = require('../config/database');
const { recordAuditLog } = require('../services/zalo-crm/db');
const { CONFIG } = require('../services/zalo-crm/config');
const { zaloService } = require('../services/zalo-crm/zalo-service');
const { debtService } = require('../services/zalo-crm/debt-service');
const { customerService } = require('../services/zalo-crm/customer-service');
const { cronService } = require('../services/zalo-crm/cron-service');
const { erpSyncService } = require('../services/zalo-crm/erp-sync-service');
const googleDriveService = require('../services/googleDrive.service');
const {
  authenticate, requireRole, requirePasswordChanged, rateLimiter, loginGuard, maskDeep, canAccessCustomer,
  zaloAccessMap, hasZaloLevel, mapErpRole
} = require('../services/zalo-crm/auth-middleware');
const {
  verifyPassword, hashPassword, generateToken, hashToken, validatePasswordStrength, generateTempPassword, DUMMY_CREDENTIAL
} = require('../services/zalo-crm/crypto-service');

const router = express.Router();

// Bộ tải tệp đính kèm lưu vào Memory Buffer để đẩy thẳng lên GCS (tránh mất file trên Cloud Run)
const uploadZalo = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 } // 50MB
});

/* -------------------------------- Helpers -------------------------------- */
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const wrap = fn => async (req, res) => {
  try {
    const data = await fn(req, res);
    if (!res.headersSent) res.json({ success: true, data: maskDeep(data, req.staff?.role) });
  } catch (e) {
    if (e instanceof HttpError) return res.status(e.status).json({ success: false, error: e.message });
    if (e?.expose) return res.status(409).json({ success: false, error: e.message });
    console.error('[Zalo CRM API]', req.method, req.originalUrl, e);
    res.status(500).json({ success: false, error: 'Lỗi máy chủ nội bộ.' });
  }
};

const V = {
  id(v, field = 'id') {
    if (typeof v !== 'string' || !/^[\w-]{1,64}$/.test(v)) throw new HttpError(400, `Tham số ${field} không hợp lệ.`);
    return v;
  },
  str(v, field, { min = 0, max = 500 } = {}) {
    if (v == null) v = '';
    if (typeof v !== 'string') throw new HttpError(400, `${field} không hợp lệ.`);
    v = v.trim();
    if (v.length < min || v.length > max) throw new HttpError(400, `${field} phải dài từ ${min} đến ${max} ký tự.`);
    return v;
  },
  money(v, field) {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 1e13) throw new HttpError(400, `${field} không hợp lệ.`);
    return Math.round(n);
  },
  int(v, field, min, max) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${field} phải là số nguyên từ ${min} đến ${max}.`);
    return n;
  },
  date(v, field) {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) throw new HttpError(400, `${field} không hợp lệ.`);
    return v;
  },
  color(v) {
    return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : null;
  },
  oneOf(v, list, def) {
    return list.includes(v) ? v : def;
  },
  optionalAccount(v) {
    return v && v !== 'all' ? V.id(v, 'zaloAccountId') : '';
  }
};

const audit = (req, action, targetType, targetId, details) =>
  recordAuditLog({ userId: req.staff?.id, userName: req.staff?.name, action, targetType, targetId, details, ipAddress: req.ip });

const NEED_MSG = {
  view: 'Bạn không được cấp quyền xem tài khoản Zalo của khách này.',
  chat: 'Bạn chỉ có quyền XEM tài khoản Zalo này, không được nhắn tin/chỉnh sửa.'
};

async function assertCustomer(req, customerId, need = 'view') {
  V.id(customerId, 'customerId');
  const { rows } = await pool.query('SELECT 1 FROM zalo_customers WHERE id = $1', [customerId]);
  if (!rows.length) throw new HttpError(404, 'Không tìm thấy khách hàng.');
  const ok = await canAccessCustomer(req.staff, customerId, need);
  if (!ok) throw new HttpError(403, NEED_MSG[need]);
}

async function customerOfConversation(req, convId, need = 'view') {
  V.id(convId, 'conversationId');
  const { rows } = await pool.query('SELECT customer_id FROM zalo_conversations WHERE id = $1', [convId]);
  if (!rows.length) throw new HttpError(404, 'Không tìm thấy hội thoại.');
  await assertCustomer(req, rows[0].customer_id, need);
  return rows[0].customer_id;
}

async function debtWithAccess(req, id, need = 'view') {
  V.id(id);
  const debt = await debtService.getDebtById(id);
  if (!debt) throw new HttpError(404, 'Không tìm thấy khoản nợ.');
  await assertCustomer(req, debt.customer_id, need);
  return debt;
}

async function isOwnerOrAdmin(req, accountId) {
  if (req.staff.role === 'admin') return true;
  return hasZaloLevel(req.staff, accountId, 'owner');
}

async function scopeAccount(req) {
  const reqAcc = V.optionalAccount(req.query?.zaloAccountId);
  if (req.staff.role === 'admin') return reqAcc;
  const map = await zaloAccessMap(req.staff);
  if (!map.size) return null;
  if (reqAcc) {
    if (!map.has(reqAcc)) throw new HttpError(403, 'Bạn không được cấp quyền xem tài khoản Zalo này.');
    return reqAcc;
  }
  return '';
}

/* ================================ AUTH ==================================== */
router.post('/auth/login', wrap(async (req, res) => {
  const username = V.str(req.body?.username, 'Tên đăng nhập', { min: 2, max: 50 });
  const password = V.str(req.body?.password, 'Mật khẩu', { min: 1, max: 200 });
  const ip = req.ip;

  if (loginGuard.isLocked(ip, username)) {
    audit(req, 'LOGIN_BLOCKED_RATE_LIMIT', 'staff', username, `Bị khoá tạm thời do nhập sai nhiều lần (IP: ${ip})`);
    throw new HttpError(429, 'Tài khoản hoặc IP đang bị tạm khoá do đăng nhập sai nhiều lần. Vui lòng thử lại sau 15 phút.');
  }

  // Tra cứu bảng users của ERP
  const { rows: userRows } = await pool.query('SELECT * FROM users WHERE username = $1', [username]);
  const user = userRows[0];
  const ok = !!user && user.password === password; // SUNGO ERP plain/hashed verify

  if (!ok) {
    loginGuard.fail(ip, username);
    audit(req, 'LOGIN_FAILED', 'staff', username, `Mật khẩu sai hoặc tài khoản bị khoá (IP: ${ip})`);
    throw new HttpError(401, 'Tên đăng nhập hoặc mật khẩu không chính xác.');
  }

  loginGuard.reset(username);

  const { generateToken: erpGenerateToken } = require('../middlewares/auth.middleware');
  const token = erpGenerateToken(user);

  audit(req, 'LOGIN_SUCCESS', 'staff', String(user.id), `Đăng nhập thành công từ IP ${ip}`);

  return {
    token,
    user: {
      id: user.id,
      username: user.username,
      name: user.full_name || user.username,
      role: mapErpRole(user.role),
      avatar: user.avatar_url || ''
    }
  };
}));

router.use(authenticate);

router.get('/auth/me', wrap(req => ({
  id: req.staff.id,
  username: req.staff.username,
  name: req.staff.name,
  role: req.staff.role,
  avatar: req.staff.avatar
})));

router.post('/auth/logout', wrap(req => {
  audit(req, 'LOGOUT', 'staff', String(req.staff.id), 'Đăng xuất');
  return { ok: true };
}));

router.use(requirePasswordChanged);

/* =============================== STAFF & RBAC ==================================== */
router.get('/staff', wrap(async req => {
  const { rows } = await pool.query(`
    SELECT u.id, u.username, u.full_name AS name, u.role, u.avatar_url AS avatar,
           e.emp_code, e.position,
           o.zalo_account_id AS owned_zalo_id, a.name AS owned_zalo_name
    FROM users u
    LEFT JOIN employees e ON e.user_id = u.id
    LEFT JOIN zalo_staff_access o ON o.user_id = u.id AND o.level = 'owner'
    LEFT JOIN zalo_accounts a ON a.id = o.zalo_account_id
    ORDER BY u.id ASC
  `);

  return rows.map(u => ({
    id: u.id,
    erp_user_id: u.id,
    emp_code: u.emp_code || '',
    position: u.position || '',
    username: u.username,
    name: u.name || u.username,
    role: mapErpRole(u.role),
    avatar: u.avatar || '',
    is_active: 1,
    owned_zalo_id: u.owned_zalo_id,
    owned_zalo_name: u.owned_zalo_name
  }));
}));

router.get('/staff/:id/zalo-access', requireRole(['admin']), wrap(async req => {
  const userId = parseInt(String(req.params.id).replace(/^erp-/, ''), 10);
  const { rows: userRows } = await pool.query('SELECT id, username, full_name, role FROM users WHERE id = $1', [userId]);
  if (!userRows.length) throw new HttpError(404, 'Không tìm thấy nhân viên.');
  const st = userRows[0];

  const { rows: list } = await pool.query(`
    SELECT a.id, a.name, a.phone, a.status, sza.level, sza.granted_by
    FROM zalo_accounts a
    LEFT JOIN zalo_staff_access sza ON sza.zalo_account_id = a.id AND sza.user_id = $1
    ORDER BY a.created_at ASC
  `, [userId]);

  return { staff: { id: st.id, name: st.full_name || st.username, role: mapErpRole(st.role) }, accounts: list };
}));

router.put('/staff/:id/zalo-access', requireRole(['admin']), wrap(async req => {
  const userId = parseInt(String(req.params.id).replace(/^erp-/, ''), 10);
  const { rows: userRows } = await pool.query('SELECT id, username, role FROM users WHERE id = $1', [userId]);
  if (!userRows.length) throw new HttpError(404, 'Không tìm thấy nhân viên.');
  const st = userRows[0];

  const ownerId = req.body?.ownerAccountId ? V.id(req.body.ownerAccountId) : null;
  const extra = Array.isArray(req.body?.extra) ? req.body.extra : [];
  const clean = new Map();

  for (const item of extra) {
    const aId = V.id(item.accountId);
    const lvl = V.oneOf(item.level, ['chat', 'view'], null);
    if (!lvl) continue;
    if (ownerId && aId === ownerId) continue;
    clean.set(aId, lvl);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM zalo_staff_access WHERE user_id = $1', [userId]);
    if (ownerId) {
      await client.query("DELETE FROM zalo_staff_access WHERE zalo_account_id = $1 AND level = 'owner'", [ownerId]);
      await client.query(
        "INSERT INTO zalo_staff_access (user_id, zalo_account_id, level, granted_by) VALUES ($1, $2, 'owner', $3)",
        [userId, ownerId, req.staff.id]
      );
    }
    for (const [aId, lvl] of clean) {
      await client.query(
        'INSERT INTO zalo_staff_access (user_id, zalo_account_id, level, granted_by) VALUES ($1, $2, $3, $4)',
        [userId, aId, lvl, req.staff.id]
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }

  audit(req, 'UPDATE_ZALO_ACCESS', 'staff', String(userId), `Cập nhật phân quyền Zalo cho ${st.username}`);
  zaloService.io?.to(`staff:${userId}`).emit('access_changed', {});
  zaloService.emitAll('account_updated', {});
  return { ok: true };
}));

router.get('/audit-logs', requireRole(['admin']), wrap(async req => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const { rows } = await pool.query('SELECT * FROM zalo_audit_logs ORDER BY created_at DESC LIMIT $1', [limit]);
  return rows;
}));

/* ============================== ZALO ACCOUNTS ============================ */
router.get('/accounts', wrap(req => zaloService.getAccounts(req.staff)));

router.post('/accounts/qr', rateLimiter({ name: 'zalo-qr', max: 6 }), wrap(async req => {
  const accountId = req.body?.accountId ? V.id(req.body.accountId, 'accountId') : null;
  const name = V.str(req.body?.name, 'Tên tài khoản', { max: 60 });
  let ownerStaffId = null;
  if (accountId) {
    if (!(await isOwnerOrAdmin(req, accountId))) throw new HttpError(403, 'Chỉ admin hoặc chủ Zalo này mới được kết nối lại.');
  } else if (req.staff.role === 'admin') {
    ownerStaffId = req.body?.ownerStaffId ? parseInt(String(req.body.ownerStaffId).replace(/^erp-/, ''), 10) : null;
  } else {
    ownerStaffId = req.staff.id;
  }
  const result = await zaloService.startQRLogin(accountId, name || (accountId ? '' : `Zalo của ${req.staff.name}`), ownerStaffId, req.staff.id);
  audit(req, 'START_ZALO_QR', 'account', result.accountId, accountId ? 'Kết nối lại Zalo bằng QR' : `Thêm Zalo mới`);
  return result;
}));

router.get('/accounts/:id/login-state', wrap(async req => {
  const id = V.id(req.params.id);
  if (!(await isOwnerOrAdmin(req, id))) throw new HttpError(403, 'Bạn không có quyền với tài khoản Zalo này.');
  return zaloService.getLoginState(id);
}));

router.post('/accounts/:id/cancel-login', wrap(async req => {
  const id = V.id(req.params.id);
  if (!(await isOwnerOrAdmin(req, id))) throw new HttpError(403, 'Bạn không có quyền với tài khoản Zalo này.');
  zaloService.cancelLogin(id);
  return { ok: true };
}));

router.post('/accounts/:id/rename', requireRole(['admin']), wrap(async req => {
  const id = V.id(req.params.id);
  const name = V.str(req.body?.name, 'Tên gợi nhớ', { min: 1, max: 60 });
  await pool.query('UPDATE zalo_accounts SET name = $1, updated_at = NOW() WHERE id = $2', [name, id]);
  zaloService.emitAll('account_updated', { id });
  return { ok: true };
}));

router.post('/accounts/:id/disconnect', requireRole(['admin']), wrap(async req => {
  const id = V.id(req.params.id);
  await zaloService.disconnectAccount(id);
  audit(req, 'DISCONNECT_ZALO', 'account', id, 'Ngắt kết nối Zalo');
  return { ok: true };
}));

/* ============================ CONVERSATIONS ============================== */
router.get('/conversations', wrap(async req => {
  const q = req.query;
  const isSales = req.staff.role === 'sales';
  const zaloAccountId = await scopeAccount(req);
  if (zaloAccountId === null) return [];
  return customerService.getConversations({
    filter: V.oneOf(q.filter, ['all', 'unread', 'unreplied', 'has_debt', 'my_assigned'], 'all'),
    tagId: q.tagId ? V.id(q.tagId, 'tagId') : '',
    search: typeof q.search === 'string' ? q.search.trim().slice(0, 100) : '',
    zaloAccountId,
    staffId: req.staff.id,
    allowPhoneSearch: !isSales
  });
}));

router.get('/conversations/:id/messages', wrap(async req => {
  const customerId = await customerOfConversation(req, req.params.id);
  await customerService.markRead(customerId);
  zaloService.emitForCustomer(customerId, 'conversation_updated', { conversationId: req.params.id });
  return customerService.getMessages(req.params.id);
}));

router.post('/messages/send',
  rateLimiter({ name: 'send', max: 30, message: 'Bạn gửi tin quá nhanh. Hãy chậm lại để bảo vệ tài khoản Zalo khỏi bị khoá.' }),
  wrap(async req => {
    const conversationId = req.body?.conversationId;
    await customerOfConversation(req, conversationId, 'chat');
    const content = V.str(req.body?.content, 'Nội dung tin nhắn', { min: 1, max: 2000 });
    const message = await zaloService.sendMessage({ conversationId, senderStaff: { id: req.staff.id, name: req.staff.name }, content });
    audit(req, 'SEND_MESSAGE', 'conversation', conversationId, content.slice(0, 60));
    return message;
  }));

router.post('/messages/send-attachment',
  uploadZalo.single('file'),
  rateLimiter({ name: 'send', max: 30, message: 'Bạn gửi tin quá nhanh. Hãy chậm lại để bảo vệ tài khoản Zalo khỏi bị khoá.' }),
  wrap(async req => {
    const conversationId = req.body?.conversationId;
    if (!conversationId) throw new HttpError(400, 'Thiếu conversationId');
    await customerOfConversation(req, conversationId, 'chat');

    const file = req.file;
    if (!file) throw new HttpError(400, 'Chưa nhận được tập tin tải lên');

    const caption = (req.body?.caption || req.body?.content || '').trim();
    const ext = path.extname(file.originalname).toLowerCase().replace('.', '');
    const isImage = file.mimetype.startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext);
    const messageType = isImage ? 'image' : 'file';

    // 1. Tải lên kho GCS vĩnh viễn (an toàn tuyệt đối trên Cloud Run)
    const uploadRes = await googleDriveService.uploadFile({
      buffer: file.buffer,
      originalname: file.originalname,
      mimetype: file.mimetype,
      subfolder: 'zalo'
    });
    const webUrl = uploadRes.url || `/uploads/zalo/${Date.now()}_${file.originalname}`;

    // 2. Lưu temp file để zca-js gửi attachment qua Zalo
    const tempFilePath = path.join(os.tmpdir(), `zalo_upload_${Date.now()}_${file.originalname}`);
    await fs.promises.writeFile(tempFilePath, file.buffer);

    try {
      const message = await zaloService.sendMessage({
        conversationId,
        senderStaff: { id: req.staff.id, name: req.staff.name },
        content: caption,
        messageType,
        attachments: [tempFilePath],
        attachmentUrl: webUrl,
        attachmentName: file.originalname,
        attachmentSize: file.size
      });

      audit(req, 'SEND_ATTACHMENT', 'conversation', conversationId, `${messageType}: ${file.originalname}`);
      return message;
    } finally {
      fs.promises.unlink(tempFilePath).catch(() => {});
    }
  }));

/* -------------------- LƯU TRỮ VĨNH VIỄN MEDIA & TẬP TIN -------------------- */
router.post('/messages/:id/sync-media', wrap(async req => {
  const { rows: msgRows } = await pool.query(`
    SELECT m.*, c.customer_id
    FROM zalo_messages m
    JOIN zalo_conversations c ON c.id = m.conversation_id
    WHERE m.id = $1
  `, [req.params.id]);

  if (!msgRows.length) throw new HttpError(404, 'Không tìm thấy tin nhắn.');
  const msg = msgRows[0];

  // Kiểm tra quyền truy cập của nhân viên với khách này
  await assertCustomer(req, msg.customer_id, 'view');

  if (!msg.attachment_url) throw new HttpError(400, 'Tin nhắn này không có tệp đính kèm.');
  if (msg.is_synced && (msg.attachment_url.startsWith('https://storage.googleapis.com/') || msg.attachment_url.startsWith('/uploads/'))) {
    return { success: true, message: 'Tập tin đã được lưu trữ an toàn trên hệ thống.', attachment_url: msg.attachment_url };
  }

  const cloudUrl = await zaloService.archiveMediaLocally(msg.id, msg.attachment_url, msg.attachment_name);
  if (!cloudUrl) throw new HttpError(500, 'Không thể tải tập tin từ Zalo CDN. Có thể liên kết phía Zalo đã hết hạn.');
  audit(req, 'SYNC_MEDIA', 'message', msg.id, `Đã đồng bộ vĩnh viễn: ${msg.attachment_name || 'media'}`);
  return { success: true, message: 'Đã lưu trữ vĩnh viễn tập tin vào bộ nhớ hệ thống!', attachment_url: cloudUrl };
}));

// Route proxy/xem media an toàn có xác thực
router.get('/media/:id', wrap(async (req, res) => {
  const msgId = req.params.id;
  const { rows } = await pool.query(`
    SELECT m.*, c.customer_id
    FROM zalo_messages m
    JOIN zalo_conversations c ON c.id = m.conversation_id
    WHERE m.id = $1
  `, [msgId]);

  if (!rows.length) throw new HttpError(404, 'Không tìm thấy tệp đính kèm');
  const m = rows[0];
  await assertCustomer(req, m.customer_id, 'view');

  if (!m.attachment_url) throw new HttpError(404, 'Tin nhắn không có tệp');
  return res.redirect(m.attachment_url);
}));

/* -------------------- QUẢN LÝ MẪU TIN NHẮN CHAT NHANH -------------------- */
router.get('/canned-responses', wrap(async () => {
  const { rows } = await pool.query('SELECT * FROM zalo_canned_responses ORDER BY category ASC, position ASC, created_at ASC');
  return rows;
}));

router.post('/canned-responses', wrap(async req => {
  // Chỉ Admin hoặc BGĐ mới được tạo mẫu tin chung
  if (req.staff.role !== 'admin') {
    throw new HttpError(403, 'Chỉ Quản trị viên/Ban giám đốc mới có quyền thêm mẫu tin nhắn chung.');
  }

  const title = V.str(req.body?.title, 'Tiêu đề mẫu tin nhắn', { min: 2, max: 100 });
  const content = V.str(req.body?.content, 'Nội dung tin nhắn', { min: 2, max: 2000 });
  const category = V.str(req.body?.category || 'Chung', 'Danh mục', { min: 1, max: 50 });
  const shortcut = (req.body?.shortcut || '').trim();
  const position = Number(req.body?.position) || 0;
  const id = 'canned-' + Date.now();

  await pool.query(`
    INSERT INTO zalo_canned_responses (id, category, title, content, shortcut, position, created_by, is_company_wide, created_at, updated_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, NOW(), NOW())
  `, [id, category, title, content, shortcut, position, req.staff.id]);

  audit(req, 'CREATE_CANNED', 'canned_response', id, title);
  const { rows } = await pool.query('SELECT * FROM zalo_canned_responses WHERE id = $1', [id]);
  return rows[0];
}));

router.put('/canned-responses/:id', wrap(async req => {
  const id = req.params.id;
  const { rows: existRows } = await pool.query('SELECT * FROM zalo_canned_responses WHERE id = $1', [id]);
  if (!existRows.length) throw new HttpError(404, 'Mẫu tin nhắn không tồn tại');
  const existing = existRows[0];

  if (existing.is_company_wide && req.staff.role !== 'admin') {
    throw new HttpError(403, 'Chỉ Quản trị viên/Ban giám đốc mới có quyền chỉnh sửa mẫu tin nhắn chung của công ty.');
  }

  const title = V.str(req.body?.title || existing.title, 'Tiêu đề mẫu tin nhắn', { min: 2, max: 100 });
  const content = V.str(req.body?.content || existing.content, 'Nội dung tin nhắn', { min: 2, max: 2000 });
  const category = V.str(req.body?.category || existing.category, 'Danh mục', { min: 1, max: 50 });
  const shortcut = req.body?.shortcut !== undefined ? String(req.body.shortcut).trim() : existing.shortcut;
  const position = req.body?.position !== undefined ? Number(req.body.position) : existing.position;

  await pool.query(`
    UPDATE zalo_canned_responses
    SET category = $1, title = $2, content = $3, shortcut = $4, position = $5, updated_at = NOW()
    WHERE id = $6
  `, [category, title, content, shortcut, position, id]);

  audit(req, 'UPDATE_CANNED', 'canned_response', id, title);
  const { rows } = await pool.query('SELECT * FROM zalo_canned_responses WHERE id = $1', [id]);
  return rows[0];
}));

router.delete('/canned-responses/:id', wrap(async req => {
  const id = req.params.id;
  const { rows: existRows } = await pool.query('SELECT * FROM zalo_canned_responses WHERE id = $1', [id]);
  if (!existRows.length) throw new HttpError(404, 'Mẫu tin nhắn không tồn tại');
  const existing = existRows[0];

  if (existing.is_company_wide && req.staff.role !== 'admin') {
    throw new HttpError(403, 'Chỉ Quản trị viên/Ban giám đốc mới có quyền xoá mẫu tin nhắn chung của công ty.');
  }

  await pool.query('DELETE FROM zalo_canned_responses WHERE id = $1', [id]);
  audit(req, 'DELETE_CANNED', 'canned_response', id, existing.title);
  return { success: true };
}));

/* -------------------- KHO TÀI LIỆU KỸ THUẬT & CATALOG SẢN PHẨM -------------------- */
router.get('/products/technical-docs', wrap(async req => {
  const search = (req.query?.search || '').trim().toLowerCase();
  const category = (req.query?.category || '').trim();
  let sql = `
    SELECT id, product_name, sku, category, doc_cocq, doc_datasheet, doc_catalog, doc_manual, image_url
    FROM products
    WHERE 1=1
  `;
  const params = [];
  if (search) {
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    sql += ` AND (LOWER(product_name) LIKE $${params.length - 2} OR LOWER(COALESCE(sku, '')) LIKE $${params.length - 1} OR LOWER(COALESCE(category, '')) LIKE $${params.length})`;
  }
  if (category && category !== 'all') {
    params.push(category);
    sql += ` AND category = $${params.length}`;
  }
  sql += ` ORDER BY 
    (CASE WHEN (doc_datasheet IS NOT NULL AND doc_datasheet != '') 
            OR (doc_cocq IS NOT NULL AND doc_cocq != '') 
            OR (doc_manual IS NOT NULL AND doc_manual != '') 
            OR (doc_catalog IS NOT NULL AND doc_catalog != '') THEN 1 ELSE 2 END),
    product_name ASC LIMIT 60`;
  const res = await pool.query(sql, params);
  return res.rows.map(p => ({
    id: p.id,
    product_name: p.product_name,
    sku: p.sku || '',
    category: p.category || '',
    doc_cocq: p.doc_cocq || '',
    doc_datasheet: p.doc_datasheet || '',
    doc_catalog: p.doc_catalog || '',
    doc_manual: p.doc_manual || '',
    image_url: p.image_url || '',
    has_datasheet: !!(p.doc_datasheet && p.doc_datasheet.trim()),
    has_cocq: !!(p.doc_cocq && p.doc_cocq.trim()),
    has_manual: !!(p.doc_manual && p.doc_manual.trim()),
    has_catalog: !!(p.doc_catalog && p.doc_catalog.trim()),
    has_image: !!(p.image_url && p.image_url.trim())
  }));
}));

router.post('/customers/:id/send-technical-doc', wrap(async req => {
  const customerId = req.params.id;
  await assertCustomer(req, customerId, 'chat');
  const { conversationId, productId, docType, customNote } = req.body || {};
  if (!conversationId) throw new HttpError(400, 'Thiếu conversationId');
  if (!productId) throw new HttpError(400, 'Thiếu productId');

  const pRes = await pool.query(
    'SELECT id, product_name, sku, category, doc_cocq, doc_datasheet, doc_catalog, doc_manual, image_url FROM products WHERE id = $1',
    [productId]
  );
  if (!pRes.rows.length) throw new HttpError(404, 'Sản phẩm không tồn tại trong hệ thống ERP');
  const product = pRes.rows[0];

  let content = '';
  let messageType = 'text';
  let attachmentUrl = null;
  let attachmentName = null;
  let attachmentSize = null;

  if (docType === 'datasheet') {
    if (!product.doc_datasheet) throw new HttpError(400, 'Sản phẩm này chưa có tài liệu Datasheet trong hệ thống');
    const url = product.doc_datasheet.trim();
    attachmentUrl = url;
    attachmentName = `Datasheet_${product.sku || product.id}.pdf`;
    messageType = 'file';
    content = `📄 *DATASHEET THÔNG SỐ KỸ THUẬT SUNGO*\n─────────────────────────────\n🏷️ Thiết bị: ${product.product_name}\n📌 Mã sản phẩm: ${product.sku || 'N/A'}\n📂 Phân loại: ${product.category || 'Thiết bị Solar'}\n\n👉 Xem và tải thông số kỹ thuật chi tiết:\n🔗 ${url}\n${customNote ? '\n💬 Ghi chú: ' + customNote + '\n' : ''}\nSUNGO Energy cam kết cung cấp thiết bị chính hãng, đầy đủ CO/CQ và bảo hành chính hãng.`;
  } else if (docType === 'cocq') {
    if (!product.doc_cocq) throw new HttpError(400, 'Sản phẩm này chưa có hồ sơ CO/CQ trong hệ thống');
    const url = product.doc_cocq.trim();
    attachmentUrl = url;
    attachmentName = `CO_CQ_${product.sku || product.id}`;
    content = `📜 *HỒ SƠ CHỨNG NHẬN CO/CQ CHÍNH HÃNG*\n─────────────────────────────\n🏷️ Thiết bị: ${product.product_name}\n📌 Mã sản phẩm: ${product.sku || 'N/A'}\n📂 Phân loại: ${product.category || 'Thiết bị Solar'}\n\n👉 Hồ sơ chứng nhận chất lượng (CQ) & Chứng nhận xuất xứ (CO):\n🔗 ${url}\n${customNote ? '\n💬 Lời nhắn: ' + customNote + '\n' : ''}\n🛡️ SUNGO Energy cam kết toàn bộ thiết bị nhập khẩu chính ngạch, đạt tiêu chuẩn kỹ thuật quốc tế và nghiệm thu điện lực.`;
  } else if (docType === 'manual') {
    if (!product.doc_manual) throw new HttpError(400, 'Sản phẩm này chưa có tài liệu hướng dẫn sử dụng (HDSD)');
    const url = product.doc_manual.trim();
    attachmentUrl = url;
    attachmentName = `HDSD_${product.sku || product.id}.pdf`;
    messageType = 'file';
    content = `📖 *HƯỚNG DẪN SỬ DỤNG & CÀI ĐẶT (HDSD)*\n─────────────────────────────\n🏷️ Thiết bị: ${product.product_name}\n📌 Mã sản phẩm: ${product.sku || 'N/A'}\n\n👉 Tài liệu hướng dẫn đấu nối, cấu hình & cài đặt biến tần/pin:\n🔗 ${url}\n${customNote ? '\n💬 Ghi chú: ' + customNote + '\n' : ''}\n📞 Hỗ trợ kỹ thuật EPC SUNGO: 0947.999.888`;
  } else if (docType === 'catalog') {
    if (!product.doc_catalog) throw new HttpError(400, 'Sản phẩm này chưa có Catalog/Brochure');
    const url = product.doc_catalog.trim();
    attachmentUrl = url;
    attachmentName = `Catalog_${product.sku || product.id}.pdf`;
    messageType = 'file';
    content = `📑 *CATALOG & BROCHURE SẢN PHẨM SUNGO*\n─────────────────────────────\n🏷️ Dòng sản phẩm: ${product.product_name}\n📌 Mã sản phẩm: ${product.sku || 'N/A'}\n\n👉 Xem tài liệu giới thiệu chi tiết:\n🔗 ${url}\n${customNote ? '\n💬 Ghi chú: ' + customNote + '\n' : ''}\nCÔNG TY CỔ PHẦN NĂNG LƯỢNG SUNGO`;
  } else if (docType === 'image') {
    if (!product.image_url) throw new HttpError(400, 'Sản phẩm này chưa có hình ảnh');
    const url = product.image_url.trim();
    attachmentUrl = url;
    attachmentName = `${product.sku || 'product'}.jpg`;
    messageType = 'image';
    content = `🖼️ *HÌNH ẢNH SẢN PHẨM THỰC TẾ*\n─────────────────────────────\n🏷️ ${product.product_name}\n📌 Mã SP: ${product.sku || 'N/A'}\n📂 Danh mục: ${product.category || 'Thiết bị Solar'}\n${customNote ? '\n💬 Ghi chú: ' + customNote : ''}`;
  } else {
    throw new HttpError(400, 'Loại tài liệu không hợp lệ (hỗ trợ: datasheet, cocq, manual, catalog, image)');
  }

  const message = await zaloService.sendMessage({
    conversationId,
    senderStaff: { id: req.staff.id, name: req.staff.name },
    content,
    messageType,
    attachmentUrl,
    attachmentName,
    attachmentSize
  });

  audit(req, 'SEND_TECH_DOC', 'product', String(productId), `${docType}: ${product.product_name}`);
  return message;
}));

/* -------------------- TÍCH HỢP NỀN TẢNG WORKPLACE HAI CHIỀU -------------------- */
router.get('/workplace-channels', wrap(async req => {
  const userId = req.staff.id;
  const isAdmin = req.staff.role === 'admin';
  let sql = 'SELECT id, name, slug, description, icon, type FROM workplace_channels';
  const params = [];
  if (!isAdmin) {
    sql += ` WHERE (is_private = false OR is_private IS NULL OR EXISTS (
      SELECT 1 FROM workplace_channel_members wcm WHERE wcm.channel_id = workplace_channels.id AND wcm.user_id = $1
    ))`;
    params.push(userId);
  }
  sql += ' ORDER BY id ASC';
  const res = await pool.query(sql, params);
  return res.rows;
}));

router.post('/messages/:id/share-to-workplace', wrap(async req => {
  const messageId = req.params.id;
  const { rows: msgRows } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [messageId]);
  if (!msgRows.length) throw new HttpError(404, 'Không tìm thấy tin nhắn Zalo');
  const msg = msgRows[0];

  const { rows: convRows } = await pool.query('SELECT * FROM zalo_conversations WHERE id = $1', [msg.conversation_id]);
  const conv = convRows[0];
  const { rows: custRows } = conv ? await pool.query('SELECT * FROM zalo_customers WHERE id = $1', [conv.customer_id]) : { rows: [] };
  const customer = custRows[0] || null;

  await assertCustomer(req, conv.customer_id, 'view');

  const channelId = parseInt(req.body?.channelId, 10);
  if (!channelId || isNaN(channelId)) throw new HttpError(400, 'Vui lòng chọn phòng ban / kênh Workplace hợp lệ');
  
  const channelCheck = await pool.query('SELECT id, name, is_private FROM workplace_channels WHERE id = $1', [channelId]);
  if (!channelCheck.rows.length) throw new HttpError(404, 'Kênh Workplace không tồn tại');
  const channel = channelCheck.rows[0];

  const note = (req.body?.note || '').trim();
  const priority = req.body?.priority === 'URGENT' ? 'URGENT' : 'NORMAL';

  let shareContent = `💬 **[CHIA SẺ TỪ ZALO KHÁCH HÀNG]**\n👤 **Khách hàng:** ${customer?.name || 'Khách Zalo'} ${customer?.phone ? `(${customer.phone})` : ''}\n⏰ **Thời gian:** ${msg.created_at}\n👤 **Người gửi Zalo:** ${msg.sender_name || 'Khách hàng'}\n\n`;
  if (note) {
    shareContent += `📌 **Chỉ đạo / Ghi chú từ Sale (${req.staff.name}):**\n👉 *${note}*\n\n`;
  }
  shareContent += `📝 **Nội dung tin nhắn gốc:**\n> ${msg.content.replace(/\n/g, '\n> ')}`;

  const attachments = [];
  if (msg.attachment_url) {
    attachments.push({
      name: msg.attachment_name || (msg.message_type === 'image' ? 'Hinh-anh.jpg' : 'Tap-tin'),
      url: msg.attachment_url,
      size: msg.attachment_size || 0,
      type: msg.message_type || 'file'
    });
  }

  const wpMsgType = msg.message_type === 'image' ? 'IMAGE' : (msg.attachment_url ? 'FILE' : 'TEXT');

  const insertRes = await pool.query(`
    INSERT INTO workplace_messages (
      channel_id, sender_id, sender_name, sender_role, content, attachments, priority, message_type, created_at, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
    RETURNING id, channel_id, sender_name, content, attachments, created_at
  `, [
    channelId,
    req.staff.id || null,
    `${req.staff.name} (Zalo CRM)`,
    req.staff.role === 'admin' ? 'ADMIN' : 'SALE',
    shareContent,
    JSON.stringify(attachments),
    priority,
    wpMsgType
  ]);

  const wpMessage = insertRes.rows[0];

  await pool.query(`
    UPDATE zalo_messages
    SET workplace_shared_at = NOW(),
        workplace_channel_id = $1,
        workplace_msg_id = $2
    WHERE id = $3
  `, [channelId, wpMessage.id, messageId]);

  // Bắn tín hiệu real-time qua SSE thông báo cho thành viên trong Workplace
  try {
    const notificationService = require('../services/notification.service');
    const { rows: memberRows } = await pool.query('SELECT user_id FROM workplace_channel_members WHERE channel_id = $1', [channelId]);
    const targetUserIds = memberRows.length > 0 ? memberRows.map(r => r.user_id) : null;
    notificationService.broadcastToUsers(targetUserIds, 'workplace_message', {
      message: wpMessage,
      channel_id: channelId,
      sender_id: req.staff.id,
      sender_name: `${req.staff.name} (Zalo CRM)`
    });
  } catch (notifyErr) {
    console.warn('[Zalo CRM] Không thể phát tín hiệu Workplace realtime:', notifyErr.message);
  }

  audit(req, 'SHARE_TO_WORKPLACE', 'message', messageId, `Kênh: ${channel.name} (#${channelId})`);

  return {
    success: true,
    channelName: channel.name,
    workplaceMessageId: wpMessage.id
  };
}));

router.get('/workplace-messages', wrap(async req => {
  const channelId = parseInt(req.query?.channelId, 10);
  const userId = req.staff.id;
  const isAdmin = req.staff.role === 'admin';

  let sql = `
    SELECT m.id, m.channel_id, c.name as channel_name, m.sender_name, m.sender_role, m.content, m.attachments, m.message_type, m.created_at
    FROM workplace_messages m
    JOIN workplace_channels c ON c.id = m.channel_id
    WHERE 1=1
  `;
  const params = [];

  // Bảo mật: chỉ trả tin của kênh nhân viên là thành viên hoặc kênh công khai
  if (!isAdmin) {
    params.push(userId);
    sql += ` AND (c.is_private = false OR c.is_private IS NULL OR EXISTS (
      SELECT 1 FROM workplace_channel_members wcm WHERE wcm.channel_id = c.id AND wcm.user_id = $${params.length}
    ))`;
  }

  if (channelId && !isNaN(channelId)) {
    params.push(channelId);
    sql += ` AND m.channel_id = $${params.length}`;
  }

  sql += ` ORDER BY m.created_at DESC LIMIT 30`;
  const res = await pool.query(sql, params);
  return res.rows;
}));

router.post('/workplace-messages/:id/send-to-zalo', wrap(async req => {
  const wpMsgId = parseInt(req.params.id, 10);
  const conversationId = req.body?.conversationId;
  if (!conversationId) throw new HttpError(400, 'Thiếu conversationId');
  await customerOfConversation(req, conversationId, 'chat');

  const wpRes = await pool.query(
    'SELECT m.*, c.name as channel_name FROM workplace_messages m JOIN workplace_channels c ON c.id = m.channel_id WHERE m.id = $1',
    [wpMsgId]
  );
  if (!wpRes.rows.length) throw new HttpError(404, 'Không tìm thấy tin nhắn Workplace');
  const wp = wpRes.rows[0];

  let content = wp.content || '';
  let attachmentUrl = null;
  let attachmentName = null;
  let attachmentSize = null;
  let messageType = 'text';

  const atts = Array.isArray(wp.attachments) ? wp.attachments : (typeof wp.attachments === 'string' ? JSON.parse(wp.attachments) : []);
  if (atts.length > 0) {
    const first = atts[0];
    attachmentUrl = first.url;
    attachmentName = first.name || 'Tai-lieu';
    attachmentSize = first.size || 0;
    const isImg = /\.(jpg|jpeg|png|webp|gif|bmp)(\?.*)?$/i.test(attachmentUrl || attachmentName);
    messageType = isImg ? 'image' : 'file';
  }

  const prefix = `🏢 [TÀI LIỆU/THÔNG TIN TỪ NỘI BỘ SUNGO - ${wp.channel_name}]\n`;
  const fullContent = (prefix + content).trim();

  const message = await zaloService.sendMessage({
    conversationId,
    senderStaff: { id: req.staff.id, name: req.staff.name },
    content: fullContent,
    messageType,
    attachmentUrl,
    attachmentName,
    attachmentSize
  });

  audit(req, 'SEND_WORKPLACE_TO_ZALO', 'conversation', conversationId, `WP Msg #${wpMsgId}`);
  return message;
}));

/* ============================= CUSTOMERS ================================= */
router.get('/customers', wrap(async req => {
  const zaloAccountId = await scopeAccount(req);
  if (zaloAccountId === null) return [];
  let q = 'SELECT c.*, u.full_name as assigned_staff_name FROM zalo_customers c LEFT JOIN users u ON c.assigned_user_id = u.id WHERE 1=1';
  const p = [];
  if (zaloAccountId) {
    p.push(zaloAccountId);
    q += ` AND c.zalo_account_id = $${p.length}`;
  }
  q += ' ORDER BY c.name ASC';
  const { rows } = await pool.query(q, p);

  if (rows.length > 0) {
    const cIds = rows.map(r => r.id);
    const { rows: tRows } = await pool.query(`
      SELECT ct.customer_id, t.id, t.name, t.color, t.bg_color
      FROM zalo_tags t
      JOIN zalo_customer_tags ct ON ct.tag_id = t.id
      WHERE ct.customer_id = ANY($1)
    `, [cIds]);

    const tagMap = new Map();
    for (const t of tRows) {
      if (!tagMap.has(t.customer_id)) tagMap.set(t.customer_id, []);
      tagMap.get(t.customer_id).push(t);
    }
    for (const r of rows) {
      r.tags = tagMap.get(r.id) || [];
    }
  }
  return rows;
}));

router.get('/customers/:id', wrap(async req => {
  await assertCustomer(req, req.params.id);
  return customerService.getCustomerDetails(req.params.id);
}));

router.post('/customers/:id/tags', wrap(async req => {
  await assertCustomer(req, req.params.id, 'chat');
  const ids = Array.isArray(req.body?.tagIds) ? req.body.tagIds.slice(0, 20).map(t => V.id(t, 'tagId')) : [];
  const allTags = await customerService.getAllTags();
  const valid = new Set(allTags.map(t => t.id));
  const result = await customerService.setCustomerTags(req.params.id, ids.filter(id => valid.has(id)));
  zaloService.emitForCustomer(req.params.id, 'conversation_updated', {});
  return result;
}));

router.post('/customers/:id/notes', wrap(async req => {
  await assertCustomer(req, req.params.id, 'chat');
  return customerService.updateNotes(req.params.id, V.str(req.body?.notes, 'Ghi chú', { max: 2000 }));
}));

router.post('/customers/:id/assign', requireRole(['admin']), wrap(async req => {
  await assertCustomer(req, req.params.id);
  let staffId = req.body?.staffId || null;
  if (staffId) {
    const uid = parseInt(String(staffId).replace(/^erp-/, ''), 10);
    const { rows } = await pool.query('SELECT 1 FROM users WHERE id = $1', [uid]);
    if (!rows.length) throw new HttpError(400, 'Nhân viên không hợp lệ.');
    staffId = uid;
  }
  await customerService.assignStaff(req.params.id, staffId);
  audit(req, 'ASSIGN_STAFF', 'customer', req.params.id, `Giao cho nhân viên #${staffId || '(chưa giao)'}`);
  zaloService.emitAll('conversation_updated', {});
  return { ok: true };
}));

router.get('/customers/:id/erp-documents', wrap(async req => {
  await assertCustomer(req, req.params.id);
  const { rows: custRows } = await pool.query('SELECT * FROM zalo_customers WHERE id = $1', [req.params.id]);
  if (!custRows.length) throw new HttpError(404, 'Không tìm thấy khách hàng');
  const cust = custRows[0];

  let erpCustId = cust.erp_customer_id;
  const phone = (cust.phone || '').trim();
  const rawPhone = phone.replace(/\D/g, '');
  const phone10 = rawPhone.length === 11 && rawPhone.startsWith('84') ? '0' + rawPhone.slice(2) : (rawPhone.length === 10 ? rawPhone : (rawPhone.startsWith('84') ? '0' + rawPhone.slice(2) : phone));
  const name = (cust.name || '').trim();

  // Tự động tìm khách ERP nếu chưa liên kết
  if (!erpCustId && (phone10 || phone)) {
    try {
      const found = await pool.query(
        `SELECT id, customer_code FROM customers 
         WHERE (phone = $1 OR phone = $2 OR REPLACE(phone, ' ', '') = $1 OR REPLACE(phone, ' ', '') = $2)
         LIMIT 1`,
        [phone10, phone]
      );
      if (found.rows.length > 0) {
        erpCustId = found.rows[0].id;
        await pool.query('UPDATE zalo_customers SET erp_customer_id = $1, erp_customer_code = $2, updated_at = NOW() WHERE id = $3',
          [found.rows[0].id, found.rows[0].customer_code, cust.id]);
      }
    } catch (e) {
      console.warn('Lỗi tự động gắn khách ERP:', e.message);
    }
  }

  let orders = [];
  let quotations = [];
  let contracts = [];
  let invoices = [];
  let recentOrders = [];
  let recentQuotes = [];

  try {
    // 1. Đơn hàng & Giao hàng
    const ordersRes = await pool.query(`
      SELECT o.id, o.order_code, o.customer_id, o.customer_name, o.customer_phone,
             o.total_amount, o.paid_amount, (o.total_amount - COALESCE(o.paid_amount, 0)) as remaining_amount,
             o.status, o.delivery_company, o.driver_name, o.license_plate, o.vehicle_plate,
             o.recipient_name, o.recipient_phone, o.customer_address, o.shipping_note,
             o.quote_sign_token, o.dispatched_by, o.dispatched_at, o.delivery_proofs, o.created_at,
             (SELECT json_agg(json_build_object(
                'product_name', oi.product_name,
                'quantity', oi.quantity,
                'price', oi.price,
                'total', oi.total,
                'sku', oi.sku
              )) FROM order_items oi WHERE oi.order_id = o.id) as items
      FROM orders o
      WHERE (${erpCustId ? 'o.customer_id = $1 OR ' : ''} o.customer_phone = $2 OR o.customer_phone = $3)
      ORDER BY o.id DESC LIMIT 25
    `, erpCustId ? [erpCustId, phone, phone10] : [null, phone, phone10]);
    orders = ordersRes.rows;

    // 2. Báo giá Solar
    const quotesRes = await pool.query(`
      SELECT q.id, q.quotation_code, q.customer_name, q.phone, q.project_name,
             q.system_type, q.system_kwp, q.total_amount, q.status,
             q.quote_sign_token, q.created_at, q.items
      FROM quotations q
      WHERE (q.phone = $1 OR q.phone = $2 OR q.customer_name ILIKE $3)
      ORDER BY q.id DESC LIMIT 25
    `, [phone, phone10, `%${name}%`]);
    quotations = quotesRes.rows;

    // 3. Hợp đồng
    const contractsRes = await pool.query(`
      SELECT c.id, c.contract_code, c.customer_name, c.total_value, c.paid_amount,
             c.contract_type, c.order_code, c.contract_status, c.signing_token,
             c.signed_file_url, c.signed_file_name, c.created_at
      FROM contracts c
      WHERE (${erpCustId ? 'c.customer_id = $1 OR ' : ''} c.customer_phone = $2 OR c.customer_phone = $3 OR c.customer_name ILIKE $4)
      ORDER BY c.id DESC LIMIT 25
    `, erpCustId ? [erpCustId, phone, phone10, `%${name}%`] : [null, phone, phone10, `%${name}%`]);
    contracts = contractsRes.rows;

    // 4. Hóa đơn VAT
    const invoicesRes = await pool.query(`
      SELECT i.id, i.invoice_no, i.invoice_symbol, i.company_name, i.customer_name, i.tax_code,
             i.total_amount, i.vat_amount, i.status, i.einv_link, i.issued_at, i.created_at,
             i.ref_id, i.ref_type
      FROM invoices i
      WHERE (i.customer_name ILIKE $1 OR i.ref_id IN (
        SELECT order_code FROM orders WHERE ${erpCustId ? 'customer_id = $2 OR ' : ''} customer_phone = $3 OR customer_phone = $4
      ))
      ORDER BY i.id DESC LIMIT 25
    `, erpCustId ? [`%${name}%`, erpCustId, phone, phone10] : [`%${name}%`, null, phone, phone10]);
    invoices = invoicesRes.rows;

    // 5. Đơn hàng gần nhất
    const recentOrdersRes = await pool.query(`
      SELECT o.id, o.order_code, o.customer_name, o.total_amount, o.status, o.quote_sign_token, o.created_at
      FROM orders o ORDER BY o.id DESC LIMIT 8
    `);
    recentOrders = recentOrdersRes.rows;

    const recentQuotesRes = await pool.query(`
      SELECT q.id, q.quotation_code, q.customer_name, q.total_amount, q.quote_sign_token, q.created_at
      FROM quotations q ORDER BY q.id DESC LIMIT 8
    `);
    recentQuotes = recentQuotesRes.rows;
  } catch (err) {
    console.error('Lỗi truy vấn chứng từ ERP cho Zalo:', err);
  }

  return {
    customer: {
      id: cust.id,
      name: cust.name,
      phone: cust.phone,
      erp_customer_id: erpCustId,
      erp_customer_code: cust.erp_customer_code
    },
    orders,
    quotations,
    contracts,
    invoices,
    recentOrders,
    recentQuotes
  };
}));

router.post('/customers/:id/send-erp-doc', wrap(async req => {
  await assertCustomer(req, req.params.id, 'chat');
  const { rows: custRows } = await pool.query('SELECT * FROM zalo_customers WHERE id = $1', [req.params.id]);
  if (!custRows.length) throw new HttpError(404, 'Không tìm thấy khách hàng');
  const cust = custRows[0];

  const conversationId = req.body?.conversationId;
  if (!conversationId) throw new HttpError(400, 'Thiếu conversationId');
  const docType = req.body?.docType;
  const docId = req.body?.docId;
  const customNote = (req.body?.customNote || '').trim();
  const sendAttachment = !!req.body?.sendAttachment;

  if (!docType || !docId) throw new HttpError(400, 'Thiếu loại tài liệu hoặc mã định danh');

  const origin = `${req.protocol}://${req.get('host')}`;
  let formattedText = '';
  let attachmentUrl = null;
  let attachmentName = null;

  const fmtVND = v => (Number(v) || 0).toLocaleString('vi-VN') + ' đ';

  if (docType === 'quotation') {
    const qRes = await pool.query('SELECT * FROM quotations WHERE id = $1 OR quotation_code = $2 LIMIT 1', [parseInt(docId) || 0, String(docId)]);
    if (!qRes.rows.length) throw new HttpError(404, 'Không tìm thấy báo giá');
    const q = qRes.rows[0];

    let items = [];
    if (Array.isArray(q.items)) items = q.items;
    else if (typeof q.items === 'string') {
      try { items = JSON.parse(q.items); } catch(e) { items = []; }
    }

    let itemsText = '';
    items.slice(0, 8).forEach(it => {
      const qty = it.quantity || it.qty || 1;
      const unit = it.unit || 'Bộ/Tấm';
      itemsText += `• ${it.product_name || it.name}: ${qty} ${unit} x ${fmtVND(it.price || it.unit_price)}\n`;
    });
    if (items.length > 8) itemsText += `• ... và ${items.length - 8} thiết bị vật tư khác\n`;

    const signLink = q.quote_sign_token ? `${origin}/sign-quote.html?token=${encodeURIComponent(q.quote_sign_token)}` : '';

    formattedText = `📑 BÁO GIÁ HỆ THỐNG ĐIỆN MẶT TRỜI SUNGO
─────────────────────────────
📋 Mã báo giá: #${q.quotation_code || q.id}
👤 Khách hàng: ${q.customer_name || cust.name}
🏗️ Dự án: ${q.project_name || 'Hệ thống Điện Mặt Trời'}
⚡ Công suất: ${q.system_kwp || ''} kWp | Hệ: ${q.system_type || 'HYBRID'}

📦 DANH MỤC THIẾT BỊ CHÍNH:
${itemsText || '• Xem chi tiết bảng BOQ đính kèm\n'}
💰 TỔNG GIÁ TRỊ BÁO GIÁ: ${fmtVND(q.total_amount)}
${customNote ? `\n💬 Lời nhắn: ${customNote}\n` : ''}
${signLink ? `👉 Xem chi tiết & Ký duyệt báo giá trực tuyến:\n🔗 ${signLink}\n` : ''}
📞 Hotline tư vấn kỹ thuật & báo giá: 0947.999.888
CÔNG TY CỔ PHẦN NĂNG LƯỢNG SUNGO`;

  } else if (docType === 'delivery') {
    const oRes = await pool.query(`
      SELECT o.*, 
             (SELECT json_agg(json_build_object(
                'product_name', oi.product_name,
                'quantity', oi.quantity,
                'price', oi.price,
                'total', oi.total,
                'sku', oi.sku
              )) FROM order_items oi WHERE oi.order_id = o.id) as items
      FROM orders o WHERE o.id = $1 OR o.order_code = $2 LIMIT 1
    `, [parseInt(docId) || 0, String(docId)]);
    if (!oRes.rows.length) throw new HttpError(404, 'Không tìm thấy đơn hàng');
    const o = oRes.rows[0];

    const items = Array.isArray(o.items) ? o.items : [];
    let itemsText = '';
    items.slice(0, 8).forEach(it => {
      itemsText += `• ${it.product_name}: ${it.quantity} x ${fmtVND(it.price)}\n`;
    });
    if (items.length > 8) itemsText += `• ... và ${items.length - 8} mặt hàng khác\n`;

    const remaining = (Number(o.total_amount) || 0) - (Number(o.paid_amount) || 0);
    const trackingLink = o.quote_sign_token ? `${origin}/sign-quote.html?token=${encodeURIComponent(o.quote_sign_token)}` : '';

    formattedText = `🚚 PHIẾU GIAO HÀNG & LỆNH XUẤT KHO SUNGO
─────────────────────────────
📦 Mã đơn hàng: #${o.order_code}
👤 Người nhận: ${o.recipient_name || o.customer_name || cust.name} ${o.recipient_phone || o.customer_phone ? ' - ' + (o.recipient_phone || o.customer_phone) : ''}
📍 Địa chỉ giao: ${o.customer_address || 'Theo thỏa thuận'}
🏢 Đơn vị vận chuyển: ${o.delivery_company || 'Xe công ty / Chành xe'}
🚛 Tài xế / Biển số: ${o.driver_name || 'Đang điều phối'} ${o.license_plate || o.vehicle_plate ? `(${o.license_plate || o.vehicle_plate})` : ''}
📌 Trạng thái: ${o.status || 'Đang giao hàng'}

📦 DANH SÁCH HÀNG XUẤT KHO:
${itemsText || '• Thiết bị Solar theo đơn hàng\n'}
💰 THANH TOÁN & THU HỘ (COD):
• Tổng tiền đơn hàng: ${fmtVND(o.total_amount)}
• Đã thanh toán: ${fmtVND(o.paid_amount)}
👉 CÒN LẠI CẦN THU (COD): ${fmtVND(remaining)}
${customNote ? `\n💬 Lời nhắn: ${customNote}\n` : ''}
${trackingLink ? `👉 Tra cứu đơn hàng & phiếu xuất kho trực tuyến:\n🔗 ${trackingLink}\n` : ''}
⚠️ Quý khách vui lòng đồng kiểm tra số lượng và nguyên đai nguyên kiện trước khi nhận hàng.
📞 Hỗ trợ kho vận: 0947.999.888`;

  } else if (docType === 'order') {
    const oRes = await pool.query(`
      SELECT o.*, 
             (SELECT json_agg(json_build_object(
                'product_name', oi.product_name,
                'quantity', oi.quantity,
                'price', oi.price,
                'total', oi.total,
                'sku', oi.sku
              )) FROM order_items oi WHERE oi.order_id = o.id) as items
      FROM orders o WHERE o.id = $1 OR o.order_code = $2 LIMIT 1
    `, [parseInt(docId) || 0, String(docId)]);
    if (!oRes.rows.length) throw new HttpError(404, 'Không tìm thấy đơn hàng');
    const o = oRes.rows[0];

    const items = Array.isArray(o.items) ? o.items : [];
    let itemsText = '';
    items.slice(0, 8).forEach(it => {
      itemsText += `• ${it.product_name}: ${it.quantity} x ${fmtVND(it.price)}\n`;
    });
    if (items.length > 8) itemsText += `• ... và ${items.length - 8} sản phẩm khác\n`;

    const remaining = (Number(o.total_amount) || 0) - (Number(o.paid_amount) || 0);
    const signLink = o.quote_sign_token ? `${origin}/sign-quote.html?token=${encodeURIComponent(o.quote_sign_token)}` : '';

    formattedText = `📋 THÔNG TIN ĐƠN HÀNG SUNGO ERP
─────────────────────────────
📦 Mã đơn hàng: #${o.order_code}
👤 Khách hàng: ${o.customer_name || cust.name}
📌 Trạng thái đơn: ${o.status || 'Đang xử lý'}

📦 CHI TIẾT SẢN PHẨM:
${itemsText || '• Chi tiết xem trên hóa đơn đính kèm\n'}
💰 TỔNG GIÁ TRỊ: ${fmtVND(o.total_amount)}
💵 Đã thanh toán: ${fmtVND(o.paid_amount)}
👉 Còn lại cần thanh toán: ${fmtVND(remaining)}
${customNote ? `\n💬 Ghi chú: ${customNote}\n` : ''}
${signLink ? `👉 Xem hóa đơn / Ký nhận đơn hàng online:\n🔗 ${signLink}\n` : ''}
Cảm ơn Quý khách đã tin tưởng SUNGO Solar!`;

  } else if (docType === 'contract') {
    const cRes = await pool.query('SELECT * FROM contracts WHERE id = $1 OR contract_code = $2 LIMIT 1', [parseInt(docId) || 0, String(docId)]);
    if (!cRes.rows.length) throw new HttpError(404, 'Không tìm thấy hợp đồng');
    const c = cRes.rows[0];

    const signLink = c.signing_token ? `${origin}/sign-contract.html?token=${encodeURIComponent(c.signing_token)}` : '';

    formattedText = `📜 HỢP ĐỒNG KINH TẾ CUNG CẤP & LẮP ĐẶT SOLAR
─────────────────────────────
📄 Số hợp đồng: #${c.contract_code}
🏢 Bên mua: ${c.customer_company || c.customer_name || cust.name}
👤 Đại diện: ${c.customer_representative || c.customer_name || cust.name}
💰 Tổng giá trị hợp đồng: ${fmtVND(c.total_value)}
💵 Đã thanh toán: ${fmtVND(c.paid_amount)}
📌 Trạng thái: ${c.contract_status || 'Chờ ký duyệt'}
${customNote ? `\n💬 Lời nhắn: ${customNote}\n` : ''}
${signLink ? `✍️ Quý khách vui lòng bấm vào liên kết dưới đây để xem toàn văn hợp đồng và ký điện tử trực tuyến:\n🔗 ${signLink}\n` : ''}
🛡️ Hợp đồng có giá trị pháp lý theo Luật Giao dịch điện tử.
CÔNG TY CỔ PHẦN NĂNG LƯỢNG SUNGO`;

    if (sendAttachment && c.signed_file_url) {
      attachmentUrl = c.signed_file_url;
      attachmentName = c.signed_file_name || 'hop_dong_da_ky.pdf';
    }

  } else if (docType === 'invoice') {
    const iRes = await pool.query('SELECT * FROM invoices WHERE id = $1 OR invoice_no = $2 LIMIT 1', [parseInt(docId) || 0, String(docId)]);
    if (!iRes.rows.length) throw new HttpError(404, 'Không tìm thấy hóa đơn');
    const inv = iRes.rows[0];

    formattedText = `🧾 HÓA ĐƠN ĐIỆN TỬ VAT (GTGT) SUNGO
─────────────────────────────
📄 Số hóa đơn: ${inv.invoice_no || '(Chờ cấp số)'} | Ký hiệu: ${inv.invoice_symbol || '1C26T-AA/26E'}
🏢 Đơn vị mua hàng: ${inv.company_name || inv.customer_name || cust.name}
📋 Mã số thuế: ${inv.tax_code || 'Chưa cung cấp'}
💵 Tiền trước thuế: ${fmtVND(inv.amount_before_tax || (Number(inv.total_amount) - Number(inv.vat_amount || 0)))}
📊 Tiền thuế GTGT: ${fmtVND(inv.vat_amount || 0)} (${inv.vat_rate || 10}%)
💰 TỔNG TIỀN THANH TOÁN: ${fmtVND(inv.total_amount)}
📌 Trạng thái: ${inv.status || 'Đã phát hành'}
${customNote ? `\n💬 Lời nhắn: ${customNote}\n` : ''}
${inv.einv_link ? `👉 Tra cứu và tải hóa đơn gốc điện tử (PDF/XML):\n🔗 ${inv.einv_link}\n` : ''}
CÔNG TY CỔ PHẦN NĂNG LƯỢNG SUNGO`;
  }

  const message = await zaloService.sendMessage({
    conversationId,
    senderStaff: { id: req.staff.id, name: req.staff.name },
    content: formattedText,
    messageType: 'erp_doc',
    attachmentUrl,
    attachmentName
  });

  audit(req, 'SEND_ERP_DOCUMENT', 'conversation', conversationId, `${docType}: ${docId}`);
  return message;
}));

/* ================================ TAGS =================================== */
router.get('/tags', wrap(() => customerService.getAllTags()));

router.post('/tags', requireRole(['admin']), wrap(req => {
  const name = V.str(req.body?.name, 'Tên nhãn', { min: 1, max: 30 });
  return customerService.createTag(name, V.color(req.body?.color) || '#4f46e5', V.color(req.body?.bg_color) || '#e0e7ff');
}));

/* =============================== DEBTS =================================== */
router.get('/debts', wrap(async req => {
  const zaloAccountId = await scopeAccount(req);
  if (zaloAccountId === null) return [];
  return debtService.getDebts({
    filter: V.oneOf(req.query.filter, ['all', 'overdue', 'due_soon', 'paid'], 'all'),
    search: typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '',
    zaloAccountId,
    allowPhoneSearch: req.staff.role !== 'sales'
  });
}));

router.get('/debts/stats', wrap(async req => {
  const zaloAccountId = await scopeAccount(req);
  if (zaloAccountId === null) return debtService.statsFromList([]);
  return debtService.getStatistics(zaloAccountId);
}));

router.get('/debts/settings', requireRole(['admin', 'accountant']), wrap(() => debtService.getSettings()));

router.post('/debts/settings', requireRole(['admin']), wrap(async req => {
  const b = req.body || {};
  if (typeof b.remind_time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.remind_time)) throw new HttpError(400, 'Giờ nhắc không hợp lệ.');
  const updated = await debtService.updateSettings({
    is_auto_enabled: b.is_auto_enabled ? 1 : 0,
    remind_time: b.remind_time,
    remind_before_days: V.int(b.remind_before_days, 'Số ngày nhắc trước', 0, 30),
    overdue_interval_days: V.int(b.overdue_interval_days, 'Chu kỳ nhắc quá hạn', 1, 30),
    template_before: V.str(b.template_before, 'Mẫu nhắc trước hạn', { min: 5, max: 1000 }),
    template_due: V.str(b.template_due, 'Mẫu nhắc đúng hạn', { min: 5, max: 1000 }),
    template_overdue: V.str(b.template_overdue, 'Mẫu nhắc quá hạn', { min: 5, max: 1000 }),
    bank_info: V.str(b.bank_info, 'Thông tin ngân hàng', { min: 5, max: 200 })
  });
  audit(req, 'UPDATE_REMINDER_SETTINGS', 'settings', '1', 'Cập nhật kịch bản nhắc nợ & STK');
  return updated;
}));

router.post('/debts/trigger-cron', requireRole(['admin']), rateLimiter({ name: 'cron', max: 5 }), wrap(async req => {
  const result = await cronService.checkAndRunAutoReminders(true);
  audit(req, 'TRIGGER_REMINDER_SCAN', 'debt', '-', `Quét nhắc nợ thủ công: xếp hàng ${result.remindedCount || 0} tin`);
  if (!result.success) throw new HttpError(409, result.error);
  return result;
}));

router.post('/debts', wrap(async req => {
  const b = req.body || {};
  await assertCustomer(req, b.customerId, 'chat');
  const orderCode = V.str(b.orderCode, 'Mã đơn', { min: 1, max: 40 });
  if (!/^[\w.-]+$/.test(orderCode)) throw new HttpError(400, 'Mã đơn chỉ gồm chữ, số, dấu chấm, gạch.');
  const totalAmount = V.money(b.totalAmount, 'Tổng tiền');
  if (totalAmount <= 0) throw new HttpError(400, 'Tổng tiền phải lớn hơn 0.');
  const paidAmount = V.money(b.paidAmount || 0, 'Số tiền đã trả');
  if (paidAmount > totalAmount) throw new HttpError(400, 'Số tiền đã trả không được lớn hơn tổng tiền.');
  const debt = await debtService.createDebt({
    customerId: b.customerId, orderCode, totalAmount, paidAmount,
    dueDate: V.date(b.dueDate, 'Hạn thanh toán'),
    notes: V.str(b.notes, 'Ghi chú', { max: 500 })
  });
  audit(req, 'CREATE_DEBT', 'debt', debt.id, `#${orderCode} - ${totalAmount}đ`);
  zaloService.emitForCustomer(b.customerId, 'conversation_updated', {});
  return debt;
}));

router.post('/debts/:id/pay', requireRole(['admin', 'accountant']), wrap(async req => {
  const debt = await debtWithAccess(req, req.params.id);
  const amount = V.money(req.body?.amount, 'Số tiền');
  if (amount <= 0) throw new HttpError(400, 'Số tiền phải lớn hơn 0.');
  if (amount > debt.remaining_amount) throw new HttpError(400, 'Số tiền vượt quá số nợ còn lại.');
  const updated = await debtService.recordPayment(debt.id, amount);
  audit(req, 'RECORD_PAYMENT', 'debt', debt.id, `Thu ${amount}đ đơn #${debt.order_code}, còn ${updated.remaining_amount}đ`);
  zaloService.emitForCustomer(debt.customer_id, 'conversation_updated', {});
  return updated;
}));

router.post('/debts/:id/remind', rateLimiter({ name: 'remind', max: 20 }), wrap(async req => {
  const debt = await debtWithAccess(req, req.params.id, 'chat');
  if (debt.remaining_amount <= 0) throw new HttpError(400, 'Khoản nợ đã được thanh toán.');
  const result = await debtService.sendReminder(debt.id, { staff: { id: req.staff.id, name: req.staff.name } });
  audit(req, 'SEND_DEBT_REMINDER', 'debt', debt.id, `Nhắc nợ đơn #${debt.order_code}`);
  return result;
}));

/* ==================== ERP CRM CROSS-INTEGRATION ==================== */
router.get('/lookup-by-phone', wrap(async req => {
  const phone = String(req.query.phone || '').trim();
  if (!phone) return null;
  const cleanPhone = phone.replace(/[^0-9]/g, '');
  if (cleanPhone.length < 8) return null;

  const { rows } = await pool.query(`
    SELECT c.id AS customer_id, c.name, c.phone, c.avatar, c.zalo_account_id,
           cv.id AS conversation_id, cv.last_message, cv.last_message_time
    FROM zalo_customers c
    JOIN zalo_conversations cv ON cv.customer_id = c.id
    WHERE c.phone LIKE $1 OR replace(c.phone, '.', '') LIKE $1
    LIMIT 1
  `, [`%${cleanPhone.slice(-9)}%`]);

  return rows[0] || null;
}));

router.get('/erp/customers/search', wrap(async req => {
  const query = String(req.query.q || '').trim();
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
  return erpSyncService.searchErpCustomers(query, limit);
}));

router.get('/customers/:id/erp', wrap(async req => {
  await assertCustomer(req, req.params.id);
  const { rows } = await pool.query('SELECT id, name, phone, erp_customer_id, erp_customer_code FROM zalo_customers WHERE id = $1', [req.params.id]);
  if (!rows.length) throw new HttpError(404, 'Không tìm thấy khách hàng Zalo.');
  const cust = rows[0];

  let erpData = null;
  let phoneSuggestion = null;

  if (cust.erp_customer_id) {
    erpData = await erpSyncService.getErpCustomerDetails(cust.erp_customer_id);
  } else if (cust.phone) {
    phoneSuggestion = await erpSyncService.autoMatchByPhone(cust.phone);
  }

  return {
    zalo_customer_id: cust.id,
    zalo_name: cust.name,
    zalo_phone: cust.phone,
    is_linked: !!cust.erp_customer_id,
    erp_customer_id: cust.erp_customer_id,
    erp_customer_code: cust.erp_customer_code,
    erp: erpData,
    suggestion: phoneSuggestion
  };
}));

router.post('/customers/:id/link-erp', wrap(async req => {
  await assertCustomer(req, req.params.id, 'chat');
  const erpCustomerId = parseInt(req.body?.erpCustomerId, 10);
  if (!erpCustomerId || isNaN(erpCustomerId)) throw new HttpError(400, 'Mã khách hàng ERP không hợp lệ.');

  const result = await erpSyncService.linkZaloCustomerToErp(req.params.id, erpCustomerId);
  audit(req, 'LINK_ERP_CUSTOMER', 'customer', req.params.id, `Liên kết với ERP KH#${erpCustomerId} (${result.erp_customer_code})`);
  zaloService.emitForCustomer(req.params.id, 'conversation_updated', {});
  return result;
}));

router.post('/customers/:id/unlink-erp', wrap(async req => {
  await assertCustomer(req, req.params.id, 'chat');
  const result = await erpSyncService.unlinkZaloCustomerFromErp(req.params.id);
  audit(req, 'UNLINK_ERP_CUSTOMER', 'customer', req.params.id, 'Hủy liên kết ERP CRM');
  zaloService.emitForCustomer(req.params.id, 'conversation_updated', {});
  return result;
}));

router.post('/customers/:id/create-erp-customer', wrap(async req => {
  await assertCustomer(req, req.params.id, 'chat');
  const b = req.body || {};
  const result = await erpSyncService.createErpCustomerFromZalo(req.params.id, {
    name: b.name,
    phone: b.phone,
    address: b.address,
    tier: b.tier,
    debt_limit: b.debt_limit
  });
  audit(req, 'CREATE_ERP_CUSTOMER', 'customer', req.params.id, `Tạo mới ERP KH #${result.customer.id} (${result.customer.customer_code})`);
  zaloService.emitForCustomer(req.params.id, 'conversation_updated', {});
  return result;
}));

router.post('/orders/:orderId/record-payment', requireRole(['admin', 'accountant', 'sales']), wrap(async req => {
  const orderId = parseInt(req.params.orderId, 10);
  const amount = V.money(req.body?.amount, 'Số tiền thanh toán');
  if (amount <= 0) throw new HttpError(400, 'Số tiền thanh toán phải lớn hơn 0.');

  const result = await erpSyncService.recordOrderPayment(orderId, amount, {
    paymentMethod: req.body?.paymentMethod || 'Chuyển Khoản',
    sourceFund: req.body?.sourceFund || 'TK_CONG_TY',
    notes: req.body?.notes || 'Thu tiền qua Zalo CRM',
    staffName: req.staff.name
  });

  audit(req, 'RECORD_ERP_PAYMENT', 'order', String(orderId), `Thu ${amount}đ cho đơn ERP #${result.order_code}`);
  if (req.body?.customerId) {
    zaloService.emitForCustomer(req.body.customerId, 'conversation_updated', {});
  }
  return result;
}));

module.exports = router;
