const pool = require('../../config/database');
const { db } = require('./db');

const TIER_NAMES = {
  1: 'Khách Lẻ',
  2: 'Chốt Sale',
  3: 'Đại Lý',
  4: 'Sỉ C1',
  5: 'Sỉ VIP',
  6: 'NPP'
};

const TIER_COLORS = {
  1: { bg: '#f1f5f9', color: '#475569', label: 'Khách Lẻ' },
  2: { bg: '#e0f2fe', color: '#0369a1', label: 'Chốt Sale' },
  3: { bg: '#dcfce7', color: '#15803d', label: 'Đại Lý' },
  4: { bg: '#e0e7ff', color: '#4338ca', label: 'Sỉ C1' },
  5: { bg: '#fef3c7', color: '#b45309', label: 'Sỉ VIP' },
  6: { bg: '#fae8ff', color: '#a21caf', label: 'NPP' }
};

class ErpSyncService {
  /**
   * Tính số dư công nợ chuẩn theo công thức SUNGO ERP (Orders + Debt Transactions)
   */
  async calculatePartnerBalance(clientOrPool, erpCustomerId) {
    const ordRes = await clientOrPool.query(`
      SELECT 
        COALESCE(SUM(total_amount), 0) as total_sales,
        COALESCE(SUM(paid_amount), 0) as total_order_paid
      FROM orders 
      WHERE customer_id = $1 
        AND (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL)
        AND status NOT IN ('CANCELLED', 'RETURNED')
    `, [erpCustomerId]);
    const totalSales = parseFloat(ordRes.rows[0]?.total_sales || 0);
    const totalOrderPaid = parseFloat(ordRes.rows[0]?.total_order_paid || 0);

    const txRes = await clientOrPool.query(`
      SELECT 
        COALESCE(SUM(CASE WHEN transaction_type = 'RECEIVE' THEN amount ELSE 0 END), 0) as total_received,
        COALESCE(SUM(CASE WHEN transaction_type = 'PAY' THEN amount ELSE 0 END), 0) as total_paid_out
      FROM debt_transactions
      WHERE customer_id = $1
    `, [erpCustomerId]);
    const totalReceived = parseFloat(txRes.rows[0]?.total_received || 0);
    const totalPaidOut = parseFloat(txRes.rows[0]?.total_paid_out || 0);

    const unlinkedInitialPaid = Math.max(0, totalOrderPaid - totalReceived);
    return Math.round((totalSales + totalPaidOut) - (totalReceived + unlinkedInitialPaid));
  }

  /** Tổng tiền khách đã thanh toán (không đếm trùng khoản thu gắn đơn với khoản thu chung) */
  async partnerSettled(clientOrPool, erpCustomerId) {
    const ordRes = await clientOrPool.query(`
      SELECT COALESCE(SUM(paid_amount), 0) AS paid FROM orders
      WHERE customer_id = $1
        AND (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL)
        AND status NOT IN ('CANCELLED', 'RETURNED')
    `, [erpCustomerId]);
    const txRes = await clientOrPool.query(
      `SELECT COALESCE(SUM(amount), 0) AS received FROM debt_transactions WHERE customer_id = $1 AND transaction_type = 'RECEIVE'`,
      [erpCustomerId]
    );
    return Math.max(parseFloat(ordRes.rows[0]?.paid || 0), parseFloat(txRes.rows[0]?.received || 0));
  }

  /**
   * Bù trừ FIFO ẢO (chỉ tính khi đọc, KHÔNG sửa dữ liệu): phần đã trả gắn thẳng vào đơn được giữ nguyên;
   * tiền khách chuyển chung (không ghi theo đơn) được gạch dần vào đơn cũ nhất còn nợ.
   * Trả về Map(orderId -> { paid, remaining, direct, offset })
   */
  allocateFifo(ordersAsc, settled) {
    let directSum = 0;
    const rows = ordersAsc.map(o => {
      const key = o.item_key !== undefined ? o.item_key : o.id;
      const total = Math.round(parseFloat(o.total_amount || 0));
      const direct = Math.min(total, Math.max(0, Math.round(parseFloat(o.paid_amount || 0))));
      directSum += direct;
      return { id: o.id, key, total, direct, rem: total - direct };
    });
    let pool = Math.max(0, Math.round(settled) - directSum);
    const out = new Map();
    for (const r of rows) {
      const use = Math.min(pool, r.rem);
      pool -= use;
      const res = { paid: r.direct + use, remaining: r.rem - use, direct: r.direct, offset: use, total: r.total };
      out.set(r.key, res);
      if (r.key !== r.id) out.set(r.id, res);
    }
    return out;
  }

