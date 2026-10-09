/**
 * SUNGO ERP – TRANG CÁ NHÂN CỦA NHÂN VIÊN (Employee Self-Service)
 *
 * Tự nạp tại /api/me (server.js auto-router), phía sau authMiddleware → bắt buộc token nhân viên.
 * MỌI dữ liệu đều lọc theo nhân viên đang đăng nhập (req.user.id → employees.user_id / emp_code).
 * Không nhận employee_id từ client → không thể xem dữ liệu người khác.
 *
 * AN TOÀN DỮ LIỆU:
 *   - Chỉ ĐỌC các bảng có sẵn (employees, attendance_daily, orders, payroll_items, sales_commissions...).
 *   - Tạo 1 bảng MỚI `employee_requests` (IF NOT EXISTS) cho đơn nghỉ phép / giải trình công / tạm ứng / OT.
 *     Duyệt đơn chỉ ghi vào bảng mới này + gửi thông báo; KHÔNG tự sửa bảng công hay bảng lương.
 *   - Cột không chắc có trong DB được đọc qua to_jsonb(...) nên thiếu cột cũng không lỗi.
 *
 *   GET  /api/me/overview?period=YYYY-MM   → hồ sơ + thu nhập tạm tính theo ngày + chấm công + doanh số + phạt + phép + thưởng Tết
 *   GET  /api/me/payslips                  → phiếu lương các tháng
 *   GET  /api/me/requests                  → đơn từ của tôi
 *   POST /api/me/requests                  → tạo đơn (LEAVE | EXPLAIN | ADVANCE | OT)
 *   POST /api/me/requests/:id/cancel       → huỷ đơn đang chờ
 *   GET  /api/me/approvals                 → đơn chờ tôi duyệt (HR / kế toán / quản lý trực tiếp)
 *   POST /api/me/approvals/:id             → { action: 'APPROVE'|'REJECT', note }
 */
const express = require('express');
const router = express.Router();

/**
 * CHẾ ĐỘ XEM CỦA BAN GIÁM ĐỐC: ?as_employee=<employees.id>
 *  - Chỉ ADMIN / SUPER_ADMIN / GIAM_DOC; chỉ áp dụng cho yêu cầu GET (xem) – không thể thao tác thay nhân viên.
 *  - Mỗi lượt xem được ghi vào nhật ký self_service_view_log (nhân viên thấy được ai đã xem trang của mình).
 */
const viewLogRecent = new Map();
router.use(async (req, res, next) => {
    try {
        const raw = req.query && req.query.as_employee;
        if (!raw) return next();
        const u = req.user || {};
        const viewer = { id: parseInt(u.id, 10), name: u.full_name || u.username || '', role: String(u.role || '').toUpperCase().trim() };
        if (!viewer.id || u.type === 'customer') return res.status(401).json({ success: false, message: 'Chưa đăng nhập.' });
        if (!BOARD_ROLES.includes(viewer.role)) return res.status(403).json({ success: false, message: 'Chỉ Ban Giám Đốc được xem trang cá nhân của nhân viên khác.' });
        if (req.method !== 'GET') return res.status(400).json({ success: false, message: 'Chế độ xem của Ban Giám Đốc chỉ dùng để xem, không thao tác thay nhân viên.' });
        const path = String(req.path || req.url || '').split('?')[0];
        if (/^\/(admin|feedback)/.test(path)) return res.status(400).json({ success: false, message: 'Mục này không hỗ trợ chế độ xem.' });
        const eid = parseInt(raw, 10);
        const r = eid ? await pool.query(`SELECT e.id, e.emp_code, e.full_name, e.user_id, u.role FROM employees e LEFT JOIN users u ON u.id = e.user_id WHERE e.id = $1`, [eid]) : { rows: [] };
        const e = r.rows[0];
        if (!e) return res.status(404).json({ success: false, message: 'Không tìm thấy nhân viên.' });
        req.viewer = viewer;
        req.viewAs = { id: e.user_id ? Number(e.user_id) : 0, emp_id: e.emp_code || null, name: e.full_name || '', role: String(e.role || '').toUpperCase(), forceEmployeeId: Number(e.id) };
        // ghi nhật ký (tối đa 1 lần / 30 phút cho mỗi cặp người xem – nhân viên)
        const key = viewer.id + ':' + e.id;
        if (!viewLogRecent.has(key) || Date.now() - viewLogRecent.get(key) > 30 * 60 * 1000) {
            viewLogRecent.set(key, Date.now());
            ensureTable().then(() => pool.query(`INSERT INTO self_service_view_log (viewer_user_id, viewer_name, employee_id) VALUES ($1, $2, $3)`, [viewer.id, viewer.name, e.id])).catch(() => {});
        }
        next();
    } catch (err) {
        console.error('[me] view-as:', err.message);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ.' });
    }
});
const pool = require('../config/database');

let notificationService = null;
try { notificationService = require('../services/notification.service'); } catch (e) { /* tuỳ chọn */ }
const ss = require('../services/selfService.service');
ss.ensureSchema().then(() => ss.startJobs()).catch(e => console.warn('[me] self-service schema:', e.message));
const BOARD_ROLES = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC'];

const HR_ROLES = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'HR', 'KE_TOAN', 'KE_TOAN_TRUONG'];
const STD_DAYS = 26;
const REQUEST_TYPES = {
    LEAVE: 'Nghỉ phép',
    EXPLAIN: 'Giải trình chấm công',
    ADVANCE: 'Tạm ứng lương',
    OT: 'Đăng ký tăng ca'
};
const LEAVE_TYPES = { PAID_LEAVE: 'Phép năm (có lương)', UNPAID_LEAVE: 'Nghỉ không lương', SICK_LEAVE: 'Nghỉ ốm' };

// ---------------------------------------------------------------- bảng mới
let ready = null;
function ensureTable() {
    if (!ready) {
        ready = pool.query(`
            CREATE TABLE IF NOT EXISTS employee_requests (
                id            SERIAL PRIMARY KEY,
                employee_id   INTEGER      NOT NULL,
                user_id       INTEGER,
                request_type  VARCHAR(20)  NOT NULL,
                leave_type    VARCHAR(20),
                from_date     DATE,
                to_date       DATE,
                half_day      VARCHAR(4)   NOT NULL DEFAULT 'FULL',
                days          NUMERIC(6,2) NOT NULL DEFAULT 0,
                hours         NUMERIC(6,2) NOT NULL DEFAULT 0,
                amount        NUMERIC(15,2) NOT NULL DEFAULT 0,
                check_in_time  VARCHAR(5),
                check_out_time VARCHAR(5),
                reason        TEXT,
                status        VARCHAR(20)  NOT NULL DEFAULT 'PENDING',
                reviewer_id   INTEGER,
                reviewer_name VARCHAR(150),
                review_note   TEXT,
                reviewed_at   TIMESTAMPTZ,
                created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
            );
            CREATE INDEX IF NOT EXISTS idx_emp_requests_emp ON employee_requests (employee_id, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_emp_requests_status ON employee_requests (status, created_at DESC);
        `).then(() => ss.ensureSchema()).catch(e => { ready = null; throw e; });
    }
    return ready;
}
ensureTable().catch(e => console.warn('[me] Chưa tạo được bảng employee_requests:', e.message));

// ---------------------------------------------------------------- tiện ích
const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const round = v => Math.round(num(v));
const vnNow = () => new Date(Date.now() + 7 * 3600 * 1000); // giờ Việt Nam (đọc bằng getUTC*)
const vnToday = () => vnNow().toISOString().slice(0, 10);
const curPeriod = () => vnToday().slice(0, 7);
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function periodRange(period) {
    const [y, m] = period.split('-').map(Number);
    const start = `${period}-01`;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const end = `${period}-${String(last).padStart(2, '0')}`;
    return { y, m, start, end, last };
}

function staffUser(req) {
    if (req.viewAs) return req.viewAs;               // Ban Giám Đốc đang xem trang của nhân viên (chỉ xem)
    const u = req.user || {};
    const id = parseInt(u.id, 10);
    if (!id || u.type === 'customer') return null;
    return { id, emp_id: u.emp_id || null, name: u.full_name || u.username || '', role: String(u.role || '').toUpperCase().trim() };
}

/** Hồ sơ nhân viên của người đang đăng nhập (đọc mọi cột qua jsonb để không lỗi khi thiếu cột) */
async function findEmployee(user) {
    if (user && user.forceEmployeeId) {
        const f = await pool.query(`SELECT to_jsonb(e.*) AS e, d.dept_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = $1`, [user.forceEmployeeId]);
        return f.rows[0] ? Object.assign({}, f.rows[0].e, { dept_name: f.rows[0].dept_name }) : null;
    }
    const r = await pool.query(`
        SELECT to_jsonb(e.*) AS e, d.dept_name
        FROM employees e
        LEFT JOIN departments d ON d.id = e.department_id
        WHERE e.user_id = $1 OR ($2::text IS NOT NULL AND $2::text <> '' AND UPPER(e.emp_code) = UPPER($2::text))
        ORDER BY (e.user_id = $1) DESC NULLS LAST, e.id ASC
        LIMIT 1
    `, [user.id, user.emp_id]);
    if (!r.rows[0]) return null;
    return Object.assign({}, r.rows[0].e, { dept_name: r.rows[0].dept_name });
}

async function one(sql, params, fallback = null) {
    try { const r = await pool.query(sql, params); return r.rows[0] || fallback; } catch (e) { return fallback; }
}
async function many(sql, params) {
    try { const r = await pool.query(sql, params); return r.rows; } catch (e) { console.warn('[me] query:', e.message); return []; }
}

/** Phụ cấp theo đúng quy tắc bảng lương hiện hành (payroll.route.js) */
function allowancesFor(emp) {
    const pos = String(emp.position || '');
    return {
        meal: 730000,
        phone_gas: (pos.includes('Kinh Doanh') || pos.includes('Sale')) ? 500000 : 300000,
        responsibility: (pos.includes('Trưởng') || pos.includes('Giám Đốc')) ? 1500000 : 0
    };
}

/** Hoa hồng ước tính của 1 đơn – cùng công thức với đồng bộ hoa hồng (commissions.route.js) */
function orderGrossProfit(o) {
    const rev = num(o.total_amount);
    let gp = o.gross_profit !== null && o.gross_profit !== undefined && o.gross_profit !== '' ? num(o.gross_profit) : null;
    if (gp === null) {
        const cogs = o.cost_of_goods !== null && o.cost_of_goods !== undefined && o.cost_of_goods !== '' ? num(o.cost_of_goods) : null;
        gp = cogs !== null && cogs > 0 ? rev - cogs : rev * 0.12;
    }
    if (rev > 0 && gp / rev > 0.5) gp = rev * 0.15;
    return Math.max(0, gp);
}

const SALE_STATUS_SQL = `(o.status IN ('SHIPPING_CMD','PACKED','SHIPPED','COMPLETED') OR to_jsonb(o)->>'dispatched_at' IS NOT NULL)
                         AND COALESCE(o.status,'') NOT IN ('CANCELLED','RETURNED')`;

