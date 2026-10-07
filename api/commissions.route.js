const express = require('express');
const router = express.Router();
const pool = require('../config/database');

// Helper: Đảm bảo luôn lấy được ID nhân viên hợp lệ (tránh lỗi Foreign Key Constraint)
async function getOrCreateValidEmployeeId(clientOrPool, empRef) {
    try {
        if (empRef !== undefined && empRef !== null && String(empRef).trim() !== '') {
            // 1. Nếu là ID số nguyên, kiểm tra trực tiếp trong bảng employees
            if (typeof empRef === 'number' || (!isNaN(parseInt(empRef)) && String(parseInt(empRef)) === String(empRef).trim())) {
                const check = await clientOrPool.query("SELECT id FROM employees WHERE id = $1", [parseInt(empRef)]);
                if (check.rows.length > 0) return check.rows[0].id;
            }

            // 2. Tìm theo emp_code, user_id hoặc username từ users
            const cleanRef = String(empRef).trim().toUpperCase();
            const checkCode = await clientOrPool.query(`
                SELECT e.id 
                FROM employees e 
                LEFT JOIN users u ON e.user_id = u.id
                WHERE UPPER(e.emp_code) = $1 
                   OR e.user_id::text = $1 
                   OR UPPER(u.emp_id) = $1 
                   OR UPPER(u.username) = $1 
                   OR u.id::text = $1
                LIMIT 1
            `, [cleanRef]);
            if (checkCode.rows.length > 0) return checkCode.rows[0].id;
        }

        // 3. Fallback: Tìm nhân viên Sale/Kinh doanh còn hoạt động
        const saleEmp = await clientOrPool.query(`
            SELECT id FROM employees 
            WHERE status = 'ACTIVE' 
              AND (position ILIKE '%Kinh Doanh%' OR position ILIKE '%Sale%' OR department_id = 2) 
            ORDER BY id ASC LIMIT 1
        `);
        if (saleEmp.rows.length > 0) return saleEmp.rows[0].id;

        // 4. Fallback: Lấy bất kỳ nhân viên ACTIVE nào
        const anyEmp = await clientOrPool.query("SELECT id FROM employees WHERE status = 'ACTIVE' ORDER BY id ASC LIMIT 1");
        if (anyEmp.rows.length > 0) return anyEmp.rows[0].id;

        // 5. Fallback: Lấy bất kỳ nhân viên nào trong bảng
        const firstEmp = await clientOrPool.query("SELECT id FROM employees ORDER BY id ASC LIMIT 1");
        if (firstEmp.rows.length > 0) return firstEmp.rows[0].id;

        // 6. Nếu bảng employees hoàn toàn rỗng, tạo 1 nhân viên quản trị an toàn
        const newEmp = await clientOrPool.query(`
            INSERT INTO employees (
                emp_code, full_name, position, status, commission_rate_wholesale, commission_rate_boq
            ) VALUES ('EMP-ADMIN', 'Quản Trị Viên / Ban Giám Đốc', 'Kinh Doanh & Quản Trị', 'ACTIVE', 5, 10)
            ON CONFLICT (emp_code) DO UPDATE SET status = 'ACTIVE'
            RETURNING id
        `);
        return newEmp.rows[0].id;
    } catch(e) {
        console.error("⚠️ Lỗi getOrCreateValidEmployeeId:", e.message);
        try {
            const fallback = await pool.query("SELECT id FROM employees LIMIT 1");
            if (fallback.rows.length > 0) return fallback.rows[0].id;
        } catch(err){}
        return null;
    }
}

// Helper: Lấy danh sách ID nhân viên mà user hiện tại được phép xem theo RBAC
async function getAllowedEmployeeIds(userRole, userEmpId) {
    if (!userRole || ['ADMIN', 'SUPER_ADMIN', 'KE_TOAN', 'GIAM_DOC'].includes(userRole.toUpperCase())) {
        return null; // Được xem tất cả
    }

    const cleanEmpId = (userEmpId || '').trim().toUpperCase();
    if (!cleanEmpId) return [];

    // Tìm hồ sơ nhân viên của người dùng hiện tại (qua emp_code, user_id, username, emp_id)
    const meRes = await pool.query(`
        SELECT e.id, e.emp_code, e.department_id, e.department_role 
        FROM employees e 
        LEFT JOIN users u ON e.user_id = u.id
        WHERE UPPER(e.emp_code) = $1 
           OR e.user_id::text = $1 
           OR UPPER(u.emp_id) = $1 
           OR UPPER(u.username) = $1 
           OR u.id::text = $1
        LIMIT 1
    `, [cleanEmpId]);

    if (meRes.rows.length === 0) return [];
    const me = meRes.rows[0];

    // Nếu là Trưởng phòng kinh doanh (hoặc vai trò MANAGER / SALE_LEAD / TRUONG_PHONG_KD)
    if (me.department_role === 'MANAGER' || ['TRUONG_PHONG_KD', 'SALE_LEAD', 'SALE_ADMIN'].includes(userRole.toUpperCase())) {
        const teamRes = await pool.query(
            "SELECT id FROM employees WHERE id = $1 OR manager_id = $1 OR department_id = $2",
            [me.id, me.department_id]
        );
        return teamRes.rows.map(r => r.id);
    }

    // Nhân viên kinh doanh thường (SALE): CHỈ xem của chính mình
    return [me.id];
}