  /**
   * Tìm kiếm khách hàng trong hệ thống SUNGO ERP CRM
   */
  async searchErpCustomers(query, limit = 20) {
    let sql = `
      SELECT id, customer_code, 
             COALESCE(NULLIF(full_name, ''), NULLIF(name, ''), 'Khách Hàng') as name,
             phone, address, COALESCE(tier, vip_level, 1) as tier,
             debt_limit, current_debt, payable_debt, total_sales,
             vat_company, vat_taxcode
      FROM customers
    `;
    const params = [];
    const q = (query || '').trim();

    if (q) {
      const cleanPhone = q.replace(/[^0-9]/g, '');
      const searchTerms = [];
      let idx = 1;

      if (cleanPhone.length >= 4) {
        searchTerms.push(`phone LIKE $${idx++}`);
        params.push(`%${cleanPhone}%`);
      }
      searchTerms.push(`customer_code ILIKE $${idx++}`);
      params.push(`%${q}%`);
      searchTerms.push(`name ILIKE $${idx++}`);
      params.push(`%${q}%`);
      searchTerms.push(`full_name ILIKE $${idx++}`);
      params.push(`%${q}%`);

      sql += ` WHERE ${searchTerms.join(' OR ')}`;
    }

    sql += ` ORDER BY id DESC LIMIT ${parseInt(limit, 10) || 20}`;
    const { rows } = await pool.query(sql, params);

    return rows.map(r => {
      const tierVal = parseInt(r.tier, 10) || 1;
      return {
        id: r.id,
        customer_code: r.customer_code || `KH${r.id}`,
        name: r.name,
        phone: r.phone || '',
        address: r.address || '',
        tier: tierVal,
        tier_name: TIER_NAMES[tierVal] || 'Khách Lẻ',
        tier_meta: TIER_COLORS[tierVal] || TIER_COLORS[1],
        debt_limit: Math.round(parseFloat(r.debt_limit || 0)),
        current_debt: Math.round(parseFloat(r.current_debt || 0)),
        payable_debt: Math.round(parseFloat(r.payable_debt || 0)),
        total_sales: Math.round(parseFloat(r.total_sales || 0)),
        vat_company: r.vat_company || '',
        vat_taxcode: r.vat_taxcode || ''
      };
    });
  }

  /**
   * Tự động dò khách hàng ERP theo số điện thoại
   */
  async autoMatchByPhone(phone) {
    if (!phone) return null;
    const clean = phone.replace(/[^0-9]/g, '');
    if (clean.length < 8) return null;

    const tail = clean.slice(-9);
    const { rows } = await pool.query(`
      SELECT id, customer_code, 
             COALESCE(NULLIF(full_name, ''), NULLIF(name, ''), 'Khách Hàng') as name,
             phone, address, COALESCE(tier, vip_level, 1) as tier,
             debt_limit, current_debt, payable_debt, total_sales
      FROM customers
      WHERE phone LIKE $1 OR replace(phone, '.', '') LIKE $1
      LIMIT 1
    `, [`%${tail}%`]);

    if (!rows.length) return null;
    const r = rows[0];
    const tierVal = parseInt(r.tier, 10) || 1;
    return {
      id: r.id,
      customer_code: r.customer_code || `KH${r.id}`,
      name: r.name,
      phone: r.phone || '',
      tier: tierVal,
      tier_name: TIER_NAMES[tierVal] || 'Khách Lẻ',
      tier_meta: TIER_COLORS[tierVal] || TIER_COLORS[1],
      debt_limit: Math.round(parseFloat(r.debt_limit || 0)),
      current_debt: Math.round(parseFloat(r.current_debt || 0))
    };
  }

