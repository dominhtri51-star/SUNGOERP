const express = require('express');
const router = express.Router();
const pool = require('../config/database');

(async function initDebtKpiTable() {
    try {
        await pool.query(`
            CREATE UNIQUE INDEX IF NOT EXISTS uq_debt_kpi_period_emp ON debt_kpi_evaluations (period_key, employee_id);
            CREATE TABLE IF NOT EXISTS debt_kpi_policies (
                id SERIAL PRIMARY KEY,
                policy_name VARCHAR(255) DEFAULT 'Chính sách KPI Thu Hồi Công Nợ Doanh Nghiệp',
                is_active BOOLEAN DEFAULT TRUE,
                debt_calc_method VARCHAR(50) DEFAULT 'AUTO_ORDER_CASH',
                default_employee_id INT REFERENCES employees(id) ON DELETE SET NULL,
                auto_sync_payroll BOOLEAN DEFAULT TRUE,
                
                tier1_max_rate NUMERIC DEFAULT 70,
                tier1_name VARCHAR(100) DEFAULT 'Cảnh Cáo / Phạt KPI',
                tier1_amount NUMERIC DEFAULT -1000000,
                tier1_desc TEXT DEFAULT 'Đánh giá không hoàn thành nhiệm vụ thu nợ. Trừ điểm KPI hoặc trừ phụ cấp trách nhiệm.',
                
                tier2_min_rate NUMERIC DEFAULT 70,
                tier2_max_rate NUMERIC DEFAULT 84,
                tier2_name VARCHAR(100) DEFAULT 'Hưởng 100% Lương',
                tier2_amount NUMERIC DEFAULT 0,
                tier2_desc TEXT DEFAULT 'Đạt mức thu nợ chuẩn thông thường. Hưởng đầy đủ lương cứng và phụ cấp, không có thưởng thêm.',
                
                tier3_min_rate NUMERIC DEFAULT 85,
                tier3_max_rate NUMERIC DEFAULT 94,
                tier3_name VARCHAR(100) DEFAULT 'Thưởng Thu Nợ Tốt (Mức 1)',
                tier3_amount NUMERIC DEFAULT 1500000,
                tier3_desc TEXT DEFAULT 'Thu hồi nợ hiệu quả, giảm rủi ro chiếm dụng vốn. Động lực thúc đẩy nhân sự Back-office.',
                
                tier4_min_rate NUMERIC DEFAULT 95,
                tier4_name VARCHAR(100) DEFAULT 'Thưởng Vượt Trội (Xuất Sắc)',
                tier4_amount NUMERIC DEFAULT 3000000,
                tier4_desc TEXT DEFAULT 'Tỷ lệ thu hồi nợ gần như tuyệt đối, bảo toàn dòng tiền cho công ty cực kỳ xuất sắc!',

                custom_tiers JSONB DEFAULT NULL,
                notes TEXT DEFAULT 'Quy chế đánh giá KPI thu hồi công nợ ban hành theo quyết định của Ban Giám Đốc.',
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_by VARCHAR(100) DEFAULT 'Admin'
            );

            INSERT INTO debt_kpi_policies (id, policy_name)
            VALUES (1, 'Chính sách KPI Thu Hồi Công Nợ Doanh Nghiệp')
            ON CONFLICT (id) DO NOTHING;
        `);
    } catch (e) {
        console.error('Error init debt_kpi_policies table:', e.message);
    }
})();

