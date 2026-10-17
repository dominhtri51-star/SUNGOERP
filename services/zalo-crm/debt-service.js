const { v4: uuidv4 } = require('uuid');
const pool = require('../../config/database');
const { zaloService, userError } = require('./zalo-service');

function localDate(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const DEBT_SELECT = `
  SELECT d.*, c.name AS customer_name, c.phone AS customer_phone, c.avatar AS customer_avatar, c.zalo_user_id,
         cv.id AS conversation_id, a.name AS zalo_account_name
  FROM zalo_debts d
  JOIN zalo_customers c ON d.customer_id = c.id
  JOIN zalo_accounts a ON d.zalo_account_id = a.id
  LEFT JOIN zalo_conversations cv ON cv.customer_id = c.id
`;

class DebtService {
  formatCurrency(n) {
    return new Intl.NumberFormat('vi-VN').format(Math.round(n || 0)) + ' đ';
  }

  formatDate(s) {
    if (!s) return '';
    const [y, m, d] = String(s).slice(0, 10).split('-');
    return `${d}/${m}/${y}`;
  }

  async refreshOverdue() {
    await pool.query(
      `UPDATE zalo_debts SET status = 'overdue', updated_at = NOW() WHERE remaining_amount > 0 AND due_date < $1 AND status != 'paid'`,
      [localDate()]
    );
  }

  async getDebts({ filter, search, zaloAccountId, zaloAccountIds, allowPhoneSearch = true } = {}) {
    if (Array.isArray(zaloAccountIds) && zaloAccountIds.length === 0) {
      return [];
    }
    await this.refreshOverdue();
    let q = DEBT_SELECT + ' WHERE 1=1';
    const p = [];

    if (Array.isArray(zaloAccountIds)) {
      p.push(zaloAccountIds);
      q += ` AND d.zalo_account_id = ANY($${p.length}::text[])`;
    } else if (zaloAccountId) {
      p.push(zaloAccountId);
      q += ` AND d.zalo_account_id = $${p.length}`;
    }

    if (filter === 'overdue') {
      q += ` AND d.status = 'overdue'`;
    } else if (filter === 'due_soon') {
      p.push(localDate());
      q += ` AND d.remaining_amount > 0 AND d.due_date >= $${p.length} AND d.status != 'paid'`;
    } else if (filter === 'paid') {
      q += ` AND d.status = 'paid'`;
    }

    if (search) {
      const t = `%${search}%`;
      if (allowPhoneSearch) {
        p.push(t, t, t);
        q += ` AND (c.name ILIKE $${p.length - 2} OR c.phone ILIKE $${p.length - 1} OR d.order_code ILIKE $${p.length})`;
      } else {
        p.push(t, t);
        q += ` AND (c.name ILIKE $${p.length - 1} OR d.order_code ILIKE $${p.length})`;
      }
    }

    q += ` ORDER BY (d.status = 'paid') ASC, d.due_date ASC`;
    const { rows } = await pool.query(q, p);
    return rows;
  }

  async getDebtById(id) {
    const { rows } = await pool.query(DEBT_SELECT + ' WHERE d.id = $1', [id]);
    return rows[0] || null;
  }

  async createDebt({ customerId, orderCode, totalAmount, paidAmount = 0, dueDate, notes }) {
    const { rows: custRows } = await pool.query('SELECT * FROM zalo_customers WHERE id = $1', [customerId]);
    if (!custRows.length) throw new Error('Khách hàng không tồn tại');
    const customer = custRows[0];

    const remaining = Math.max(0, totalAmount - paidAmount);
    const status = remaining <= 0 ? 'paid' : (dueDate < localDate() ? 'overdue' : 'pending');
    const id = 'debt-' + uuidv4().slice(0, 8);

    await pool.query(`
      INSERT INTO zalo_debts (id, customer_id, zalo_account_id, order_code, total_amount, paid_amount, remaining_amount, due_date, status, notes, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), NOW())
    `, [id, customerId, customer.zalo_account_id, orderCode, totalAmount, paidAmount, remaining, dueDate, status, notes || '']);

    if (status === 'overdue') {
      await pool.query(
        `INSERT INTO zalo_customer_tags (customer_id, tag_id) VALUES ($1, 'tag-congnono') ON CONFLICT DO NOTHING`,
        [customerId]
      );
    }
    return this.getDebtById(id);
  }

  async recordPayment(debtId, amount) {
    const debt = await this.getDebtById(debtId);
    if (!debt) throw userError('Khoản nợ không tồn tại');

    const paid = parseFloat(debt.paid_amount || 0) + parseFloat(amount || 0);
    const remaining = Math.max(0, parseFloat(debt.total_amount || 0) - paid);
    const status = remaining <= 0 ? 'paid' : debt.status;

    await pool.query(
      'UPDATE zalo_debts SET paid_amount = $1, remaining_amount = $2, status = $3, updated_at = NOW() WHERE id = $4',
      [paid, remaining, status, debtId]
    );

    if (status === 'paid') {
      const { rows: leftRows } = await pool.query(
        `SELECT COUNT(*) AS n FROM zalo_debts WHERE customer_id = $1 AND status = 'overdue'`,
        [debt.customer_id]
      );
      if (parseInt(leftRows[0]?.n || 0, 10) === 0) {
        await pool.query(
          `DELETE FROM zalo_customer_tags WHERE customer_id = $1 AND tag_id = 'tag-congnono'`,
          [debt.customer_id]
        );
      }
    }
    return this.getDebtById(debtId);
  }

  statsFromList(list) {
    const s = {
      total_debts: list.length,
      total_remaining_amount: 0,
      overdue_amount: 0,
      due_soon_amount: 0,
      total_collected_amount: 0,
      overdue_count: 0,
      active_debts_count: 0
    };
    for (const d of list) {
      const rem = parseFloat(d.remaining_amount || 0);
      const paid = parseFloat(d.paid_amount || 0);
      s.total_remaining_amount += rem;
      s.total_collected_amount += paid;
      if (rem > 0) s.active_debts_count++;
      if (d.status === 'overdue') {
        s.overdue_amount += rem;
        s.overdue_count++;
      } else if (rem > 0) {
        s.due_soon_amount += rem;
      }
    }
    return s;
  }

  async getStatistics(zaloAccountIdOrIds) {
    const opts = Array.isArray(zaloAccountIdOrIds)
      ? { zaloAccountIds: zaloAccountIdOrIds }
      : { zaloAccountId: zaloAccountIdOrIds };
    const list = await this.getDebts(opts);
    return this.statsFromList(list);
  }

  async getSettings() {
    const { rows } = await pool.query('SELECT * FROM zalo_reminder_settings WHERE id = 1');
    return rows[0] || null;
  }

  async updateSettings(s) {
    await pool.query(`
      UPDATE zalo_reminder_settings
      SET is_auto_enabled = $1, remind_time = $2, remind_before_days = $3, overdue_interval_days = $4,
          template_before = $5, template_due = $6, template_overdue = $7, bank_info = $8,
          reminder_zalo_account_id = $9, updated_at = NOW()
      WHERE id = 1
    `, [
      s.is_auto_enabled ? 1 : 0, s.remind_time, s.remind_before_days, s.overdue_interval_days,
      s.template_before, s.template_due, s.template_overdue, s.bank_info,
      s.reminder_zalo_account_id || null
    ]);
    return this.getSettings();
  }

  async buildReminderMessage(debt, templateType = 'auto') {
    const st = (await this.getSettings()) || {};
    const today = localDate();
    let tpl = st.template_due;
    if (templateType === 'before' || (templateType === 'auto' && String(debt.due_date) > today)) {
      tpl = st.template_before;
    } else if (templateType === 'overdue' || (templateType === 'auto' && String(debt.due_date) < today)) {
      tpl = st.template_overdue;
    }

    const vars = {
      '{ten_khach}': debt.customer_name,
      '{ma_don}': debt.order_code,
      '{so_tien}': this.formatCurrency(debt.remaining_amount),
      '{han_tra}': this.formatDate(debt.due_date),
      '{stk_ngan_hang}': st.bank_info || ''
    };
    return Object.entries(vars).reduce((msg, [k, v]) => msg.split(k).join(v ?? ''), tpl || '');
  }

  async sendReminder(debtId, { staff, templateType = 'auto', priority = 'manual' } = {}) {
    const debt = await this.getDebtById(debtId);
    if (!debt) throw userError('Khoản nợ không tồn tại');
    if (!debt.conversation_id) throw userError('Khách hàng chưa có hội thoại Zalo');

    const st = await this.getSettings();
    if (!String(st?.bank_info || '').trim()) {
      throw userError('Chưa cấu hình thông tin chuyển khoản. Vào Cài đặt nhắc nợ để nhập STK trước.');
    }

    const content = await this.buildReminderMessage(debt, templateType);

    // Xác định hội thoại và tài khoản gửi tin:
    // Nếu có chỉ định tài khoản Zalo chuyên trách nhắc nợ (ví dụ Nick Kế Toán):
    let targetConvId = debt.conversation_id;
    if (st?.reminder_zalo_account_id && st.reminder_zalo_account_id !== debt.zalo_account_id) {
      const { rows: targetRows } = await pool.query(`
        SELECT cv.id AS conversation_id
        FROM zalo_customers c
        JOIN zalo_conversations cv ON cv.customer_id = c.id
        WHERE c.zalo_account_id = $1 
          AND (
            (c.phone != '' AND c.phone IS NOT NULL AND c.phone = $2)
            OR (c.zalo_user_id != '' AND c.zalo_user_id IS NOT NULL AND c.zalo_user_id = $3)
          )
        LIMIT 1
      `, [st.reminder_zalo_account_id, debt.customer_phone || '', debt.zalo_user_id || '']);

      if (targetRows.length > 0 && targetRows[0].conversation_id) {
        targetConvId = targetRows[0].conversation_id;
      } else if (debt.zalo_user_id) {
        // Tạo hội thoại trên tài khoản chuyên trách nhắc nợ nếu chưa có
        try {
          const ensured = await zaloService.ensureCustomer(st.reminder_zalo_account_id, debt.zalo_user_id, debt.customer_name);
          if (ensured?.conv?.id) {
            targetConvId = ensured.conv.id;
          }
        } catch (e) {
          console.warn('[Reminder send from designated account fallback]:', e.message);
        }
      }
    }

    const message = await zaloService.sendMessage({
      conversationId: targetConvId,
      senderStaff: staff || { id: 'auto-bot', name: 'Kế toán công nợ' },
      content,
      messageType: 'debt_reminder',
      priority
    });

    await pool.query(`
      UPDATE zalo_debts
      SET last_reminded_at = NOW(), remind_count = remind_count + 1, updated_at = NOW()
      WHERE id = $1
    `, [debtId]);

    return { message, debt: await this.getDebtById(debtId) };
  }
}

const debtService = new DebtService();
module.exports = { debtService, localDate };
