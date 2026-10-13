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
router.get('/conversations/summary', wrap(async req => {
  const zaloAccountId = await scopeAccount(req);
  if (zaloAccountId === null) return { total_unread: 0, unread_convs: 0, unreplied_convs: 0, needs_action_convs: 0, unread_groups: 0 };
  return customerService.getConversationsSummary({
    zaloAccountId,
    staffId: req.staff.id
  });
}));

router.get('/conversations', wrap(async req => {
  const q = req.query;
  const isSales = req.staff.role === 'sales';
  const zaloAccountId = await scopeAccount(req);
  if (zaloAccountId === null) return [];
  return customerService.getConversations({
    filter: V.oneOf(q.filter, ['all', 'unread', 'unreplied', 'needs_action', 'has_debt', 'my_assigned', 'groups', 'groups_unread'], 'all'),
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

router.post('/conversations/:id/mark-unread', wrap(async req => {
  const customerId = await customerOfConversation(req, req.params.id, 'chat');
  await pool.query('UPDATE zalo_customers SET unread_count = GREATEST(unread_count, 1), updated_at = NOW() WHERE id = $1', [customerId]);
  await pool.query('UPDATE zalo_conversations SET is_replied = 0, updated_at = NOW() WHERE id = $1', [req.params.id]);
  zaloService.emitForCustomer(customerId, 'conversation_updated', { conversationId: req.params.id });
  return { ok: true };
}));

router.post('/conversations/:id/mark-read', wrap(async req => {
  const customerId = await customerOfConversation(req, req.params.id, 'chat');
  await customerService.markRead(customerId);
  await pool.query('UPDATE zalo_conversations SET is_replied = 1, updated_at = NOW() WHERE id = $1', [req.params.id]);
  zaloService.emitForCustomer(customerId, 'conversation_updated', { conversationId: req.params.id });
  return { ok: true };
}));

router.post('/messages/send',
  rateLimiter({ name: 'send', max: 30, message: 'Bạn gửi tin quá nhanh. Hãy chậm lại để bảo vệ tài khoản Zalo khỏi bị khoá.' }),
  wrap(async req => {
    const conversationId = req.body?.conversationId;
    await customerOfConversation(req, conversationId, 'chat');
    const content = V.str(req.body?.content, 'Nội dung tin nhắn', { min: 1, max: 2000 });
    const replyToId = req.body?.replyToId || null;
    const message = await zaloService.sendMessage({
      conversationId,
      senderStaff: { id: req.staff.id, name: req.staff.name },
      content,
      replyToId
    });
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

/* -------------------- THU HỒI TIN NHẮN (RECALL) -------------------- */
router.post('/messages/:id/recall', wrap(async req => {
  const messageId = req.params.id;
  const { rows: msgRows } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [messageId]);
  if (!msgRows.length) throw new HttpError(404, 'Không tìm thấy tin nhắn.');
  const msg = msgRows[0];
  await customerOfConversation(req, msg.conversation_id, 'chat');

  if (msg.sender_type !== 'staff') {
    throw new HttpError(403, 'Chỉ có thể thu hồi tin nhắn do nhân viên gửi.');
  }

  const updated = await zaloService.recallMessage(messageId);
  audit(req, 'RECALL_MESSAGE', 'message', messageId, 'Thu hồi tin nhắn');
  return updated;
}));

/* -------------------- THẢ BIỂU CẢM (REACTIONS) -------------------- */
router.post('/messages/:id/reactions', wrap(async req => {
  const messageId = req.params.id;
  const emoji = req.body?.emoji || '👍';
  const { rows: msgRows } = await pool.query('SELECT conversation_id FROM zalo_messages WHERE id = $1', [messageId]);
  if (!msgRows.length) throw new HttpError(404, 'Không tìm thấy tin nhắn.');
  await customerOfConversation(req, msgRows[0].conversation_id, 'chat');

  return await zaloService.toggleReaction(messageId, emoji, req.staff?.name || 'Nhân viên');
}));

/* -------------------- CHUYỂN TIẾP TIN NHẮN SANG NHÓM / KHÁCH ZALO -------------------- */
router.post('/messages/:id/forward-to-zalo', wrap(async req => {
  const messageId = req.params.id;
  const targetConversationIds = req.body?.targetConversationIds || (req.body?.targetConversationId ? [req.body.targetConversationId] : []);
  const note = (req.body?.note || '').trim();

  if (!targetConversationIds.length) {
    throw new HttpError(400, 'Vui lòng chọn ít nhất một nhóm Zalo hoặc hội thoại để chuyển tiếp.');
  }

  const { rows: msgRows } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [messageId]);
  if (!msgRows.length) throw new HttpError(404, 'Không tìm thấy tin nhắn nguồn.');
  const srcMsg = msgRows[0];

  const results = [];
  for (const targetConvId of targetConversationIds) {
    try {
      await customerOfConversation(req, targetConvId, 'chat');
      let contentToSend = srcMsg.content || '';
      if (note) {
        contentToSend = note + (contentToSend ? '\n' + contentToSend : '');
      }

      const sent = await zaloService.sendMessage({
        conversationId: targetConvId,
        senderStaff: { id: req.staff.id, name: req.staff.name },
        content: contentToSend,
        messageType: srcMsg.message_type || 'text',
        attachmentUrl: srcMsg.attachment_url,
        attachmentName: srcMsg.attachment_name,
        attachmentSize: srcMsg.attachment_size
      });
      results.push({ targetConvId, success: true, messageId: sent?.id });
    } catch (err) {
      results.push({ targetConvId, success: false, error: err.message });
    }
  }

  audit(req, 'FORWARD_MESSAGE', 'message', messageId, `Chuyển tiếp đến ${results.filter(r => r.success).length} hội thoại`);
  return { results, successCount: results.filter(r => r.success).length };
}));

/* -------------------- LẤY THÀNH VIÊN TRONG HỘI THOẠI ĐỂ TAG TÊN (@MENTION) -------------------- */
router.get('/conversations/:id/members', wrap(async req => {
  const conversationId = req.params.id;
  await customerOfConversation(req, conversationId, 'view');

  // 1. Lấy danh sách thành viên từng gửi tin trong hội thoại này từ cơ sở dữ liệu
  const { rows: msgMembers } = await pool.query(`
    SELECT DISTINCT sender_id as id, sender_name as name
    FROM zalo_messages
    WHERE conversation_id = $1 AND sender_type = 'customer' AND sender_name IS NOT NULL AND sender_name != ''
    ORDER BY sender_name ASC
  `, [conversationId]);

  const members = [...msgMembers];

  // 2. Nếu là nhóm và tài khoản Zalo đang live, nạp thêm danh sách thành viên đầy đủ từ Zalo
  const { rows: convRows } = await pool.query(`
    SELECT c.zalo_account_id, cust.zalo_user_id, cust.is_group
    FROM zalo_conversations c
    JOIN zalo_customers cust ON cust.id = c.customer_id
    WHERE c.id = $1
  `, [conversationId]);

  if (convRows.length && convRows[0].is_group) {
    try {
      const liveMembers = await zaloService.getGroupMembers(convRows[0].zalo_account_id, convRows[0].zalo_user_id);
      for (const lm of liveMembers) {
        if (!members.some(m => m.id === lm.id || m.name === lm.name)) {
          members.push(lm);
        }
      }
    } catch (e) {
      console.warn('[Get Group Members live error]', e.message);
    }
  }

  return members;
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
const TECH_DOC_TYPES = {
  datasheet: { col: 'doc_datasheet', label: 'Datasheet thông số kỹ thuật', icon: '📄', ext: 'pdf', name: 'Datasheet' },
  cocq:      { col: 'doc_cocq',      label: 'Hồ sơ CO/CQ chính hãng',     icon: '📜', ext: 'pdf', name: 'CO_CQ' },
  manual:    { col: 'doc_manual',    label: 'Hướng dẫn sử dụng (HDSD)',   icon: '📖', ext: 'pdf', name: 'HDSD' },
  catalog:   { col: 'doc_catalog',   label: 'Catalog / Brochure',          icon: '📑', ext: 'pdf', name: 'Catalog' },
  image:     { col: 'image_url',     label: 'Hình ảnh sản phẩm',           icon: '🖼️', ext: 'jpg', name: 'Anh' }
};

/** Link Google Drive dạng xem (…/file/d/ID/view) → link tải trực tiếp để gửi được file thật qua Zalo */
function directDocUrl(url) {
  const u = String(url || '').trim();
  const m = u.match(/drive\.google\.com\/file\/d\/([\w-]+)/) || u.match(/drive\.google\.com\/(?:open|uc)\?(?:[^#]*&)?id=([\w-]+)/);
  return m ? `https://drive.google.com/uc?export=download&id=${m[1]}` : u;
}

router.get('/products/technical-docs/categories', wrap(async () => {
  const { rows } = await pool.query(`
    SELECT category, COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE COALESCE(doc_datasheet,'') <> '' OR COALESCE(doc_cocq,'') <> '' OR COALESCE(doc_manual,'') <> '' OR COALESCE(doc_catalog,'') <> '')::int AS with_docs
    FROM products WHERE COALESCE(category, '') <> ''
    GROUP BY category ORDER BY with_docs DESC, category ASC LIMIT 30
  `);
  return rows;
}));

router.get('/products/technical-docs', wrap(async req => {
  const terms = String(req.query?.search || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  const category = String(req.query?.category || '').trim();
  const onlyDocs = req.query?.onlyDocs === '1';
  const limit = 30;
  const offset = Math.max(0, parseInt(req.query?.offset, 10) || 0);
  let sql = `
    SELECT id, product_name, sku, category, doc_cocq, doc_datasheet, doc_catalog, doc_manual, image_url
    FROM products
    WHERE 1=1
  `;
  const params = [];
  for (const t of terms) {   // mọi từ khoá đều phải khớp (tên / SKU / danh mục)
    params.push(`%${t}%`);
    const i = params.length;
    sql += ` AND (LOWER(product_name) LIKE $${i} OR LOWER(COALESCE(sku, '')) LIKE $${i} OR LOWER(COALESCE(category, '')) LIKE $${i})`;
  }
  if (category && category !== 'all') {
    params.push(category);
    sql += ` AND category = $${params.length}`;
  }
  if (onlyDocs) {
    sql += ` AND (COALESCE(doc_datasheet,'') <> '' OR COALESCE(doc_cocq,'') <> '' OR COALESCE(doc_manual,'') <> '' OR COALESCE(doc_catalog,'') <> '')`;
  }
  params.push(limit + 1, offset);
  sql += ` ORDER BY product_name ASC LIMIT $${params.length - 1} OFFSET $${params.length}`;
  const res = await pool.query(sql, params);
  const hasMore = res.rows.length > limit;
  const rows = res.rows.slice(0, limit).map(p => ({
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
  return { items: rows, hasMore };
}));

router.post('/customers/:id/send-technical-doc', wrap(async req => {
  const customerId = req.params.id;
  await assertCustomer(req, customerId, 'chat');
  const { conversationId, productId, docType } = req.body || {};
  const customNote = String(req.body?.customNote || '').trim().slice(0, 500);
  if (!conversationId) throw new HttpError(400, 'Thiếu conversationId');
  await customerOfConversation(req, conversationId, 'chat');
  if (!productId) throw new HttpError(400, 'Thiếu productId');

  const pRes = await pool.query(
    'SELECT id, product_name, sku, category, doc_cocq, doc_datasheet, doc_catalog, doc_manual, image_url FROM products WHERE id = $1',
    [productId]
  );
  if (!pRes.rows.length) throw new HttpError(404, 'Sản phẩm không tồn tại trong hệ thống ERP');
  const product = pRes.rows[0];

  // "bundle" = gửi trọn bộ hồ sơ (Datasheet, CO/CQ, HDSD, Catalog) của sản phẩm
  const types = docType === 'bundle' ? ['datasheet', 'cocq', 'manual', 'catalog'] : [docType];
  const todo = [];
  for (const t of types) {
    const cfg = TECH_DOC_TYPES[t];
    if (!cfg) throw new HttpError(400, 'Loại tài liệu không hợp lệ (hỗ trợ: datasheet, cocq, manual, catalog, image, bundle)');
    const url = String(product[cfg.col] || '').trim();
    if (!url) {
      if (docType === 'bundle') continue;
      throw new HttpError(400, `Sản phẩm này chưa có ${cfg.label} trong hệ thống`);
    }
    todo.push({ t, cfg, url });
  }
  if (!todo.length) throw new HttpError(400, 'Sản phẩm này chưa có tài liệu nào trong hệ thống');

  const senderStaff = { id: req.staff.id, name: req.staff.name };
  let message = null;
  let first = true;
  for (const { t, cfg, url } of todo) {
    const isImage = t === 'image';
    const content = [
      `${cfg.icon} ${cfg.label.toUpperCase()}`,
      `🏷️ ${product.product_name}${product.sku ? ` (${product.sku})` : ''}`,
      `🔗 ${url.startsWith('/') ? `${req.protocol}://${req.get('host')}${url}` : url}`,
      first && customNote ? `\n💬 ${customNote}` : ''
    ].filter(Boolean).join('\n');
    first = false;
    // Gửi kèm tệp thật; nếu nguồn là trang web (không tải được file) thì Zalo chỉ gửi nội dung kèm đường link
    message = await zaloService.sendMessage({
      conversationId,
      senderStaff,
      content,
      messageType: isImage ? 'image' : 'file',
      attachmentUrl: directDocUrl(url),
      attachmentName: `${cfg.name}_${product.sku || product.id}.${cfg.ext}`,
      attachmentSize: null
    });
  }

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

const WP_MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', bmp: 'image/bmp',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', wav: 'audio/wav',
  pdf: 'application/pdf', zip: 'application/zip', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};
/** Xác định MIME theo tên/URL/kiểu tin Zalo (Workplace nhận diện ảnh/âm thanh theo MIME hoặc đuôi file) */
function guessMime(name, url, messageType) {
  const ext = String(name || url || '').split('?')[0].split('.').pop().toLowerCase();
  if (WP_MIME[ext]) return WP_MIME[ext];
  if (messageType === 'image') return 'image/jpeg';
  if (messageType === 'video') return 'video/mp4';
  if (messageType === 'audio' || messageType === 'voice') return 'audio/mpeg';
  return 'application/octet-stream';
}

/** Nhân viên có quyền gửi vào kênh Workplace này không (cùng luật với trang Workplace) */
async function assertWorkplaceChannelAccess(req, channelId) {
  const { rows } = await pool.query('SELECT id, name, is_private, is_announcement_only FROM workplace_channels WHERE id = $1', [channelId]);
  if (!rows.length) throw new HttpError(404, 'Kênh Workplace không tồn tại');
  const channel = rows[0];
  const isAdmin = req.staff.role === 'admin';
  if (isAdmin) return channel;
  if (channel.is_announcement_only) throw new HttpError(403, `Kênh "${channel.name}" chỉ dành cho thông báo của Ban Giám Đốc/Quản trị.`);
  const { rows: cnt } = await pool.query('SELECT COUNT(*)::int AS n FROM workplace_channel_members WHERE channel_id = $1', [channelId]);
  if (cnt[0].n > 0 || channel.is_private) {
    const { rows: mem } = await pool.query('SELECT 1 FROM workplace_channel_members WHERE channel_id = $1 AND user_id = $2', [channelId, req.staff.id]);
    if (!mem.length) throw new HttpError(403, 'Bạn không phải thành viên của kênh này nên không thể chia sẻ vào đó.');
  }
  return channel;
}

router.post('/messages/:id/share-to-workplace', wrap(async req => {
  const messageId = req.params.id;
  const { rows: msgRows } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [messageId]);
  if (!msgRows.length) throw new HttpError(404, 'Không tìm thấy tin nhắn Zalo');
  let msg = msgRows[0];

  const { rows: convRows } = await pool.query('SELECT * FROM zalo_conversations WHERE id = $1', [msg.conversation_id]);
  const conv = convRows[0];
  if (!conv) throw new HttpError(404, 'Không tìm thấy hội thoại');
  const { rows: custRows } = await pool.query('SELECT * FROM zalo_customers WHERE id = $1', [conv.customer_id]);
  const customer = custRows[0] || null;

  await assertCustomer(req, conv.customer_id, 'view');

  const channelId = parseInt(req.body?.channelId, 10);
  if (!channelId || isNaN(channelId)) throw new HttpError(400, 'Vui lòng chọn phòng ban / kênh Workplace hợp lệ');
  const channel = await assertWorkplaceChannelAccess(req, channelId);

  const note = String(req.body?.note || '').trim().slice(0, 1000);
  const priority = req.body?.priority === 'URGENT' ? 'URGENT' : 'NORMAL';

  // Media còn nằm ở CDN Zalo (link sẽ hết hạn) → lưu về hệ thống trước rồi mới chia sẻ
  if (msg.attachment_url && /^https?:\/\//i.test(msg.attachment_url) && !msg.is_synced) {
    await zaloService.archiveMediaLocally(msg.id, msg.attachment_url, msg.attachment_name).catch(() => null);
    const { rows: again } = await pool.query('SELECT * FROM zalo_messages WHERE id = $1', [messageId]);
    if (again.length) msg = again[0];
  }

  // Nội dung thuần văn bản (Workplace không render markdown)
  const when = msg.created_at ? new Date(msg.created_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : '';
  const lines = [
    '💬 CHIA SẺ TỪ ZALO KHÁCH HÀNG',
    `👤 Khách hàng: ${customer?.name || 'Khách Zalo'}${customer?.phone ? ` (${customer.phone})` : ''}`,
    `⏰ ${when}${msg.sender_name ? ` · ${msg.sender_name}` : ''}`
  ];
  if (note) lines.push('', `📌 Chỉ đạo / ghi chú từ ${req.staff.name}: ${note}`);
  const original = String(msg.content || '').trim();
  const placeholder = msg.attachment_url && /^\[(Tập tin|Hình ảnh|Ảnh)/i.test(original);
  if (original && !placeholder) lines.push('', '📝 Nội dung:', original);

  const attachments = [];
  if (msg.attachment_url) {
    const name = msg.attachment_name || (msg.message_type === 'image' ? 'Hinh-anh.jpg' : 'Tap-tin');
    attachments.push({
      name,
      url: msg.attachment_url,
      size: Number(msg.attachment_size) || 0,
      type: guessMime(name, msg.attachment_url, msg.message_type)
    });
  }
  const mime0 = attachments[0]?.type || '';
  const wpMsgType = mime0.startsWith('image/') ? 'IMAGE' : (mime0.startsWith('audio/') ? 'AUDIO' : (attachments.length ? 'FILE' : 'TEXT'));

  const insertRes = await pool.query(`
    INSERT INTO workplace_messages (
      channel_id, sender_id, sender_name, sender_role, content, attachments, priority, message_type, created_at, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
    RETURNING *
  `, [
    channelId,
    Number.isInteger(Number(req.staff.id)) ? Number(req.staff.id) : null,
    `${req.staff.name} (Zalo CRM)`,
    req.staff.role === 'admin' ? 'ADMIN' : 'SALE',
    lines.join('\n'),
    JSON.stringify(attachments),
    priority,
    wpMsgType
  ]);
  const wpMessage = insertRes.rows[0];

  await pool.query(`
    UPDATE zalo_messages
    SET workplace_shared_at = NOW(), workplace_channel_id = $1, workplace_msg_id = $2
    WHERE id = $3
  `, [channelId, wpMessage.id, messageId]);

  // Làm mới bộ nhớ đệm tin nhắn của Workplace (nếu không, bài chia sẻ sẽ không hiện cho tới khi cache hết hạn)
  try { require('./workplace.route').bumpConversationVersion(channelId, null, req.staff.id); } catch (e) { /* ignore */ }

  // Thông báo trong app + SSE + Web Push cho thành viên kênh (giống đăng bài trực tiếp trên Workplace)
  try {
    const notificationService = require('../services/notification.service');
    const { rows: memberRows } = await pool.query('SELECT user_id FROM workplace_channel_members WHERE channel_id = $1', [channelId]);
    let targets;
    if (memberRows.length) targets = memberRows.map(r => r.user_id);
    else targets = (await pool.query('SELECT id FROM users WHERE is_active IS NOT FALSE')).rows.map(r => r.id);
    targets = targets.filter(uid => uid !== req.staff.id);
    const title = `💬 [${channel.name}] ${req.staff.name} (Zalo CRM)`;
    const body = `Khách ${customer?.name || 'Zalo'}: ${(original && !placeholder ? original : (attachments[0]?.name || 'tệp đính kèm')).slice(0, 80)}`;
    notificationService.createNotification({
      type: 'MESSAGE', title, body,
      link: `#workplace?channel_id=${channelId}`,
      sender_id: req.staff.id, sender_name: `${req.staff.name} (Zalo CRM)`,
      target_user_ids: targets, target_roles: [],
      data: { message_id: wpMessage.id, channel_id: channelId }
    }).catch(() => {});
    notificationService.broadcastToUsers(targets, 'workplace_message', {
      message: wpMessage, channel_id: channelId, sender_id: req.staff.id, sender_name: `${req.staff.name} (Zalo CRM)`
    });
    try {
      require('../services/push.service').sendPushToUsers(targets, {
        title, body, url: `/dashboard.html#workplace?channel_id=${channelId}`, tag: `wp-chan-${channelId}`
      }, req.staff.id).catch(() => {});
    } catch (e) { /* ignore */ }
  } catch (notifyErr) {
    console.warn('[Zalo CRM] Không thể phát tín hiệu Workplace realtime:', notifyErr.message);
  }

  audit(req, 'SHARE_TO_WORKPLACE', 'message', messageId, `Kênh: ${channel.name} (#${channelId})`);

  return { success: true, channelName: channel.name, workplaceMessageId: wpMessage.id };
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

  sql += ` AND COALESCE(m.is_recalled, false) = false AND COALESCE(m.message_type, 'TEXT') NOT IN ('CALL', 'ORDER_CARD', 'PRINT_SLIP')`;

  const q = String(req.query?.q || '').trim().slice(0, 80);
  if (q) {
    params.push(`%${q}%`);
    sql += ` AND (m.content ILIKE $${params.length} OR m.sender_name ILIKE $${params.length} OR m.attachments::text ILIKE $${params.length})`;
  }
  if (req.query?.hasFile === '1') {
    sql += ` AND jsonb_array_length(COALESCE(m.attachments, '[]'::jsonb)) > 0`;
  }

  sql += ` ORDER BY m.created_at DESC LIMIT 40`;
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

  // Chỉ được chuyển tiếp tin của kênh công khai hoặc kênh mình là thành viên (tránh lộ nội dung kênh riêng tư)
  if (req.staff.role !== 'admin') {
    const { rows: chRows } = await pool.query('SELECT is_private FROM workplace_channels WHERE id = $1', [wp.channel_id]);
    if (chRows[0]?.is_private) {
      const { rows: mem } = await pool.query('SELECT 1 FROM workplace_channel_members WHERE channel_id = $1 AND user_id = $2', [wp.channel_id, req.staff.id]);
      if (!mem.length) throw new HttpError(403, 'Bạn không có quyền với kênh Workplace này.');
    }
  }

  const atts = (Array.isArray(wp.attachments) ? wp.attachments : (() => { try { return JSON.parse(wp.attachments || '[]'); } catch { return []; } })())
    .filter(a => a && a.url && a.type !== 'order_card' && a.type !== 'print_slip');

  const isImg = a => /^image\//i.test(a.type || '') || /\.(jpg|jpeg|png|webp|gif|bmp|heic)(\?.*)?$/i.test(a.name || a.url || '');
  let fullContent = '';
  if (typeof req.body?.customNote === 'string' && req.body.customNote.trim()) {
    fullContent = req.body.customNote.trim();
  } else if (wp.content) {
    const prefix = req.body?.hideChannelPrefix ? '' : `🏢 [TÀI LIỆU/THÔNG TIN TỪ NỘI BỘ SUNGO - ${wp.channel_name}]\n`;
    const body = String(wp.content || '').replace(/\*\*/g, '').trim();
    fullContent = (prefix + body).trim();
  }
  const senderStaff = { id: req.staff.id, name: req.staff.name };

  // Tin đầu tiên: văn bản + tệp đầu tiên; các tệp còn lại gửi lần lượt (hàng đợi chống khoá Zalo tự giãn cách)
  const first = atts[0] || null;
  let message = await zaloService.sendMessage({
    conversationId,
    senderStaff,
    content: fullContent,
    messageType: first ? (isImg(first) ? 'image' : 'file') : 'text',
    attachmentUrl: first ? first.url : null,
    attachmentName: first ? (first.name || 'Tai-lieu') : null,
    attachmentSize: first ? (first.size || 0) : null
  });
  for (const extra of atts.slice(1, 10)) {
    message = await zaloService.sendMessage({
      conversationId,
      senderStaff,
      content: '',
      messageType: isImg(extra) ? 'image' : 'file',
      attachmentUrl: extra.url,
      attachmentName: extra.name || 'Tai-lieu',
      attachmentSize: extra.size || 0
    });
  }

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
             (SELECT e.full_name FROM employees e WHERE e.id = o.employee_id) as salesperson_name,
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
    `, erpCustId ? [erpCustId, phone || null, phone10 || null] : [null, phone || null, phone10 || null]);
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

router.post('/tags', requireRole(['admin', 'accountant', 'sales']), wrap(req => {
  const name = V.str(req.body?.name, 'Tên nhãn', { min: 1, max: 30 });
  return customerService.createTag(name, V.color(req.body?.color) || '#4f46e5', V.color(req.body?.bg_color) || '#e0e7ff');
}));

/* =============================== DEBTS =================================== */
/** Sổ công nợ lấy trực tiếp từ sổ nợ ERP (cùng công thức với module Sổ nợ), kèm cảnh báo quá hạn / sắp đến hạn */
const DEBT_DUE_DAYS = 3;        // công ty không bán nợ: nợ trong 3 ngày đầu = sắp đến hạn, quá 3 ngày = quá hạn cần đòi gấp
router.get('/debts/erp-book', wrap(async req => {
  const acc = await scopeAccount(req);
  if (acc === null) return { summary: { total: 0, total_count: 0, overdue: 0, overdue_count: 0, due_soon: 0, due_soon_count: 0 }, items: [] };
  const privileged = ['admin', 'accountant'].includes(req.staff.role);

  // Giới hạn phạm vi theo quyền: nhân viên chỉ thấy khách của các tài khoản Zalo được cấp
  let restrictAccounts = null;
  if (acc) restrictAccounts = [acc];
  else if (!privileged) restrictAccounts = req.staff.role === 'admin' ? null : [...(await zaloAccessMap(req.staff)).keys()];

  const { rows } = await pool.query(`
    WITH po AS (
      SELECT customer_id, COALESCE(SUM(total_amount),0) AS total_orders, COALESCE(SUM(paid_amount),0) AS total_order_paid,
             MIN(created_at) as oldest_order_date
      FROM orders
      WHERE (status IN ('SHIPPING_CMD','PACKED','SHIPPED','COMPLETED') OR dispatched_at IS NOT NULL)
        AND status NOT IN ('CANCELLED','RETURNED') AND customer_id IS NOT NULL
      GROUP BY customer_id
    ), ptx AS (
      SELECT customer_id,
             COALESCE(SUM(CASE WHEN transaction_type='RECEIVE' THEN amount ELSE 0 END),0) AS total_received,
             COALESCE(SUM(CASE WHEN transaction_type='PAY' THEN amount ELSE 0 END),0) AS total_paid_out,
             MIN(created_at) as oldest_tx_date,
             (ARRAY_AGG(reminder_date ORDER BY reminder_date DESC NULLS LAST))[1] AS reminder_date
      FROM debt_transactions WHERE customer_id IS NOT NULL GROUP BY customer_id
    ), zl AS (
      SELECT DISTINCT ON (zc.erp_customer_id)
             zc.erp_customer_id, zc.id AS zalo_customer_id, cv.id AS conversation_id, zc.zalo_account_id, za.name AS zalo_account_name
      FROM zalo_customers zc
      JOIN zalo_conversations cv ON cv.customer_id = zc.id
      LEFT JOIN zalo_accounts za ON za.id = zc.zalo_account_id
      WHERE zc.erp_customer_id IS NOT NULL
        AND ($1::text[] IS NULL OR zc.zalo_account_id = ANY($1::text[]))
      ORDER BY zc.erp_customer_id, COALESCE(zc.is_group, FALSE) ASC, zc.last_message_at DESC NULLS LAST
    )
    SELECT c.id, c.customer_code, COALESCE(NULLIF(c.full_name,''), NULLIF(c.name,''), 'Khách Hàng') AS name, c.phone,
           COALESCE(po.total_orders,0) AS total_orders, COALESCE(po.total_order_paid,0) AS total_order_paid,
           COALESCE(ptx.total_received,0) AS total_received, COALESCE(ptx.total_paid_out,0) AS total_paid_out,
           po.oldest_order_date, ptx.oldest_tx_date, ptx.reminder_date, zl.zalo_customer_id, zl.conversation_id, zl.zalo_account_name
    FROM customers c
    LEFT JOIN po ON po.customer_id = c.id
    LEFT JOIN ptx ON ptx.customer_id = c.id
    LEFT JOIN zl ON zl.erp_customer_id = c.id
    WHERE ($1::text[] IS NULL OR zl.zalo_customer_id IS NOT NULL)
  `, [restrictAccounts]);

  const debtors = [];
  for (const r of rows) {
    const orders = Number(r.total_orders), received = Number(r.total_received), paidOut = Number(r.total_paid_out), orderPaid = Number(r.total_order_paid);
    const net = Math.round((orders + paidOut) - (received + Math.max(0, orderPaid - received)));
    if (net > 0) debtors.push({ r, net });
  }

  // Tuổi nợ: bù trừ FIFO ảo (tiền khách trả gạch vào đơn cũ nhất trước) → đơn/phiếu cũ nhất còn nợ quyết định tuổi nợ
  const ageByCust = new Map();
  if (debtors.length) {
    const ids = debtors.map(d => d.r.id);
    const { rows: ords } = await pool.query(`
      SELECT id, customer_id, created_at, total_amount, paid_amount FROM orders
      WHERE customer_id = ANY($1::int[])
        AND (status IN ('SHIPPING_CMD','PACKED','SHIPPED','COMPLETED') OR dispatched_at IS NOT NULL)
        AND status NOT IN ('CANCELLED','RETURNED')
      ORDER BY customer_id, created_at ASC, id ASC`, [ids]);

    const { rows: txs } = await pool.query(`
      SELECT id, customer_id, created_at, amount AS total_amount, 0 AS paid_amount, code, notes
      FROM debt_transactions
      WHERE customer_id = ANY($1::int[]) AND transaction_type = 'PAY'
      ORDER BY customer_id, created_at ASC, id ASC`, [ids]);

    const byCust = new Map();
    for (const o of ords) {
      if (!byCust.has(o.customer_id)) byCust.set(o.customer_id, []);
      byCust.get(o.customer_id).push({
        id: 'ord_' + o.id,
        raw_id: o.id,
        created_at: o.created_at,
        total_amount: o.total_amount,
        paid_amount: o.paid_amount,
        is_tx: false
      });
    }
    for (const t of txs) {
      if (!byCust.has(t.customer_id)) byCust.set(t.customer_id, []);
      byCust.get(t.customer_id).push({
        id: 'tx_' + t.id,
        raw_id: t.id,
        created_at: t.created_at,
        total_amount: t.total_amount,
        paid_amount: 0,
        notes: t.notes,
        code: t.code,
        is_tx: true
      });
    }

    for (const d of debtors) {
      const list = (byCust.get(d.r.id) || []).sort((a, b) => new Date(a.created_at) - new Date(b.created_at) || String(a.id).localeCompare(String(b.id)));
      const settled = Math.max(Number(d.r.total_order_paid) || 0, Number(d.r.total_received) || 0);
      const fifo = erpSyncService.allocateFifo(list, settled);
      let n = 0, oldest = null, ordCount = 0, txCount = 0;
      for (const item of list) {
        if ((fifo.get(item.id)?.remaining || 0) > 0) {
          n++;
          if (item.is_tx) txCount++; else ordCount++;
          if (!oldest) oldest = item.created_at;
        }
      }
      ageByCust.set(d.r.id, { n, oldest, ordCount, txCount });
    }
  }

  const today = new Date(); today.setHours(0, 0, 0, 0);
  const DAY = 86400000;
  const items = debtors.map(({ r, net }) => {
    const ag = ageByCust.get(r.id) || { n: 0, oldest: null, ordCount: 0, txCount: 0 };
    const oldestDate = ag.oldest || r.oldest_tx_date || r.oldest_order_date;
    const days = oldestDate ? Math.max(0, Math.floor((Date.now() - new Date(oldestDate).getTime()) / DAY)) : 0;
    let bucket, reason;
    if (days > DEBT_DUE_DAYS) { bucket = 'overdue'; reason = `Nợ ${days} ngày · quá ${days - DEBT_DUE_DAYS} ngày`; }
    else { bucket = 'due_soon'; const left = DEBT_DUE_DAYS - days; reason = left === 0 ? `Nợ ${days} ngày · hết hạn hôm nay` : `Nợ ${days} ngày · còn ${left} ngày`; }

    let unpaidOrdersLabel = '-';
    if (ag.ordCount > 0 && ag.txCount > 0) unpaidOrdersLabel = `${ag.ordCount} đơn + ${ag.txCount} phiếu nợ`;
    else if (ag.ordCount > 0) unpaidOrdersLabel = `${ag.ordCount}`;
    else if (ag.txCount > 0) unpaidOrdersLabel = `${ag.txCount} phiếu nợ (đầu kỳ)`;

    return {
      erp_customer_id: r.id, code: r.customer_code || `KH${r.id}`, name: r.name, phone: r.phone || '',
      net, unpaid_orders: unpaidOrdersLabel, oldest_days: days, bucket, reason,
      zalo_customer_id: r.zalo_customer_id || null, conversation_id: r.conversation_id || null, zalo_account_name: r.zalo_account_name || ''
    };
  }).sort((a, b) => ({ overdue: 0, due_soon: 1, ok: 2 }[a.bucket] - { overdue: 0, due_soon: 1, ok: 2 }[b.bucket]) || b.net - a.net);

  const sum = (f) => items.filter(f).reduce((t, i) => t + i.net, 0);
  return {
    summary: {
      total: sum(() => true), total_count: items.length,
      overdue: sum(i => i.bucket === 'overdue'), overdue_count: items.filter(i => i.bucket === 'overdue').length,
      due_soon: sum(i => i.bucket === 'due_soon'), due_soon_count: items.filter(i => i.bucket === 'due_soon').length
    },
    rules: { due_days: DEBT_DUE_DAYS },
    items
  };
}));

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
    bank_info: V.str(b.bank_info, 'Thông tin ngân hàng', { min: 5, max: 200 }),
    reminder_zalo_account_id: b.reminder_zalo_account_id ? V.id(b.reminder_zalo_account_id) : null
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

/** Ảnh giao hàng do kho tải lên → bản nhẹ (≤1280px, ~100-200KB) gửi khách qua Zalo; cache để lần sau gửi lại không nén lại */
const lightProofCache = new Map();
function proofUrlsOf(raw) {
  let arr = raw;
  if (typeof arr === 'string') { try { arr = JSON.parse(arr); } catch (e) { arr = []; } }
  if (!Array.isArray(arr)) return [];
  return arr.map(p => (typeof p === 'string' ? p : p && p.url)).filter(u => typeof u === 'string' && u);
}
async function makeLightProof(url) {
  if (lightProofCache.has(url)) return lightProofCache.get(url);
  let buf;
  if (/^https:\/\/storage\.googleapis\.com\//i.test(url)) {
    const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error('Không tải được ảnh giao hàng');
    buf = Buffer.from(await r.arrayBuffer());
  } else if (url.startsWith('/uploads/')) {
    const fsx = require('fs'), pathx = require('path');
    const local = pathx.resolve(__dirname, '../public', url.replace(/^\//, ''));
    if (!local.startsWith(pathx.resolve(__dirname, '../public')) || !fsx.existsSync(local)) throw new Error('Không tìm thấy ảnh giao hàng');
    buf = fsx.readFileSync(local);
  } else {
    throw new Error('Nguồn ảnh giao hàng không được hỗ trợ');
  }
  const sharp = require('sharp');
  const light = await sharp(buf, { failOnError: false }).rotate()
    .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 70, mozjpeg: true }).toBuffer();
  const up = await googleDriveService.uploadFile({ buffer: light, originalname: `giao_hang_${Date.now()}.jpg`, mimetype: 'image/jpeg', subfolder: 'zalo/delivery' });
  if (!up?.url) throw new Error('Không lưu được ảnh nhẹ');
  const out = { url: up.url, size: up.size || light.length };
  lightProofCache.set(url, out);
  if (lightProofCache.size > 200) lightProofCache.delete(lightProofCache.keys().next().value);
  return out;
}

router.post('/customers/:id/send-delivery-photos', rateLimiter({ name: 'delivery-photos', max: 20 }), wrap(async req => {
  const customerId = req.params.id;
  await assertCustomer(req, customerId, 'chat');
  const { conversationId } = req.body || {};
  const orderId = parseInt(req.body?.orderId, 10);
  if (!conversationId) throw new HttpError(400, 'Thiếu conversationId');
  if (!orderId) throw new HttpError(400, 'Thiếu mã đơn hàng');
  await customerOfConversation(req, conversationId, 'chat');

  const { rows } = await pool.query('SELECT order_code, delivery_proofs FROM orders WHERE id = $1', [orderId]);
  if (!rows.length) throw new HttpError(404, 'Không tìm thấy đơn hàng');
  const urls = proofUrlsOf(rows[0].delivery_proofs).slice(-6); // tối đa 6 ảnh mới nhất
  if (!urls.length) throw new HttpError(400, `Đơn ${rows[0].order_code} chưa có ảnh giao hàng do kho tải lên.`);

  const senderStaff = { id: req.staff.id, name: req.staff.name };
  let sent = 0, last = null;
  for (let i = 0; i < urls.length; i++) {
    const light = await makeLightProof(urls[i]);
    last = await zaloService.sendMessage({
      conversationId,
      senderStaff,
      content: i === 0 ? `📦 Hình ảnh giao hàng đơn ${rows[0].order_code}` : '',
      messageType: 'image',
      attachmentUrl: light.url,
      attachmentName: `giao_hang_${rows[0].order_code}_${i + 1}.jpg`,
      attachmentSize: light.size
    });
    sent++;
  }
  audit(req, 'SEND_DELIVERY_PHOTOS', 'order', String(orderId), `${sent} ảnh giao hàng ${rows[0].order_code}`);
  return { sent, message: last };
}));

/* -------- NHẬT KÝ CHĂM SÓC KHÁCH HÀNG (dùng chung bảng customer_logs với module CRM của ERP) -------- */
const CARE_STATUSES = ['PENDING', 'PROCESSING', 'RESOLVED', 'NOTE'];
async function erpIdOfZaloCustomer(req, customerId, level) {
  await assertCustomer(req, customerId, level);
  const { rows } = await pool.query('SELECT erp_customer_id FROM zalo_customers WHERE id = $1', [customerId]);
  if (!rows.length) throw new HttpError(404, 'Không tìm thấy khách hàng Zalo.');
  return rows[0].erp_customer_id || null;
}

router.get('/customers/:id/care-logs', wrap(async req => {
  const erpId = await erpIdOfZaloCustomer(req, req.params.id);
  if (!erpId) return { linked: false, items: [], open: 0 };
  const { rows } = await pool.query(
    `SELECT id, note, COALESCE(status, 'NOTE') AS status, handler, created_at, updated_at
     FROM customer_logs WHERE customer_id = $1
     ORDER BY (CASE WHEN COALESCE(status,'NOTE') IN ('PENDING','PROCESSING') THEN 0 ELSE 1 END), created_at DESC, id DESC LIMIT 60`,
    [erpId]
  );
  return { linked: true, items: rows, open: rows.filter(r => r.status === 'PENDING' || r.status === 'PROCESSING').length };
}));

router.post('/customers/:id/care-logs', wrap(async req => {
  const erpId = await erpIdOfZaloCustomer(req, req.params.id, 'chat');
  if (!erpId) throw new HttpError(400, 'Khách chưa liên kết ERP nên chưa thể ghi nhật ký chăm sóc.');
  const note = V.str(req.body?.note, 'Nội dung', { min: 1, max: 2000 });
  const status = V.oneOf(String(req.body?.status || 'NOTE').toUpperCase(), CARE_STATUSES, 'NOTE');
  const { rows } = await pool.query(
    'INSERT INTO customer_logs (customer_id, note, status, handler) VALUES ($1, $2, $3, $4) RETURNING id, note, status, handler, created_at, updated_at',
    [erpId, note, status, req.staff.name || req.staff.username || '']
  );
  audit(req, 'ADD_CARE_LOG', 'customer', String(req.params.id), `${status}: ${note.slice(0, 80)}`);
  return rows[0];
}));

router.put('/customers/:id/care-logs/:logId/status', wrap(async req => {
  const erpId = await erpIdOfZaloCustomer(req, req.params.id, 'chat');
  if (!erpId) throw new HttpError(400, 'Khách chưa liên kết ERP.');
  const logId = parseInt(req.params.logId, 10);
  if (!logId) throw new HttpError(400, 'Mã nhật ký không hợp lệ.');
  const status = V.oneOf(String(req.body?.status || '').toUpperCase(), CARE_STATUSES, 'RESOLVED');
  const r = await pool.query(
    "UPDATE customer_logs SET status = $1, handler = COALESCE(NULLIF($2, ''), handler), updated_at = NOW() WHERE id = $3 AND customer_id = $4",
    [status, req.staff.name || '', logId, erpId]
  );
  if (!r.rowCount) throw new HttpError(404, 'Không tìm thấy nhật ký.');
  audit(req, 'UPDATE_CARE_LOG', 'customer', String(req.params.id), `#${logId} → ${status}`);
  return { status };
}));

/** Dữ liệu bảng đối chiếu (chỉ đơn/phiếu còn nợ, đã bù trừ FIFO) để dựng ảnh gửi khách — chỉ đọc */
router.get('/customers/:id/debt-statement-data', wrap(async req => {
  const customerId = req.params.id;
  await assertCustomer(req, customerId, 'chat');
  const { rows } = await pool.query('SELECT erp_customer_id FROM zalo_customers WHERE id = $1', [customerId]);
  if (!rows.length) throw new HttpError(404, 'Không tìm thấy khách hàng Zalo.');
  if (!rows[0].erp_customer_id) throw new HttpError(400, 'Khách chưa liên kết ERP nên chưa có sổ công nợ để đối chiếu.');
  const erp = await erpSyncService.getErpCustomerDetails(rows[0].erp_customer_id);
  if (!erp) throw new HttpError(404, 'Không tìm thấy khách hàng trong ERP.');

  const unpaid = (erp.orders || []).filter(o => !o.is_paid && o.remaining_amount > 0)
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at) || String(a.id).localeCompare(String(b.id)));
  if (!unpaid.length) throw new HttpError(400, 'Khách hiện không còn khoản nợ nào chưa thanh toán.');

  const orderIds = unpaid.filter(o => !o.is_tx).map(o => o.raw_id || o.id);
  let itemRows = [];
  if (orderIds.length) {
    const res = await pool.query(`
      SELECT oi.order_id, COALESCE(NULLIF(oi.product_name, ''), p.product_name, 'Sản phẩm / Thiết bị') AS product_name,
             COALESCE(p.unit, 'Bộ') AS unit, COALESCE(oi.quantity, 1) AS quantity, COALESCE(oi.price, 0) AS price,
             COALESCE(oi.total, (COALESCE(oi.quantity, 1) * COALESCE(oi.price, 0))) AS total
      FROM order_items oi LEFT JOIN products p ON oi.product_id = p.id
      WHERE oi.order_id = ANY($1::int[]) ORDER BY oi.order_id, oi.id`, [orderIds]);
    itemRows = res.rows;
  }

  const byOrder = new Map();
  for (const it of itemRows) {
    if (!byOrder.has(it.order_id)) byOrder.set(it.order_id, []);
    byOrder.get(it.order_id).push({
      product_name: it.product_name,
      unit: it.unit,
      quantity: Number(it.quantity) || 1,
      price: Math.round(Number(it.price) || 0),
      total: Math.round(Number(it.total) || 0)
    });
  }

  return {
    customer: { name: erp.customer.name, code: erp.customer.customer_code, phone: erp.customer.phone },
    orders: unpaid.map(o => {
      const items = o.is_tx
        ? [{ product_name: o.notes || 'Dư nợ đầu kỳ / Phiếu nợ', unit: 'Khoản', quantity: 1, price: o.total_amount, total: o.total_amount }]
        : (byOrder.get(o.raw_id || o.id) || []);
      return {
        order_code: o.order_code,
        created_at: o.created_at,
        total_amount: o.total_amount,
        paid_amount: o.paid_amount,
        remaining_amount: o.remaining_amount,
        days: o.days_overdue,
        items
      };
    }),
    total_remaining: unpaid.reduce((t, o) => t + o.remaining_amount, 0)
  };
}));

/** Bảng đối chiếu công nợ gần nhất gửi khách qua Zalo (chỉ đọc dữ liệu ERP, không sửa gì) */
router.post('/customers/:id/send-debt-statement', rateLimiter({ name: 'debt-statement', max: 20 }), wrap(async req => {
  const customerId = req.params.id;
  await assertCustomer(req, customerId, 'chat');
  const { conversationId } = req.body || {};
  const preview = req.body?.preview === true;
  if (!conversationId) throw new HttpError(400, 'Thiếu conversationId');
  await customerOfConversation(req, conversationId, 'chat');

  const { rows } = await pool.query('SELECT id, name, erp_customer_id FROM zalo_customers WHERE id = $1', [customerId]);
  if (!rows.length) throw new HttpError(404, 'Không tìm thấy khách hàng Zalo.');
  if (!rows[0].erp_customer_id) throw new HttpError(400, 'Khách chưa liên kết ERP nên chưa có sổ công nợ để đối chiếu.');
  const erp = await erpSyncService.getErpCustomerDetails(rows[0].erp_customer_id);
  if (!erp) throw new HttpError(404, 'Không tìm thấy khách hàng trong ERP.');

  const fmtMoney = n => Math.round(Number(n) || 0).toLocaleString('vi-VN') + 'đ';
  const fmtDate = d => { const x = new Date(d); return isNaN(x) ? '' : `${String(x.getDate()).padStart(2, '0')}/${String(x.getMonth() + 1).padStart(2, '0')}/${x.getFullYear()}`; };
  const unpaid = (erp.orders || []).filter(o => !o.is_paid && o.remaining_amount > 0);
  if (!unpaid.length) throw new HttpError(400, 'Khách hiện không còn khoản nợ nào chưa thanh toán.');
  const total = unpaid.reduce((s, o) => s + o.remaining_amount, 0);
  const MAXN = 10;
  const shown = unpaid.slice(0, MAXN);
  const st = (await debtService.getSettings()) || {};

  const lines = [
    '📋 ĐỐI CHIẾU CÔNG NỢ',
    `Kính gửi ${erp.customer.name},`,
    'SUNGO xin gửi bảng đối chiếu công nợ gần nhất:',
    '',
    ...shown.map(o => `• ${fmtDate(o.created_at)} · ${o.order_code}: còn ${fmtMoney(o.remaining_amount)}` + (o.paid_amount > 0 ? ` (giá trị ${o.is_tx ? 'khoản nợ' : 'đơn'} ${fmtMoney(o.total_amount)})` : '')),
    unpaid.length > MAXN ? `… và ${unpaid.length - MAXN} khoản khác` : '',
    '',
    `💰 TỔNG CÒN NỢ: ${fmtMoney(total)} (${unpaid.length} ${unpaid.every(x => x.is_tx) ? 'khoản nợ' : 'đơn hàng / khoản nợ'})`,
    String(st.bank_info || '').trim() ? `\n🏦 Thông tin chuyển khoản:\n${String(st.bank_info).trim()}` : '',
    '\nAnh/chị vui lòng kiểm tra và phản hồi giúp em nếu có chênh lệch. Cảm ơn anh/chị!'
  ].filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n');

  if (preview) return { content: lines, orders: unpaid.length, total };
  const message = await zaloService.sendMessage({
    conversationId,
    senderStaff: { id: req.staff.id, name: req.staff.name },
    content: lines,
    messageType: 'text'
  });
  audit(req, 'SEND_DEBT_STATEMENT', 'customer', String(customerId), `Đối chiếu công nợ ${unpaid.length} đơn, ${total}đ`);
  return { message, orders: unpaid.length, total };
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