// 0.1 GET: Lấy chính sách cấu hình KPI Thu Nợ Doanh Nghiệp
router.get('/policy', async (req, res) => {
    try {
        let result = await pool.query(`
            SELECT dkp.*,
                   e.full_name AS default_employee_name,
                   e.emp_code AS default_employee_code,
                   e.position AS default_employee_position
            FROM debt_kpi_policies dkp
            LEFT JOIN employees e ON dkp.default_employee_id = e.id
            WHERE dkp.id = 1
            LIMIT 1
        `);

        if (result.rows.length === 0) {
            await pool.query(`
                INSERT INTO debt_kpi_policies (id, policy_name)
                VALUES (1, 'Chính sách KPI Thu Hồi Công Nợ Doanh Nghiệp')
                ON CONFLICT (id) DO NOTHING
            `);
            result = await pool.query(`
                SELECT dkp.*,
                       e.full_name AS default_employee_name,
                       e.emp_code AS default_employee_code,
                       e.position AS default_employee_position
                FROM debt_kpi_policies dkp
                LEFT JOIN employees e ON dkp.default_employee_id = e.id
                WHERE dkp.id = 1
                LIMIT 1
            `);
        }

        res.json({ success: true, data: result.rows[0] });
    } catch (err) {
        console.error('Lỗi lấy chính sách KPI thu nợ:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 0.2 PUT: Cập nhật chính sách cấu hình KPI Thu Nợ Doanh Nghiệp
router.put('/policy', async (req, res) => {
    try {
        const {
            policy_name,
            is_active,
            debt_calc_method,
            default_employee_id,
            auto_sync_payroll,
            tier1_max_rate,
            tier1_name,
            tier1_amount,
            tier1_desc,
            tier2_min_rate,
            tier2_max_rate,
            tier2_name,
            tier2_amount,
            tier2_desc,
            tier3_min_rate,
            tier3_max_rate,
            tier3_name,
            tier3_amount,
            tier3_desc,
            tier4_min_rate,
            tier4_name,
            tier4_amount,
            tier4_desc,
            custom_tiers,
            notes,
            updated_by
        } = req.body;

        const updateRes = await pool.query(`
            UPDATE debt_kpi_policies SET
                policy_name = COALESCE($1, policy_name),
                is_active = COALESCE($2, is_active),
                debt_calc_method = COALESCE($3, debt_calc_method),
                default_employee_id = $4,
                auto_sync_payroll = COALESCE($5, auto_sync_payroll),
                tier1_max_rate = COALESCE($6, tier1_max_rate),
                tier1_name = COALESCE($7, tier1_name),
                tier1_amount = COALESCE($8, tier1_amount),
                tier1_desc = COALESCE($9, tier1_desc),
                tier2_min_rate = COALESCE($10, tier2_min_rate),
                tier2_max_rate = COALESCE($11, tier2_max_rate),
                tier2_name = COALESCE($12, tier2_name),
                tier2_amount = COALESCE($13, tier2_amount),
                tier2_desc = COALESCE($14, tier2_desc),
                tier3_min_rate = COALESCE($15, tier3_min_rate),
                tier3_max_rate = COALESCE($16, tier3_max_rate),
                tier3_name = COALESCE($17, tier3_name),
                tier3_amount = COALESCE($18, tier3_amount),
                tier3_desc = COALESCE($19, tier3_desc),
                tier4_min_rate = COALESCE($20, tier4_min_rate),
                tier4_name = COALESCE($21, tier4_name),
                tier4_amount = COALESCE($22, tier4_amount),
                tier4_desc = COALESCE($23, tier4_desc),
                custom_tiers = $24,
                notes = COALESCE($25, notes),
                updated_at = NOW(),
                updated_by = COALESCE($26, updated_by)
            WHERE id = 1
            RETURNING *
        `, [
            policy_name !== undefined ? policy_name : null,
            is_active !== undefined ? is_active : null,
            debt_calc_method !== undefined ? debt_calc_method : null,
            default_employee_id !== undefined ? (default_employee_id ? parseInt(default_employee_id, 10) : null) : null,
            auto_sync_payroll !== undefined ? auto_sync_payroll : null,
            tier1_max_rate !== undefined && tier1_max_rate !== '' ? parseFloat(tier1_max_rate) : null,
            tier1_name !== undefined ? tier1_name : null,
            tier1_amount !== undefined && tier1_amount !== '' ? parseFloat(tier1_amount) : null,
            tier1_desc !== undefined ? tier1_desc : null,
            tier2_min_rate !== undefined && tier2_min_rate !== '' ? parseFloat(tier2_min_rate) : null,
            tier2_max_rate !== undefined && tier2_max_rate !== '' ? parseFloat(tier2_max_rate) : null,
            tier2_name !== undefined ? tier2_name : null,
            tier2_amount !== undefined && tier2_amount !== '' ? parseFloat(tier2_amount) : null,
            tier2_desc !== undefined ? tier2_desc : null,
            tier3_min_rate !== undefined && tier3_min_rate !== '' ? parseFloat(tier3_min_rate) : null,
            tier3_max_rate !== undefined && tier3_max_rate !== '' ? parseFloat(tier3_max_rate) : null,
            tier3_name !== undefined ? tier3_name : null,
            tier3_amount !== undefined && tier3_amount !== '' ? parseFloat(tier3_amount) : null,
            tier3_desc !== undefined ? tier3_desc : null,
            tier4_min_rate !== undefined && tier4_min_rate !== '' ? parseFloat(tier4_min_rate) : null,
            tier4_name !== undefined ? tier4_name : null,
            tier4_amount !== undefined && tier4_amount !== '' ? parseFloat(tier4_amount) : null,
            tier4_desc !== undefined ? tier4_desc : null,
            custom_tiers ? JSON.stringify(custom_tiers) : null,
            notes !== undefined ? notes : null,
            updated_by || 'Admin'
        ]);

        res.json({
            success: true,
            message: 'Đã cập nhật chính sách KPI thu hồi công nợ doanh nghiệp thành công!',
            data: updateRes.rows[0]
        });
    } catch (err) {
        console.error('Lỗi cập nhật chính sách KPI thu nợ:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 1. GET: Lấy danh sách đánh giá KPI Thu Nợ theo kỳ
router.get('/', async (req, res) => {
    try {
        const { period_key, employee_id } = req.query;
        let query = `
            SELECT dke.*,
                   e.emp_code,
                   e.full_name AS employee_name,
                   e.position,
                   d.dept_name
            FROM debt_kpi_evaluations dke
            LEFT JOIN employees e ON dke.employee_id = e.id
            LEFT JOIN departments d ON e.department_id = d.id
            WHERE 1=1
        `;
        const params = [];

        if (period_key) {
            params.push(period_key);
            query += ` AND dke.period_key = $${params.length}`;
        }
        if (employee_id) {
            params.push(employee_id);
            query += ` AND dke.employee_id = $${params.length}`;
        }

        query += " ORDER BY dke.period_key DESC, dke.id ASC";
        const result = await pool.query(query, params);
        res.json({ success: true, data: result.rows });
    } catch (err) {
        console.error('Lỗi lấy danh sách KPI thu nợ:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 2. POST: Đánh giá & Tự động tính Thưởng / Phạt KPI Thu Nợ theo chính sách Doanh Nghiệp
router.post('/evaluate', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { period_key, employee_id, custom_due_debt, custom_collected_debt } = req.body;
        const period = period_key || new Date().toISOString().slice(0, 7); // 'YYYY-MM'

        // 1. Lấy chính sách KPI Doanh Nghiệp
        const polRes = await client.query("SELECT * FROM debt_kpi_policies WHERE id = 1 LIMIT 1");
        const policy = polRes.rows[0] || {};

        // 2. Xác định nhân viên phụ trách thu nợ (Kế toán công nợ / Back-office)
        let targetEmpId = employee_id;
        if (!targetEmpId && policy.default_employee_id) {
            targetEmpId = policy.default_employee_id;
        }
        if (!targetEmpId) {
            const boEmpRes = await client.query(
                "SELECT id FROM employees WHERE position ILIKE '%Kế Toán%' OR position ILIKE '%Công Nợ%' OR position ILIKE '%Back%' ORDER BY id ASC LIMIT 1"
            );
            targetEmpId = boEmpRes.rows.length > 0 ? boEmpRes.rows[0].id : 5; // fallback Kế toán
        }

        let totalDue = parseFloat(custom_due_debt);
        let totalCollected = parseFloat(custom_collected_debt);

        // 3. Nếu không nhập tay, tự động quét theo cấu hình chính sách
        if (isNaN(totalDue) || isNaN(totalCollected)) {
            if (policy.debt_calc_method === 'AUTO_DEBT_BOOK') {
                // Tự động từ sổ giao dịch công nợ
                const dueRes = await client.query(`
                    SELECT COALESCE(SUM(amount), 0) AS total_due
                    FROM debt_transactions
                    WHERE TO_CHAR(transaction_date, 'YYYY-MM') = $1 AND transaction_type = 'DEBT_INCREASE'
                `, [period]);
                totalDue = parseFloat(dueRes.rows[0]?.total_due) || 0;

                const collectedRes = await client.query(`
                    SELECT COALESCE(SUM(amount), 0) AS total_collected
                    FROM debt_transactions
                    WHERE TO_CHAR(transaction_date, 'YYYY-MM') = $1 AND transaction_type = 'RECEIVE'
                `, [period]);
                totalCollected = parseFloat(collectedRes.rows[0]?.total_collected) || 0;
            }

            // Fallback hoặc mặc định AUTO_ORDER_CASH
            if (isNaN(totalDue) || totalDue <= 0) {
                const dueRes = await client.query(`
                    SELECT COALESCE(SUM(total_amount), 0) AS total_due
                    FROM orders
                    WHERE TO_CHAR(created_at, 'YYYY-MM') = $1 
                      AND (status IN ('SHIPPING_CMD', 'PACKED', 'SHIPPED', 'COMPLETED') OR dispatched_at IS NOT NULL) 
                      AND status NOT IN ('CANCELLED', 'RETURNED')
                `, [period]);
                totalDue = parseFloat(dueRes.rows[0]?.total_due) || 100000000;
            }

            if (isNaN(totalCollected) || totalCollected < 0) {
                const collectedRes = await client.query(`
                    SELECT COALESCE(SUM(amount), 0) AS total_collected
                    FROM cash_transactions
                    WHERE TO_CHAR(created_at, 'YYYY-MM') = $1 AND type = 'THU'
                `, [period]);
                totalCollected = parseFloat(collectedRes.rows[0]?.total_collected) || 0;
            }
        }

        // Tính tỷ lệ thu nợ đúng hạn (%)
        const collectionRate = totalDue > 0 ? Math.min(100, Math.round((totalCollected / totalDue) * 100)) : 100;

        // 4. Cơ chế Thưởng / Phạt động theo Chính Sách Doanh Nghiệp (debt_kpi_policies)
        const t1Max = parseFloat(policy.tier1_max_rate) !== undefined && !isNaN(parseFloat(policy.tier1_max_rate)) ? parseFloat(policy.tier1_max_rate) : 70;
        const t1Amt = parseFloat(policy.tier1_amount) !== undefined && !isNaN(parseFloat(policy.tier1_amount)) ? parseFloat(policy.tier1_amount) : -1000000;
        const t1Name = policy.tier1_name || 'Cảnh Cáo / Phạt KPI';

        const t2Min = parseFloat(policy.tier2_min_rate) !== undefined && !isNaN(parseFloat(policy.tier2_min_rate)) ? parseFloat(policy.tier2_min_rate) : 70;
        const t2Max = parseFloat(policy.tier2_max_rate) !== undefined && !isNaN(parseFloat(policy.tier2_max_rate)) ? parseFloat(policy.tier2_max_rate) : 84;
        const t2Amt = parseFloat(policy.tier2_amount) !== undefined && !isNaN(parseFloat(policy.tier2_amount)) ? parseFloat(policy.tier2_amount) : 0;
        const t2Name = policy.tier2_name || 'Hưởng 100% Lương';

        const t3Min = parseFloat(policy.tier3_min_rate) !== undefined && !isNaN(parseFloat(policy.tier3_min_rate)) ? parseFloat(policy.tier3_min_rate) : 85;
        const t3Max = parseFloat(policy.tier3_max_rate) !== undefined && !isNaN(parseFloat(policy.tier3_max_rate)) ? parseFloat(policy.tier3_max_rate) : 94;
        const t3Amt = parseFloat(policy.tier3_amount) !== undefined && !isNaN(parseFloat(policy.tier3_amount)) ? parseFloat(policy.tier3_amount) : 1500000;
        const t3Name = policy.tier3_name || 'Thưởng Mức 1';

        const t4Min = parseFloat(policy.tier4_min_rate) !== undefined && !isNaN(parseFloat(policy.tier4_min_rate)) ? parseFloat(policy.tier4_min_rate) : 95;
        const t4Amt = parseFloat(policy.tier4_amount) !== undefined && !isNaN(parseFloat(policy.tier4_amount)) ? parseFloat(policy.tier4_amount) : 3000000;
        const t4Name = policy.tier4_name || 'Thưởng Mức 2 Xuất Sắc';

        let kpiTier = 'TIER_70_84';
        let rewardPenalty = 0;
        let notes = '';

        if (collectionRate < t1Max) {
            kpiTier = 'TIER_UNDER_70';
            rewardPenalty = t1Amt;
            notes = `Tỷ lệ thu nợ ${collectionRate}% (< ${t1Max}%): ${t1Name} (${t1Amt.toLocaleString('vi-VN')}đ).`;
        } else if (collectionRate >= t2Min && collectionRate <= t2Max) {
            kpiTier = 'TIER_70_84';
            rewardPenalty = t2Amt;
            notes = `Tỷ lệ thu nợ ${collectionRate}% (${t2Min}% - ${t2Max}%): ${t2Name} (${t2Amt.toLocaleString('vi-VN')}đ).`;
        } else if (collectionRate >= t3Min && collectionRate <= t3Max) {
            kpiTier = 'TIER_85_94';
            rewardPenalty = t3Amt;
            notes = `Tỷ lệ thu nợ ${collectionRate}% (${t3Min}% - ${t3Max}%): ${t3Name} (+${t3Amt.toLocaleString('vi-VN')}đ).`;
        } else {
            kpiTier = 'TIER_95_100';
            rewardPenalty = t4Amt;
            notes = `Tỷ lệ thu nợ ${collectionRate}% (>= ${t4Min}%): ${t4Name} (+${t4Amt.toLocaleString('vi-VN')}đ).`;
        }

        const insertRes = await client.query(`
            INSERT INTO debt_kpi_evaluations (
                period_key, employee_id, total_due_debt, total_collected_debt,
                collection_rate, kpi_tier, reward_penalty_amount, notes, status
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'CALCULATED')
            ON CONFLICT (period_key, employee_id) DO UPDATE SET
                total_due_debt = EXCLUDED.total_due_debt,
                total_collected_debt = EXCLUDED.total_collected_debt,
                collection_rate = EXCLUDED.collection_rate,
                kpi_tier = EXCLUDED.kpi_tier,
                reward_penalty_amount = EXCLUDED.reward_penalty_amount,
                notes = EXCLUDED.notes,
                status = 'CALCULATED'
            RETURNING *
        `, [
            period, targetEmpId, totalDue, totalCollected,
            collectionRate, kpiTier, rewardPenalty, notes
        ]);

        // 5. Nếu bật tính năng tự động đồng bộ Bảng Lương (auto_sync_payroll):
        if (policy.auto_sync_payroll !== false) {
            try {
                const draftPayroll = await client.query(
                    "SELECT id FROM payrolls WHERE period_key = $1 AND status = 'DRAFT' LIMIT 1",
                    [period]
                );
                if (draftPayroll.rows.length > 0) {
                    const pId = draftPayroll.rows[0].id;
                    const piRes = await client.query(
                        "SELECT id, bonus_amount, deduction_penalty, gross_income, net_salary FROM payroll_items WHERE payroll_id = $1 AND employee_id = $2",
                        [pId, targetEmpId]
                    );
                    if (piRes.rows.length > 0) {
                        const pi = piRes.rows[0];
                        let newBonus = parseFloat(pi.bonus_amount) || 0;
                        let newPenalty = parseFloat(pi.deduction_penalty) || 0;

                        if (rewardPenalty > 0) {
                            newBonus += rewardPenalty;
                        } else if (rewardPenalty < 0) {
                            newPenalty += Math.abs(rewardPenalty);
                        }

                        const newGross = (parseFloat(pi.gross_income) || 0) + (rewardPenalty > 0 ? rewardPenalty : 0);
                        const newNet = Math.max(0, (parseFloat(pi.net_salary) || 0) + rewardPenalty);

                        await client.query(`
                            UPDATE payroll_items SET
                                bonus_amount = $1,
                                deduction_penalty = $2,
                                gross_income = $3,
                                net_salary = $4
                            WHERE id = $5
                        `, [newBonus, newPenalty, newGross, newNet, pi.id]);

                        await client.query(`
                            UPDATE debt_kpi_evaluations SET status = 'APPLIED_PAYROLL'
                            WHERE id = $1
                        `, [insertRes.rows[0].id]);
                        insertRes.rows[0].status = 'APPLIED_PAYROLL';
                    }
                }
            } catch (syncErr) {
                console.warn("⚠️ Tự động đồng bộ bảng lương DRAFT khi chạy KPI thu nợ thất bại:", syncErr.message);
            }
        }

        await client.query('COMMIT');
        res.json({
            success: true,
            message: `Đã đánh giá KPI Thu nợ kỳ ${period} thành công! (${notes})`,
            data: insertRes.rows[0]
        });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('Lỗi đánh giá KPI thu nợ:', err.message);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        client.release();
    }
});

// 3. PUT: Điều chỉnh thủ công mức thưởng / phạt KPI thu nợ
router.put('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { reward_penalty_amount, notes } = req.body;

        const updateRes = await pool.query(`
            UPDATE debt_kpi_evaluations
            SET reward_penalty_amount = $1,
                notes = COALESCE($2, notes)
            WHERE id = $3
            RETURNING *
        `, [parseFloat(reward_penalty_amount) || 0, notes, id]);

        if (updateRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy bản ghi đánh giá KPI' });
        }

        res.json({ success: true, message: 'Đã cập nhật mức thưởng/phạt KPI thành công!', data: updateRes.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 4. DELETE: Xoá bản ghi đánh giá KPI thu nợ
router.delete('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const delRes = await pool.query("DELETE FROM debt_kpi_evaluations WHERE id = $1 RETURNING id", [id]);
        if (delRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy bản ghi đánh giá KPI' });
        }
        res.json({ success: true, message: 'Đã xoá bản ghi đánh giá KPI thành công!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
