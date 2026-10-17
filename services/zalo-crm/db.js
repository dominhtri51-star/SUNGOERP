const pool = require('../../config/database');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { CONFIG } = require('./config');
const { decryptData, encryptData } = require('./crypto-service');

/**
 * Zalo CRM PostgreSQL Database Adapter & Schema Initializer
 */

// Helper: Async query
async function query(sql, params = []) {
  return pool.query(sql, params);
}

async function get(sql, params = []) {
  const res = await pool.query(sql, params);
  return res.rows[0] || null;
}

async function all(sql, params = []) {
  const res = await pool.query(sql, params);
  return res.rows;
}

async function run(sql, params = []) {
  const res = await pool.query(sql, params);
  return { rowCount: res.rowCount, rows: res.rows };
}

const db = {
  query,
  get,
  all,
  run,
  pool
};

async function initDatabase() {
  console.log('🔄 [Zalo CRM] Khởi tạo bảng PostgreSQL...');

  // 1. Zalo Accounts (với phân tán lock cho Cloud Run)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS zalo_accounts (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      phone VARCHAR(32),
      avatar TEXT,
      status VARCHAR(32) DEFAULT 'disconnected',
      qr_code TEXT,
      session_data TEXT,
      zalo_uid VARCHAR(64),
      last_error TEXT,
      locked_by VARCHAR(128),
      locked_at TIMESTAMPTZ,
      heartbeat_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  // 2. Staff Zalo Access (Liên kết với bảng users của ERP)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS zalo_staff_access (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      zalo_account_id VARCHAR(64) NOT NULL REFERENCES zalo_accounts(id) ON DELETE CASCADE,
      level VARCHAR(16) NOT NULL CHECK (level IN ('owner', 'chat', 'view')),
      granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (user_id, zalo_account_id)
    );
    DROP INDEX IF EXISTS idx_zalo_access_one_owner;
  `);

  // 3. Tags
  await pool.query(`
    CREATE TABLE IF NOT EXISTS zalo_tags (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      color VARCHAR(32) DEFAULT '#3b82f6',
      bg_color VARCHAR(32) DEFAULT '#dbeafe',
      description TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  // 4. Customers
  await pool.query(`
    CREATE TABLE IF NOT EXISTS zalo_customers (
      id VARCHAR(64) PRIMARY KEY,
      zalo_account_id VARCHAR(64) NOT NULL REFERENCES zalo_accounts(id) ON DELETE CASCADE,
      zalo_user_id VARCHAR(64),
      name VARCHAR(255) NOT NULL,
      phone VARCHAR(32),
      avatar TEXT,
      notes TEXT,
      unread_count INTEGER DEFAULT 0,
      last_message_at TIMESTAMPTZ DEFAULT NOW(),
      assigned_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      erp_customer_id INTEGER,
      erp_customer_code VARCHAR(64),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_zalo_customers_acc_user ON zalo_customers(zalo_account_id, zalo_user_id);
    CREATE INDEX IF NOT EXISTS idx_zalo_customers_acc_lastmsg ON zalo_customers(zalo_account_id, last_message_at DESC);
    CREATE INDEX IF NOT EXISTS idx_zalo_customers_erp_id ON zalo_customers(erp_customer_id);
  `);

  // 5. Customer Tags
  await pool.query(`
    CREATE TABLE IF NOT EXISTS zalo_customer_tags (
      customer_id VARCHAR(64) NOT NULL REFERENCES zalo_customers(id) ON DELETE CASCADE,
      tag_id VARCHAR(64) NOT NULL REFERENCES zalo_tags(id) ON DELETE CASCADE,
      PRIMARY KEY (customer_id, tag_id)
    );
  `);

  // 6. Conversations
  await pool.query(`
    CREATE TABLE IF NOT EXISTS zalo_conversations (
      id VARCHAR(64) PRIMARY KEY,
      customer_id VARCHAR(64) UNIQUE NOT NULL REFERENCES zalo_customers(id) ON DELETE CASCADE,
      zalo_account_id VARCHAR(64) NOT NULL REFERENCES zalo_accounts(id) ON DELETE CASCADE,
      is_replied INTEGER DEFAULT 1,
      last_message TEXT,
      last_message_time TIMESTAMPTZ DEFAULT NOW(),
      pinned INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_zalo_conv_acc_time ON zalo_conversations(zalo_account_id, last_message_time DESC);
  `);

  // 7. Messages
  await pool.query(`
    CREATE TABLE IF NOT EXISTS zalo_messages (
      id VARCHAR(64) PRIMARY KEY,
      conversation_id VARCHAR(64) NOT NULL REFERENCES zalo_conversations(id) ON DELETE CASCADE,
      zalo_account_id VARCHAR(64) NOT NULL REFERENCES zalo_accounts(id) ON DELETE CASCADE,
      sender_type VARCHAR(32) NOT NULL, -- 'customer', 'staff', 'system'
      sender_id VARCHAR(64),
      sender_name VARCHAR(255),
      content TEXT NOT NULL,
      message_type VARCHAR(32) DEFAULT 'text', -- 'text', 'image', 'file', 'debt_reminder'
      is_recalled INTEGER DEFAULT 0,
      recalled_at TIMESTAMPTZ,
      zalo_msg_id VARCHAR(128),
      zalo_cli_msg_id VARCHAR(128),
      attachment_url TEXT,
      attachment_name VARCHAR(255),
      attachment_size BIGINT,
      is_synced INTEGER DEFAULT 0,
      workplace_shared_at TIMESTAMPTZ,
      workplace_channel_id INTEGER,
      workplace_msg_id INTEGER,
      reactions JSONB DEFAULT '{}'::jsonb,
      reply_to_id VARCHAR(255),
      reply_to_sender VARCHAR(255),
      reply_to_content TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_zalo_msg_conv ON zalo_messages(conversation_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_zalo_msg_zmsg ON zalo_messages(zalo_account_id, zalo_msg_id);
    CREATE INDEX IF NOT EXISTS idx_zalo_msg_zcli ON zalo_messages(zalo_account_id, zalo_cli_msg_id);
    
    ALTER TABLE zalo_messages 
      ADD COLUMN IF NOT EXISTS reactions JSONB DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS reply_to_id VARCHAR(255),
      ADD COLUMN IF NOT EXISTS reply_to_sender VARCHAR(255),
      ADD COLUMN IF NOT EXISTS reply_to_content TEXT;
  `);

  // 8. Debts
  await pool.query(`
    CREATE TABLE IF NOT EXISTS zalo_debts (
      id VARCHAR(64) PRIMARY KEY,
      customer_id VARCHAR(64) NOT NULL REFERENCES zalo_customers(id) ON DELETE CASCADE,
      zalo_account_id VARCHAR(64) NOT NULL REFERENCES zalo_accounts(id) ON DELETE CASCADE,
      order_code VARCHAR(64) NOT NULL,
      total_amount NUMERIC(15, 2) NOT NULL,
      paid_amount NUMERIC(15, 2) DEFAULT 0,
      remaining_amount NUMERIC(15, 2) NOT NULL,
      due_date DATE NOT NULL,
      status VARCHAR(32) DEFAULT 'pending', -- pending, overdue, paid
      notes TEXT,
      last_reminded_at TIMESTAMPTZ,
      remind_count INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_zalo_debts_cust ON zalo_debts(customer_id, status);
  `);

  // 9. Reminder Settings
  await pool.query(`
    CREATE TABLE IF NOT EXISTS zalo_reminder_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      is_auto_enabled INTEGER DEFAULT 1,
      remind_time VARCHAR(8) DEFAULT '09:00',
      remind_before_days INTEGER DEFAULT 1,
      overdue_interval_days INTEGER DEFAULT 2,
      template_before TEXT,
      template_due TEXT,
      template_overdue TEXT,
      bank_info TEXT,
      reminder_zalo_account_id VARCHAR(255) DEFAULT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    ALTER TABLE zalo_reminder_settings ADD COLUMN IF NOT EXISTS reminder_zalo_account_id VARCHAR(255) DEFAULT NULL;
  `);

  // 10. Canned Responses
  await pool.query(`
    CREATE TABLE IF NOT EXISTS zalo_canned_responses (
      id VARCHAR(64) PRIMARY KEY,
      category VARCHAR(100) DEFAULT 'Chung',
      title VARCHAR(255) NOT NULL,
      content TEXT NOT NULL,
      shortcut VARCHAR(64),
      position INTEGER DEFAULT 0,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      is_company_wide BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_zalo_canned_cat ON zalo_canned_responses(category, position);
  `);

  // 11. Audit Logs
  await pool.query(`
    CREATE TABLE IF NOT EXISTS zalo_audit_logs (
      id VARCHAR(64) PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      user_name VARCHAR(255),
      action VARCHAR(100) NOT NULL,
      target_type VARCHAR(64),
      target_id VARCHAR(64),
      details TEXT,
      ip_address VARCHAR(64),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_zalo_audit_created ON zalo_audit_logs(created_at DESC);
  `);

  // 12. Outbox Queue (cho kiến trúc Worker phân tán giữa Cloud Run và VPS)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS zalo_outbox (
      id VARCHAR(64) PRIMARY KEY,
      account_id VARCHAR(64) NOT NULL,
      conversation_id VARCHAR(64) NOT NULL,
      sender_staff_id INTEGER,
      sender_staff_name VARCHAR(255),
      content TEXT,
      message_type VARCHAR(32) DEFAULT 'text',
      attachments JSONB DEFAULT '[]',
      attachment_url TEXT,
      attachment_name VARCHAR(255),
      attachment_size BIGINT,
      status VARCHAR(32) DEFAULT 'pending',
      error_message TEXT,
      zalo_msg_id VARCHAR(128),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      processed_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_zalo_outbox_pending ON zalo_outbox(status, created_at ASC);
  `);

  // Bổ sung cột cho DB đã tồn tại từ phiên bản cũ (chỉ thêm, không đổi/xoá dữ liệu)
  await pool.query(`
    ALTER TABLE zalo_customers ADD COLUMN IF NOT EXISTS is_group BOOLEAN DEFAULT FALSE;
    ALTER TABLE zalo_customers ADD COLUMN IF NOT EXISTS member_count INTEGER;
    ALTER TABLE zalo_accounts ADD COLUMN IF NOT EXISTS locked_by VARCHAR(128);
    ALTER TABLE zalo_accounts ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;
    ALTER TABLE zalo_accounts ADD COLUMN IF NOT EXISTS heartbeat_at TIMESTAMPTZ;
    ALTER TABLE zalo_messages ADD COLUMN IF NOT EXISTS workplace_shared_at TIMESTAMPTZ;
    ALTER TABLE zalo_messages ADD COLUMN IF NOT EXISTS workplace_channel_id INTEGER;
    ALTER TABLE zalo_messages ADD COLUMN IF NOT EXISTS workplace_msg_id INTEGER;
    ALTER TABLE zalo_outbox ADD COLUMN IF NOT EXISTS message_id VARCHAR(64);
    ALTER TABLE zalo_outbox ADD COLUMN IF NOT EXISTS attempts INTEGER DEFAULT 0;
    ALTER TABLE zalo_outbox ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
  `);

  // 13. Bảng phòng gọi Thoại & Video Call trực tuyến (WebRTC Signaling qua PostgreSQL)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS zalo_rtc_calls (
      call_id VARCHAR(64) PRIMARY KEY,
      conversation_id VARCHAR(64) NOT NULL,
      customer_id VARCHAR(64) NOT NULL,
      zalo_account_id VARCHAR(64),
      call_type VARCHAR(16) DEFAULT 'audio',
      status VARCHAR(24) DEFAULT 'RINGING',
      staff_id VARCHAR(64),
      staff_name VARCHAR(255),
      staff_avatar TEXT,
      customer_name VARCHAR(255),
      customer_avatar TEXT,
      offer_sdp JSONB,
      answer_sdp JSONB,
      caller_candidates JSONB DEFAULT '[]'::jsonb,
      callee_candidates JSONB DEFAULT '[]'::jsonb,
      duration_seconds INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      connected_at TIMESTAMPTZ,
      ended_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_zalo_rtc_calls_conv ON zalo_rtc_calls(conversation_id, created_at DESC);
  `);

  // Migration from SQLite if exists
  await migrateFromSqliteIfNeeded();

  // Seed default data if needed
  await seedDefaultData();

  console.log('✅ [Zalo CRM] Khởi tạo CSDL PostgreSQL hoàn tất');
}