// ---------------------------------------------------------------- tổng quan
router.get('/overview', async (req, res) => {
    try {
        const user = staffUser(req);
        if (!user) return res.status(401).json({ success: false, message: 'Chưa đăng nhập.' });
        const period = PERIOD_RE.test(String(req.query.period || '')) ? req.query.period : curPeriod();
        const { y, start, end, last } = periodRange(period);
        const today = vnToday();
        const isCurrent = period === curPeriod();
        const cutoff = isCurrent ? today : end;               // tính đến hôm nay nếu là tháng hiện tại
        const daysElapsed = isCurrent ? parseInt(today.slice(8, 10), 10) : last;

        const account = await one(`SELECT id, emp_id, username, full_name, role, to_jsonb(u)->>'avatar_url' AS avatar_url FROM users u WHERE id = $1`, [user.id], {});
        const emp = await findEmployee(user);
        if (!emp) {
            return res.json({ success: true, linked: false, period, account, message: 'Tài khoản chưa được gắn với hồ sơ nhân sự. Vui lòng báo bộ phận Nhân sự.' });
        }
        const empId = emp.id;
        const base = num(emp.base_salary);

        // ---------- chính sách
        const policy = (await one(`SELECT to_jsonb(p) AS p FROM attendance_policies p ORDER BY id LIMIT 1`, [], {}) || {}).p || {};
        const insPol = (await one(`SELECT to_jsonb(p) AS p FROM insurance_policies p ORDER BY id LIMIT 1`, [], {}) || {}).p || {};
        const ins = await one(`SELECT to_jsonb(i) AS i FROM employee_insurances i WHERE employee_id = $1`, [empId], null);

        // ---------- chấm công trong tháng
        const days = await many(`
            SELECT to_char(work_date, 'YYYY-MM-DD') AS d,
                   to_char(first_check_in, 'HH24:MI') AS check_in,
                   to_char(last_check_out, 'HH24:MI') AS check_out,
                   COALESCE(working_hours, 0) AS working_hours,
                   COALESCE(late_minutes, 0) AS late_minutes,
                   COALESCE(early_minutes, 0) AS early_minutes,
                   COALESCE(ot_hours, 0) AS ot_hours,
                   COALESCE(working_day_value, 0) AS day_value,
                   COALESCE(leave_type, 'NONE') AS leave_type,
                   COALESCE(status, '') AS status,
                   COALESCE(penalty_amount, 0) AS penalty,
                   COALESCE(notes, '') AS notes
            FROM attendance_daily
            WHERE employee_id = $1 AND work_date BETWEEN $2 AND $3
            ORDER BY work_date
        `, [empId, start, end]);
        days.forEach(d => ['working_hours', 'late_minutes', 'early_minutes', 'ot_hours', 'day_value', 'penalty'].forEach(k => d[k] = num(d[k])));
        const att = { worked: 0, paidLeave: 0, unpaid: 0, lateCount: 0, lateMinutes: 0, earlyCount: 0, otHours: 0, penalty: 0 };
        days.forEach(d => {
            if (d.d > cutoff) return;
            // giống tổng hợp công tháng: ngày phép có lương / ngày lễ tính riêng, không cộng vào công đi làm
            if (d.leave_type === 'PAID_LEAVE' || d.status === 'HOLIDAY') att.paidLeave += d.day_value;
            else att.worked += d.day_value;
            if (d.leave_type === 'UNPAID_LEAVE' || d.status === 'ABSENT') att.unpaid += 1;
            if (d.late_minutes > 0) { att.lateCount++; att.lateMinutes += d.late_minutes; }
            if (d.early_minutes > 0) att.earlyCount++;
            att.otHours += d.ot_hours;
            att.penalty += d.penalty;
        });
        const accLatePenalty = att.lateCount >= 5 ? num(policy.penalty_accumulated_late_5) : 0;

        // ---------- KPI thu nợ (nếu có)
        const kpi = await one(`SELECT to_jsonb(k) AS k FROM debt_kpi_evaluations k WHERE employee_id = $1 AND period_key = $2`, [empId, period], null);
        const kpiAmount = kpi ? num(kpi.k.reward_penalty_amount) : 0;

        // ---------- doanh số & hoa hồng (đơn của tôi + đơn nhân viên cấp dưới nếu là quản lý)
        const myOrders = await many(`
            SELECT o.id, o.order_code, o.customer_name, o.total_amount, COALESCE(o.paid_amount, 0) AS paid_amount, o.status,
                   to_jsonb(o)->>'gross_profit' AS gross_profit, to_jsonb(o)->>'cost_of_goods' AS cost_of_goods,
                   to_char(COALESCE((to_jsonb(o)->>'dispatched_at')::timestamp, o.created_at), 'YYYY-MM-DD') AS d,
                   to_char(o.created_at, 'YYYY-MM-DD') AS created_d
            FROM orders o
            WHERE o.employee_id = $1 AND ${SALE_STATUS_SQL}
              AND COALESCE((to_jsonb(o)->>'dispatched_at')::timestamp, o.created_at) >= $2::date
              AND COALESCE((to_jsonb(o)->>'dispatched_at')::timestamp, o.created_at) < ($3::date + 1)
            ORDER BY d DESC, o.id DESC
        `, [empId, start, end]);
        const pending = await many(`
            SELECT o.id, o.order_code, o.customer_name, o.total_amount, o.status, to_char(o.created_at, 'YYYY-MM-DD') AS d
            FROM orders o
            WHERE o.employee_id = $1 AND o.status IN ('PENDING','QUOTING','CUSTOMER_SIGNED')
              AND o.created_at >= ($2::date - 60)
            ORDER BY o.created_at DESC LIMIT 20
        `, [empId, start]);
        const isManager = String(emp.department_role || '').toUpperCase() === 'MANAGER';
        const teamOrders = isManager ? await many(`
            SELECT o.total_amount, to_jsonb(o)->>'gross_profit' AS gross_profit, to_jsonb(o)->>'cost_of_goods' AS cost_of_goods,
                   to_char(COALESCE((to_jsonb(o)->>'dispatched_at')::timestamp, o.created_at), 'YYYY-MM-DD') AS d
            FROM orders o JOIN employees s ON s.id = o.employee_id
            WHERE s.manager_id = $1 AND s.id <> $1 AND ${SALE_STATUS_SQL}
              AND COALESCE((to_jsonb(o)->>'dispatched_at')::timestamp, o.created_at) >= $2::date
              AND COALESCE((to_jsonb(o)->>'dispatched_at')::timestamp, o.created_at) < ($3::date + 1)
        `, [empId, start, end]) : [];

        const rate = emp.commission_rate_wholesale !== undefined && emp.commission_rate_wholesale !== null ? num(emp.commission_rate_wholesale) : 5;
        const mRate = emp.commission_rate_manager_wholesale !== undefined && emp.commission_rate_manager_wholesale !== null ? num(emp.commission_rate_manager_wholesale) : 2;
        const retentionPct = emp.commission_retention_rate !== undefined && emp.commission_retention_rate !== null ? num(emp.commission_retention_rate) : 30;
        const threshold = num(emp.min_revenue_threshold) > 0 ? num(emp.min_revenue_threshold) : num(emp.min_gross_profit_threshold) * 10;

        let revenue = 0, rawComm = 0;
        myOrders.forEach(o => {
            o.total_amount = num(o.total_amount); o.paid_amount = num(o.paid_amount);
            o.est_commission = round(orderGrossProfit(o) * rate / 100);
            o.fully_paid = o.paid_amount >= o.total_amount && o.total_amount > 0;
            revenue += o.total_amount; rawComm += o.est_commission;
            delete o.gross_profit; delete o.cost_of_goods;      // không lộ giá vốn
        });
        let teamRevenue = 0, teamComm = 0;
        teamOrders.forEach(o => { teamRevenue += num(o.total_amount); teamComm += round(orderGrossProfit(o) * mRate / 100); });
        const ratio = threshold > 0 ? (revenue > threshold ? (revenue - threshold) / revenue : 0) : 1;
        const effComm = round(rawComm * ratio);
        const teamRatio = threshold > 0 ? (teamRevenue > threshold ? (teamRevenue - threshold) / teamRevenue : 0) : 1;
        const effTeamComm = round(teamComm * teamRatio);
        const commissionTotal = effComm + effTeamComm;
        const commissionRetained = round(commissionTotal * retentionPct / 100);
        const commissionPaid = commissionTotal - commissionRetained;

        // Hoa hồng đã chốt chính thức trong kỳ (bảng sales_commissions sau khi kế toán đồng bộ)
        const official = await one(`
            SELECT COALESCE(SUM(commission_amount), 0) AS total, COUNT(*) AS cnt,
                   COALESCE(SUM(CASE WHEN paid_status IN ('ELIGIBLE','INCLUDED_PAYROLL','PAID') THEN commission_amount ELSE 0 END), 0) AS eligible
            FROM sales_commissions
            WHERE employee_id = $1 AND (payroll_period = $2 OR (payroll_period IS NULL AND to_char(created_at, 'YYYY-MM') = $2))
        `, [empId, period], { total: 0, cnt: 0, eligible: 0 });

        // Xếp hạng doanh số (ẩn danh – chỉ biết vị trí của mình)
        const rankRows = await many(`
            SELECT o.employee_id, SUM(o.total_amount) AS rev
            FROM orders o
            WHERE o.employee_id IS NOT NULL AND ${SALE_STATUS_SQL}
              AND COALESCE((to_jsonb(o)->>'dispatched_at')::timestamp, o.created_at) >= $1::date
              AND COALESCE((to_jsonb(o)->>'dispatched_at')::timestamp, o.created_at) < ($2::date + 1)
            GROUP BY o.employee_id ORDER BY rev DESC
        `, [start, end]);
        const myRankIdx = rankRows.findIndex(r => Number(r.employee_id) === Number(empId));
        const rank = { position: myRankIdx >= 0 ? myRankIdx + 1 : null, of: rankRows.length, top_revenue: rankRows[0] ? num(rankRows[0].rev) : 0 };

        // ---------- thu nhập tạm tính
        const al = allowancesFor(emp);
        const allowanceTotal = al.meal + al.phone_gas + al.responsibility;
        const paidDays = Math.min(STD_DAYS, att.worked + att.paidLeave);
        const salaryToDate = round(base / STD_DAYS * paidDays);
        const noLate = att.lateCount === 0 && att.earlyCount === 0;
        const bonusPunctual = noLate && att.worked > 0 ? num(policy.bonus_perfect_punctuality) : 0;
        const bonusAttendance = att.lateCount === 0 && att.unpaid === 0 ? num(policy.bonus_attendance_amount) : 0; // giữ được nếu đủ công cuối tháng
        const otRate = num(policy.ot_fixed_rate_per_hour) > 0 ? num(policy.ot_fixed_rate_per_hour)
            : round(base / (STD_DAYS * (num(policy.standard_daily_hours) || 8)) * (num(policy.ot_rate_multiplier) || 1.5));
        const bonusOT = round(att.otHours * otRate);
        const insEligible = ins && String(ins.i.status || '') === 'DANG_DONG' && !['THU_VIEC', 'CTV'].includes(String(emp.contract_type || '').toUpperCase());
        const insBase = num(emp.insurance_salary) || base || 5000000;
        const insRate = (num(insPol.rate_bhxh_emp) || 8) + (num(insPol.rate_bhyt_emp) || 1.5) + (num(insPol.rate_bhtn_emp) || 1);
        const insurance = insEligible ? round(insBase * insRate / 100) : 0;
        const penaltyTotal = round(att.penalty + accLatePenalty + (kpiAmount < 0 ? -kpiAmount : 0));
        let bonusTotal = bonusPunctual + bonusAttendance + bonusOT + (kpiAmount > 0 ? kpiAmount : 0);
        let grossToDate = salaryToDate + allowanceTotal + commissionPaid + bonusTotal;
        let netToDate = Math.max(0, grossToDate - insurance - penaltyTotal);

        // Tạm ứng đã duyệt trừ vào kỳ này + thưởng tự động (sinh nhật / thâm niên)
        const advanceRows = await many(`SELECT id, amount, to_char(created_at, 'YYYY-MM-DD') AS d FROM employee_requests WHERE employee_id = $1 AND request_type = 'ADVANCE' AND status = 'APPROVED' AND payroll_period = $2`, [empId, period]);
        const advanceTotal = advanceRows.reduce((t, r) => t + num(r.amount), 0);
        const rewardRows = await many(`SELECT reward_type, amount, note FROM employee_rewards WHERE employee_id = $1 AND period = $2 AND status = 'ACTIVE'`, [empId, period]);
        const rewardTotal = rewardRows.reduce((t, r) => t + num(r.amount), 0);

        // Phiếu lương chính thức của kỳ (nếu kế toán đã lập)
        const payslip = await one(`
            SELECT to_jsonb(pi) AS pi, p.status AS payroll_status
            FROM payroll_items pi JOIN payrolls p ON p.id = pi.payroll_id
            WHERE pi.employee_id = $1 AND p.period_key = $2
        `, [empId, period], null);

        bonusTotal += rewardTotal;
        grossToDate += rewardTotal;
        netToDate = Math.max(0, grossToDate - insurance - penaltyTotal - advanceTotal);

        // Mục tiêu doanh số cá nhân
        const targetRow = await one(`SELECT target_revenue, notified_levels FROM employee_targets WHERE employee_id = $1 AND period = $2`, [empId, period], null);
        const prevRev = num((await one(`
            SELECT COALESCE(SUM(o.total_amount),0) AS n FROM orders o WHERE o.employee_id = $1 AND ${SALE_STATUS_SQL}
              AND COALESCE((to_jsonb(o)->>'dispatched_at')::timestamp, o.created_at) >= ($2::date - INTERVAL '1 month')
              AND COALESCE((to_jsonb(o)->>'dispatched_at')::timestamp, o.created_at) < $2::date`, [empId, start], { n: 0 })).n);
        if (isCurrent && targetRow) ss.checkTargets(period, empId).catch(() => {});

        // Huy hiệu
        const badges = [];
        const sd0 = emp.start_date ? String(emp.start_date).slice(0, 10) : null, ys0 = `${y}-01-01`;
        if (sd0) {
            const yrs = (new Date(today) - new Date(sd0)) / (365.25 * 86400000);
            const tiers = [[10, 'Kim cương', '💎', '10 năm gắn bó'], [5, 'Vàng', '🥇', '5 năm gắn bó'], [3, 'Bạc', '🥈', '3 năm gắn bó'], [1, 'Đồng', '🥉', '1 năm gắn bó'], [0, 'Tân binh', '🌱', 'Chào mừng thành viên mới']];
            const t = tiers.find(x => yrs >= x[0]);
            badges.push({ key: 'seniority', icon: t[2], title: `Thâm niên ${t[1]}`, desc: t[3] });
        }
        const punctualMonths = await many(`
            SELECT to_char(work_date, 'YYYY-MM') AS p FROM attendance_daily
            WHERE employee_id = $1 AND work_date >= $2::date AND work_date < date_trunc('month', $3::date)
            GROUP BY 1 HAVING COUNT(*) >= 15 AND SUM(CASE WHEN COALESCE(late_minutes,0) > 0 OR COALESCE(early_minutes,0) > 0 OR status = 'ABSENT' THEN 1 ELSE 0 END) = 0`, [empId, ys0, today]);
        if (punctualMonths.length) badges.push({ key: 'punctual', icon: '⏰', title: `Đúng giờ 100% · ${punctualMonths.length} tháng`, desc: punctualMonths.map(x => x.p.slice(5, 7)).join(', ') + '/' + y });
        const topMonths = await many(`
            WITH m AS (SELECT to_char(${'COALESCE((to_jsonb(o)->>\'dispatched_at\')::timestamp, o.created_at)'}, 'YYYY-MM') AS p, o.employee_id, SUM(o.total_amount) AS rev
                       FROM orders o WHERE o.employee_id IS NOT NULL AND ${SALE_STATUS_SQL}
                         AND COALESCE((to_jsonb(o)->>'dispatched_at')::timestamp, o.created_at) >= $2::date
                         AND COALESCE((to_jsonb(o)->>'dispatched_at')::timestamp, o.created_at) < date_trunc('month', $3::date)
                       GROUP BY 1, 2),
                 r AS (SELECT p, employee_id, RANK() OVER (PARTITION BY p ORDER BY rev DESC) AS rk FROM m)
            SELECT p FROM r WHERE employee_id = $1 AND rk = 1 ORDER BY p`, [empId, ys0, today]);
        if (topMonths.length) badges.push({ key: 'top', icon: '🏆', title: `Top 1 doanh số · ${topMonths.length} tháng`, desc: topMonths.map(x => x.p.slice(5, 7)).join(', ') + '/' + y });
        if (targetRow && revenue >= num(targetRow.target_revenue) && num(targetRow.target_revenue) > 0) badges.push({ key: 'target', icon: '🎯', title: 'Đạt mục tiêu tháng', desc: `Tháng ${period.slice(5, 7)}/${y}` });

        // Chuỗi theo ngày: lương theo công + hoa hồng + phạt cộng dồn
        const byDay = {};
        for (let i = 1; i <= last; i++) byDay[`${period}-${String(i).padStart(2, '0')}`] = { salary: 0, commission: 0, penalty: 0, revenue: 0 };
        days.forEach(d => { if (byDay[d.d]) { byDay[d.d].salary += base / STD_DAYS * (d.day_value || 0); byDay[d.d].penalty += d.penalty; } });
        myOrders.forEach(o => { if (byDay[o.d]) { byDay[o.d].commission += o.est_commission * ratio; byDay[o.d].revenue += o.total_amount; } });
        teamOrders.forEach(o => { if (byDay[o.d]) byDay[o.d].commission += round(orderGrossProfit(o) * mRate / 100) * teamRatio; });
        let cs = 0, cc = 0, cp = 0, cr = 0;
        const series = Object.keys(byDay).map(d => {
            const v = byDay[d];
            if (d <= cutoff) { cs += v.salary; cc += v.commission; cp += v.penalty; cr += v.revenue; }
            return d <= cutoff
                ? { d, salary: round(v.salary), commission: round(v.commission), penalty: round(v.penalty), revenue: round(v.revenue), cum_salary: round(Math.min(cs, base)), cum_commission: round(cc * (1 - retentionPct / 100)), cum_penalty: round(cp), cum_revenue: round(cr) }
                : { d, future: true };
        });

        // ---------- phép năm
        const yearStart = `${y}-01-01`, yearEnd = `${y}-12-31`;
        const leaveTaken = num((await one(`
            SELECT COALESCE(SUM(CASE WHEN COALESCE(working_day_value,0) > 0 AND working_day_value < 1 THEN 0.5 ELSE 1 END), 0) AS n
            FROM attendance_daily WHERE employee_id = $1 AND leave_type = 'PAID_LEAVE' AND work_date BETWEEN $2 AND LEAST($3::date, $4::date)
        `, [empId, yearStart, yearEnd, today], { n: 0 })).n);
        await ensureTable().catch(() => {});
        // phép đã duyệt nhưng chưa tới ngày: đã ghi sẵn vào bảng công (ngày > hôm nay) + đơn đã duyệt chưa ghi
        const leaveApprovedUpcoming = num((await one(`
            SELECT COALESCE(SUM(CASE WHEN COALESCE(working_day_value,0) > 0 AND working_day_value < 1 THEN 0.5 ELSE 1 END), 0) AS n
            FROM attendance_daily WHERE employee_id = $1 AND leave_type = 'PAID_LEAVE' AND work_date > $2::date AND work_date <= $3::date
        `, [empId, today, yearEnd], { n: 0 })).n) + num((await one(`
            SELECT COALESCE(SUM(days), 0) AS n FROM employee_requests
            WHERE employee_id = $1 AND request_type = 'LEAVE' AND leave_type = 'PAID_LEAVE' AND status = 'APPROVED' AND applied_at IS NULL AND from_date > $2::date AND from_date <= $3::date
        `, [empId, today, yearEnd], { n: 0 })).n);
        const leavePending = num((await one(`
            SELECT COALESCE(SUM(days), 0) AS n FROM employee_requests
            WHERE employee_id = $1 AND request_type = 'LEAVE' AND leave_type = 'PAID_LEAVE' AND status = 'PENDING' AND from_date BETWEEN $2 AND $3
        `, [empId, yearStart, yearEnd], { n: 0 })).n);
        const settle = await one(`SELECT to_jsonb(s) AS s FROM year_end_settlements s WHERE employee_id = $1 AND year = $2`, [empId, y], null);
        const leaveEntitled = settle && num(settle.s.annual_leave_entitlement) > 0 ? num(settle.s.annual_leave_entitlement) : 12;
        const leaveRemaining = Math.max(0, leaveEntitled - leaveTaken - leaveApprovedUpcoming);

        // ---------- thưởng Tết dự kiến
        const startDate = emp.start_date ? String(emp.start_date).slice(0, 10) : null;
        const startMonth = startDate && startDate.slice(0, 4) === String(y) ? parseInt(startDate.slice(5, 7), 10) : (startDate && startDate.slice(0, 4) > String(y) ? 13 : 1);
        const monthsFull = Math.max(0, 12 - startMonth + 1);
        const retainedPool = num((await one(`
            SELECT COALESCE(SUM((to_jsonb(pi)->>'commission_retained')::numeric), 0) AS n
            FROM payroll_items pi JOIN payrolls p ON p.id = pi.payroll_id
            WHERE pi.employee_id = $1 AND p.period_key LIKE $2 AND p.period_key <> $3
        `, [empId, `${y}-%`, period], { n: 0 })).n) + (String(y) === period.slice(0, 4) ? commissionRetained : 0);
        const yearEnd_ = {
            year: y,
            months_counted: monthsFull,
            tet_bonus: round(base * monthsFull / 12),
            retained_commission: round(retainedPool),
            leave_payout: round(leaveRemaining * base / STD_DAYS),
            retention_pct: retentionPct
        };
        yearEnd_.total = yearEnd_.tet_bonus + yearEnd_.retained_commission + yearEnd_.leave_payout;
        if (settle) yearEnd_.official = { total: num(settle.s.grand_total_tet_payout), status: settle.s.payment_status || null };

        // ---------- danh sách khoản phạt / trừ
        const penalties = days.filter(d => d.penalty > 0 && d.d <= cutoff).map(d => ({
            d: d.d, amount: d.penalty,
            reason: d.status === 'ABSENT' ? 'Vắng không phép' : [d.late_minutes > 0 ? `Đi muộn ${d.late_minutes} phút` : '', d.early_minutes > 0 ? `Về sớm ${d.early_minutes} phút` : ''].filter(Boolean).join(' + ') || 'Vi phạm chấm công'
        }));
        if (accLatePenalty > 0) penalties.push({ d: null, amount: accLatePenalty, reason: `Phạt cộng dồn: đi muộn ${att.lateCount} lần trong tháng (từ 5 lần)` });
        if (kpiAmount < 0) penalties.push({ d: null, amount: -kpiAmount, reason: 'KPI thu hồi công nợ chưa đạt' });

        // ---------- gợi ý tối đa thu nhập
        const tips = [];
        const fmtM = v => new Intl.NumberFormat('vi-VN').format(round(v)) + 'đ';
        if (threshold > 0 && revenue < threshold) tips.push({ icon: 'fa-bullseye', tone: 'amber', text: `Cần thêm ${fmtM(threshold - revenue)} doanh số để vượt ngưỡng ${fmtM(threshold)} và bắt đầu nhận hoa hồng tháng này.` });
        else if (threshold > 0) tips.push({ icon: 'fa-rocket', tone: 'green', text: `Đã vượt ngưỡng doanh số. Mỗi 10 triệu doanh số thêm ≈ ${fmtM(10000000 * 0.12 * rate / 100)} hoa hồng.` });
        if (isCurrent && att.lateCount === 0 && att.earlyCount === 0 && num(policy.bonus_perfect_punctuality) > 0) tips.push({ icon: 'fa-clock', tone: 'green', text: `Bạn đang giữ thưởng đúng giờ ${fmtM(policy.bonus_perfect_punctuality)} – đừng đi muộn/về sớm ngày nào nhé.` });
        if (isCurrent && att.lateCount > 0 && att.lateCount < 5 && num(policy.penalty_accumulated_late_5) > 0) tips.push({ icon: 'fa-triangle-exclamation', tone: 'rose', text: `Đã đi muộn ${att.lateCount} lần. Đến lần thứ 5 sẽ bị phạt cộng dồn thêm ${fmtM(policy.penalty_accumulated_late_5)}.` });
        const missingOut = days.filter(d => d.d < today && d.check_in && (!d.check_out || d.check_out === d.check_in)).length;
        if (missingOut > 0) tips.push({ icon: 'fa-fingerprint', tone: 'amber', text: `Có ${missingOut} ngày thiếu giờ ra. Gửi "Giải trình chấm công" để không bị tính thiếu công.` });
        const missingIn = days.filter(d => d.d < today && d.check_in && d.check_in >= '11:30' && d.day_value < 1.0 && !d.is_manually_adjusted).length;
        if (missingIn > 0) tips.push({ icon: 'fa-fingerprint', tone: 'rose', text: `Có ${missingIn} ngày nghi quên quét vân tay sáng (quét sau 11:30 làm công < 1). Gửi "Giải trình công" nhờ Kế toán chỉnh lại (phí 50.000đ chuyển kế toán).` });
        const unpaidFull = myOrders.filter(o => !o.fully_paid).length;
        if (unpaidFull > 0) tips.push({ icon: 'fa-hand-holding-dollar', tone: 'amber', text: `${unpaidFull} đơn chưa thu đủ tiền – hoa hồng chỉ được chốt khi khách thanh toán đủ.` });
        if (pending.length > 0) tips.push({ icon: 'fa-file-signature', tone: 'blue', text: `${pending.length} báo giá/đơn đang chờ chốt – chốt được sẽ cộng vào doanh số tháng.` });
        if (leaveRemaining > 0 && parseInt(today.slice(5, 7), 10) >= 9 && String(y) === today.slice(0, 4)) tips.push({ icon: 'fa-umbrella-beach', tone: 'blue', text: `Còn ${leaveRemaining} ngày phép năm. Phép không dùng hết được quy ra tiền ≈ ${fmtM(leaveRemaining * base / STD_DAYS)} khi quyết toán Tết.` });

        res.json({
            success: true,
            linked: true,
            period, is_current: isCurrent, today, days_elapsed: daysElapsed, days_in_month: last,
            account,
            profile: {
                emp_code: emp.emp_code, full_name: emp.full_name || account.full_name, position: emp.position || '', dept_name: emp.dept_name || '',
                phone: emp.phone || '', email: emp.email || '', start_date: startDate, contract_type: emp.contract_type || '',
                department_role: emp.department_role || 'STAFF', status: emp.status || '',
                bank: emp.bank_account_no ? { name: emp.bank_name || '', masked: String(emp.bank_account_no).replace(/\s/g, '').replace(/.(?=.{4})/g, '•') } : null,
                insurance: ins ? { status: ins.i.status || '', bhxh_code: ins.i.bhxh_code || '', hospital: ins.i.hospital_name || '' } : null,
                base_salary: base, insurance_salary: num(emp.insurance_salary),
                commission_rate: rate, manager_rate: isManager ? mRate : null, retention_pct: retentionPct, revenue_threshold: threshold
            },
            income: {
                salary_to_date: salaryToDate, salary_full_month: base, paid_days: paidDays, std_days: STD_DAYS,
                allowances: al, allowance_total: allowanceTotal,
                commission_total: commissionTotal, commission_paid: commissionPaid, commission_retained: commissionRetained,
                commission_own: effComm, commission_team: effTeamComm,
                bonus: { punctual: bonusPunctual, attendance: bonusAttendance, ot: bonusOT, kpi: kpiAmount > 0 ? kpiAmount : 0, rewards: rewardTotal, reward_items: rewardRows.map(r => ({ type: r.reward_type, amount: num(r.amount), note: r.note })), total: bonusTotal },
                insurance, penalty: penaltyTotal, advance: advanceTotal, gross_to_date: grossToDate, net_to_date: netToDate,
                official: payslip ? { status: payslip.payroll_status, net: num(payslip.pi.net_salary), gross: num(payslip.pi.gross_income), payment_status: payslip.pi.payment_status || null } : null,
                series
            },
            attendance: { days, summary: { ...att, accumulated_late_penalty: accLatePenalty, missing_checkout: missingOut } },
            sales: {
                revenue, orders: myOrders, pending_orders: pending, order_count: myOrders.length,
                threshold, threshold_progress: threshold > 0 ? Math.min(100, Math.round(revenue / threshold * 100)) : 100,
                team_revenue: isManager ? teamRevenue : null, rank,
                official: { total: num(official.total), eligible: num(official.eligible), count: parseInt(official.cnt, 10) || 0 }
            },
            penalties,
            kpi: kpi ? { tier: kpi.k.kpi_tier, rate: num(kpi.k.collection_rate), amount: kpiAmount } : null,
            leave: { entitled: leaveEntitled, taken: leaveTaken, approved_upcoming: leaveApprovedUpcoming, pending: leavePending, remaining: leaveRemaining },
            year_end: yearEnd_,
            target: { amount: targetRow ? num(targetRow.target_revenue) : 0, progress: targetRow && num(targetRow.target_revenue) > 0 ? Math.round(revenue / num(targetRow.target_revenue) * 100) : null,
                      suggested: Math.max(10000000, Math.ceil(Math.max(prevRev, revenue, threshold) * 1.1 / 1000000) * 1000000), last_month_revenue: prevRev,
                      remaining: targetRow ? Math.max(0, num(targetRow.target_revenue) - revenue) : null,
                      per_day_needed: targetRow && isCurrent ? Math.max(0, Math.round((num(targetRow.target_revenue) - revenue) / Math.max(1, last - daysElapsed + 1))) : null },
            badges,
            roles: { is_hr: HR_ROLES.includes((req.viewer || user).role), is_board: BOARD_ROLES.includes((req.viewer || user).role) },
            viewing: req.viewAs ? { employee_id: req.viewAs.forceEmployeeId, name: emp.full_name || req.viewAs.name, viewer: req.viewer.name } : null,
            viewed_by: req.viewAs ? [] : await many(`SELECT viewer_name, to_char(viewed_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI') AS at FROM self_service_view_log WHERE employee_id = $1 ORDER BY viewed_at DESC LIMIT 5`, [empId]),
            tips
        });
    } catch (e) {
        console.error('[me] overview error:', e.message);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ khi tải trang cá nhân.' });
    }
});