// 1. Lấy danh sách hoa hồng (kèm phân quyền dữ liệu theo vai trò)
router.get('/', async (req, res) => {
    try {
        const { employee_id, paid_status, ref_type, period, commission_type, user_role, user_empid } = req.query;
        let query = `
            SELECT sc.*,
                   e.emp_code,
                   e.full_name AS employee_name,
                   e.commission_rate_wholesale AS emp_rate_ws,
                   e.commission_rate_boq AS emp_rate_boq,
                   e.commission_rate_manager_wholesale,
                   e.commission_rate_manager_boq,
                   COALESCE(e.min_revenue_threshold, e.min_gross_profit_threshold * 10, 0) AS min_revenue_threshold,
                   e.min_gross_profit_threshold,
                   e.department_role,
                   d.dept_name,
                   sub.full_name AS subordinate_name,
                   sub.emp_code AS subordinate_code
            FROM sales_commissions sc
            LEFT JOIN employees e ON sc.employee_id = e.id
            LEFT JOIN departments d ON e.department_id = d.id
            LEFT JOIN employees sub ON sc.subordinate_id = sub.id
            WHERE 1=1
        `;
        const params = [];

        // Phân quyền theo vai trò (RBAC)
        const allowedIds = await getAllowedEmployeeIds(user_role, user_empid);
        if (allowedIds !== null) {
            if (allowedIds.length === 0) {
                return res.json({ success: true, data: [] });
            }
            params.push(allowedIds);
            query += ` AND sc.employee_id = ANY($${params.length})`;
        }

        if (employee_id) {
            params.push(employee_id);
            query += ` AND (sc.employee_id = $${params.length} OR sc.subordinate_id = $${params.length})`;
        }
        if (paid_status) {
            params.push(paid_status);
            query += ` AND sc.paid_status = $${params.length}`;
        }
        if (ref_type) {
            params.push(ref_type);
            query += ` AND sc.ref_type = $${params.length}`;
        }
        if (commission_type) {
            params.push(commission_type);
            query += ` AND sc.commission_type = $${params.length}`;
        }
        if (period && period !== 'all') {
            if (period === 'unassigned') {
                query += " AND sc.payroll_period IS NULL";
            } else {
                params.push(period);
                query += ` AND (sc.payroll_period = $${params.length} OR (sc.payroll_period IS NULL AND to_char(sc.created_at, 'YYYY-MM') = $${params.length}))`;
            }
        }

        query += " ORDER BY sc.id DESC";
        const result = await pool.query(query, params);

        // Bảo mật thông tin lợi nhuận: Không cho nhân viên SALE xem giá vốn COGS và LN gộp
        const isManagement = ['ADMIN', 'SUPER_ADMIN', 'KE_TOAN', 'GIAM_DOC', 'TRUONG_PHONG_KD', 'SALE_ADMIN', 'SALE_LEAD'].includes((user_role || '').toUpperCase());
        const rows = result.rows.map(row => {
            if (!isManagement) {
                return {
                    ...row,
                    cogs_amount: null,
                    gross_profit: null
                };
            }
            return row;
        });

        res.json({ success: true, data: rows });
    } catch (err) {
        console.error('Lỗi lấy danh sách hoa hồng:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 2. Thống kê tổng quan hoa hồng & Đo lường KPI theo Ngưỡng Lợi Nhuận Gộp Tối Thiểu
router.get('/summary', async (req, res) => {
    try {
        const { user_role, user_empid, period, employee_id } = req.query;
        const allowedIds = await getAllowedEmployeeIds(user_role, user_empid);

        let whereClause = "1=1";
        const params = [];
        if (allowedIds !== null) {
            if (allowedIds.length === 0) {
                return res.json({
                    success: true,
                    summary: { total_commission: 0, pending_commission: 0, eligible_commission: 0, paid_commission: 0, total_records: 0, eligible_count: 0 },
                    byEmployee: []
                });
            }
            params.push(allowedIds);
            whereClause += ` AND employee_id = ANY($${params.length})`;
        }

        if (employee_id) {
            params.push(parseInt(employee_id) || employee_id);
            whereClause += ` AND employee_id = $${params.length}`;
        }

        if (period && period !== 'all') {
            if (period === 'unassigned') {
                whereClause += " AND payroll_period IS NULL";
            } else {
                params.push(period);
                whereClause += ` AND (payroll_period = $${params.length} OR (payroll_period IS NULL AND to_char(created_at, 'YYYY-MM') = $${params.length}))`;
            }
        }

        const summaryRes = await pool.query(`
            SELECT 
                COALESCE(SUM(revenue_amount), 0) AS total_revenue,
                COALESCE(SUM(cogs_amount), 0) AS total_cogs,
                COALESCE(SUM(gross_profit), 0) AS total_gross_profit,
                COALESCE(SUM(commission_amount), 0) AS total_commission,
                COALESCE(SUM(CASE WHEN paid_status = 'PENDING' THEN commission_amount ELSE 0 END), 0) AS pending_commission,
                COALESCE(SUM(CASE WHEN paid_status = 'ELIGIBLE' THEN commission_amount ELSE 0 END), 0) AS eligible_commission,
                COALESCE(SUM(CASE WHEN paid_status = 'PAID' OR paid_status = 'INCLUDED_PAYROLL' THEN commission_amount ELSE 0 END), 0) AS paid_commission,
                COALESCE(SUM(CASE WHEN commission_type = 'MANAGER_OVERRIDE' THEN commission_amount ELSE 0 END), 0) AS total_manager_override_commission,
                COUNT(id) AS total_records,
                COUNT(CASE WHEN paid_status = 'ELIGIBLE' THEN 1 END) AS eligible_count
            FROM sales_commissions
            WHERE ${whereClause}
        `, params);

        // Thống kê chi tiết theo từng nhân viên kèm kiểm tra Ngưỡng Điểm Hòa Vốn (Break-Even Marginal Threshold)
        let empWhere = "e.status = 'ACTIVE'";
        const empParams = [];
        if (allowedIds !== null) {
            empParams.push(allowedIds);
            empWhere += ` AND e.id = ANY($${empParams.length})`;
        }
        if (employee_id) {
            empParams.push(parseInt(employee_id) || employee_id);
            empWhere += ` AND e.id = $${empParams.length}`;
        }

        let periodJoinCond = "";
        if (period && period !== 'all') {
            if (period === 'unassigned') {
                periodJoinCond = " AND sc.payroll_period IS NULL";
            } else {
                empParams.push(period);
                periodJoinCond = ` AND (sc.payroll_period = $${empParams.length} OR (sc.payroll_period IS NULL AND to_char(sc.created_at, 'YYYY-MM') = $${empParams.length}))`;
            }
        }

        const empSummaryRes = await pool.query(`
            SELECT 
                e.id AS employee_id,
                e.emp_code,
                e.full_name,
                e.position,
                e.department_role,
                COALESCE(e.commission_rate_wholesale, 5) AS rate_wholesale,
                COALESCE(e.commission_rate_boq, 10) AS rate_boq,
                COALESCE(e.commission_rate_manager_wholesale, 2) AS rate_manager_wholesale,
                COALESCE(e.commission_rate_manager_boq, 3) AS rate_manager_boq,
                COALESCE(e.min_revenue_threshold, e.min_gross_profit_threshold * 10, 0) AS min_revenue_threshold,
                COALESCE(e.min_gross_profit_threshold, 0) AS min_gross_profit_threshold,
                (SELECT COUNT(*) FROM employees sub WHERE sub.manager_id = e.id AND sub.status = 'ACTIVE') AS subordinate_count,
                COUNT(sc.id) AS total_orders,
                COALESCE(SUM(sc.revenue_amount), 0) AS total_revenue,
                COALESCE(SUM(CASE WHEN sc.commission_type = 'DIRECT' THEN sc.revenue_amount ELSE 0 END), 0) AS direct_revenue,
                COALESCE(SUM(sc.gross_profit), 0) AS total_gross_profit,
                COALESCE(SUM(CASE WHEN sc.commission_type = 'DIRECT' THEN sc.gross_profit ELSE 0 END), 0) AS direct_gross_profit,
                COALESCE(SUM(sc.commission_amount), 0) AS raw_commission,
                COALESCE(SUM(CASE WHEN sc.commission_type = 'DIRECT' THEN sc.commission_amount ELSE 0 END), 0) AS raw_direct_commission,
                COALESCE(SUM(CASE WHEN sc.commission_type = 'MANAGER_OVERRIDE' THEN sc.commission_amount ELSE 0 END), 0) AS raw_manager_commission,
                COALESCE(SUM(CASE WHEN sc.paid_status = 'ELIGIBLE' AND sc.commission_type = 'DIRECT' THEN sc.commission_amount ELSE 0 END), 0) AS raw_eligible_direct_comm,
                COALESCE(SUM(CASE WHEN sc.paid_status = 'ELIGIBLE' AND sc.commission_type = 'MANAGER_OVERRIDE' THEN sc.commission_amount ELSE 0 END), 0) AS raw_eligible_mgr_comm,
                COALESCE(SUM(CASE WHEN sc.paid_status = 'ELIGIBLE' THEN sc.commission_amount ELSE 0 END), 0) AS raw_eligible_commission
            FROM employees e
            LEFT JOIN sales_commissions sc ON e.id = sc.employee_id ${periodJoinCond}
            WHERE ${empWhere}
            GROUP BY e.id, e.emp_code, e.full_name, e.position, e.department_role, e.commission_rate_wholesale, e.commission_rate_boq, e.commission_rate_manager_wholesale, e.commission_rate_manager_boq, e.min_gross_profit_threshold, e.min_revenue_threshold
            ORDER BY e.id ASC
        `, empParams);

        // Lấy dữ liệu chi tiết hoa hồng quản lý theo từng cặp (Trưởng phòng, Cấp dưới)
        let mgrPeriodCond = "";
        const mgrParams = [];
        if (period && period !== 'all') {
            if (period === 'unassigned') {
                mgrPeriodCond = " AND sc.payroll_period IS NULL";
            } else {
                mgrParams.push(period);
                mgrPeriodCond = ` AND (sc.payroll_period = $1 OR (sc.payroll_period IS NULL AND to_char(sc.created_at, 'YYYY-MM') = $1))`;
            }
        }

        let mgrEmpCond = "";
        if (employee_id) {
            mgrParams.push(parseInt(employee_id) || employee_id);
            mgrEmpCond = ` AND (sc.employee_id = $${mgrParams.length} OR sc.subordinate_id = $${mgrParams.length})`;
        }

        const mgrSubRes = await pool.query(`
            SELECT 
                sc.employee_id AS manager_id,
                sc.subordinate_id,
                sub.emp_code AS sub_code,
                sub.full_name AS sub_name,
                COALESCE(sub.min_revenue_threshold, sub.min_gross_profit_threshold * 10, 0) AS sub_threshold,
                COALESCE(SUM(sc.revenue_amount), 0) AS sub_order_rev,
                COALESCE(SUM(sc.commission_amount), 0) AS raw_mgr_comm,
                COALESCE(SUM(CASE WHEN sc.paid_status = 'ELIGIBLE' THEN sc.commission_amount ELSE 0 END), 0) AS raw_eligible_mgr_comm
            FROM sales_commissions sc
            JOIN employees sub ON sc.subordinate_id = sub.id
            WHERE sc.commission_type = 'MANAGER_OVERRIDE' AND sc.subordinate_id IS NOT NULL ${mgrPeriodCond} ${mgrEmpCond}
            GROUP BY sc.employee_id, sc.subordinate_id, sub.emp_code, sub.full_name, sub.min_revenue_threshold, sub.min_gross_profit_threshold
        `, mgrParams);

        // Bản đồ tỷ lệ vượt ngưỡng hòa vốn của từng nhân viên cấp dưới (subordinate excess ratio map) dựa trên DOANH SỐ
        const subExcessMap = {};
        empSummaryRes.rows.forEach(emp => {
            const minThreshold = parseFloat(emp.min_revenue_threshold) || 0;
            const directRev = parseFloat(emp.direct_revenue) || 0;
            const excessRev = Math.max(0, directRev - minThreshold);
            const isReached = minThreshold === 0 || directRev >= minThreshold;
            // Chuẩn hóa: Đạt KPI thì hưởng 100% hoa hồng, chưa đạt thì = 0 đ (khớp 100% với công thức bảng lương)
            const excessRatio = isReached ? 1.0 : 0.0;
            subExcessMap[emp.employee_id] = {
                threshold: minThreshold,
                direct_revenue: directRev,
                excess_revenue: excessRev,
                excess_ratio: excessRatio,
                is_reached: isReached
            };
        });

        // Bản đồ gom hoa hồng quản lý cho từng trưởng phòng
        const mgrCommsByManager = {};
        mgrSubRes.rows.forEach(row => {
            if (!mgrCommsByManager[row.manager_id]) {
                mgrCommsByManager[row.manager_id] = [];
            }
            const subStat = subExcessMap[row.subordinate_id] || { excess_ratio: 0, excess_revenue: 0, threshold: 0, direct_revenue: 0, is_reached: false };
            const effectiveSubMgrComm = Math.round(parseFloat(row.raw_mgr_comm) * subStat.excess_ratio);
            const effectiveEligibleSubMgrComm = Math.round(parseFloat(row.raw_eligible_mgr_comm) * subStat.excess_ratio);

            mgrCommsByManager[row.manager_id].push({
                subordinate_id: row.subordinate_id,
                subordinate_code: row.sub_code,
                subordinate_name: row.sub_name,
                sub_threshold: subStat.threshold,
                sub_direct_revenue: subStat.direct_revenue,
                sub_excess_revenue: subStat.excess_revenue,
                sub_excess_ratio: subStat.excess_ratio,
                sub_is_reached: subStat.is_reached,
                raw_mgr_comm: parseFloat(row.raw_mgr_comm) || 0,
                effective_mgr_comm: effectiveSubMgrComm,
                raw_eligible_mgr_comm: parseFloat(row.raw_eligible_mgr_comm) || 0,
                effective_eligible_mgr_comm: effectiveEligibleSubMgrComm
            });
        });

        // Tính toán lại hoa hồng theo cơ chế ĐẠT NGƯỠNG DOANH SỐ KPI (Break-Even Revenue Threshold)
        let grandTotalEffectiveCommission = 0;
        let grandEligibleEffectiveCommission = 0;

        const processedByEmployee = empSummaryRes.rows.map(emp => {
            const minThreshold = parseFloat(emp.min_revenue_threshold) || 0;
            const directRev = parseFloat(emp.direct_revenue) || 0;
            const rawDirectComm = parseFloat(emp.raw_direct_commission) || 0;
            const rawEligibleDirectComm = parseFloat(emp.raw_eligible_direct_comm) || 0;

            const isThresholdReached = minThreshold === 0 || directRev >= minThreshold;
            const excessRev = Math.max(0, directRev - minThreshold);
            const excessRatio = isThresholdReached ? 1.0 : 0.0;
            const progressPercent = minThreshold > 0 ? Math.min(100, Math.round((directRev / minThreshold) * 100)) : 100;

            // 1. Hoa hồng bán hàng trực tiếp của nhân viên (hưởng 100% khi đạt ngưỡng KPI doanh số)
            const effectiveDirectComm = isThresholdReached ? rawDirectComm : 0;
            const effectiveEligibleDirectComm = isThresholdReached ? rawEligibleDirectComm : 0;

            // 2. Hoa hồng quản lý đội nhóm của Trưởng phòng (hưởng theo cấp dưới đạt ngưỡng doanh số)
            const subMgrList = mgrCommsByManager[emp.employee_id] || [];
            const effectiveMgrComm = subMgrList.reduce((sum, item) => sum + item.effective_mgr_comm, 0);
            const effectiveEligibleMgrComm = subMgrList.reduce((sum, item) => sum + item.effective_eligible_mgr_comm, 0);
            const rawMgrComm = parseFloat(emp.raw_manager_commission) || 0;

            const totalEffectiveComm = effectiveDirectComm + effectiveMgrComm;
            const totalEffectiveEligibleComm = effectiveEligibleDirectComm + effectiveEligibleMgrComm;

            grandTotalEffectiveCommission += totalEffectiveComm;
            grandEligibleEffectiveCommission += totalEffectiveEligibleComm;

            let thresholdNote = '';
            if (minThreshold === 0) {
                thresholdNote = 'Không áp dụng ngưỡng doanh số KPI (Hưởng 100% hoa hồng)';
            } else if (isThresholdReached) {
                thresholdNote = `Đã đạt ngưỡng KPI Doanh số (+${excessRev.toLocaleString('vi-VN')} đ). Hưởng 100% hoa hồng theo quy chế.`;
            } else {
                const missing = minThreshold - directRev;
                thresholdNote = `Chưa đạt KPI Doanh số: ${directRev.toLocaleString('vi-VN')} / ${minThreshold.toLocaleString('vi-VN')} đ (còn thiếu ${missing.toLocaleString('vi-VN')} đ) -> Thưởng = 0 đ`;
            }

            return {
                ...emp,
                min_revenue_threshold: minThreshold,
                min_gross_profit_threshold: parseFloat(emp.min_gross_profit_threshold) || 0,
                total_revenue: parseFloat(emp.total_revenue) || 0,
                direct_revenue: directRev,
                excess_revenue: excessRev,
                total_gross_profit: parseFloat(emp.total_gross_profit) || 0,
                direct_gross_profit: parseFloat(emp.direct_gross_profit) || 0,
                excess_ratio: excessRatio,
                is_threshold_reached: isThresholdReached,
                threshold_progress_percent: progressPercent,
                total_commission: totalEffectiveComm,
                direct_commission: effectiveDirectComm,
                manager_commission: effectiveMgrComm,
                eligible_commission: totalEffectiveEligibleComm,
                raw_direct_commission: rawDirectComm,
                raw_manager_commission: rawMgrComm,
                subordinate_override_breakdown: subMgrList,
                threshold_note: thresholdNote
            };
        });

        const rawSummary = summaryRes.rows[0] || {};
        const isManagement = ['ADMIN', 'SUPER_ADMIN', 'KE_TOAN', 'GIAM_DOC', 'TRUONG_PHONG_KD', 'SALE_ADMIN', 'SALE_LEAD'].includes((user_role || '').toUpperCase());

        let finalSummary = {
            ...rawSummary,
            total_commission: grandTotalEffectiveCommission,
            eligible_commission: grandEligibleEffectiveCommission
        };

        let finalByEmployee = processedByEmployee;

        if (!isManagement) {
            // Không cho SALE thấy COGS và Lợi Nhuận Gộp
            finalSummary.total_cogs = null;
            finalSummary.total_gross_profit = null;

            finalByEmployee = processedByEmployee.map(emp => {
                const {
                    total_gross_profit,
                    direct_gross_profit,
                    excess_gross_profit,
                    min_gross_profit_threshold,
                    ...cleanEmp
                } = emp;
                return {
                    ...cleanEmp,
                    total_cogs: null,
                    total_gross_profit: null,
                    direct_gross_profit: null,
                    excess_gross_profit: null
                };
            });
        }

        res.json({
            success: true,
            summary: finalSummary,
            byEmployee: finalByEmployee
        });
    } catch (err) {
        console.error('Lỗi summary hoa hồng:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 3. Đồng bộ & Tự động tính hoa hồng từ ĐƠN HÀNG KHÁCH SỈ (Theo % riêng của từng nhân viên & Hoa hồng Quản lý Trưởng phòng)
router.post('/sync-orders', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 1. Tự động dọn sạch các bản ghi hoa hồng của đơn nháp (PENDING), chưa xuất kho hoặc đã hủy/trả
        await client.query(`
            DELETE FROM sales_commissions sc
            WHERE sc.ref_type IN ('ORDER', 'ORDER_MANAGER')
              AND (
                sc.ref_id NOT IN (
                  SELECT o.id::text FROM orders o
                  WHERE (o.status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR o.dispatched_at IS NOT NULL)
                    AND o.status NOT IN ('CANCELLED', 'RETURNED')
                )
              )
        `);

        // 2. Lấy các đơn hàng ĐÃ CÓ LỆNH XUẤT KHO HOẶC HOÀN TẤT (chuẩn Sổ Nợ & Kế Toán)
        const ordersRes = await client.query(`
            SELECT o.id, o.order_code, o.customer_id, o.customer_name, o.total_amount, o.paid_amount, o.status, o.employee_id, o.created_at,
                   o.cost_of_goods, o.gross_profit,
                   COALESCE(SUM(oi.quantity * COALESCE(
                       NULLIF(NULLIF(p.import_price::text, '')::numeric, 0),
                       NULLIF(NULLIF(p.wholesale_price::text, '')::numeric * 0.90, 0),
                       oi.price * 0.88,
                       0
                   )), 0) AS total_cogs,
                   COALESCE(SUM(oi.quantity * oi.price), o.total_amount) AS calc_revenue
            FROM orders o
            LEFT JOIN order_items oi ON oi.order_id = o.id
            LEFT JOIN products p ON oi.product_id = p.id
            WHERE (o.status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR o.dispatched_at IS NOT NULL)
              AND o.status NOT IN ('CANCELLED', 'RETURNED')
            GROUP BY o.id, o.order_code, o.customer_id, o.customer_name, o.total_amount, o.paid_amount, o.status, o.employee_id, o.created_at, o.cost_of_goods, o.gross_profit
        `);

        let syncedCount = 0;

        for (const ord of ordersRes.rows) {
            const rev = parseFloat(ord.calc_revenue) || parseFloat(ord.total_amount) || 0;
            let cogs = parseFloat(ord.cost_of_goods) || parseFloat(ord.total_cogs) || 0;
            if (cogs <= 0 && rev > 0) {
                cogs = Math.round(rev * 0.88);
            }
            let grossProfit = parseFloat(ord.gross_profit);
            if (isNaN(grossProfit) || grossProfit <= 0 || grossProfit >= rev) {
                grossProfit = Math.max(0, rev - cogs);
            }
            // Kiểm soát cận trên: Không cho phép tỷ suất lợi nhuận bán sỉ thiết bị vượt quá 50%
            if (grossProfit > rev * 0.50 && rev > 0) {
                grossProfit = Math.round(rev * 0.15);
                cogs = rev - grossProfit;
            }
            const assignedEmpId = await getOrCreateValidEmployeeId(client, ord.employee_id);

            // 3.1. Lấy thông tin nhân viên sale & cấu hình hoa hồng cá nhân
            let commissionRate = 5;
            let empDetails = null;
            if (assignedEmpId) {
                const empRateRes = await client.query(`
                    SELECT e.id, e.full_name, e.emp_code, e.manager_id, e.department_id,
                           COALESCE(e.commission_rate_wholesale, 5) AS rate_wholesale,
                           m.id AS mgr_id, m.full_name AS mgr_name, m.emp_code AS mgr_code, m.status AS mgr_status,
                           COALESCE(m.commission_rate_manager_wholesale, 2) AS mgr_rate_ws
                    FROM employees e
                    LEFT JOIN departments d ON e.department_id = d.id
                    LEFT JOIN employees m ON COALESCE(e.manager_id, CASE WHEN d.manager_emp_id != e.id THEN d.manager_emp_id ELSE NULL END) = m.id
                    WHERE e.id = $1
                `, [assignedEmpId]);

                if (empRateRes.rows.length > 0) {
                    empDetails = empRateRes.rows[0];
                    commissionRate = parseFloat(empDetails.rate_wholesale) || 5;
                }
            }
            const commissionAmount = Math.round(grossProfit * (commissionRate / 100));

            // Kiểm tra trạng thái thanh toán
            const isFullyPaid = (parseFloat(ord.paid_amount) || 0) >= (parseFloat(ord.total_amount) || 0) && (parseFloat(ord.total_amount) || 0) > 0;
            const paidStatus = isFullyPaid ? 'ELIGIBLE' : 'PENDING';

            // 3.2. Đồng bộ Hoa hồng Trực tiếp của Sale (DIRECT)
            const checkExist = await client.query(
                "SELECT id, paid_status FROM sales_commissions WHERE ref_type = 'ORDER' AND ref_id = $1",
                [String(ord.id)]
            );

            if (checkExist.rows.length === 0) {
                await client.query(`
                    INSERT INTO sales_commissions (
                        employee_id, subordinate_id, commission_type, ref_type, ref_id, ref_code, customer_name,
                        revenue_amount, cogs_amount, gross_profit, commission_rate,
                        commission_amount, paid_status, notes, created_at
                    ) VALUES ($1, NULL, 'DIRECT', 'ORDER', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
                `, [
                    assignedEmpId, String(ord.id), ord.order_code || ('DH-' + ord.id),
                    ord.customer_name || 'Khách hàng', rev, cogs, grossProfit, commissionRate,
                    commissionAmount, paidStatus, `Tự động tính ${commissionRate}% Lợi nhuận gộp Đơn sỉ`,
                    ord.created_at || new Date()
                ]);
                syncedCount++;
            } else {
                if (checkExist.rows[0].paid_status !== 'PAID') {
                    await client.query(`
                        UPDATE sales_commissions 
                        SET paid_status = $1, revenue_amount = $2, cogs_amount = $3, gross_profit = $4, 
                            commission_amount = $5, employee_id = COALESCE($6, employee_id),
                            created_at = COALESCE($8, created_at)
                        WHERE id = $7
                    `, [paidStatus, rev, cogs, grossProfit, commissionAmount, assignedEmpId, checkExist.rows[0].id, ord.created_at]);
                }
            }

            // 3.3. KỊCH BẢN HOA HỒNG QUẢN LÝ CHO TRƯỞNG PHÒNG (MANAGER OVERRIDE COMMISSION)
            if (empDetails && empDetails.mgr_id && empDetails.mgr_id !== assignedEmpId && empDetails.mgr_status === 'ACTIVE') {
                const mgrRate = parseFloat(empDetails.mgr_rate_ws) || 0;
                if (mgrRate > 0) {
                    const mgrCommAmount = Math.round(grossProfit * (mgrRate / 100));
                    const checkMgrExist = await client.query(
                        "SELECT id, paid_status FROM sales_commissions WHERE ref_type = 'ORDER_MANAGER' AND ref_id = $1 AND employee_id = $2",
                        [String(ord.id), empDetails.mgr_id]
                    );

                    if (checkMgrExist.rows.length === 0) {
                        await client.query(`
                            INSERT INTO sales_commissions (
                                employee_id, subordinate_id, commission_type, ref_type, ref_id, ref_code, customer_name,
                                revenue_amount, cogs_amount, gross_profit, commission_rate,
                                commission_amount, paid_status, notes, created_at
                            ) VALUES ($1, $2, 'MANAGER_OVERRIDE', 'ORDER_MANAGER', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
                        `, [
                            empDetails.mgr_id, assignedEmpId, String(ord.id), 'QL-' + (ord.order_code || ('DH-' + ord.id)),
                            ord.customer_name || 'Khách hàng', rev, cogs, grossProfit, mgrRate,
                            mgrCommAmount, paidStatus, `Hoa hồng Quản lý Trưởng phòng (${mgrRate}% LN gộp) - Đơn do NV ${empDetails.full_name} (${empDetails.emp_code}) chốt`,
                            ord.created_at || new Date()
                        ]);
                        syncedCount++;
                    } else {
                        if (checkMgrExist.rows[0].paid_status !== 'PAID') {
                            await client.query(`
                                UPDATE sales_commissions 
                                SET paid_status = $1, revenue_amount = $2, cogs_amount = $3, gross_profit = $4, 
                                    commission_amount = $5, subordinate_id = $6,
                                    created_at = COALESCE($8, created_at)
                                WHERE id = $7
                            `, [paidStatus, rev, cogs, grossProfit, mgrCommAmount, assignedEmpId, checkMgrExist.rows[0].id, ord.created_at]);
                        }
                    }
                }
            }
        }

        await client.query('COMMIT');
        res.json({ success: true, message: `Đã đồng bộ hoa hồng ${syncedCount} đơn hàng mới thành công!`, syncedCount });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('Lỗi đồng bộ hoa hồng đơn hàng:', err.message);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

// 4. Đồng bộ & Tự động tính hoa hồng từ BÁO GIÁ BOQ / HỢP ĐỒNG EPC ĐỘC LẬP
router.post('/sync-boq', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // Dọn sạch các hợp đồng bán hàng bị trùng với đơn hàng sỉ (hợp đồng có order_id)
        await client.query(`
            DELETE FROM sales_commissions
            WHERE ref_type IN ('CONTRACT', 'CONTRACT_MANAGER')
              AND ref_id IN (SELECT id::text FROM contracts WHERE order_id IS NOT NULL)
        `);

        // Lấy danh sách hợp đồng BOQ / EPC độc lập (không thuộc đơn hàng sỉ đã tính)
        const contractsRes = await client.query(`
            SELECT c.*, o.employee_id AS order_employee_id
            FROM contracts c
            LEFT JOIN orders o ON c.order_id = o.id
            WHERE c.contract_status != 'CANCELLED'
              AND c.order_id IS NULL
        `);
        let syncedCount = 0;

        for (const c of contractsRes.rows) {
            const rev = parseFloat(c.total_value) || 0;
            // Dự án EPC: Giả định Giá vốn thiết bị & nhân công ~ 75% doanh thu (Biên LN ~ 25%)
            const cogs = Math.round(rev * 0.75);
            const grossProfit = Math.max(0, rev - cogs);
            
            const rawEmp = c.employee_id || c.order_employee_id || null;
            const assignedEmpId = await getOrCreateValidEmployeeId(client, rawEmp);

            // 4.1. Lấy thông tin sale & cấu hình hoa hồng BOQ
            let commissionRate = 10;
            let empDetails = null;
            if (assignedEmpId) {
                const empRateRes = await client.query(`
                    SELECT e.id, e.full_name, e.emp_code, e.manager_id, e.department_id,
                           COALESCE(e.commission_rate_boq, 10) AS rate_boq,
                           m.id AS mgr_id, m.full_name AS mgr_name, m.emp_code AS mgr_code, m.status AS mgr_status,
                           COALESCE(m.commission_rate_manager_boq, 3) AS mgr_rate_boq
                    FROM employees e
                    LEFT JOIN departments d ON e.department_id = d.id
                    LEFT JOIN employees m ON COALESCE(e.manager_id, CASE WHEN d.manager_emp_id != e.id THEN d.manager_emp_id ELSE NULL END) = m.id
                    WHERE e.id = $1
                `, [assignedEmpId]);

                if (empRateRes.rows.length > 0) {
                    empDetails = empRateRes.rows[0];
                    commissionRate = parseFloat(empDetails.rate_boq) || 10;
                }
            }
            const commissionAmount = Math.round(grossProfit * (commissionRate / 100));

            const isPaid = (parseFloat(c.paid_amount) || 0) >= rev && rev > 0;
            const paidStatus = isPaid ? 'ELIGIBLE' : (parseFloat(c.paid_amount) > 0 ? 'ELIGIBLE' : 'PENDING');

            // 4.2. Đồng bộ Hoa hồng Trực tiếp BOQ
            const checkExist = await client.query(
                "SELECT id, paid_status FROM sales_commissions WHERE ref_type = 'CONTRACT' AND ref_id = $1",
                [String(c.id)]
            );

            if (checkExist.rows.length === 0) {
                await client.query(`
                    INSERT INTO sales_commissions (
                        employee_id, subordinate_id, commission_type, ref_type, ref_id, ref_code, customer_name,
                        revenue_amount, cogs_amount, gross_profit, commission_rate,
                        commission_amount, paid_status, notes, created_at
                    ) VALUES ($1, NULL, 'DIRECT', 'CONTRACT', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
                `, [
                    assignedEmpId, String(c.id), c.contract_code || ('HD-' + c.id),
                    c.customer_name || 'Khách hàng dự án', rev, cogs, grossProfit, commissionRate,
                    commissionAmount, paidStatus, `Tự động tính ${commissionRate}% Lợi nhuận gộp Báo giá BOQ / EPC`,
                    c.created_at || new Date()
                ]);
                syncedCount++;
            } else {
                if (checkExist.rows[0].paid_status !== 'PAID') {
                    await client.query(`
                        UPDATE sales_commissions 
                        SET paid_status = $1, revenue_amount = $2, cogs_amount = $3, gross_profit = $4, 
                            commission_amount = $5, employee_id = COALESCE($6, employee_id),
                            created_at = COALESCE($8, created_at)
                        WHERE id = $7
                    `, [paidStatus, rev, cogs, grossProfit, commissionAmount, assignedEmpId, checkExist.rows[0].id, c.created_at]);
                }
            }

            // 4.3. KỊCH BẢN HOA HỒNG QUẢN LÝ BOQ CHO TRƯỞNG PHÒNG
            if (empDetails && empDetails.mgr_id && empDetails.mgr_id !== assignedEmpId && empDetails.mgr_status === 'ACTIVE') {
                const mgrBoqRate = parseFloat(empDetails.mgr_rate_boq) || 0;
                if (mgrBoqRate > 0) {
                    const mgrBoqCommAmount = Math.round(grossProfit * (mgrBoqRate / 100));
                    const checkMgrExist = await client.query(
                        "SELECT id, paid_status FROM sales_commissions WHERE ref_type = 'CONTRACT_MANAGER' AND ref_id = $1 AND employee_id = $2",
                        [String(c.id), empDetails.mgr_id]
                    );

                    if (checkMgrExist.rows.length === 0) {
                        await client.query(`
                            INSERT INTO sales_commissions (
                                employee_id, subordinate_id, commission_type, ref_type, ref_id, ref_code, customer_name,
                                revenue_amount, cogs_amount, gross_profit, commission_rate,
                                commission_amount, paid_status, notes, created_at
                            ) VALUES ($1, $2, 'MANAGER_OVERRIDE', 'CONTRACT_MANAGER', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
                        `, [
                            empDetails.mgr_id, assignedEmpId, String(c.id), 'QL-' + (c.contract_code || ('HD-' + c.id)),
                            c.customer_name || 'Khách hàng dự án', rev, cogs, grossProfit, mgrBoqRate,
                            mgrBoqCommAmount, paidStatus, `Hoa hồng Quản lý Trưởng phòng (${mgrBoqRate}% LN gộp) - Báo giá BOQ do NV ${empDetails.full_name} (${empDetails.emp_code}) chốt`,
                            c.created_at || new Date()
                        ]);
                        syncedCount++;
                    } else {
                        if (checkMgrExist.rows[0].paid_status !== 'PAID') {
                            await client.query(`
                                UPDATE sales_commissions 
                                SET paid_status = $1, revenue_amount = $2, cogs_amount = $3, gross_profit = $4, 
                                    commission_amount = $5, subordinate_id = $6,
                                    created_at = COALESCE($8, created_at)
                                WHERE id = $7
                            `, [paidStatus, rev, cogs, grossProfit, mgrBoqCommAmount, assignedEmpId, checkMgrExist.rows[0].id, c.created_at]);
                        }
                    }
                }
            }
        }

        await client.query('COMMIT');
        res.json({ success: true, message: `Đã đồng bộ hoa hồng ${syncedCount} hợp đồng BOQ thành công!`, syncedCount });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('Lỗi đồng bộ hoa hồng BOQ:', err.message);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

// 5. Thêm hoa hồng thủ công
router.post('/', async (req, res) => {
    try {
        const {
            employee_id, subordinate_id, commission_type, ref_type, ref_id, ref_code, customer_name,
            revenue_amount, cogs_amount, gross_profit, commission_rate,
            commission_amount, paid_status, notes
        } = req.body;

        const finalEmpId = await getOrCreateValidEmployeeId(pool, employee_id);

        const rev = parseFloat(revenue_amount) || 0;
        const cogs = parseFloat(cogs_amount) || 0;
        const gp = parseFloat(gross_profit) !== undefined && !isNaN(parseFloat(gross_profit)) ? parseFloat(gross_profit) : Math.max(0, rev - cogs);
        const rate = parseFloat(commission_rate) || 5;
        const commAmt = parseFloat(commission_amount) !== undefined && !isNaN(parseFloat(commission_amount)) ? parseFloat(commission_amount) : Math.round(gp * (rate / 100));

        const result = await pool.query(`
            INSERT INTO sales_commissions (
                employee_id, subordinate_id, commission_type, ref_type, ref_id, ref_code, customer_name,
                revenue_amount, cogs_amount, gross_profit, commission_rate,
                commission_amount, paid_status, notes
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
            RETURNING *
        `, [
            finalEmpId, subordinate_id || null, commission_type || 'DIRECT', ref_type || 'MANUAL', ref_id || ('REF-' + Date.now()),
            ref_code || ('HH-' + Math.floor(Date.now() / 1000)), customer_name || '',
            rev, cogs, gp, rate, commAmt, paid_status || 'ELIGIBLE', notes || ''
        ]);

        res.json({ success: true, data: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 6. Cập nhật trạng thái hoa hồng (Duyệt chi / Chuyển sang Đủ điều kiện / Đã chi)
router.put('/:id/status', async (req, res) => {
    try {
        const { id } = req.params;
        const { paid_status, notes, employee_id } = req.body;

        let query = "UPDATE sales_commissions SET paid_status = $1";
        const params = [paid_status];

        if (notes !== undefined) {
            params.push(notes);
            query += `, notes = $${params.length}`;
        }
        if (employee_id !== undefined && employee_id !== null && String(employee_id).trim() !== '') {
            const validEmpId = await getOrCreateValidEmployeeId(pool, employee_id);
            if (validEmpId) {
                params.push(validEmpId);
                query += `, employee_id = $${params.length}`;
            }
        }

        params.push(id);
        query += ` WHERE id = $${params.length} RETURNING *`;

        const result = await pool.query(query, params);
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy bản ghi hoa hồng' });
        }
        res.json({ success: true, data: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 6.1. Điều chỉnh hoa hồng và Gán lại nhân viên thụ hưởng (khi lên lệnh sai)
router.put('/:id/reassign', async (req, res) => {
    try {
        const { id } = req.params;
        const { 
            new_employee_id, 
            commission_rate, 
            commission_amount, 
            reason, 
            sync_source = true, 
            sync_manager = true 
        } = req.body;

        if (!new_employee_id) {
            return res.status(400).json({ success: false, error: 'Vui lòng chọn nhân viên thụ hưởng mới!' });
        }

        // 1. Kiểm tra bản ghi hoa hồng hiện tại
        const curRes = await pool.query(`
            SELECT sc.*, e.full_name AS old_emp_name, e.emp_code AS old_emp_code
            FROM sales_commissions sc
            LEFT JOIN employees e ON sc.employee_id = e.id
            WHERE sc.id = $1
        `, [id]);

        if (curRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy bản ghi hoa hồng cần điều chỉnh!' });
        }
        const curComm = curRes.rows[0];

        // Nếu đã chi trả (PAID), kiểm tra an toàn
        if (curComm.paid_status === 'PAID') {
            return res.status(400).json({ 
                success: false, 
                error: 'Khoản hoa hồng này đã được CHI TRẢ thực tế (PAID), không thể gán lại cho nhân viên khác!' 
            });
        }

        // Nếu đã chốt vào bảng lương (INCLUDED_PAYROLL), kiểm tra bảng lương đã chi trả chưa
        if (curComm.payroll_period) {
            const checkPayroll = await pool.query(
                "SELECT id, status FROM payrolls WHERE period_key = $1", 
                [curComm.payroll_period]
            );
            if (checkPayroll.rows.length > 0 && checkPayroll.rows[0].status === 'PAID') {
                return res.status(400).json({ 
                    success: false, 
                    error: `Bảng lương kỳ ${curComm.payroll_period} đã được CHI TRẢ và khóa sổ, không thể điều chỉnh!` 
                });
            }
        }

        // 2. Lấy thông tin nhân viên đích (có thể là nhân viên hiện tại hoặc nhân viên mới)
        const targetEmpId = new_employee_id || curComm.employee_id;
        if (!targetEmpId) {
            return res.status(400).json({ success: false, error: 'Vui lòng chọn nhân viên kinh doanh!' });
        }

        const targetEmpRes = await pool.query(`
            SELECT id, emp_code, full_name, user_id, manager_id,
                   COALESCE(commission_rate_wholesale, 5) AS rate_ws,
                   COALESCE(commission_rate_boq, 10) AS rate_boq
            FROM employees 
            WHERE id = $1
        `, [targetEmpId]);

        if (targetEmpRes.rows.length === 0) {
            return res.status(400).json({ success: false, error: 'Nhân viên không tồn tại trong hệ thống!' });
        }
        const targetEmp = targetEmpRes.rows[0];
        const isSameEmp = String(targetEmp.id) === String(curComm.employee_id);

        // 3. Tính toán lại tỷ lệ và số tiền hoa hồng mới (nếu không truyền cụ thể)
        const isBoq = (curComm.ref_type || '').includes('CONTRACT') || (curComm.ref_type || '').includes('BOQ');
        const defaultRate = isBoq ? parseFloat(targetEmp.rate_boq) : parseFloat(targetEmp.rate_ws);
        const finalRate = commission_rate !== undefined && commission_rate !== null && commission_rate !== '' 
            ? parseFloat(commission_rate) 
            : (parseFloat(curComm.commission_rate) || defaultRate);

        let finalAmount;
        if (commission_amount !== undefined && commission_amount !== null && commission_amount !== '') {
            finalAmount = parseFloat(commission_amount);
        } else {
            const grossProfit = parseFloat(curComm.gross_profit) || 0;
            const revAmount = parseFloat(curComm.revenue_amount) || 0;
            const baseForComm = grossProfit > 0 ? grossProfit : revAmount;
            finalAmount = Math.round(baseForComm * finalRate / 100);
        }

        // Chuẩn bị ghi chú kiểm toán
        const timestampStr = new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
        let auditNote = '';
        if (isSameEmp) {
            auditNote = `[Điều chỉnh ${timestampStr}]: Cập nhật hoa hồng của ${targetEmp.full_name} (${targetEmp.emp_code}) từ ${curComm.commission_rate}% (${Number(curComm.commission_amount).toLocaleString('vi-VN')} đ) thành ${finalRate}% (${finalAmount.toLocaleString('vi-VN')} đ). Lý do: ${reason || 'Điều chỉnh thủ công'}`;
        } else {
            auditNote = `[Điều chỉnh ${timestampStr}]: Chuyển từ ${curComm.old_emp_name || 'N/A'} sang ${targetEmp.full_name} (${targetEmp.emp_code}). Tỷ lệ: ${finalRate}% (${finalAmount.toLocaleString('vi-VN')} đ). Lý do: ${reason || 'Lên lệnh nhầm nhân viên'}`;
        }
        const newNotes = curComm.notes ? `${curComm.notes}\n${auditNote}` : auditNote;

        // 4. Cập nhật bản ghi sales_commissions
        const updateRes = await pool.query(`
            UPDATE sales_commissions
            SET employee_id = $1,
                commission_rate = $2,
                commission_amount = $3,
                notes = $4
            WHERE id = $5
            RETURNING *
        `, [targetEmp.id, finalRate, finalAmount, newNotes, id]);

        const updatedComm = updateRes.rows[0];

        // 5. Cập nhật đơn hàng hoặc báo giá gốc (chỉ khi đổi sang nhân viên khác và sync_source = true)
        if (!isSameEmp && sync_source && curComm.ref_id) {
            try {
                if (curComm.ref_type && curComm.ref_type.includes('ORDER')) {
                    await pool.query(
                        "UPDATE orders SET employee_id = $1 WHERE id = $2 OR order_code = $3",
                        [targetEmp.id, parseInt(curComm.ref_id) || 0, curComm.ref_code]
                    );
                } else if (curComm.ref_type && (curComm.ref_type.includes('CONTRACT') || curComm.ref_type.includes('BOQ'))) {
                    await pool.query(
                        "UPDATE quotations SET emp_id = $1, sale_name = $2 WHERE id = $3 OR quotation_code = $4",
                        [targetEmp.emp_code, targetEmp.full_name, parseInt(curComm.ref_id) || 0, curComm.ref_code]
                    );
                }
            } catch(syncErr) {
                console.warn('Lỗi cập nhật chứng từ gốc:', syncErr.message);
            }
        }

        // 6. Xử lý hoa hồng Trưởng phòng Quản lý (chỉ khi đổi sang nhân viên khác và sync_manager = true)
        if (!isSameEmp && sync_manager && curComm.commission_type === 'DIRECT' && curComm.ref_id) {
            try {
                const mgrCommRes = await pool.query(`
                    SELECT * FROM sales_commissions 
                    WHERE commission_type = 'MANAGER_OVERRIDE' AND ref_id = $1
                `, [curComm.ref_id]);

                if (mgrCommRes.rows.length > 0) {
                    const mgrRow = mgrCommRes.rows[0];
                    const newMgrId = targetEmp.manager_id || null;
                    if (newMgrId) {
                        await pool.query(`
                            UPDATE sales_commissions
                            SET subordinate_id = $1,
                                employee_id = $2,
                                notes = notes || '\n' || $3
                            WHERE id = $4
                        `, [
                            targetEmp.id, 
                            newMgrId, 
                            `[Đồng bộ]: Đổi nhân viên chốt sang ${targetEmp.full_name} (${targetEmp.emp_code})`, 
                            mgrRow.id
                        ]);
                    } else {
                        await pool.query(`
                            UPDATE sales_commissions
                            SET subordinate_id = $1,
                                notes = notes || '\n' || $2
                            WHERE id = $3
                        `, [
                            targetEmp.id, 
                            `[Đồng bộ]: Đổi nhân viên chốt sang ${targetEmp.full_name} (${targetEmp.emp_code}) - Không thuộc đội QL`, 
                            mgrRow.id
                        ]);
                    }
                }
            } catch(mgrErr) {
                console.warn('Lỗi đồng bộ hoa hồng quản lý:', mgrErr.message);
            }
        }

        // 7. Nếu hoa hồng đang nằm trong bảng lương của một kỳ, tự động tính lại bảng lương kỳ đó
        let payrollUpdated = false;
        if (curComm.payroll_period) {
            try {
                const { generatePayroll } = require('./payroll.route');
                await generatePayroll(curComm.payroll_period);
                payrollUpdated = true;
            } catch(payErr) {
                console.warn('Lỗi tính lại bảng lương sau khi điều chuyển hoa hồng:', payErr.message);
            }
        }

        const successMessage = isSameEmp 
            ? `✅ Đã điều chỉnh hoa hồng cho nhân viên "${targetEmp.full_name}" thành ${finalRate}% (${finalAmount.toLocaleString('vi-VN')} đ)!`
            : `✅ Đã điều chuyển hoa hồng sang nhân viên "${targetEmp.full_name} (${targetEmp.emp_code})" thành công!`;

        res.json({
            success: true,
            message: `${successMessage}${payrollUpdated ? ' (Bảng lương kỳ ' + curComm.payroll_period + ' đã được tự động tính lại).' : ''}`,
            data: updatedComm
        });

    } catch(err) {
        console.error('Lỗi điều chỉnh gán lại hoa hồng:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 7. Xóa bản ghi hoa hồng
router.delete('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        await pool.query("DELETE FROM sales_commissions WHERE id = $1", [id]);
        res.json({ success: true, message: 'Đã xóa bản ghi hoa hồng thành công' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 8. Danh sách các kỳ lương có hoa hồng / bảng lương
router.get('/periods', async (req, res) => {
    try {
        const query = `
            SELECT DISTINCT period_key,
                   (SELECT COUNT(*) FROM sales_commissions sc WHERE (sc.payroll_period = p_all.period_key OR (sc.payroll_period IS NULL AND to_char(sc.created_at, 'YYYY-MM') = p_all.period_key))) AS total_comm_records,
                   (SELECT COUNT(*) FROM sales_commissions sc WHERE (sc.payroll_period = p_all.period_key OR (sc.payroll_period IS NULL AND to_char(sc.created_at, 'YYYY-MM') = p_all.period_key)) AND sc.paid_status = 'ELIGIBLE') AS eligible_comm_records,
                   (SELECT COUNT(*) FROM sales_commissions sc WHERE sc.payroll_period = p_all.period_key AND sc.paid_status = 'INCLUDED_PAYROLL') AS locked_comm_records,
                   (SELECT COALESCE(SUM(sc.commission_amount), 0) FROM sales_commissions sc WHERE sc.payroll_period = p_all.period_key AND sc.paid_status = 'INCLUDED_PAYROLL') AS locked_comm_amount,
                   (SELECT status FROM payrolls WHERE period_key = p_all.period_key LIMIT 1) AS payroll_status
            FROM (
                SELECT period_key FROM payrolls
                UNION
                SELECT payroll_period AS period_key FROM sales_commissions WHERE payroll_period IS NOT NULL
                UNION
                SELECT to_char(created_at, 'YYYY-MM') AS period_key FROM sales_commissions
            ) p_all
            WHERE period_key IS NOT NULL AND period_key ~ '^\\d{4}-\\d{2}$'
            ORDER BY period_key DESC
        `;
        const result = await pool.query(query);
        res.json({ success: true, data: result.rows });
    } catch(err) {
        console.error("Lỗi lấy danh sách kỳ hoa hồng:", err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 9. Chốt hoa hồng theo kỳ lương và đồng bộ đẩy sang Bảng Lương (POST /sync-to-payroll)
router.post('/sync-to-payroll', async (req, res) => {
    try {
        const { period_key } = req.body;
        if (!period_key || !/^\d{4}-\d{1,2}$/.test(period_key)) {
            return res.status(400).json({ success: false, error: 'Thiếu hoặc sai định dạng kỳ lương (YYYY-MM)' });
        }

        // 1. Kiểm tra trạng thái bảng lương
        const checkPayroll = await pool.query("SELECT id, status FROM payrolls WHERE period_key = $1", [period_key]);
        if (checkPayroll.rows.length > 0 && checkPayroll.rows[0].status === 'PAID') {
            return res.status(400).json({ success: false, error: `Bảng lương kỳ ${period_key} đã được CHI TRẢ và khóa sổ, không thể chốt thêm hoa hồng!` });
        }

        // 2. Chốt các hoa hồng ELIGIBLE thuộc kỳ này (hoặc chưa gán kỳ lương)
        const lockRes = await pool.query(`
            UPDATE sales_commissions
            SET paid_status = 'INCLUDED_PAYROLL', payroll_period = $1
            WHERE paid_status = 'ELIGIBLE'
              AND (payroll_period = $1 OR (payroll_period IS NULL AND to_char(created_at, 'YYYY-MM') = $1))
            RETURNING id, commission_amount, employee_id
        `, [period_key]);

        const lockedCount = lockRes.rows.length;
        const totalAmountLocked = lockRes.rows.reduce((sum, r) => sum + (parseFloat(r.commission_amount) || 0), 0);

        // 3. Kích hoạt tính toán & đồng bộ đẩy sang bảng lương
        const { generatePayroll } = require('./payroll.route');
        const payrollResult = await generatePayroll(period_key);

        res.json({
            success: true,
            message: `✅ Đã chốt thành công ${lockedCount} khoản hoa hồng (${totalAmountLocked.toLocaleString('vi-VN')} đ) vào Kỳ Lương Tháng ${period_key} và đồng bộ đẩy sang Bảng Lương!`,
            data: {
                period_key,
                locked_count: lockedCount,
                total_amount_locked: totalAmountLocked,
                payroll: payrollResult
            }
        });
    } catch(err) {
        console.error("Lỗi chốt hoa hồng sang bảng lương:", err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 10. Chốt riêng lẻ 1 bản ghi hoa hồng vào 1 kỳ lương cụ thể
router.post('/lock-item', async (req, res) => {
    try {
        const { id, period_key } = req.body;
        if (!id || !period_key) {
            return res.status(400).json({ success: false, error: 'Thiếu ID hoa hồng hoặc kỳ lương' });
        }

        const checkPayroll = await pool.query("SELECT id, status FROM payrolls WHERE period_key = $1", [period_key]);
        if (checkPayroll.rows.length > 0 && checkPayroll.rows[0].status === 'PAID') {
            return res.status(400).json({ success: false, error: `Bảng lương kỳ ${period_key} đã được CHI TRẢ, không thể thêm hoa hồng!` });
        }

        const updateRes = await pool.query(`
            UPDATE sales_commissions
            SET paid_status = 'INCLUDED_PAYROLL', payroll_period = $1
            WHERE id = $2
            RETURNING *
        `, [period_key, id]);

        if (updateRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy bản ghi hoa hồng' });
        }

        // Tự động tính lại bảng lương kỳ đó
        const { generatePayroll } = require('./payroll.route');
        await generatePayroll(period_key);

        res.json({
            success: true,
            message: `Đã chốt khoản hoa hồng vào Kỳ Lương ${period_key} và cập nhật Bảng Lương thành công!`,
            data: updateRes.rows[0]
        });
    } catch(err) {
        console.error("Lỗi lock-item:", err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 11. Mở khóa / Gỡ khoản hoa hồng khỏi kỳ bảng lương (trả về ELIGIBLE)
router.post('/unlock-item', async (req, res) => {
    try {
        const { id } = req.body;
        if (!id) return res.status(400).json({ success: false, error: 'Thiếu ID hoa hồng' });

        const commRes = await pool.query("SELECT * FROM sales_commissions WHERE id = $1", [id]);
        if (commRes.rows.length === 0) return res.status(404).json({ success: false, error: 'Không tìm thấy bản ghi hoa hồng' });
        const comm = commRes.rows[0];

        if (comm.paid_status === 'PAID') {
            return res.status(400).json({ success: false, error: 'Khoản hoa hồng này đã được chi trả tiền thực tế, không thể gỡ!' });
        }

        const oldPeriod = comm.payroll_period;
        const updateRes = await pool.query(`
            UPDATE sales_commissions
            SET paid_status = 'ELIGIBLE', payroll_period = NULL
            WHERE id = $1
            RETURNING *
        `, [id]);

        if (oldPeriod) {
            const { generatePayroll } = require('./payroll.route');
            await generatePayroll(oldPeriod);
        }

        res.json({
            success: true,
            message: 'Đã gỡ khoản hoa hồng khỏi bảng lương và trả về trạng thái đủ điều kiện!',
            data: updateRes.rows[0]
        });
    } catch(err) {
        console.error("Lỗi unlock-item:", err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 12. Duyệt hàng loạt sang ELIGIBLE
router.post('/batch-eligible', async (req, res) => {
    try {
        const { ids } = req.body;
        if (!ids || !Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ success: false, error: 'Thiếu danh sách ID hoa hồng cần duyệt' });
        }

        const updateRes = await pool.query(`
            UPDATE sales_commissions
            SET paid_status = 'ELIGIBLE'
            WHERE id = ANY($1) AND paid_status = 'PENDING'
            RETURNING id
        `, [ids]);

        res.json({
            success: true,
            message: `Đã duyệt thành công ${updateRes.rows.length} khoản hoa hồng đủ điều kiện chi!`,
            count: updateRes.rows.length
        });
    } catch(err) {
        console.error("Lỗi batch-eligible:", err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