/**
 * Tự động di chuyển dữ liệu từ SQLite (data/zalo_crm.db) sang PostgreSQL nếu có
 */
async function migrateFromSqliteIfNeeded() {
  const sqliteFile = path.resolve(__dirname, '../../data/zalo_crm.db');
  if (!fs.existsSync(sqliteFile)) return;

  try {
    const { DatabaseSync } = require('node:sqlite');
    const sdb = new DatabaseSync(sqliteFile, { readOnly: true });

    // 1. Zalo Accounts
    try {
      const accounts = sdb.prepare('SELECT * FROM zalo_accounts').all();
      for (const a of accounts) {
        let sessionData = a.session_data;
        if (sessionData) {
          const dec = decryptData(sessionData);
          if (dec) sessionData = encryptData(dec);
        }
        await pool.query(`
          INSERT INTO zalo_accounts (id, name, phone, avatar, status, qr_code, session_data, zalo_uid, last_error, created_at, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::timestamptz, NOW()), COALESCE($11::timestamptz, NOW()))
          ON CONFLICT (id) DO UPDATE SET
            session_data = EXCLUDED.session_data,
            status = EXCLUDED.status,
            name = EXCLUDED.name,
            phone = EXCLUDED.phone,
            zalo_uid = EXCLUDED.zalo_uid,
            avatar = EXCLUDED.avatar
        `, [a.id, a.name, a.phone, a.avatar, a.status, a.qr_code, sessionData, a.zalo_uid, a.last_error, a.created_at, a.updated_at]);
      }
      if (accounts.length > 0) {
        console.log(`📦 [Migration] Đã đồng bộ ${accounts.length} tài khoản Zalo sang PostgreSQL`);
      }
    } catch (e) {
      console.warn('⚠️ [Migration] Lỗi migrate zalo_accounts:', e.message);
    }

    // 2. Staff Zalo Access
    try {
      const accesses = sdb.prepare('SELECT * FROM staff_zalo_access').all();
      for (const acc of accesses) {
        const userId = parseInt(String(acc.staff_id).replace(/^erp-/, ''), 10);
        if (!userId || isNaN(userId)) continue;
        const grantedBy = acc.granted_by ? parseInt(String(acc.granted_by).replace(/^erp-/, ''), 10) : null;
        await pool.query(`
          INSERT INTO zalo_staff_access (user_id, zalo_account_id, level, granted_by, created_at)
          VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, NOW()))
          ON CONFLICT (user_id, zalo_account_id) DO NOTHING
        `, [userId, acc.zalo_account_id, acc.level, grantedBy, acc.created_at]);
      }
    } catch (e) {
      console.warn('⚠️ [Migration] Lỗi migrate staff_zalo_access:', e.message);
    }

    // 3. Tags
    try {
      const tags = sdb.prepare('SELECT * FROM tags').all();
      for (const t of tags) {
        await pool.query(`
          INSERT INTO zalo_tags (id, name, color, bg_color, description)
          VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (id) DO NOTHING
        `, [t.id, t.name, t.color, t.bg_color, t.description]);
      }
    } catch (e) {
      console.warn('⚠️ [Migration] Lỗi migrate tags:', e.message);
    }

    // 4. Customers
    try {
      const customers = sdb.prepare('SELECT * FROM customers').all();
      for (const c of customers) {
        const assignedUserId = c.assigned_staff_id ? parseInt(String(c.assigned_staff_id).replace(/^erp-/, ''), 10) : null;
        await pool.query(`
          INSERT INTO zalo_customers (
            id, zalo_account_id, zalo_user_id, name, phone, avatar, notes, unread_count,
            last_message_at, assigned_user_id, erp_customer_id, erp_customer_code, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::timestamptz, NOW()), $10, $11, $12, COALESCE($13::timestamptz, NOW()))
          ON CONFLICT (id) DO UPDATE SET
            name = EXCLUDED.name,
            phone = EXCLUDED.phone,
            avatar = EXCLUDED.avatar,
            unread_count = EXCLUDED.unread_count,
            last_message_at = EXCLUDED.last_message_at
        `, [
          c.id, c.zalo_account_id, c.zalo_user_id, c.name, c.phone, c.avatar, c.notes,
          c.unread_count || 0, c.last_message_at, assignedUserId, c.erp_customer_id,
          c.erp_customer_code, c.created_at
        ]);
      }
      if (customers.length > 0) {
        console.log(`📦 [Migration] Đã đồng bộ ${customers.length} khách hàng Zalo sang PostgreSQL`);
      }
    } catch (e) {
      console.warn('⚠️ [Migration] Lỗi migrate customers:', e.message);
    }

    // 5. Customer Tags
    try {
      const ctags = sdb.prepare('SELECT * FROM customer_tags').all();
      for (const ct of ctags) {
        await pool.query(`
          INSERT INTO zalo_customer_tags (customer_id, tag_id)
          VALUES ($1, $2)
          ON CONFLICT (customer_id, tag_id) DO NOTHING
        `, [ct.customer_id, ct.tag_id]);
      }
    } catch (e) {
      console.warn('⚠️ [Migration] Lỗi migrate customer_tags:', e.message);
    }

    // 6. Conversations
    try {
      const convs = sdb.prepare('SELECT * FROM conversations').all();
      for (const cv of convs) {
        await pool.query(`
          INSERT INTO zalo_conversations (
            id, customer_id, zalo_account_id, is_replied, last_message, last_message_time, pinned
          ) VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, NOW()), $7)
          ON CONFLICT (id) DO UPDATE SET
            last_message = EXCLUDED.last_message,
            last_message_time = EXCLUDED.last_message_time,
            is_replied = EXCLUDED.is_replied
        `, [cv.id, cv.customer_id, cv.zalo_account_id, cv.is_replied, cv.last_message, cv.last_message_time, cv.pinned]);
      }
      if (convs.length > 0) {
        console.log(`📦 [Migration] Đã đồng bộ ${convs.length} hội thoại Zalo sang PostgreSQL`);
      }
    } catch (e) {
      console.warn('⚠️ [Migration] Lỗi migrate conversations:', e.message);
    }

    // 7. Messages
    try {
      const parseSqliteTz = (ts) => {
        if (!ts) return null;
        const s = String(ts).trim();
        if (/Z|[+-]\d{2}/.test(s)) return s;
        return s.replace(' ', 'T') + '+07:00';
      };
      const msgs = sdb.prepare('SELECT * FROM messages').all();
      for (const m of msgs) {
        await pool.query(`
          INSERT INTO zalo_messages (
            id, conversation_id, zalo_account_id, sender_type, sender_id, sender_name,
            content, message_type, is_recalled, recalled_at, zalo_msg_id, zalo_cli_msg_id,
            attachment_url, attachment_name, attachment_size, is_synced, workplace_shared_at,
            workplace_channel_id, workplace_msg_id, created_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11, $12,
            $13, $14, $15, $16, $17::timestamptz, $18, $19, COALESCE($20::timestamptz, NOW())
          )
          ON CONFLICT (id) DO NOTHING
        `, [
          m.id, m.conversation_id, m.zalo_account_id, m.sender_type, m.sender_id, m.sender_name,
          m.content, m.message_type, m.is_recalled, parseSqliteTz(m.recalled_at), m.zalo_msg_id, m.zalo_cli_msg_id,
          m.attachment_url, m.attachment_name, m.attachment_size, m.is_synced, parseSqliteTz(m.workplace_shared_at),
          m.workplace_channel_id, m.workplace_msg_id, parseSqliteTz(m.created_at)
        ]);
      }
      if (msgs.length > 0) {
        console.log(`📦 [Migration] Đã đồng bộ ${msgs.length} tin nhắn Zalo sang PostgreSQL`);
      }
    } catch (e) {
      console.warn('⚠️ [Migration] Lỗi migrate messages:', e.message);
    }

    // 8. Debts
    try {
      const debts = sdb.prepare('SELECT * FROM debts').all();
      for (const d of debts) {
        await pool.query(`
          INSERT INTO zalo_debts (
            id, customer_id, zalo_account_id, order_code, total_amount, paid_amount,
            remaining_amount, due_date, status, notes, last_reminded_at, remind_count, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, $12, COALESCE($13::timestamptz, NOW()))
          ON CONFLICT (id) DO NOTHING
        `, [
          d.id, d.customer_id, d.zalo_account_id, d.order_code, d.total_amount, d.paid_amount,
          d.remaining_amount, d.due_date, d.status, d.notes, d.last_reminded_at, d.remind_count, d.created_at
        ]);
      }
    } catch (e) {
      console.warn('⚠️ [Migration] Lỗi migrate debts:', e.message);
    }

    // 9. Reminder Settings
    try {
      const st = sdb.prepare('SELECT * FROM reminder_settings WHERE id = 1').get();
      if (st) {
        await pool.query(`
          INSERT INTO zalo_reminder_settings (
            id, is_auto_enabled, remind_time, remind_before_days, overdue_interval_days,
            template_before, template_due, template_overdue, bank_info
          ) VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8)
          ON CONFLICT (id) DO UPDATE SET
            is_auto_enabled = EXCLUDED.is_auto_enabled,
            remind_time = EXCLUDED.remind_time,
            bank_info = EXCLUDED.bank_info
        `, [
          st.is_auto_enabled, st.remind_time, st.remind_before_days, st.overdue_interval_days,
          st.template_before, st.template_due, st.template_overdue, st.bank_info
        ]);
      }
    } catch (e) {
      console.warn('⚠️ [Migration] Lỗi migrate reminder_settings:', e.message);
    }

    // 10. Canned responses
    try {
      const crs = sdb.prepare('SELECT * FROM canned_responses').all();
      for (const cr of crs) {
        await pool.query(`
          INSERT INTO zalo_canned_responses (
            id, category, title, content, shortcut, position, is_company_wide, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, TRUE, COALESCE($7::timestamptz, NOW()))
          ON CONFLICT (id) DO NOTHING
        `, [cr.id, cr.category, cr.title, cr.content, cr.shortcut, cr.position, cr.created_at]);
      }
    } catch (e) {
      console.warn('⚠️ [Migration] Lỗi migrate canned_responses:', e.message);
    }

    sdb.close();
    try {
      fs.renameSync(sqliteFile, sqliteFile + '.migrated');
    } catch (_) {}
    console.log('🎉 [Zalo CRM Migration] Đồng bộ dữ liệu lịch sử từ SQLite sang PostgreSQL hoàn tất.');
  } catch (err) {
    console.error('⚠️ [Zalo CRM Migration] Lỗi kết nối đọc SQLite:', err.message);
  }
}