  /**
   * Lấy chi tiết thông tin ERP CRM: Phân loại, Sổ nợ, Đơn hàng, Tuổi nợ và Giao dịch
   */
  async getErpCustomerDetails(erpCustomerId) {
    const custRes = await pool.query(`
      SELECT id, customer_code,
             COALESCE(NULLIF(full_name, ''), NULLIF(name, ''), 'Khách Hàng') as name,
             phone, address, COALESCE(tier, vip_level, 1) as tier,
             debt_limit, current_debt, payable_debt, total_sales,
             vat_company, vat_taxcode, created_at
      FROM customers
      WHERE id = $1
    `, [erpCustomerId]);

    if (!custRes.rows.length) return null;
    const cust = custRes.rows[0];
    const tierVal = parseInt(cust.tier, 10) || 1;

    // 1. Tính số dư nợ ròng thực tế
    const netBalance = await this.calculatePartnerBalance(pool, erpCustomerId);

    // 2. Lấy danh sách đơn hàng thực tế & phiếu ghi nợ và tính tuổi nợ (Debt Aging)
    const ordersRes = await pool.query(`
      SELECT id, order_code, created_at, status, total_amount, paid_amount,
             (total_amount - COALESCE(paid_amount, 0)) as remaining,
             dispatched_at, notes,
             COALESCE(customer_address, carrier_address, '') AS shipping_address
      FROM orders
      WHERE customer_id = $1
        AND (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL)
        AND status NOT IN ('CANCELLED', 'RETURNED')
      ORDER BY created_at DESC
    `, [erpCustomerId]);

    const txPayRes = await pool.query(`
      SELECT id, code AS order_code, created_at, 'PAY_TX' AS status, amount AS total_amount, 0 AS paid_amount,
             amount AS remaining, NULL AS dispatched_at, notes, '' AS shipping_address, TRUE AS is_tx
      FROM debt_transactions
      WHERE customer_id = $1 AND transaction_type = 'PAY'
      ORDER BY created_at DESC
    `, [erpCustomerId]);

    const rawList = [
      ...ordersRes.rows.map(o => ({ ...o, item_key: 'ord_' + o.id, is_tx: false })),
      ...txPayRes.rows.map(t => ({ ...t, item_key: 'tx_' + t.id, is_tx: true }))
    ];

    const now = Date.now();
    let totalUnpaidOrdersCount = 0;
    let totalRemainingFromOrders = 0;

    // Khách thường chuyển khoản chung, không đúng số tiền từng đơn → bù trừ FIFO ảo vào đơn cũ nhất
    const settled = await this.partnerSettled(pool, erpCustomerId);
    const sortedAsc = [...rawList].sort((x, y) => new Date(x.created_at) - new Date(y.created_at) || String(x.item_key).localeCompare(String(y.item_key)));
    const fifo = this.allocateFifo(sortedAsc, settled);

    const orders = rawList.sort((x, y) => new Date(y.created_at) - new Date(x.created_at)).map(o => {
      const al = fifo.get(o.item_key) || fifo.get(o.id) || { paid: 0, remaining: Math.round(parseFloat(o.total_amount || 0)), direct: 0, offset: 0 };
      const totalAmount = Math.round(parseFloat(o.total_amount || 0));
      const paidAmount = al.paid;
      const remaining = Math.max(0, al.remaining);
      const isPaid = remaining <= 0;

      if (!isPaid) {
        totalUnpaidOrdersCount++;
        totalRemainingFromOrders += remaining;
      }

      // Tính tuổi nợ (Số ngày tính từ ngày lập đơn hàng / phát sinh nợ)
      const orderDate = o.created_at ? new Date(o.created_at).getTime() : now;
      const daysOverdue = Math.max(0, Math.floor((now - orderDate) / (1000 * 60 * 60 * 24)));

      // Phân nhóm tuổi nợ
      let aging = {
        days: daysOverdue,
        code: '1_30',
        label: '1 - 30 ngày (Trong hạn)',
        color: 'emerald',
        badge_bg: '#ecfdf5',
        badge_text: '#047857',
        badge_border: '#a7f3d0'
      };

      if (daysOverdue > 90) {
        aging = {
          days: daysOverdue,
          code: 'over_90',
          label: '> 90 ngày (Cảnh báo nợ xấu)',
          color: 'rose',
          badge_bg: '#fff1f2',
          badge_text: '#be123c',
          badge_border: '#fecdd3'
        };
      } else if (daysOverdue > 60) {
        aging = {
          days: daysOverdue,
          code: '61_90',
          label: '61 - 90 ngày (Quá hạn cần thu)',
          color: 'orange',
          badge_bg: '#fff7ed',
          badge_text: '#c2410c',
          badge_border: '#fed7aa'
        };
      } else if (daysOverdue > 30) {
        aging = {
          days: daysOverdue,
          code: '31_60',
          label: '31 - 60 ngày (Quá hạn nhẹ)',
          color: 'amber',
          badge_bg: '#fffbeb',
          badge_text: '#b45309',
          badge_border: '#fde68a'
        };
      }

      return {
        id: o.is_tx ? ('tx_' + o.id) : o.id,
        raw_id: o.id,
        is_tx: !!o.is_tx,
        item_key: o.item_key,
        order_code: o.order_code,
        created_at: o.created_at,
        dispatched_at: o.dispatched_at,
        status: o.status,
        total_amount: totalAmount,
        paid_amount: paidAmount,
        direct_paid_amount: al.direct,
        offset_amount: al.offset,
        remaining_amount: remaining,
        is_paid: isPaid,
        is_partial: !isPaid && paidAmount > 0,
        days_overdue: daysOverdue,
        aging,
        notes: o.notes || '',
        shipping_address: o.shipping_address || ''
      };
    });

    // 3. Lấy 10 giao dịch sổ nợ gần nhất
    const txRes = await pool.query(`
      SELECT id, code, transaction_type, amount, payment_method, notes, reminder_date, created_by, created_at
      FROM debt_transactions
      WHERE customer_id = $1
      ORDER BY created_at DESC
      LIMIT 10
    `, [erpCustomerId]);

    const transactions = txRes.rows.map(t => ({
      id: t.id,
      code: t.code,
      type: t.transaction_type,
      type_label: t.transaction_type === 'RECEIVE' ? 'Thu tiền' : 'Chi trả',
      amount: Math.round(parseFloat(t.amount || 0)),
      payment_method: t.payment_method || 'Chuyển Khoản',
      notes: t.notes || '',
      reminder_date: t.reminder_date,
      created_by: t.created_by,
      created_at: t.created_at
    }));

    return {
      customer: {
        id: cust.id,
        customer_code: cust.customer_code || `KH${cust.id}`,
        name: cust.name,
        phone: cust.phone || '',
        address: cust.address || '',
        tier: tierVal,
        tier_name: TIER_NAMES[tierVal] || 'Khách Lẻ',
        tier_meta: TIER_COLORS[tierVal] || TIER_COLORS[1],
        debt_limit: Math.round(parseFloat(cust.debt_limit || 0)),
        current_debt: Math.round(parseFloat(cust.current_debt || 0)),
        payable_debt: Math.round(parseFloat(cust.payable_debt || 0)),
        total_sales: Math.round(parseFloat(cust.total_sales || 0)),
        vat_company: cust.vat_company || '',
        vat_taxcode: cust.vat_taxcode || '',
        created_at: cust.created_at
      },
      debt_summary: {
        net_balance: netBalance,
        debt_type: netBalance > 0 ? 'RECEIVABLE' : (netBalance < 0 ? 'PAYABLE' : 'ZERO'),
        debt_label: netBalance > 0 ? 'Phải thu' : (netBalance < 0 ? 'Dư có (Cọc/Trả thừa)' : 'Hết nợ'),
        unpaid_orders_count: totalUnpaidOrdersCount,
        unpaid_orders_total: totalRemainingFromOrders,
        is_over_limit: cust.debt_limit > 0 && netBalance > cust.debt_limit
      },
      orders,
      transactions
    };
  }