// ---------------------------------------------------------------- phiếu lương
router.get('/payslips', async (req, res) => {
    try {
        const user = staffUser(req);
        if (!user) return res.status(401).json({ success: false, message: 'Chưa đăng nhập.' });
        const emp = await findEmployee(user);
        if (!emp) return res.json({ success: true, data: [] });
        const rows = await many(`
            SELECT p.period_key, p.status AS payroll_status, to_jsonb(pi) AS pi
            FROM payroll_items pi JOIN payrolls p ON p.id = pi.payroll_id
            WHERE pi.employee_id = $1
            ORDER BY p.period_key DESC LIMIT 24
        `, [emp.id]);
        const keys = ['actual_working_days', 'paid_leave_days', 'unpaid_leave_days', 'base_salary', 'salary_by_days', 'allowance_meal', 'allowance_phone_gas',
            'allowance_responsibility', 'total_commission', 'commission_paid', 'commission_retained', 'warehouse_commission', 'bonus_amount', 'gross_income',
            'total_ins_emp', 'advance_amount', 'deduction_penalty', 'personal_tax', 'net_salary'];
        res.json({
            success: true,
            data: rows.map(r => {
                const o = { period: r.period_key, payroll_status: r.payroll_status, payment_status: r.pi.payment_status || null };
                keys.forEach(k => { o[k] = num(r.pi[k]); });
                return o;
            })
        });
    } catch (e) {
        console.error('[me] payslips error:', e.message);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ.' });
    }
});