async function recordAuditLog({ userId, userName, action, targetType, targetId, details, ipAddress }) {
  try {
    const id = 'audit-' + uuidv4();
    const uid = userId ? parseInt(String(userId).replace(/^erp-/, ''), 10) : null;
    await pool.query(`
      INSERT INTO zalo_audit_logs (id, user_id, user_name, action, target_type, target_id, details, ip_address, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
    `, [id, uid || null, userName || 'Hệ thống', action, targetType || null, targetId || null, details || null, ipAddress || '127.0.0.1']);
  } catch (err) {
    console.error('Lỗi ghi audit log Zalo:', err.message);
  }
}

async function seedDefaultData() {
  try {
    const { rows: tagRows } = await pool.query('SELECT COUNT(*) as count FROM zalo_tags');
    if (parseInt(tagRows[0].count, 10) === 0) {
      await pool.query(`
        INSERT INTO zalo_tags (id, name, color, bg_color, description) VALUES
        ('tag-vip', 'VIP', '#ef4444', '#fee2e2', 'Khách hàng VIP doanh số cao'),
        ('tag-si', 'Khách Sỉ', '#2563eb', '#dbeafe', 'Đại lý phân phối & mua sỉ'),
        ('tag-le', 'Khách Lẻ', '#059669', '#d1fae5', 'Khách mua tiêu dùng'),
        ('tag-tiemnang', 'Tiềm Năng', '#7c3aed', '#ede9fe', 'Khách đang hỏi giá cần chốt'),
        ('tag-congnono', 'Nợ Quá Hạn', '#ea580c', '#ffedd5', 'Có công nợ quá hạn cần thu'),
        ('tag-cskh', 'Chăm Sóc Sau Bán', '#0284c7', '#e0f2fe', 'Cần kiểm tra mức độ hài lòng')
        ON CONFLICT (id) DO NOTHING;
      `);
    }

    const { rows: setRows } = await pool.query('SELECT 1 FROM zalo_reminder_settings WHERE id = 1');
    if (setRows.length === 0) {
      await pool.query(`
        INSERT INTO zalo_reminder_settings (
          id, is_auto_enabled, remind_time, remind_before_days, overdue_interval_days,
          template_before, template_due, template_overdue, bank_info
        ) VALUES (
          1, 1, '09:00', 1, 2,
          'Dạ em chào {ten_khach}, em xin phép gửi thông tin đơn hàng #{ma_don} có số tiền còn lại là {so_tien} sẽ đến hạn thanh toán vào ngày mai ({han_tra}). {stk_ngan_hang}. Anh/chị sắp xếp thanh toán giúp em nhé. Em cảm ơn ạ!',
          'Dạ em chào {ten_khach}, đơn hàng #{ma_don} trị giá {so_tien} đến hạn thanh toán hôm nay ({han_tra}). Anh/chị vui lòng thanh toán vào {stk_ngan_hang}. Cảm ơn anh/chị!',
          'Kính gửi {ten_khach}, đơn hàng #{ma_don} trị giá {so_tien} hiện đã quá hạn thanh toán từ ngày {han_tra}. Quý khách vui lòng kiểm tra và hỗ trợ thanh toán vào {stk_ngan_hang} trong ngày hôm nay giúp bên em nhé. Xin cảm ơn!',
          $1
        ) ON CONFLICT (id) DO NOTHING;
      `, [CONFIG.BANK_INFO || 'Ngân hàng ACB - STK: 123456789 - Chủ TK: CONG TY CP NANG LUONG SUNGO']);
    }

    const { rows: crRows } = await pool.query('SELECT COUNT(*) as count FROM zalo_canned_responses');
    if (parseInt(crRows[0].count, 10) === 0) {
      await pool.query(`
        INSERT INTO zalo_canned_responses (id, category, title, content, shortcut, position, is_company_wide) VALUES
        ('canned-1', 'Chào hỏi', 'Chào khách & tư vấn Solar', 'Dạ em chào anh/chị ạ! Em là chuyên viên tư vấn kỹ thuật & thiết bị điện mặt trời tại SUNGO Energy. Em có thể hỗ trợ giải đáp thông tin gì cho mình ạ?', '/chao', 1, TRUE),
        ('canned-2', 'Báo giá', 'Gửi bảng chào giá thiết bị', 'Dạ em xin phép gửi anh/chị bảng chào giá thiết bị Solar tốt nhất với chính sách chiết khấu đại lý. Anh/chị xem qua cấu hình và phản hồi giúp em nhé ạ!', '/baogia', 2, TRUE),
        ('canned-3', 'Giao hàng', 'Thông báo đã xuất kho & giao hàng', 'Dạ đơn hàng thiết bị Solar của mình đã được kho SUNGO kiểm tra niêm phong, đóng gói an toàn và bàn giao sang đơn vị vận chuyển/chành xe. Khi hàng tới tài xế sẽ liên hệ trước với anh/chị ạ!', '/giaohang', 3, TRUE),
        ('canned-4', 'Thanh toán', 'Thông tin chuyển khoản ngân hàng', 'Dạ em gửi anh/chị thông tin tài khoản chuyển khoản đơn hàng. Nhờ anh/chị hỗ trợ chuyển khoản theo thông tin: ' || $1 || '. Cảm ơn anh/chị!', '/ck', 4, TRUE),
        ('canned-5', 'Tài liệu', 'Gửi CO/CQ & Datasheet', 'Dạ em gửi anh/chị tài liệu kỹ thuật, Datasheet thông số chi tiết và hồ sơ chứng chỉ chất lượng CO/CQ nhập khẩu chính hãng của thiết bị ạ. Anh/chị xem qua giúp em nhé!', '/datasheet', 5, TRUE),
        ('canned-6', 'Kỹ thuật', 'Đang xử lý kỹ thuật & hỗ trợ EPC', 'Dạ đội ngũ kỹ thuật EPC SUNGO đang kiểm tra thông số và sơ đồ đấu nối giúp anh/chị. Bên em sẽ phản hồi kết quả và hướng dẫn xử lý trong ít phút ạ!', '/epc', 6, TRUE),
        ('canned-7', 'CSKH', 'Khảo sát sau giao nhận hàng', 'Dạ thiết bị đợt này anh/chị nhận được đầy đủ và đúng quy cách chưa ạ? Trong quá trình lắp đặt và vận hành cần hỗ trợ kỹ thuật cài đặt biến tần anh/chị cứ nhắn em nhé!', '/cskh', 7, TRUE)
        ON CONFLICT (id) DO NOTHING;
      `, [CONFIG.BANK_INFO || 'Ngân hàng ACB - STK: 123456789 - CTY CP NĂNG LƯỢNG SUNGO']);
    }
  } catch (err) {
    console.error('Lỗi seed default data Zalo:', err.message);
  }
}

module.exports = {
  db,
  initDatabase,
  recordAuditLog,
  migrateFromSqliteIfNeeded
};