  /**
   * Liên kết khách Zalo trong SQLite với khách hàng trong PostgreSQL
   */
  async linkZaloCustomerToErp(zaloCustomerId, erpCustomerId) {
    const custRes = await pool.query('SELECT id, customer_code, name, full_name, phone FROM customers WHERE id = $1', [erpCustomerId]);
    if (!custRes.rows.length) {
      throw new Error('Khách hàng ERP không tồn tại.');
    }
    const erp = custRes.rows[0];
    const erpCode = erp.customer_code || `KH${erp.id}`;

    await pool.query(`
      UPDATE zalo_customers 
      SET erp_customer_id = $1, erp_customer_code = $2, updated_at = NOW()
      WHERE id = $3
    `, [erp.id, erpCode, zaloCustomerId]);

    return {
      success: true,
      zalo_customer_id: zaloCustomerId,
      erp_customer_id: erp.id,
      erp_customer_code: erpCode,
      erp_customer_name: erp.full_name || erp.name
    };
  }

  /**
   * Hủy liên kết khách Zalo với ERP
   */
  async unlinkZaloCustomerFromErp(zaloCustomerId) {
    await pool.query(`
      UPDATE zalo_customers 
      SET erp_customer_id = NULL, erp_customer_code = NULL, updated_at = NOW()
      WHERE id = $1
    `, [zaloCustomerId]);

    return { success: true };
  }

