const { v4: uuidv4 } = require('uuid');
const pool = require('../../config/database');

class CustomerService {
  async getAllTags() {
    const { rows } = await pool.query('SELECT * FROM zalo_tags ORDER BY name ASC');
    return rows;
  }

  async createTag(name, color, bg_color) {
    const id = 'tag-' + uuidv4().slice(0, 8);
    await pool.query(
      'INSERT INTO zalo_tags (id, name, color, bg_color) VALUES ($1, $2, $3, $4)',
      [id, name, color, bg_color]
    );
    return { id, name, color, bg_color };
  }

  async getConversations({ filter, tagId, search, zaloAccountId, zaloAccountIds, staffId, scopeStaffId = null, allowPhoneSearch = true, limit = 0 } = {}) {
    if (Array.isArray(zaloAccountIds) && zaloAccountIds.length === 0) {
      return [];
    }
    let q = `
      SELECT c.id AS customer_id, c.name AS customer_name, c.phone AS customer_phone, c.avatar AS customer_avatar,
             c.unread_count, c.last_message_at, c.assigned_user_id AS assigned_staff_id, u.full_name AS assigned_staff_name,
             c.erp_customer_id, c.erp_customer_code, COALESCE(c.is_group, FALSE) AS is_group, c.member_count,
             cv.id AS conversation_id, cv.is_replied, cv.last_message, cv.last_message_time, cv.pinned,
             a.id AS zalo_account_id, a.name AS zalo_account_name,
             COALESCE(d.active_debts_count, 0) AS active_debts_count,
             COALESCE(d.total_debt_amount, 0) AS total_debt_amount
      FROM zalo_customers c
      JOIN zalo_conversations cv ON cv.customer_id = c.id
      JOIN zalo_accounts a ON c.zalo_account_id = a.id
      LEFT JOIN users u ON c.assigned_user_id = u.id
      LEFT JOIN (
        SELECT customer_id,
               COUNT(*)::int AS active_debts_count,
               COALESCE(SUM(remaining_amount), 0) AS total_debt_amount
        FROM zalo_debts
        WHERE remaining_amount > 0
        GROUP BY customer_id
      ) d ON d.customer_id = c.id
      WHERE 1=1
    `;
    const p = [];

    if (scopeStaffId) {
      const uid = parseInt(String(scopeStaffId).replace(/^erp-/, ''), 10);
      if (uid && !isNaN(uid)) {
        p.push(uid);
        q += ` AND (c.assigned_user_id = $${p.length} OR c.assigned_user_id IS NULL)`;
      }
    }

    if (Array.isArray(zaloAccountIds)) {
      p.push(zaloAccountIds);
      q += ` AND c.zalo_account_id = ANY($${p.length}::text[])`;
    } else if (zaloAccountId) {
      p.push(zaloAccountId);
      q += ` AND c.zalo_account_id = $${p.length}`;
    }

    if (filter === 'unread') {
      q += ' AND c.unread_count > 0';
    } else if (filter === 'unreplied') {
      q += " AND cv.is_replied = 0 AND cv.last_message IS NOT NULL AND cv.last_message != ''";
    } else if (filter === 'needs_action') {
      q += " AND (c.unread_count > 0 OR (cv.is_replied = 0 AND cv.last_message IS NOT NULL AND cv.last_message != ''))";
    } else if (filter === 'groups') {
      q += ' AND COALESCE(c.is_group, FALSE) = TRUE';
    } else if (filter === 'groups_unread') {
      q += ' AND COALESCE(c.is_group, FALSE) = TRUE AND c.unread_count > 0';
    } else if (filter === 'has_debt') {
      q += ' AND COALESCE(d.active_debts_count, 0) > 0';
    } else if (filter === 'my_assigned' && staffId) {
      const uid = parseInt(String(staffId).replace(/^erp-/, ''), 10);
      if (uid && !isNaN(uid)) {
        p.push(uid);
        q += ` AND c.assigned_user_id = $${p.length}`;
      }
    }

    if (tagId) {
      p.push(tagId);
      q += ` AND EXISTS (SELECT 1 FROM zalo_customer_tags ct WHERE ct.customer_id = c.id AND ct.tag_id = $${p.length})`;
    }

    if (search) {
      const t = `%${search}%`;
      if (allowPhoneSearch) {
        p.push(t, t, t);
        q += ` AND (c.name ILIKE $${p.length - 2} OR c.phone ILIKE $${p.length - 1} OR cv.last_message ILIKE $${p.length})`;
      } else {
        p.push(t, t);
        q += ` AND (c.name ILIKE $${p.length - 1} OR cv.last_message ILIKE $${p.length})`;
      }
    }

    const safeLimit = Math.min(Math.max(Number(limit) || (search ? 150 : 350), 20), 1000);
    p.push(safeLimit);
    q += ` ORDER BY cv.pinned DESC, (c.unread_count > 0) DESC, (cv.last_message IS NOT NULL AND cv.last_message != '') DESC, cv.last_message_time DESC NULLS LAST LIMIT $${p.length}`;

    const { rows: list } = await pool.query(q, p);

    if (list.length > 0) {
      const custIds = list.map(item => item.customer_id);
      const { rows: allTags } = await pool.query(`
        SELECT ct.customer_id, t.id, t.name, t.color, t.bg_color
        FROM zalo_tags t
        JOIN zalo_customer_tags ct ON ct.tag_id = t.id
        WHERE ct.customer_id = ANY($1)
      `, [custIds]);

      const tagMap = new Map();
      for (const t of allTags) {
        if (!tagMap.has(t.customer_id)) tagMap.set(t.customer_id, []);
        tagMap.get(t.customer_id).push({ id: t.id, name: t.name, color: t.color, bg_color: t.bg_color });
      }

      for (const item of list) {
        item.tags = tagMap.get(item.customer_id) || [];
      }
    }

    return list;
  }