// ---------------------------------------------------------------- đơn từ
function countLeaveDays(from, to, halfDay) {
    if (from === to && (halfDay === 'AM' || halfDay === 'PM')) return 0.5;
    let n = 0;
    for (let d = new Date(from + 'T00:00:00Z'); d <= new Date(to + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
        if (d.getUTCDay() !== 0) n++; // bỏ Chủ Nhật
    }
    return n;
}

function shapeRequest(r) {
    return {
        id: r.id, type: r.request_type, type_label: REQUEST_TYPES[r.request_type] || r.request_type,
        leave_type: r.leave_type, leave_label: LEAVE_TYPES[r.leave_type] || '',
        from_date: r.from_date, to_date: r.to_date, half_day: r.half_day, days: num(r.days), hours: num(r.hours), amount: num(r.amount),
        check_in_time: r.check_in_time, check_out_time: r.check_out_time, reason: r.reason || '',
        explain_reason_type: r.explain_reason_type || null,
        adjustment_fee: num(r.adjustment_fee),
        accountant_emp_id: r.accountant_emp_id || null,
        accountant_name: r.accountant_name || '',
        status: r.status, reviewer_name: r.reviewer_name || '', review_note: r.review_note || '', reviewed_at: r.reviewed_at, created_at: r.created_at,
        payroll_period: r.payroll_period || null, applied_note: r.applied_note || '', applied: !!r.applied_at,
        employee_name: r.employee_name, emp_code: r.emp_code, dept_name: r.dept_name
    };
}

const REQ_SELECT = `
    SELECT r.id, r.employee_id, r.user_id, r.request_type, r.leave_type,
           to_char(r.from_date, 'YYYY-MM-DD') AS from_date, to_char(r.to_date, 'YYYY-MM-DD') AS to_date,
           r.half_day, r.days, r.hours, r.amount, r.check_in_time, r.check_out_time, r.reason, r.status,
           r.explain_reason_type, r.adjustment_fee, r.accountant_emp_id, r.accountant_name,
           r.reviewer_id, r.reviewer_name, r.review_note, r.reviewed_at, r.created_at, r.payroll_period, r.applied_note, r.applied_at,
           e.full_name AS employee_name, e.emp_code, d.dept_name
    FROM employee_requests r
    LEFT JOIN employees e ON e.id = r.employee_id
    LEFT JOIN departments d ON d.id = e.department_id`;

router.get('/requests', async (req, res) => {
    try {
        const user = staffUser(req);
        if (!user) return res.status(401).json({ success: false, message: 'Chưa đăng nhập.' });
        const emp = await findEmployee(user);
        if (!emp) return res.json({ success: true, data: [] });
        await ensureTable();
        const r = await pool.query(`${REQ_SELECT} WHERE r.employee_id = $1 ORDER BY r.created_at DESC LIMIT 100`, [emp.id]);
        res.json({ success: true, data: r.rows.map(shapeRequest) });
    } catch (e) {
        console.error('[me] requests error:', e.message);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ.' });
    }
});

router.post('/requests', async (req, res) => {
    try {
        const user = staffUser(req);
        if (!user) return res.status(401).json({ success: false, message: 'Chưa đăng nhập.' });
        const emp = await findEmployee(user);
        if (!emp) return res.status(400).json({ success: false, message: 'Tài khoản chưa gắn hồ sơ nhân sự.' });
        await ensureTable();

        const b = req.body || {};
        const type = String(b.type || '').toUpperCase();
        if (!REQUEST_TYPES[type]) return res.status(400).json({ success: false, message: 'Loại đơn không hợp lệ.' });
        const reason = String(b.reason || '').trim().slice(0, 1000);
        if (reason.length < 3) return res.status(400).json({ success: false, message: 'Vui lòng nhập lý do.' });

        const pendingCount = await pool.query(`SELECT COUNT(*)::int AS n FROM employee_requests WHERE employee_id = $1 AND status = 'PENDING'`, [emp.id]);
        if (pendingCount.rows[0].n >= 10) return res.status(400).json({ success: false, message: 'Bạn đang có quá nhiều đơn chờ duyệt.' });

        const row = { leave_type: null, from_date: null, to_date: null, half_day: 'FULL', days: 0, hours: 0, amount: 0, check_in_time: null, check_out_time: null };
        const from = String(b.from_date || '').slice(0, 10);
        const to = String(b.to_date || b.from_date || '').slice(0, 10);

        if (type === 'LEAVE') {
            if (!DATE_RE.test(from) || !DATE_RE.test(to) || to < from) return res.status(400).json({ success: false, message: 'Ngày nghỉ không hợp lệ.' });
            const span = (new Date(to) - new Date(from)) / 86400000;
            if (span > 30) return res.status(400).json({ success: false, message: 'Mỗi đơn tối đa 30 ngày.' });
            row.leave_type = LEAVE_TYPES[b.leave_type] ? b.leave_type : 'PAID_LEAVE';
            row.half_day = ['AM', 'PM'].includes(b.half_day) && from === to ? b.half_day : 'FULL';
            row.from_date = from; row.to_date = to;
            row.days = countLeaveDays(from, to, row.half_day);
            if (row.days <= 0) return res.status(400).json({ success: false, message: 'Khoảng ngày đã chọn chỉ có Chủ Nhật.' });
            const overlap = await pool.query(`
                SELECT 1 FROM employee_requests WHERE employee_id = $1 AND request_type = 'LEAVE' AND status IN ('PENDING','APPROVED')
                  AND from_date <= $3::date AND to_date >= $2::date LIMIT 1`, [emp.id, from, to]);
            if (overlap.rows.length) return res.status(400).json({ success: false, message: 'Đã có đơn nghỉ trùng ngày này.' });
        } else if (type === 'EXPLAIN') {
            if (!DATE_RE.test(from) || from > vnToday()) return res.status(400).json({ success: false, message: 'Chọn ngày cần giải trình (không quá hôm nay).' });
            const ci = String(b.check_in_time || ''), co = String(b.check_out_time || '');
            if ((ci && !TIME_RE.test(ci)) || (co && !TIME_RE.test(co)) || (!ci && !co)) return res.status(400).json({ success: false, message: 'Nhập giờ vào và/hoặc giờ ra đúng định dạng HH:MM.' });
            row.from_date = from; row.to_date = from; row.check_in_time = ci || null; row.check_out_time = co || null;

            // Đọc chính sách phạt quên quét vân tay
            const polRes = await pool.query('SELECT penalty_forgot_scan_adjust FROM attendance_policies LIMIT 1').catch(() => ({ rows: [] }));
            const defaultFee = polRes.rows[0] && polRes.rows[0].penalty_forgot_scan_adjust !== null
                ? parseFloat(polRes.rows[0].penalty_forgot_scan_adjust) : 50000;

            const reasonType = String(b.explain_reason_type || 'FORGOT_IN').toUpperCase();
            row.explain_reason_type = ['FORGOT_IN', 'FORGOT_OUT', 'FORGOT_ALL', 'DEVICE_ERROR', 'OTHER'].includes(reasonType) ? reasonType : 'FORGOT_IN';
            row.adjustment_fee = ['FORGOT_IN', 'FORGOT_OUT', 'FORGOT_ALL'].includes(row.explain_reason_type) ? defaultFee : 0;

            // Tìm kế toán phụ trách mặc định
            const ktDef = await pool.query(`
                SELECT e.id, e.full_name
                FROM employees e
                LEFT JOIN users u ON u.id = e.user_id
                WHERE (u.role = 'KE_TOAN' OR e.position ILIKE '%kế toán%') AND e.status = 'ACTIVE'
                ORDER BY e.id ASC LIMIT 1
            `).catch(() => ({ rows: [] }));
            if (ktDef.rows[0]) {
                row.accountant_emp_id = ktDef.rows[0].id;
                row.accountant_name = ktDef.rows[0].full_name;
            }
        } else if (type === 'ADVANCE') {
            const amount = Math.round(num(b.amount));
            const cap = Math.round(num(emp.base_salary) * 0.5);
            if (amount <= 0) return res.status(400).json({ success: false, message: 'Nhập số tiền tạm ứng.' });
            if (cap > 0 && amount > cap) return res.status(400).json({ success: false, message: `Tạm ứng tối đa 50% lương cơ bản (${new Intl.NumberFormat('vi-VN').format(cap)}đ).` });
            const pend = await pool.query(`SELECT 1 FROM employee_requests WHERE employee_id = $1 AND request_type = 'ADVANCE' AND status = 'PENDING' LIMIT 1`, [emp.id]);
            if (pend.rows.length) return res.status(400).json({ success: false, message: 'Bạn đã có một đơn tạm ứng đang chờ duyệt.' });
            row.amount = amount; row.from_date = vnToday(); row.to_date = row.from_date;
        } else if (type === 'OT') {
            const hours = num(b.hours);
            if (!DATE_RE.test(from)) return res.status(400).json({ success: false, message: 'Chọn ngày tăng ca.' });
            if (hours <= 0 || hours > 12) return res.status(400).json({ success: false, message: 'Số giờ tăng ca từ 0,5 đến 12.' });
            row.from_date = from; row.to_date = from; row.hours = Math.round(hours * 2) / 2;
        }

        const ins = await pool.query(`
            INSERT INTO employee_requests (
                employee_id, user_id, request_type, leave_type, from_date, to_date, half_day,
                days, hours, amount, check_in_time, check_out_time, reason,
                explain_reason_type, adjustment_fee, accountant_emp_id, accountant_name
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING id
        `, [
            emp.id, user.id, type, row.leave_type, row.from_date, row.to_date, row.half_day,
            row.days, row.hours, row.amount, row.check_in_time, row.check_out_time, reason,
            row.explain_reason_type || null, row.adjustment_fee || 0,
            row.accountant_emp_id || null, row.accountant_name || null
        ]);

        // Thông báo cho Nhân sự / Kế toán và quản lý trực tiếp
        if (notificationService && notificationService.createNotification) {
            const who = emp.full_name || user.name;
            const detail = type === 'LEAVE' ? `${row.days} ngày (${row.from_date}${row.to_date !== row.from_date ? ' → ' + row.to_date : ''})`
                : type === 'ADVANCE' ? new Intl.NumberFormat('vi-VN').format(row.amount) + 'đ'
                : type === 'OT' ? `${row.hours} giờ ngày ${row.from_date}`
                : type === 'EXPLAIN' ? `ngày ${row.from_date}${row.adjustment_fee > 0 ? ` (Phí chỉnh công: ${new Intl.NumberFormat('vi-VN').format(row.adjustment_fee)}đ)` : ''}`
                : `ngày ${row.from_date}`;
            const payload = { type: 'HR_REQUEST', title: `📝 ${REQUEST_TYPES[type]}: ${who}`, body: `${detail} – ${reason.slice(0, 120)}`, link: '#my-hub', sender_id: user.id, sender_name: who, data: { request_id: ins.rows[0].id } };
            notificationService.createNotification(Object.assign({}, payload, { target_roles: ['HR', 'KE_TOAN', 'KE_TOAN_TRUONG'] })).catch(() => {});
            if (emp.manager_id) {
                const mgr = await one(`SELECT user_id FROM employees WHERE id = $1`, [emp.manager_id], null);
                if (mgr && mgr.user_id && Number(mgr.user_id) !== user.id) notificationService.createNotification(Object.assign({}, payload, { recipient_id: Number(mgr.user_id) })).catch(() => {});
            }
        }
        res.json({ success: true, id: ins.rows[0].id, message: 'Đã gửi đơn. Bạn sẽ nhận thông báo khi đơn được duyệt.' });
    } catch (e) {
        console.error('[me] create request error:', e.message);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ khi gửi đơn.' });
    }
});

router.post('/requests/:id/cancel', async (req, res) => {
    try {
        const user = staffUser(req);
        if (!user) return res.status(401).json({ success: false, message: 'Chưa đăng nhập.' });
        const emp = await findEmployee(user);
        const id = parseInt(req.params.id, 10);
        if (!emp || !id) return res.status(400).json({ success: false, message: 'Không tìm thấy đơn.' });
        await ensureTable();
        const r = await pool.query(`UPDATE employee_requests SET status = 'CANCELLED', reviewed_at = NOW() WHERE id = $1 AND employee_id = $2 AND status = 'PENDING' RETURNING id`, [id, emp.id]);
        if (!r.rows.length) return res.status(400).json({ success: false, message: 'Chỉ huỷ được đơn đang chờ duyệt của bạn.' });
        res.json({ success: true, message: 'Đã huỷ đơn.' });
    } catch (e) {
        res.status(500).json({ success: false, message: 'Lỗi máy chủ.' });
    }
});

// ---------------------------------------------------------------- duyệt đơn
async function approverScope(user) {
    if (HR_ROLES.includes(user.role)) return { all: true };
    const emp = await findEmployee(user);
    if (!emp) return null;
    const sub = await pool.query(`SELECT COUNT(*)::int AS n FROM employees WHERE manager_id = $1 AND id <> $1`, [emp.id]).catch(() => ({ rows: [{ n: 0 }] }));
    if (!sub.rows[0].n) return null;
    return { all: false, managerEmpId: emp.id };
}

router.get('/approvals', async (req, res) => {
    try {
        const user = staffUser(req);
        if (!user) return res.status(401).json({ success: false, message: 'Chưa đăng nhập.' });
        const scope = await approverScope(user);
        if (!scope) return res.json({ success: true, can_approve: false, data: [] });
        await ensureTable();
        const status = ['PENDING', 'APPROVED', 'REJECTED'].includes(req.query.status) ? req.query.status : 'PENDING';
        const params = [status];
        let where = `r.status = $1`;
        if (!scope.all) { params.push(scope.managerEmpId); where += ` AND e.manager_id = $2 AND r.employee_id <> $2`; }
        const r = await pool.query(`${REQ_SELECT} WHERE ${where} AND COALESCE(r.user_id, 0) <> ${user.id} ORDER BY r.created_at ${status === 'PENDING' ? 'ASC' : 'DESC'} LIMIT 200`, params);
        res.json({ success: true, can_approve: true, scope: scope.all ? 'ALL' : 'TEAM', data: r.rows.map(shapeRequest) });
    } catch (e) {
        console.error('[me] approvals error:', e.message);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ.' });
    }
});

router.post('/approvals/:id', async (req, res) => {
    try {
        const user = staffUser(req);
        if (!user) return res.status(401).json({ success: false, message: 'Chưa đăng nhập.' });
        const id = parseInt(req.params.id, 10);
        const action = String((req.body || {}).action || '').toUpperCase();
        const note = String((req.body || {}).note || '').trim().slice(0, 500);
        if (!id || !['APPROVE', 'REJECT'].includes(action)) return res.status(400).json({ success: false, message: 'Yêu cầu không hợp lệ.' });
        if (action === 'REJECT' && note.length < 2) return res.status(400).json({ success: false, message: 'Vui lòng nhập lý do từ chối.' });
        const scope = await approverScope(user);
        if (!scope) return res.status(403).json({ success: false, message: 'Bạn không có quyền duyệt đơn.' });
        await ensureTable();

        const cur = await pool.query(`${REQ_SELECT} WHERE r.id = $1`, [id]);
        const r0 = cur.rows[0];
        if (!r0) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn.' });
        if (Number(r0.user_id) === user.id) return res.status(403).json({ success: false, message: 'Không thể tự duyệt đơn của mình.' });
        if (!scope.all) {
            const ok = await pool.query(`SELECT 1 FROM employees WHERE id = $1 AND manager_id = $2`, [r0.employee_id, scope.managerEmpId]);
            if (!ok.rows.length) return res.status(403).json({ success: false, message: 'Đơn này không thuộc nhóm bạn quản lý.' });
        }
        const newStatus = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
        const upd = await pool.query(`
            UPDATE employee_requests SET status = $1, reviewer_id = $2, reviewer_name = $3, review_note = $4, reviewed_at = NOW()
            WHERE id = $5 AND status = 'PENDING' RETURNING id`, [newStatus, user.id, user.name, note || null, id]);
        if (!upd.rows.length) return res.status(409).json({ success: false, message: 'Đơn đã được xử lý trước đó.' });

        if (notificationService && notificationService.createNotification && r0.user_id) {
            notificationService.createNotification({
                type: 'HR_REQUEST', link: '#my-hub', sender_id: user.id, sender_name: user.name, recipient_id: Number(r0.user_id),
                title: `${newStatus === 'APPROVED' ? '✅ Đã duyệt' : '❌ Từ chối'}: ${REQUEST_TYPES[r0.request_type] || 'Đơn'}`,
                body: note ? `${user.name}: ${note}` : `Người duyệt: ${user.name}`, data: { request_id: id }
            }).catch(() => {});
        }
        // Đơn đã duyệt → tự ghi vào bảng công / bảng lương
        let followUp = '';
        if (newStatus === 'APPROVED') {
            const full = await pool.query(`SELECT * , to_char(from_date,'YYYY-MM-DD') AS from_date, to_char(to_date,'YYYY-MM-DD') AS to_date FROM employee_requests WHERE id = $1`, [id]);
            const out = await ss.applyApprovedRequest(full.rows[0], { id: user.id, name: user.name, role: user.role });
            followUp = out.note || '';
            if (!out.applied && followUp) await pool.query(`UPDATE employee_requests SET applied_note = $2 WHERE id = $1`, [id, followUp.slice(0, 500)]).catch(() => {});
        }
        res.json({ success: true, message: newStatus === 'APPROVED' ? 'Đã duyệt đơn.' : 'Đã từ chối đơn.', follow_up: followUp });
    } catch (e) {
        console.error('[me] approve error:', e.message);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ.' });
    }
});

// =====================================================================================
// TÍNH NĂNG MỞ RỘNG: mục tiêu · vinh danh · chấm công online · lịch nhóm · giấy tờ · góp ý · quản trị
// =====================================================================================
const isHr = user => HR_ROLES.includes(user.role);
const isBoard = user => BOARD_ROLES.includes(user.role);
function guard(fn) {
    return async (req, res) => {
        try {
            const user = staffUser(req);
            if (!user) return res.status(401).json({ success: false, message: 'Chưa đăng nhập.' });
            await ensureTable();
            await fn(req, res, user);
        } catch (e) {
            console.error('[me]', req.method, req.url, e.message);
            if (!res.headersSent) res.status(500).json({ success: false, message: 'Lỗi máy chủ.' });
        }
    };
}
const nameOf = (full) => String(full || '').trim();

// ---------------------------------------------------------------- 3. MỤC TIÊU DOANH SỐ CÁ NHÂN
router.put('/target', guard(async (req, res, user) => {
    const emp = await findEmployee(user);
    if (!emp) return res.status(400).json({ success: false, message: 'Tài khoản chưa gắn hồ sơ nhân sự.' });
    const period = PERIOD_RE.test(String((req.body || {}).period || '')) ? req.body.period : curPeriod();
    if (period < curPeriod()) return res.status(400).json({ success: false, message: 'Không đặt mục tiêu cho tháng đã qua.' });
    const amount = Math.round(num((req.body || {}).target_revenue));
    if (amount < 0 || amount > 1e12) return res.status(400).json({ success: false, message: 'Mục tiêu không hợp lệ.' });
    await pool.query(`
        INSERT INTO employee_targets (employee_id, period, target_revenue, set_by, updated_at, notified_levels) VALUES ($1, $2, $3, $4, NOW(), '[]')
        ON CONFLICT (employee_id, period) DO UPDATE SET target_revenue = EXCLUDED.target_revenue, set_by = EXCLUDED.set_by, updated_at = NOW(),
            notified_levels = CASE WHEN employee_targets.target_revenue = EXCLUDED.target_revenue THEN employee_targets.notified_levels ELSE '[]' END`,
        [emp.id, period, amount, user.id]);
    ss.checkTargets(period, emp.id).catch(() => {});
    res.json({ success: true, message: amount ? 'Đã lưu mục tiêu. Bạn sẽ được báo khi đạt 80%, 100%, 120% và 150%.' : 'Đã xoá mục tiêu.' });
}));

// ---------------------------------------------------------------- 4. BẢNG VINH DANH
router.get('/honors', guard(async (req, res, user) => {
    const period = PERIOD_RE.test(String(req.query.period || '')) ? req.query.period : curPeriod();
    const { start, end, last } = periodRange(period);
    const today = vnToday();
    const cutoff = period === curPeriod() ? today : end;
    const rev = await ss.revenueByEmployee(period);
    const ids = Object.keys(rev).map(Number);
    const people = ids.length ? await many(`SELECT e.id, e.full_name, e.position, d.dept_name, to_jsonb(u)->>'avatar_url' AS avatar_url
        FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN users u ON u.id = e.user_id WHERE e.id = ANY($1::int[])`, [ids]) : [];
    const pmap = {}; people.forEach(p => pmap[p.id] = p);
    const top_sales = ids.map(id => ({ id, revenue: rev[id].revenue, orders: rev[id].orders })).sort((a, b) => b.revenue - a.revenue).slice(0, 5)
        .map((x, i) => ({ rank: i + 1, name: nameOf(pmap[x.id] && pmap[x.id].full_name), position: (pmap[x.id] || {}).position || '', dept: (pmap[x.id] || {}).dept_name || '', avatar_url: (pmap[x.id] || {}).avatar_url || null, revenue: x.revenue, orders: x.orders }));
    // đi làm đúng giờ 100%: có chấm công ≥ 60% số ngày làm việc đã qua, không muộn / về sớm / vắng
    let workdays = 0;
    for (let d = new Date(start + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= cutoff; d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() !== 0) workdays++;
    const need = Math.max(1, Math.floor(workdays * 0.6));
    const punctual = await many(`
        SELECT e.full_name, e.position, d.dept_name, to_jsonb(u)->>'avatar_url' AS avatar_url, COUNT(*)::int AS days
        FROM attendance_daily a JOIN employees e ON e.id = a.employee_id LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN users u ON u.id = e.user_id
        WHERE a.work_date BETWEEN $1 AND $2 AND COALESCE(e.status,'ACTIVE') = 'ACTIVE'
        GROUP BY e.id, d.dept_name, u.id
        HAVING COUNT(*) FILTER (WHERE a.first_check_in IS NOT NULL) >= $3
           AND SUM(CASE WHEN COALESCE(a.late_minutes,0) > 0 OR COALESCE(a.early_minutes,0) > 0 OR a.status = 'ABSENT' THEN 1 ELSE 0 END) = 0
        ORDER BY days DESC, e.full_name LIMIT 30`, [start, cutoff, need]);
    // thâm niên: tròn năm trong tháng này
    const anniv = await many(`
        SELECT e.full_name, e.position, to_jsonb(u)->>'avatar_url' AS avatar_url, to_char(e.start_date, 'YYYY-MM-DD') AS start_date,
               ($2::int - EXTRACT(YEAR FROM e.start_date)::int) AS years
        FROM employees e LEFT JOIN users u ON u.id = e.user_id
        WHERE COALESCE(e.status,'ACTIVE') = 'ACTIVE' AND e.start_date IS NOT NULL AND EXTRACT(MONTH FROM e.start_date) = $1 AND ($2::int - EXTRACT(YEAR FROM e.start_date)::int) >= 1
        ORDER BY years DESC, e.full_name`, [parseInt(period.slice(5, 7), 10), parseInt(period.slice(0, 4), 10)]);
    const veterans = await many(`
        SELECT e.full_name, e.position, to_jsonb(u)->>'avatar_url' AS avatar_url, to_char(e.start_date, 'YYYY-MM-DD') AS start_date
        FROM employees e LEFT JOIN users u ON u.id = e.user_id
        WHERE COALESCE(e.status,'ACTIVE') = 'ACTIVE' AND e.start_date IS NOT NULL ORDER BY e.start_date ASC LIMIT 5`, []);
    res.json({ success: true, period, workdays_so_far: workdays, top_sales, punctual, anniversaries: anniv, veterans, days_in_month: last });
}));

// ---------------------------------------------------------------- 5. CHẤM CÔNG ONLINE (GPS / WIFI VĂN PHÒNG)
async function checkinContext(req, user, emp) {
    const cfg = await ss.getSetting('checkin');
    const ip = ss.clientIp(req);
    const field = !!cfg.allow_field_all || (Array.isArray(cfg.field_employee_ids) && cfg.field_employee_ids.map(Number).includes(Number(emp.id)));
    const wifiOk = Array.isArray(cfg.wifi_ips) && cfg.wifi_ips.some(x => String(x).trim() && String(x).trim() === ip);
    return { cfg, ip, field, wifiOk };
}
router.get('/checkin/status', guard(async (req, res, user) => {
    const emp = await findEmployee(user);
    if (!emp) return res.json({ success: true, linked: false });
    const ctx = await checkinContext(req, user, emp);
    const today = vnToday();
    const logs = await many(`SELECT to_char(scan_time, 'HH24:MI') AS t, source, device_name FROM attendance_logs WHERE employee_id = $1 AND scan_time >= $2::date AND scan_time < ($2::date + 1) ORDER BY scan_time`, [emp.id, today]);
    res.json({
        success: true, linked: true, today, ip: ctx.ip, wifi_ok: ctx.wifiOk, field_allowed: ctx.field,
        offices: (ctx.cfg.offices || []).map(o => ({ name: o.name, radius: num(o.radius) || 150 })),
        enabled: (ctx.cfg.offices || []).length > 0 || (ctx.cfg.wifi_ips || []).length > 0 || ctx.field,
        logs
    });
}));
router.post('/checkin', guard(async (req, res, user) => {
    const emp = await findEmployee(user);
    if (!emp) return res.status(400).json({ success: false, message: 'Tài khoản chưa gắn hồ sơ nhân sự.' });
    const b = req.body || {};
    const lat = parseFloat(b.lat), lng = parseFloat(b.lng), acc = Math.max(0, parseFloat(b.accuracy) || 0);
    const hasGps = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    const ctx = await checkinContext(req, user, emp);
    // chống bấm liên tục
    const recent = await one(`SELECT 1 AS x FROM attendance_geo_logs WHERE employee_id = $1 AND created_at > NOW() - INTERVAL '60 seconds' LIMIT 1`, [emp.id], null);
    if (recent) return res.status(429).json({ success: false, message: 'Bạn vừa chấm công, vui lòng đợi 1 phút.' });

    let mode = null, office = null, distance = null;
    if (hasGps && (ctx.cfg.offices || []).length) {
        let best = null;
        for (const o of ctx.cfg.offices) {
            const d = ss.haversine(lat, lng, num(o.lat), num(o.lng));
            if (!best || d < best.d) best = { d, o };
        }
        distance = Math.round(best.d); office = best.o.name;
        const radius = num(best.o.radius) || 150;
        const maxAcc = num(ctx.cfg.min_accuracy_m) || 150;
        if (best.d <= radius && acc <= maxAcc) mode = 'GPS';
    }
    if (!mode && ctx.wifiOk) mode = 'WIFI';
    if (!mode && ctx.field && hasGps) mode = 'FIELD';
    if (!mode) {
        const why = !hasGps ? 'Không lấy được vị trí. Hãy bật định vị (GPS) và cho phép trình duyệt truy cập vị trí.'
            : (ctx.cfg.offices || []).length ? `Bạn đang cách ${office} khoảng ${distance >= 1000 ? (distance / 1000).toFixed(1) + ' km' : distance + ' m'}${acc > (num(ctx.cfg.min_accuracy_m) || 150) ? ` (sai số GPS ${Math.round(acc)} m – ra chỗ thoáng thử lại)` : ''}. Chỉ chấm công được khi ở văn phòng hoặc dùng wifi công ty.`
            : 'Công ty chưa cấu hình vị trí văn phòng / wifi cho chấm công online. Liên hệ bộ phận Nhân sự.';
        return res.status(400).json({ success: false, message: why, distance, office });
    }
    // giờ Việt Nam dạng chuỗi (đúng chuẩn máy chấm công đang lưu)
    const now = new Date(Date.now() + 7 * 3600 * 1000);
    const scan = now.toISOString().slice(0, 19).replace('T', ' ');
    const label = mode === 'GPS' ? `Chấm công GPS – ${office} (cách ${distance}m, ±${Math.round(acc)}m)`
        : mode === 'WIFI' ? `Chấm công wifi văn phòng (${ctx.ip})`
        : `Chấm công thị trường – GPS ${lat.toFixed(5)},${lng.toFixed(5)} (±${Math.round(acc)}m)`;
    const att = require('./attendance.route');
    const out = await ss.invokeRoute(att, 'POST', '/checkin-log', { employee_id: emp.id, emp_code: emp.emp_code, scan_time: scan, scan_type: 'AUTO', source: 'WEB_ONLINE', device_id: 'MY-HUB', device_name: label.slice(0, 250) }, { id: user.id, role: user.role, full_name: user.name });
    if (!out.data || out.data.success === false) return res.status(400).json({ success: false, message: (out.data && (out.data.error || out.data.message)) || 'Không ghi được chấm công.' });
    await pool.query(`INSERT INTO attendance_geo_logs (employee_id, scan_time, mode, lat, lng, accuracy, distance_m, office_name, ip, user_agent) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [emp.id, scan, mode, hasGps ? lat : null, hasGps ? lng : null, hasGps ? acc : null, distance, office, ctx.ip, String((req.headers || {})['user-agent'] || '').slice(0, 300)]).catch(() => {});
    const d = out.data.data || {};
    res.json({ success: true, mode, time: scan.slice(11, 16), message: `Đã chấm công lúc ${scan.slice(11, 16)}${mode === 'FIELD' ? ' (thị trường)' : ''}.`, late_minutes: num(d.late_minutes) });
}));

// ---------------------------------------------------------------- 6. LỊCH NGHỈ CỦA NHÓM
router.get('/team-calendar', guard(async (req, res, user) => {
    const emp = await findEmployee(user);
    const period = PERIOD_RE.test(String(req.query.period || '')) ? req.query.period : curPeriod();
    const { start, end } = periodRange(period);
    const all = isHr(user) && req.query.scope === 'all';
    const deptId = emp ? emp.department_id : null;
    const scopeSql = all || !deptId ? '' : ' AND e.department_id = $3';
    const params = all || !deptId ? [start, end] : [start, end, deptId];
    const reqs = await many(`
        SELECT r.employee_id, e.full_name, to_char(r.from_date,'YYYY-MM-DD') AS from_date, to_char(r.to_date,'YYYY-MM-DD') AS to_date, r.half_day, r.leave_type, r.status
        FROM employee_requests r JOIN employees e ON e.id = r.employee_id
        WHERE r.request_type = 'LEAVE' AND r.status IN ('PENDING','APPROVED') AND r.from_date <= $2::date AND r.to_date >= $1::date ${scopeSql}`, params);
    const attLeave = await many(`
        SELECT a.employee_id, e.full_name, to_char(a.work_date,'YYYY-MM-DD') AS d, a.leave_type
        FROM attendance_daily a JOIN employees e ON e.id = a.employee_id
        WHERE a.leave_type IN ('PAID_LEAVE','UNPAID_LEAVE','SICK_LEAVE') AND a.work_date BETWEEN $1 AND $2 ${scopeSql}`, params);
    const bdays = await many(`
        SELECT e.full_name, to_char(e.dob,'MM-DD') AS md, to_char(e.start_date,'YYYY-MM-DD') AS start_date, 'BIRTHDAY' AS kind
        FROM employees e WHERE COALESCE(e.status,'ACTIVE') = 'ACTIVE' AND e.dob IS NOT NULL AND to_char(e.dob,'MM') = $1 ${all || !deptId ? '' : ' AND e.department_id = $2'}`,
        all || !deptId ? [period.slice(5, 7)] : [period.slice(5, 7), deptId]);
    const holidays = await many(`SELECT to_char(holiday_date,'YYYY-MM-DD') AS d, holiday_name FROM holidays WHERE holiday_date BETWEEN $1 AND $2`, [start, end]);
    const days = {};
    const add = (d, item) => { (days[d] = days[d] || []).push(item); };
    const seen = new Set();
    attLeave.forEach(a => { seen.add(a.employee_id + ':' + a.d); add(a.d, { name: a.full_name, kind: 'LEAVE', leave_type: a.leave_type, status: 'APPROVED', me: emp && a.employee_id === emp.id }); });
    reqs.forEach(r => {
        for (let d = new Date(r.from_date + 'T00:00:00Z'); d <= new Date(r.to_date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
            const ds = d.toISOString().slice(0, 10);
            if (ds < start || ds > end || d.getUTCDay() === 0 || seen.has(r.employee_id + ':' + ds)) continue;
            seen.add(r.employee_id + ':' + ds);
            add(ds, { name: r.full_name, kind: 'LEAVE', leave_type: r.leave_type, status: r.status, half_day: r.half_day, me: emp && r.employee_id === emp.id });
        }
    });
    bdays.forEach(b => add(`${period.slice(0, 4)}-${b.md}`, { name: b.full_name, kind: 'BIRTHDAY' }));
    holidays.forEach(h => add(h.d, { name: h.holiday_name, kind: 'HOLIDAY' }));
    res.json({ success: true, period, scope: all ? 'ALL' : 'DEPARTMENT', dept_name: emp ? emp.dept_name : '', days, can_all: isHr(user) });
}));

// ---------------------------------------------------------------- 7. KHO GIẤY TỜ CÁ NHÂN
const DOC_TYPES = { CONTRACT: 'Hợp đồng lao động', DECISION: 'Quyết định (tăng lương, bổ nhiệm…)', CERTIFICATE: 'Chứng chỉ / bằng cấp', ID: 'CCCD / giấy tờ tuỳ thân', INSURANCE: 'Bảo hiểm', OTHER: 'Khác' };
const SELF_DOC_TYPES = ['CERTIFICATE', 'ID', 'INSURANCE', 'OTHER'];
const ALLOWED_MIME = /^(application\/pdf|image\/(jpeg|png|webp|heic|heif)|application\/msword|application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet)|application\/vnd\.ms-excel)$/;
function decodeUpload(b) {
    const m = String(b.data || '').match(/^(?:data:([^;]+);base64,)?([A-Za-z0-9+/=\s]+)$/);
    if (!m) return { error: 'Tệp không hợp lệ.' };
    const mime = String(b.mime || m[1] || '').toLowerCase();
    if (!ALLOWED_MIME.test(mime)) return { error: 'Chỉ nhận PDF, ảnh, Word hoặc Excel.' };
    const buf = Buffer.from(m[2].replace(/\s/g, ''), 'base64');
    if (!buf.length) return { error: 'Tệp rỗng.' };
    if (buf.length > 10 * 1024 * 1024) return { error: 'Tệp tối đa 10MB.' };
    return { buf, mime };
}
async function saveDoc(employeeId, b, user, kind) {
    const title = String(b.title || '').trim().slice(0, 200);
    if (title.length < 2) return { error: 'Nhập tên giấy tờ.' };
    const type = DOC_TYPES[b.doc_type] ? b.doc_type : 'OTHER';
    if (kind === 'SELF' && !SELF_DOC_TYPES.includes(type)) return { error: 'Hợp đồng / quyết định do bộ phận Nhân sự tải lên.' };
    const f = decodeUpload(b); if (f.error) return f;
    const fileName = String(b.file_name || 'tai-lieu').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 200);
    const r = await pool.query(`INSERT INTO employee_documents (employee_id, doc_type, title, file_name, mime, size_bytes, content, note, uploaded_by, uploaded_by_name, uploader_kind)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`, [employeeId, type, title, fileName, f.mime, f.buf.length, f.buf, String(b.note || '').slice(0, 500), user.id, user.name, kind]);
    return { id: r.rows[0].id };
}
const DOC_COLS = `id, employee_id, doc_type, title, file_name, mime, size_bytes, note, uploaded_by_name, uploader_kind, created_at`;
router.get('/documents', guard(async (req, res, user) => {
    const emp = await findEmployee(user);
    if (!emp) return res.json({ success: true, data: [], types: DOC_TYPES });
    const r = await pool.query(`SELECT ${DOC_COLS} FROM employee_documents WHERE employee_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC`, [emp.id]);
    res.json({ success: true, data: r.rows.map(d => Object.assign(d, { type_label: DOC_TYPES[d.doc_type] || d.doc_type, can_delete: d.uploader_kind === 'SELF' })), types: DOC_TYPES, self_types: SELF_DOC_TYPES });
}));
router.post('/documents', guard(async (req, res, user) => {
    const emp = await findEmployee(user);
    if (!emp) return res.status(400).json({ success: false, message: 'Tài khoản chưa gắn hồ sơ nhân sự.' });
    const cnt = await one(`SELECT COUNT(*)::int AS n FROM employee_documents WHERE employee_id = $1 AND deleted_at IS NULL`, [emp.id], { n: 0 });
    if (cnt.n >= 60) return res.status(400).json({ success: false, message: 'Đã đạt giới hạn 60 tài liệu.' });
    const out = await saveDoc(emp.id, req.body || {}, user, 'SELF');
    if (out.error) return res.status(400).json({ success: false, message: out.error });
    res.json({ success: true, id: out.id, message: 'Đã lưu giấy tờ.' });
}));
router.get('/documents/:id/file', guard(async (req, res, user) => {
    const id = parseInt(req.params.id, 10);
    const r = await pool.query(`SELECT employee_id, file_name, mime, content FROM employee_documents WHERE id = $1 AND deleted_at IS NULL`, [id]);
    const d = r.rows[0];
    if (!d) return res.status(404).json({ success: false, message: 'Không tìm thấy tài liệu.' });
    if (!isHr(user)) {
        const emp = await findEmployee(user);
        if (!emp || Number(emp.id) !== Number(d.employee_id)) return res.status(403).json({ success: false, message: 'Bạn không có quyền xem tài liệu này.' });
    }
    res.setHeader('Content-Type', d.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(d.file_name || 'tai-lieu')}`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(d.content);
}));
router.delete('/documents/:id', guard(async (req, res, user) => {
    const id = parseInt(req.params.id, 10);
    let r;
    if (isHr(user)) r = await pool.query(`UPDATE employee_documents SET deleted_at = NOW() WHERE id = $1 AND deleted_at IS NULL RETURNING id`, [id]);
    else {
        const emp = await findEmployee(user);
        r = await pool.query(`UPDATE employee_documents SET deleted_at = NOW() WHERE id = $1 AND employee_id = $2 AND uploader_kind = 'SELF' AND deleted_at IS NULL RETURNING id`, [id, emp ? emp.id : 0]);
    }
    if (!r.rows.length) return res.status(400).json({ success: false, message: 'Không xoá được tài liệu này.' });
    res.json({ success: true, message: 'Đã xoá tài liệu.' });
}));

// ---------------------------------------------------------------- 9. GÓP Ý ẨN DANH CHO BAN GIÁM ĐỐC
const FB_CATS = { WORK: 'Công việc & quy trình', POLICY: 'Chế độ & lương thưởng', PEOPLE: 'Con người & văn hoá', IDEA: 'Ý tưởng cải tiến', OTHER: 'Khác' };
router.post('/feedback', guard(async (req, res, user) => {
    const content = String((req.body || {}).content || '').trim();
    if (content.length < 10) return res.status(400).json({ success: false, message: 'Nội dung góp ý tối thiểu 10 ký tự.' });
    if (content.length > 4000) return res.status(400).json({ success: false, message: 'Nội dung tối đa 4000 ký tự.' });
    const cat = FB_CATS[(req.body || {}).category] ? req.body.category : 'OTHER';
    // giới hạn 5 góp ý / ngày / người – khoá đếm là mã băm theo ngày, không thể suy ra người gửi
    const q = await pool.query(`INSERT INTO anonymous_feedback_quota (qkey, cnt, day) VALUES ($1, 1, CURRENT_DATE)
        ON CONFLICT (qkey) DO UPDATE SET cnt = anonymous_feedback_quota.cnt + 1 RETURNING cnt`, [ss.feedbackQuotaKey(user.id)]);
    if (q.rows[0].cnt > 5) return res.status(429).json({ success: false, message: 'Bạn đã gửi 5 góp ý hôm nay. Vui lòng gửi tiếp vào ngày mai.' });
    pool.query(`DELETE FROM anonymous_feedback_quota WHERE day < CURRENT_DATE - 2`).catch(() => {});
    const code = ss.newTicketCode();
    await pool.query(`INSERT INTO anonymous_feedback (ticket_hash, category, content) VALUES ($1, $2, $3)`, [ss.feedbackTicketHash(code), cat, content]);
    ss.notify({ type: 'FEEDBACK', title: '💬 Có góp ý ẩn danh mới', body: `${FB_CATS[cat]}: ${content.slice(0, 90)}${content.length > 90 ? '…' : ''}`, target_roles: ['GIAM_DOC'], link: '#my-hub' });
    res.json({ success: true, code, message: 'Đã gửi góp ý ẩn danh. Hãy lưu mã để xem phản hồi.' });
}));
router.post('/feedback/track', guard(async (req, res) => {
    const code = String((req.body || {}).code || '').trim().toUpperCase();
    if (!/^GY-[A-Z0-9]{8}$/.test(code)) return res.status(400).json({ success: false, message: 'Mã góp ý không đúng định dạng (GY-XXXXXXXX).' });
    const r = await pool.query(`SELECT category, content, status, reply, to_char(replied_at,'YYYY-MM-DD') AS replied_at, to_char(created_on,'YYYY-MM-DD') AS created_on FROM anonymous_feedback WHERE ticket_hash = ANY($1::text[]) LIMIT 1`, [[ss.feedbackTicketHash(code), ss.feedbackTicketHashLegacy(code)]]);
    if (!r.rows[0]) return res.status(404).json({ success: false, message: 'Không tìm thấy góp ý với mã này.' });
    res.json({ success: true, data: Object.assign(r.rows[0], { category_label: FB_CATS[r.rows[0].category] || '' }) });
}));

// ---------------------------------------------------------------- QUẢN TRỊ (Nhân sự / Kế toán / Ban Giám Đốc)
router.get('/admin/settings/:key', guard(async (req, res, user) => {
    if (!isHr(user)) return res.status(403).json({ success: false, message: 'Không có quyền.' });
    if (!['checkin', 'rewards', 'handbook'].includes(req.params.key)) return res.status(404).json({ success: false, message: 'Không hỗ trợ.' });
    res.json({ success: true, data: await ss.getSetting(req.params.key), my_ip: ss.clientIp(req) });
}));
router.put('/admin/settings/:key', guard(async (req, res, user) => {
    if (!isHr(user)) return res.status(403).json({ success: false, message: 'Không có quyền.' });
    const b = (req.body || {}).value || {};
    let v;
    if (req.params.key === 'checkin') {
        const offices = (Array.isArray(b.offices) ? b.offices : []).slice(0, 20).map(o => ({ name: String(o.name || 'Văn phòng').slice(0, 100), lat: num(o.lat), lng: num(o.lng), radius: Math.min(5000, Math.max(30, num(o.radius) || 150)) }))
            .filter(o => Math.abs(o.lat) <= 90 && Math.abs(o.lng) <= 180 && (o.lat || o.lng));
        const ips = (Array.isArray(b.wifi_ips) ? b.wifi_ips : String(b.wifi_ips || '').split(/[\s,;]+/)).map(x => String(x).trim()).filter(x => /^[0-9a-f:.]{3,45}$/i.test(x)).slice(0, 30);
        const fields = (Array.isArray(b.field_employee_ids) ? b.field_employee_ids : []).map(x => parseInt(x, 10)).filter(Boolean).slice(0, 500);
        v = { offices, wifi_ips: ips, field_employee_ids: fields, allow_field_all: !!b.allow_field_all, min_accuracy_m: Math.min(1000, Math.max(20, num(b.min_accuracy_m) || 150)) };
    } else if (req.params.key === 'rewards') {
        v = { birthday_enabled: !!b.birthday_enabled, birthday_amount: Math.max(0, Math.round(num(b.birthday_amount))), anniversary_enabled: !!b.anniversary_enabled,
              anniversary_amount_per_year: Math.max(0, Math.round(num(b.anniversary_amount_per_year))), notify_team: b.notify_team !== false };
    } else if (req.params.key === 'handbook') {
        const cur = await ss.getSetting('handbook');
        const sections = (Array.isArray(b.sections) ? b.sections : []).slice(0, 40)
            .map(x => ({ title: String(x.title || '').trim().slice(0, 150), body: String(x.body || '').trim().slice(0, 8000) })).filter(x => x.title && x.body);
        const region = ['I', 'II', 'III', 'IV'].includes(b.region) ? b.region : 'I';
        const intro = String(b.intro || '').trim().slice(0, 3000);
        const changed = JSON.stringify([sections, region, intro]) !== JSON.stringify([cur.sections || [], cur.region || 'I', cur.intro || '']);
        // đổi nội dung → tăng phiên bản để nhân viên xác nhận lại
        v = { version: changed || b.bump ? (parseInt(cur.version, 10) || 1) + 1 : (parseInt(cur.version, 10) || 1), effective_date: /^\d{4}-\d{2}-\d{2}$/.test(String(b.effective_date || '')) ? b.effective_date : (cur.effective_date || null),
              region, intro, sections, require_ack: b.require_ack !== false };
        if (v.version !== cur.version && v.require_ack) ss.notify({ title: '📘 Nội quy công ty được cập nhật', body: `Phiên bản ${v.version}. Mở Trang Cá Nhân › Nội quy để đọc và xác nhận.`, target_roles: [] });
    } else return res.status(404).json({ success: false, message: 'Không hỗ trợ.' });
    await ss.setSetting(req.params.key, v, user.id);
    res.json({ success: true, data: v, message: 'Đã lưu cài đặt.' });
}));
router.get('/admin/employees', guard(async (req, res, user) => {
    if (!isHr(user)) return res.status(403).json({ success: false, message: 'Không có quyền.' });
    const r = await many(`SELECT e.id, e.emp_code, e.full_name, e.position, d.dept_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE COALESCE(e.status,'ACTIVE') = 'ACTIVE' ORDER BY d.dept_name NULLS LAST, e.full_name`, []);
    res.json({ success: true, data: r });
}));
router.get('/admin/documents', guard(async (req, res, user) => {
    if (!isHr(user)) return res.status(403).json({ success: false, message: 'Không có quyền.' });
    const eid = parseInt(req.query.employee_id, 10);
    if (!eid) return res.json({ success: true, data: [] });
    const r = await pool.query(`SELECT ${DOC_COLS} FROM employee_documents WHERE employee_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC`, [eid]);
    res.json({ success: true, data: r.rows.map(d => Object.assign(d, { type_label: DOC_TYPES[d.doc_type] || d.doc_type, can_delete: true })), types: DOC_TYPES });
}));
router.post('/admin/documents', guard(async (req, res, user) => {
    if (!isHr(user)) return res.status(403).json({ success: false, message: 'Không có quyền.' });
    const eid = parseInt((req.body || {}).employee_id, 10);
    const emp = eid ? await one(`SELECT id, user_id, full_name FROM employees WHERE id = $1`, [eid], null) : null;
    if (!emp) return res.status(400).json({ success: false, message: 'Chọn nhân viên.' });
    const out = await saveDoc(emp.id, req.body || {}, user, 'HR');
    if (out.error) return res.status(400).json({ success: false, message: out.error });
    if (emp.user_id) ss.notify({ recipient_id: Number(emp.user_id), title: '📁 Bạn có giấy tờ mới', body: `${DOC_TYPES[req.body.doc_type] || 'Tài liệu'}: ${String(req.body.title || '').slice(0, 100)}`, sender_id: user.id, sender_name: user.name });
    res.json({ success: true, id: out.id, message: `Đã lưu vào hồ sơ của ${emp.full_name}.` });
}));
router.get('/admin/rewards', guard(async (req, res, user) => {
    if (!isHr(user)) return res.status(403).json({ success: false, message: 'Không có quyền.' });
    const period = PERIOD_RE.test(String(req.query.period || '')) ? req.query.period : curPeriod();
    const r = await many(`SELECT w.id, w.reward_type, w.amount, w.note, w.status, e.full_name FROM employee_rewards w JOIN employees e ON e.id = w.employee_id WHERE w.period = $1 ORDER BY w.created_at DESC`, [period]);
    res.json({ success: true, period, data: r });
}));
router.get('/admin/feedback', guard(async (req, res, user) => {
    if (!isBoard(user)) return res.status(403).json({ success: false, message: 'Chỉ Ban Giám Đốc xem được hộp thư góp ý.' });
    const st = ['NEW', 'READ', 'REPLIED', 'CLOSED'].includes(req.query.status) ? req.query.status : null;
    const r = await many(`SELECT id, category, content, status, reply, to_char(replied_at,'YYYY-MM-DD') AS replied_at, to_char(created_on,'YYYY-MM-DD') AS created_on
        FROM anonymous_feedback ${st ? 'WHERE status = $1' : ''} ORDER BY id DESC LIMIT 200`, st ? [st] : []);
    res.json({ success: true, data: r.map(x => Object.assign(x, { category_label: FB_CATS[x.category] || '' })), categories: FB_CATS });
}));
router.post('/admin/feedback/:id', guard(async (req, res, user) => {
    if (!isBoard(user)) return res.status(403).json({ success: false, message: 'Không có quyền.' });
    const id = parseInt(req.params.id, 10);
    const reply = String((req.body || {}).reply || '').trim().slice(0, 4000);
    const status = ['READ', 'REPLIED', 'CLOSED'].includes((req.body || {}).status) ? req.body.status : (reply ? 'REPLIED' : 'READ');
    const r = await pool.query(`UPDATE anonymous_feedback SET status = $2, reply = COALESCE(NULLIF($3, ''), reply), replied_at = CASE WHEN NULLIF($3, '') IS NOT NULL THEN CURRENT_DATE ELSE replied_at END WHERE id = $1 RETURNING id`, [id, status, reply]);
    if (!r.rows.length) return res.status(404).json({ success: false, message: 'Không tìm thấy góp ý.' });
    res.json({ success: true, message: reply ? 'Đã gửi phản hồi. Người góp ý xem bằng mã của họ.' : 'Đã cập nhật.' });
}));

// ---------------------------------------------------------------- NỘI QUY CÔNG TY (minh bạch theo đúng cấu hình đang áp dụng)
/**
 * Số liệu pháp lý năm 2026 (cập nhật khi Nhà nước thay đổi):
 *  - Lương tối thiểu vùng từ 01/01/2026 – Nghị định 293/2025/NĐ-CP
 *  - Lương cơ sở / mức tham chiếu BHXH: 2.340.000đ (đến 30/06/2026), 2.530.000đ (từ 01/07/2026)
 *  - Tỷ lệ đóng BH bắt buộc – Luật BHXH 2024 (41/2024/QH15), Luật BHYT, Luật Việc làm
 *  - Giảm trừ gia cảnh thuế TNCN từ kỳ tính thuế 2026: 15,5 triệu (bản thân), 6,2 triệu (người phụ thuộc)
 */
const LAW = {
    min_wage: { I: 5310000, II: 4730000, III: 4140000, IV: 3700000, basis: 'Nghị định 293/2025/NĐ-CP (từ 01/01/2026)' },
    reference_level: today => (String(today) >= '2026-07-01' ? 2530000 : 2340000),
    ins_rates: {
        employee: [['BHXH – hưu trí, tử tuất', 8], ['BHYT', 1.5], ['BHTN', 1]],
        employer: [['BHXH – hưu trí, tử tuất', 14], ['BHXH – ốm đau, thai sản', 3], ['BHXH – tai nạn lao động, bệnh nghề nghiệp', 0.5], ['BHYT', 3], ['BHTN', 1], ['Kinh phí công đoàn', 2]]
    },
    pit: { self: 15500000, dependent: 6200000, basis: 'Nghị quyết của UBTVQH về giảm trừ gia cảnh, áp dụng từ kỳ tính thuế 2026' },
    holidays_days: 11,
    ot_min: { weekday: 150, weekend: 200, holiday: 300, night_extra: 30 }
};
router.get('/handbook', guard(async (req, res, user) => {
    const emp = await findEmployee(user);
    const hb = await ss.getSetting('handbook');
    const rewards = await ss.getSetting('rewards');
    const ck = await ss.getSetting('checkin');
    const policy = (await one(`SELECT to_jsonb(p) AS p FROM attendance_policies p ORDER BY id LIMIT 1`, [], {}) || {}).p || {};
    const insPol = (await one(`SELECT to_jsonb(p) AS p FROM insurance_policies p ORDER BY id LIMIT 1`, [], {}) || {}).p || {};
    const today = vnToday(), y = today.slice(0, 4);
    const holidays = await many(`SELECT to_char(holiday_date,'YYYY-MM-DD') AS d, holiday_name, COALESCE(is_paid, true) AS is_paid FROM holidays WHERE to_char(holiday_date,'YYYY') = $1 ORDER BY holiday_date`, [y]);
    const region = ['I', 'II', 'III', 'IV'].includes(hb.region) ? hb.region : 'I';
    const minWage = LAW.min_wage[region];
    const ref = LAW.reference_level(today);

    // phép năm theo luật cho chính nhân viên này
    let mine = null;
    if (emp) {
        const base = num(emp.base_salary);
        const sd = emp.start_date ? String(emp.start_date).slice(0, 10) : null;
        const years = sd ? Math.max(0, Math.floor((new Date(today) - new Date(sd)) / (365.25 * 86400000))) : 0;
        const startThisYear = sd && sd.slice(0, 4) === y ? parseInt(sd.slice(5, 7), 10) : 1;
        const monthsThisYear = 12 - startThisYear + 1;
        const legalLeave = Math.round(((12 + Math.floor(years / 5)) * Math.min(12, monthsThisYear) / 12) * 2) / 2;
        const ins = await one(`SELECT to_jsonb(i) AS i FROM employee_insurances i WHERE employee_id = $1`, [emp.id], null);
        const insBase = num(emp.insurance_salary) || base || 0;
        const insCapped = Math.min(Math.max(insBase, minWage), 20 * ref);
        const al = allowancesFor(emp);
        mine = {
            name: emp.full_name, base_salary: base, insurance_salary: insBase, insurance_base_applied: insCapped,
            insurance_eligible: !!(ins && String(ins.i.status || '') === 'DANG_DONG') && !['THU_VIEC', 'CTV'].includes(String(emp.contract_type || '').toUpperCase()),
            contract_type: emp.contract_type || '', years, leave_legal: legalLeave, leave_bonus_seniority: Math.floor(years / 5),
            daily_rate: Math.round(base / STD_DAYS), hourly_rate: Math.round(base / (STD_DAYS * (num(policy.standard_daily_hours) || 8))),
            allowances: al, commission_rate: emp.commission_rate_wholesale !== undefined && emp.commission_rate_wholesale !== null ? num(emp.commission_rate_wholesale) : 5,
            commission_retention: emp.commission_retention_rate !== undefined && emp.commission_retention_rate !== null ? num(emp.commission_retention_rate) : 30,
            revenue_threshold: num(emp.min_revenue_threshold) > 0 ? num(emp.min_revenue_threshold) : num(emp.min_gross_profit_threshold) * 10
        };
    }
    const ack = emp ? await one(`SELECT to_char(acked_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD HH24:MI') AS at FROM handbook_acks WHERE employee_id = $1 AND version = $2`, [emp.id, parseInt(hb.version, 10) || 1], null) : null;
    res.json({
        success: true,
        version: parseInt(hb.version, 10) || 1, effective_date: hb.effective_date, intro: hb.intro || '', sections: hb.sections || [], require_ack: hb.require_ack !== false,
        acked_at: ack ? ack.at : null,
        policy: {
            work_start: policy.work_start_time || '08:00', work_end: policy.work_end_time || '17:30', lunch_start: policy.lunch_start_time || '12:00', lunch_end: policy.lunch_end_time || '13:30',
            daily_hours: num(policy.standard_daily_hours) || 8, std_days: STD_DAYS, grace_minutes: num(policy.grace_period_minutes),
            saturday_mode: policy.saturday_work_mode || 'OFF_AFTERNOON', saturday_start: policy.saturday_start_time || null, saturday_end: policy.saturday_end_time || null,
            late_tiers: [num(policy.penalty_late_tier1), num(policy.penalty_late_tier2), num(policy.penalty_late_tier3), num(policy.penalty_late_tier4)],
            early_tiers: [num(policy.penalty_early_tier1), num(policy.penalty_early_tier2), num(policy.penalty_early_tier3), num(policy.penalty_early_tier4)],
            late_5: num(policy.penalty_accumulated_late_5), absent: num(policy.penalty_unauthorized_absent),
            bonus_attendance: num(policy.bonus_attendance_amount), bonus_punctual: num(policy.bonus_perfect_punctuality),
            ot_weekday: Math.round((num(policy.ot_rate_multiplier) || 1.5) * 100), ot_saturday: Math.round((num(policy.saturday_ot_rate) || num(policy.ot_rate_multiplier) || 1.5) * 100),
            ot_sunday: Math.round((num(policy.sunday_ot_rate) || 2) * 100), ot_holiday: Math.round((num(policy.holiday_ot_rate) || 3) * 100),
            ot_min_minutes: num(policy.ot_min_minutes) || 0, ot_fixed_rate: num(policy.ot_fixed_rate_per_hour)
        },
        insurance_company: { emp: [num(insPol.rate_bhxh_emp) || 8, num(insPol.rate_bhyt_emp) || 1.5, num(insPol.rate_bhtn_emp) || 1], comp: [num(insPol.rate_bhxh_comp) || 17.5, num(insPol.rate_bhyt_comp) || 3, num(insPol.rate_bhtn_comp) || 1, num(insPol.rate_kpcd_comp) || 2] },
        law: { region, min_wage: minWage, min_wage_all: LAW.min_wage, reference_level: ref, ins_cap: 20 * ref, bhtn_cap: 20 * minWage, ins_rates: LAW.ins_rates, pit: LAW.pit, holidays_days: LAW.holidays_days, ot_min: LAW.ot_min },
        holidays,
        rewards, checkin: { offices: (ck.offices || []).map(o => ({ name: o.name, radius: num(o.radius) || 150 })), wifi: (ck.wifi_ips || []).length > 0, field_all: !!ck.allow_field_all, min_accuracy_m: num(ck.min_accuracy_m) || 150 },
        mine
    });
}));
router.post('/handbook/ack', guard(async (req, res, user) => {
    const emp = await findEmployee(user);
    if (!emp) return res.status(400).json({ success: false, message: 'Tài khoản chưa gắn hồ sơ nhân sự.' });
    const hb = await ss.getSetting('handbook');
    await pool.query(`INSERT INTO handbook_acks (employee_id, version) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [emp.id, parseInt(hb.version, 10) || 1]);
    res.json({ success: true, message: 'Cảm ơn bạn đã đọc và xác nhận nội quy.' });
}));
router.get('/admin/handbook-acks', guard(async (req, res, user) => {
    if (!isHr(user)) return res.status(403).json({ success: false, message: 'Không có quyền.' });
    const hb = await ss.getSetting('handbook');
    const v = parseInt(hb.version, 10) || 1;
    const r = await many(`SELECT e.id, e.full_name, d.dept_name, to_char(a.acked_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD HH24:MI') AS acked_at
        FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN handbook_acks a ON a.employee_id = e.id AND a.version = $1
        WHERE COALESCE(e.status,'ACTIVE') = 'ACTIVE' ORDER BY (a.acked_at IS NULL) DESC, e.full_name`, [v]);
    res.json({ success: true, version: v, data: r, acked: r.filter(x => x.acked_at).length, total: r.length });
}));

module.exports = router;