  /**
   * Tạo nhanh khách hàng mới trong PostgreSQL SUNGO ERP từ thông tin liên hệ Zalo
   */
  async createErpCustomerFromZalo(zaloCustomerId, { name, phone, address, tier = 1, debt_limit = 0 }) {
    const { rows: custRows } = await pool.query('SELECT * FROM zalo_customers WHERE id = $1', [zaloCustomerId]);
    const zaloCust = custRows[0];
    if (!zaloCust) throw new Error('Không tìm thấy thông tin khách Zalo.');

    const finalName = (name || zaloCust.name || 'Khách Zalo').trim();
    const finalPhone = (phone || zaloCust.phone || '').trim();
    const code = 'KH' + Date.now().toString().slice(-6);
    const tierVal = Math.min(Math.max(parseInt(tier, 10) || 1, 1), 6);
    const debtLimitVal = Math.max(0, parseFloat(debt_limit) || 0);

    const insert = await pool.query(`
      INSERT INTO customers (
        customer_code, name, full_name, phone, address, 
        tier, vip_level, debt_limit, current_debt, payable_debt, created_at
      ) VALUES ($1, $2, $2, $3, $4, $5, $5, $6, 0, 0, NOW())
      RETURNING id, customer_code, name, phone, tier
    `, [code, finalName, finalPhone, address || '', tierVal, debtLimitVal]);

    const newErp = insert.rows[0];

    // Tự động liên kết
    await this.linkZaloCustomerToErp(zaloCustomerId, newErp.id);

    return {
      success: true,
      customer: newErp
    };
  }