  async getConversationsSummary({ zaloAccountId, zaloAccountIds, staffId } = {}) {
    if (Array.isArray(zaloAccountIds) && zaloAccountIds.length === 0) {
      return { total_unread: 0, unread_convs: 0, unreplied_convs: 0, needs_action_convs: 0, unread_groups: 0 };
    }
    let where = 'WHERE 1=1';
    const params = [];
    if (Array.isArray(zaloAccountIds)) {
      params.push(zaloAccountIds);
      where += ` AND c.zalo_account_id = ANY($${params.length}::text[])`;
    } else if (zaloAccountId) {
      params.push(zaloAccountId);
      where += ` AND c.zalo_account_id = $${params.length}`;
    }
    const sql = `
      SELECT 
        COALESCE(SUM(c.unread_count), 0)::int AS total_unread,
        COUNT(CASE WHEN c.unread_count > 0 THEN 1 END)::int AS unread_convs,
        COUNT(CASE WHEN cv.is_replied = 0 AND cv.last_message IS NOT NULL AND cv.last_message != '' THEN 1 END)::int AS unreplied_convs,
        COUNT(CASE WHEN (c.unread_count > 0 OR (cv.is_replied = 0 AND cv.last_message IS NOT NULL AND cv.last_message != '')) THEN 1 END)::int AS needs_action_convs,
        COUNT(CASE WHEN COALESCE(c.is_group, FALSE) = TRUE AND c.unread_count > 0 THEN 1 END)::int AS unread_groups
      FROM zalo_customers c
      JOIN zalo_conversations cv ON cv.customer_id = c.id
      ${where}
    `;
    const { rows } = await pool.query(sql, params);
    return rows[0] || { total_unread: 0, unread_convs: 0, unreplied_convs: 0, needs_action_convs: 0, unread_groups: 0 };
  }

  async getMessages(conversationId) {
    const { rows } = await pool.query(
      'SELECT * FROM (SELECT * FROM zalo_messages WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200) sub ORDER BY created_at ASC, id ASC',
      [conversationId]
    );
    return rows;
  }

  async markRead(customerId) {
    await pool.query('UPDATE zalo_customers SET unread_count = 0 WHERE id = $1', [customerId]);
  }

  async getCustomerDetails(customerId) {
    const { rows: custRows } = await pool.query(`
      SELECT c.*, a.name AS zalo_account_name, u.full_name AS assigned_staff_name
      FROM zalo_customers c
      JOIN zalo_accounts a ON c.zalo_account_id = a.id
      LEFT JOIN users u ON c.assigned_user_id = u.id
      WHERE c.id = $1
    `, [customerId]);

    if (!custRows.length) return null;
    const cust = custRows[0];

    const { rows: tags } = await pool.query(`
      SELECT t.* FROM zalo_tags t
      JOIN zalo_customer_tags ct ON ct.tag_id = t.id
      WHERE ct.customer_id = $1
    `, [customerId]);
    cust.tags = tags;

    const { rows: debts } = await pool.query(
      'SELECT * FROM zalo_debts WHERE customer_id = $1 ORDER BY due_date ASC',
      [customerId]
    );
    cust.debts = debts;

    return cust;
  }

  async setCustomerTags(customerId, tagIds = []) {
    await pool.query('DELETE FROM zalo_customer_tags WHERE customer_id = $1', [customerId]);
    for (const tagId of tagIds) {
      await pool.query(
        'INSERT INTO zalo_customer_tags (customer_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [customerId, tagId]
      );
    }
    return this.getCustomerDetails(customerId);
  }

  async updateNotes(customerId, notes) {
    await pool.query('UPDATE zalo_customers SET notes = $1, updated_at = NOW() WHERE id = $2', [notes, customerId]);
    return { success: true };
  }

  async assignStaff(customerId, staffId) {
    const uid = staffId ? parseInt(String(staffId).replace(/^erp-/, ''), 10) : null;
    await pool.query('UPDATE zalo_customers SET assigned_user_id = $1, updated_at = NOW() WHERE id = $2', [uid || null, customerId]);
    return { success: true };
  }
}

const customerService = new CustomerService();
module.exports = { customerService };