  /**
   * Ghi nhận thanh toán cho một đơn hàng cụ thể từ Zalo CRM vào hệ thống SUNGO ERP
   */
  async recordOrderPayment(orderId, amount, { paymentMethod = 'Chuyển Khoản', sourceFund = 'TK_CONG_TY', notes = '', staffName = 'Zalo CRM Staff' } = {}) {
    const amt = parseFloat(amount);
    if (!amt || amt <= 0) throw new Error('Số tiền thanh toán phải lớn hơn 0.');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Kiểm tra đơn hàng
      const ordRes = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
      if (!ordRes.rows.length) throw new Error('Không tìm thấy đơn hàng trong ERP.');
      const order = ordRes.rows[0];

      const currentPaid = parseFloat(order.paid_amount || 0);
      const totalAmount = parseFloat(order.total_amount || 0);
      const newPaid = currentPaid + amt;

      // Cập nhật paid_amount trên đơn hàng
      await client.query('UPDATE orders SET paid_amount = $1 WHERE id = $2', [newPaid, order.id]);

      // 2. Ghi nhận vào debt_transactions
      const txCode = 'GDN-' + Date.now().toString().slice(-8);
      const custId = order.customer_id;
      const custName = order.customer_name || 'Khách Hàng';

      const insertTx = await client.query(`
        INSERT INTO debt_transactions 
        (code, customer_id, customer_name, order_id, order_code, transaction_type, amount, payment_method, source_fund, notes, created_by, created_at)
        VALUES ($1, $2, $3, $4, $5, 'RECEIVE', $6, $7, $8, $9, $10, NOW())
        RETURNING id, code, created_at
      `, [
        txCode, custId, custName, order.id, order.order_code, amt,
        paymentMethod, sourceFund, notes || `Thu tiền đơn hàng #${order.order_code} qua Zalo CRM`, staffName
      ]);

      // 3. Ghi nhận sổ quỹ cash_transactions
      await client.query(`
        INSERT INTO cash_transactions 
        (code, type, target_name, amount, payment_method, category, tax_status, source_fund, notes, customer_id, created_at)
        VALUES ($1, 'THU', $2, $3, $4, 'Thu tiền cọc / công nợ khách hàng', 'KHONG_HOA_DON', $5, $6, $7, NOW())
      `, [
        txCode, custName, amt, paymentMethod, sourceFund,
        notes || `Thu tiền đơn #${order.order_code} từ Zalo CRM`,
        custId
      ]);

      // 4. Cập nhật current_debt và payable_debt trong bảng customers
      const netBal = await this.calculatePartnerBalance(client, custId);
      const curDebt = netBal > 0 ? netBal : 0;
      const payDebt = netBal < 0 ? Math.abs(netBal) : 0;

      await client.query(`
        UPDATE customers 
        SET current_debt = $1, payable_debt = $2
        WHERE id = $3
      `, [curDebt, payDebt, custId]);

      await client.query('UPDATE debt_transactions SET balance_after = $1 WHERE id = $2', [netBal, insertTx.rows[0].id]);

      await client.query('COMMIT');

      return {
        success: true,
        order_code: order.order_code,
        amount: amt,
        new_paid_amount: newPaid,
        remaining_amount: Math.max(0, totalAmount - newPaid),
        net_balance: netBal
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Tạo nội dung tin nhắn nhắc nợ đơn hàng ERP để gửi qua Zalo
   */
  formatOrderReminder(order, erpCustomer, bankInfo) {
    const name = erpCustomer?.name || 'Quý khách';
    const code = order.order_code;
    const total = new Intl.NumberFormat('vi-VN').format(order.total_amount) + ' đ';
    const remaining = new Intl.NumberFormat('vi-VN').format(order.remaining_amount) + ' đ';
    const days = order.days_overdue || 0;
    const bank = bankInfo || 'MB Bank - STK: 123456789 - CTK: SUNGO SOLAR';

    return `Dạ em chào anh/chị ${name} ạ,\nSUNGO xin phép gửi thông tin đối soát đơn hàng #${code}:\n- Tổng tiền: ${total}\n- Số tiền còn lại: ${remaining} (Tuổi nợ: ${days} ngày)\n\nThông tin thanh toán:\n${bank}\nNội dung CK: ${code} thanh toan\n\nNhờ anh/chị thu xếp thanh toán sớm giúp bên em nhé. Em xin cảm ơn ạ!`;
  }

  /**
   * Đồng bộ toàn bộ nhân viên thực tế từ bảng users trong SUNGO ERP (PostgreSQL)
   */
  async syncAllErpStaff() {
    const { rows } = await pool.query(`
      SELECT u.id, u.username, u.full_name, u.role, u.avatar_url,
             e.emp_code, e.phone, e.position, e.status as emp_status
      FROM users u
      LEFT JOIN employees e ON u.id = e.user_id
      ORDER BY u.id ASC
    `);
    return rows.length;
  }
}

const erpSyncService = new ErpSyncService();

module.exports = {
  erpSyncService,
  TIER_NAMES,
  TIER_COLORS
};
