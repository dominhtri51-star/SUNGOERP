/**
 * SUNGO ERP – Dịch vụ lõi cho TRANG CÁ NHÂN (Employee Self-Service)
 *
 *  - ensureSchema(): CHỈ TẠO BẢNG / CỘT MỚI (IF NOT EXISTS). Không sửa, không xoá dữ liệu cũ.
 *  - applyApprovedRequest(): khi đơn được duyệt → ghi vào bảng công (nghỉ phép, giải trình) / gắn tạm ứng vào kỳ lương.
 *  - applyPayrollExtras(): cộng tạm ứng đã duyệt + thưởng sinh nhật/thâm niên vào bảng lương (gọi từ generatePayroll).
 *  - startJobs(): việc định kỳ – thông báo phiếu lương đã chốt, mục tiêu doanh số, sinh nhật & ngày kỷ niệm gắn bó.
 */
const crypto = require('crypto');
const pool = require('../config/database');

let notificationService = null;
try { notificationService = require('./notification.service'); } catch (e) { /* tuỳ chọn */ }

const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const vnNow = () => new Date(Date.now() + 7 * 3600 * 1000);
const vnToday = () => vnNow().toISOString().slice(0, 10);
const curPeriod = () => vnToday().slice(0, 7);
const nextPeriod = p => { const [y, m] = p.split('-').map(Number); return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7); };
const fmtVnd = v => new Intl.NumberFormat('vi-VN').format(Math.round(num(v))) + 'đ';
// Khoá băm mã góp ý ẩn danh: dùng chung khoá bí mật của hệ thống (không còn chuỗi cố định trong code,
// nếu không người có mã nguồn đoán ngược được ai đã gửi góp ý trong ngày).
const SECRET = (() => { try { return require('../middlewares/auth.middleware').JWT_SECRET; } catch (e) { return process.env.JWT_SECRET || process.env.SESSION_SECRET || require('crypto').randomBytes(32).toString('hex'); } })();
const LEGACY_SECRET = process.env.JWT_SECRET || process.env.SESSION_SECRET || 'sungo-self-service';

function notify(payload) {
    if (!notificationService || !notificationService.createNotification) return Promise.resolve();
    return notificationService.createNotification(Object.assign({ type: 'HR_SELF', link: '#my-hub' }, payload)).catch(() => {});
}

// ------------------------------------------------------------------ schema (chỉ thêm mới)
let schemaReady = null;
function ensureSchema() {
    if (!schemaReady) {
        schemaReady = (async () => {
            const stmts = [
                `CREATE TABLE IF NOT EXISTS employee_requests (
                    id SERIAL PRIMARY KEY, employee_id INTEGER NOT NULL, user_id INTEGER, request_type VARCHAR(20) NOT NULL, leave_type VARCHAR(20),
                    from_date DATE, to_date DATE, half_day VARCHAR(4) NOT NULL DEFAULT 'FULL', days NUMERIC(6,2) NOT NULL DEFAULT 0, hours NUMERIC(6,2) NOT NULL DEFAULT 0,
                    amount NUMERIC(15,2) NOT NULL DEFAULT 0, check_in_time VARCHAR(5), check_out_time VARCHAR(5), reason TEXT, status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
                    reviewer_id INTEGER, reviewer_name VARCHAR(150), review_note TEXT, reviewed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
                `ALTER TABLE employee_requests ADD COLUMN IF NOT EXISTS payroll_period VARCHAR(7)`,
                `ALTER TABLE employee_requests ADD COLUMN IF NOT EXISTS applied_at TIMESTAMPTZ`,
                `ALTER TABLE employee_requests ADD COLUMN IF NOT EXISTS applied_note TEXT`,
                `ALTER TABLE employee_requests ADD COLUMN IF NOT EXISTS explain_reason_type VARCHAR(30)`,
                `ALTER TABLE employee_requests ADD COLUMN IF NOT EXISTS adjustment_fee NUMERIC(15,2) DEFAULT 0`,
                `ALTER TABLE employee_requests ADD COLUMN IF NOT EXISTS accountant_emp_id INTEGER`,
                `ALTER TABLE employee_requests ADD COLUMN IF NOT EXISTS accountant_name VARCHAR(150)`,
                `ALTER TABLE attendance_policies ADD COLUMN IF NOT EXISTS penalty_forgot_scan_adjust NUMERIC DEFAULT 50000`,
                // mục tiêu doanh số cá nhân
                `CREATE TABLE IF NOT EXISTS employee_targets (
                    employee_id INTEGER NOT NULL, period VARCHAR(7) NOT NULL, target_revenue NUMERIC(15,2) NOT NULL DEFAULT 0,
                    notified_levels JSONB NOT NULL DEFAULT '[]', set_by INTEGER, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    PRIMARY KEY (employee_id, period))`,
                // thưởng tự động (sinh nhật, thâm niên) → cộng vào lương kỳ
                `CREATE TABLE IF NOT EXISTS employee_rewards (
                    id SERIAL PRIMARY KEY, employee_id INTEGER NOT NULL, reward_type VARCHAR(50) NOT NULL, reward_key VARCHAR(60) NOT NULL UNIQUE,
                    amount NUMERIC(15,2) NOT NULL DEFAULT 0, period VARCHAR(7) NOT NULL, note TEXT, status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
                // kho giấy tờ cá nhân (lưu trong DB, chỉ tải qua API có kiểm tra quyền)
                `CREATE TABLE IF NOT EXISTS employee_documents (
                    id SERIAL PRIMARY KEY, employee_id INTEGER NOT NULL, doc_type VARCHAR(30) NOT NULL DEFAULT 'OTHER', title VARCHAR(200) NOT NULL,
                    file_name VARCHAR(200), mime VARCHAR(100), size_bytes INTEGER NOT NULL DEFAULT 0, content BYTEA, note TEXT,
                    uploaded_by INTEGER, uploaded_by_name VARCHAR(150), uploader_kind VARCHAR(10) NOT NULL DEFAULT 'SELF',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), deleted_at TIMESTAMPTZ)`,
                `CREATE INDEX IF NOT EXISTS idx_emp_docs_emp ON employee_documents (employee_id, created_at DESC)`,
                // góp ý ẩn danh: KHÔNG có cột người gửi; chỉ lưu ngày (không lưu giờ) để khó đối chiếu
                `CREATE TABLE IF NOT EXISTS anonymous_feedback (
                    id SERIAL PRIMARY KEY, ticket_hash CHAR(64) NOT NULL UNIQUE, category VARCHAR(30) NOT NULL DEFAULT 'OTHER', content TEXT NOT NULL,
                    status VARCHAR(20) NOT NULL DEFAULT 'NEW', reply TEXT, replied_at DATE, created_on DATE NOT NULL DEFAULT CURRENT_DATE)`,
                `CREATE TABLE IF NOT EXISTS anonymous_feedback_quota (qkey CHAR(64) PRIMARY KEY, cnt INTEGER NOT NULL DEFAULT 0, day DATE NOT NULL DEFAULT CURRENT_DATE)`,
                // nhật ký chấm công online (vị trí / wifi) để đối soát
                `CREATE TABLE IF NOT EXISTS attendance_geo_logs (
                    id SERIAL PRIMARY KEY, employee_id INTEGER NOT NULL, scan_time TIMESTAMP NOT NULL, mode VARCHAR(10) NOT NULL,
                    lat NUMERIC(10,7), lng NUMERIC(10,7), accuracy NUMERIC(10,2), distance_m NUMERIC(10,1), office_name VARCHAR(150),
                    ip VARCHAR(64), user_agent TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
                `CREATE INDEX IF NOT EXISTS idx_geo_logs_emp ON attendance_geo_logs (employee_id, scan_time DESC)`,
                `CREATE TABLE IF NOT EXISTS self_service_settings (key VARCHAR(50) PRIMARY KEY, value JSONB NOT NULL DEFAULT '{}', updated_by INTEGER, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
                `CREATE TABLE IF NOT EXISTS self_service_view_log (id SERIAL PRIMARY KEY, viewer_user_id INTEGER, viewer_name VARCHAR(150), employee_id INTEGER NOT NULL, viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
                `CREATE INDEX IF NOT EXISTS idx_ss_view_log_emp ON self_service_view_log (employee_id, viewed_at DESC)`,
                `CREATE TABLE IF NOT EXISTS handbook_acks (employee_id INTEGER NOT NULL, version INTEGER NOT NULL, acked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (employee_id, version))`,
                `CREATE TABLE IF NOT EXISTS self_service_jobs (job_key VARCHAR(120) PRIMARY KEY, done_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
                // cột theo dõi phần đã cộng vào bảng lương (để tính lại không bị cộng trùng)
                `ALTER TABLE payroll_items ADD COLUMN IF NOT EXISTS ss_advance_applied NUMERIC(15,2) DEFAULT 0`,
                `ALTER TABLE payroll_items ADD COLUMN IF NOT EXISTS ss_reward_applied NUMERIC(15,2) DEFAULT 0`,
                // các cột bảng công mà màn Điều chỉnh công đang dùng (không đổi gì nếu đã có)
                `ALTER TABLE attendance_daily ADD COLUMN IF NOT EXISTS is_manually_adjusted BOOLEAN DEFAULT false`,
                `ALTER TABLE attendance_daily ADD COLUMN IF NOT EXISTS adjustment_reason TEXT`,
                `ALTER TABLE attendance_daily ADD COLUMN IF NOT EXISTS adjusted_by VARCHAR(150)`,
                `ALTER TABLE attendance_daily ADD COLUMN IF NOT EXISTS adjusted_at TIMESTAMPTZ`
            ];
            for (const s of stmts) {
                try { await pool.query(s); } catch (e) { console.warn('[self-service] schema:', e.message.slice(0, 120)); }
            }
        })().catch(e => { schemaReady = null; throw e; });
    }
    return schemaReady;
}

// ------------------------------------------------------------------ cài đặt
const DEFAULT_SETTINGS = {
    checkin: { offices: [], wifi_ips: [], field_employee_ids: [], allow_field_all: false, min_accuracy_m: 150 },
    handbook: { version: 1, effective_date: null, region: 'I', intro: '', sections: [], require_ack: true },
    rewards: { birthday_enabled: false, birthday_amount: 500000, anniversary_enabled: false, anniversary_amount_per_year: 200000, notify_team: true }
};
async function getSetting(key) {
    await ensureSchema();
    const r = await pool.query(`SELECT value FROM self_service_settings WHERE key = $1`, [key]).catch(() => ({ rows: [] }));
    return Object.assign({}, DEFAULT_SETTINGS[key] || {}, (r.rows[0] && r.rows[0].value) || {});
}
async function setSetting(key, value, userId) {
    await ensureSchema();
    await pool.query(`INSERT INTO self_service_settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, NOW())
                      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, [key, JSON.stringify(value), userId || null]);
}

/** Chạy 1 lần duy nhất trên toàn hệ thống (kể cả khi có nhiều máy chủ) */
async function claimJob(key) {
    try {
        const r = await pool.query(`INSERT INTO self_service_jobs (job_key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING job_key`, [key]);
        return r.rows.length > 0;
    } catch (e) { return false; }
}

// ------------------------------------------------------------------ doanh số (dùng chung)
const SALE_STATUS_SQL = `(o.status IN ('SHIPPING_CMD','PACKED','SHIPPED','COMPLETED') OR to_jsonb(o)->>'dispatched_at' IS NOT NULL)
                         AND COALESCE(o.status,'') NOT IN ('CANCELLED','RETURNED')`;
const SALE_DATE_SQL = `COALESCE((to_jsonb(o)->>'dispatched_at')::timestamp, o.created_at)`;
function periodRange(period) {
    const [y, m] = period.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { start: `${period}-01`, end: `${period}-${String(last).padStart(2, '0')}`, last };
}
async function revenueByEmployee(period, employeeIds) {
    const { start, end } = periodRange(period);
    const params = [start, end];
    let extra = '';
    if (Array.isArray(employeeIds)) { params.push(employeeIds); extra = ` AND o.employee_id = ANY($3::int[])`; }
    const r = await pool.query(`
        SELECT o.employee_id, COALESCE(SUM(o.total_amount), 0) AS revenue, COUNT(*) AS orders
        FROM orders o
        WHERE o.employee_id IS NOT NULL AND ${SALE_STATUS_SQL}
          AND ${SALE_DATE_SQL} >= $1::date AND ${SALE_DATE_SQL} < ($2::date + 1) ${extra}
        GROUP BY o.employee_id`, params).catch(() => ({ rows: [] }));
    const map = {};
    r.rows.forEach(x => { map[x.employee_id] = { revenue: num(x.revenue), orders: parseInt(x.orders, 10) || 0 }; });
    return map;
}

// ------------------------------------------------------------------ gọi nội bộ 1 API có sẵn (dùng lại đúng logic chấm công hiện hành)
function invokeRoute(router, method, url, body, user) {
    return new Promise((resolve, reject) => {
        const req = {
            method, url, originalUrl: url, baseUrl: '', path: url, body: body || {}, query: {}, params: {}, user,
            headers: { 'content-type': 'application/json' }, get(h) { return this.headers[String(h).toLowerCase()]; }, header(h) { return this.get(h); }
        };
        const res = {
            statusCode: 200, headersSent: false,
            status(c) { this.statusCode = c; return this; },
            json(d) { this.headersSent = true; resolve({ status: this.statusCode, data: d }); return this; },
            send(d) { this.headersSent = true; resolve({ status: this.statusCode, data: d }); return this; },
            set() { return this; }, setHeader() {}, getHeader() {}, end() { resolve({ status: this.statusCode }); }
        };
        if (typeof router.handle === 'function') {
            router.handle(req, res, err => reject(err || new Error('Không tìm thấy chức năng ' + url)));
        } else if (typeof router.__invoke === 'function') {
            router.__invoke(req, res).catch(reject);
        } else reject(new Error('Router không hỗ trợ gọi nội bộ'));
    });
}
let attendanceRouter = null;
function getAttendanceRouter() {
    if (!attendanceRouter) attendanceRouter = require('../api/attendance.route');
    return attendanceRouter;
}

// ------------------------------------------------------------------ ÁP ĐƠN ĐÃ DUYỆT
/**
 * @returns {Promise<{applied:boolean, note:string}>}
 */
async function applyApprovedRequest(reqRow, approver) {
    await ensureSchema();
    const type = reqRow.request_type;
    try {
        if (type === 'LEAVE') return await applyLeave(reqRow, approver);
        if (type === 'EXPLAIN') return await applyExplain(reqRow, approver);
        if (type === 'ADVANCE') return await applyAdvance(reqRow);
        return { applied: false, note: 'Tăng ca được tính theo giờ quét vân tay thực tế; đơn đã duyệt dùng làm căn cứ đối soát.' };
    } catch (e) {
        console.error('[self-service] apply request', reqRow.id, e.message);
        return { applied: false, note: 'Chưa tự ghi được: ' + e.message.slice(0, 160) + '. Vui lòng cập nhật thủ công.' };
    } finally {
        // nothing
    }
}

/** Nghỉ phép: ghi từng ngày vào bảng công giống cách hệ thống ghi ngày Lễ có lương (đánh dấu điều chỉnh tay để đồng bộ máy chấm công không ghi đè) */
async function applyLeave(r, approver) {
    const from = String(r.from_date).slice(0, 10), to = String(r.to_date || r.from_date).slice(0, 10);
    const half = r.half_day === 'AM' || r.half_day === 'PM';
    const paid = r.leave_type === 'PAID_LEAVE';
    const label = { PAID_LEAVE: 'Nghỉ phép năm', UNPAID_LEAVE: 'Nghỉ không lương', SICK_LEAVE: 'Nghỉ ốm' }[r.leave_type] || 'Nghỉ phép';
    const att = getAttendanceRouter();           // nạp module Chấm công trước khi mở transaction
    const client = await pool.connect();
    const periods = new Set();
    let n = 0;
    try {
        await client.query('BEGIN');
        const lock = await client.query(`SELECT applied_at FROM employee_requests WHERE id = $1 FOR UPDATE`, [r.id]);
        if (lock.rows[0] && lock.rows[0].applied_at) { await client.query('ROLLBACK'); return { applied: true, note: 'Đơn đã được ghi vào bảng công trước đó.' }; }
        for (let d = new Date(from + 'T00:00:00Z'); d <= new Date(to + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
            if (d.getUTCDay() === 0) continue; // Chủ Nhật
            const ds = d.toISOString().slice(0, 10);
            const ex = await client.query(`SELECT working_day_value, first_check_in FROM attendance_daily WHERE employee_id = $1 AND work_date = $2`, [r.employee_id, ds]);
            const worked = ex.rows[0] && ex.rows[0].first_check_in ? num(ex.rows[0].working_day_value) : 0;
            const leavePart = half ? 0.5 : 1;
            const value = paid ? Math.min(1, worked + leavePart) : worked;
            const note = `${label}${half ? (r.half_day === 'AM' ? ' (buổi sáng)' : ' (buổi chiều)') : ''} – đơn #${r.id} duyệt bởi ${approver.name}`;
            await client.query(`
                INSERT INTO attendance_daily (employee_id, work_date, working_hours, late_minutes, early_minutes, ot_hours, working_day_value, leave_type, status, penalty_amount, notes,
                                              adjustment_reason, adjusted_by, is_manually_adjusted, adjusted_at)
                VALUES ($1, $2, 0, 0, 0, 0, $3, $4, 'ADJUSTED', 0, $5, $6, $7, true, NOW())
                ON CONFLICT (employee_id, work_date) DO UPDATE SET
                    working_day_value = $3, leave_type = $4, status = 'ADJUSTED',
                    penalty_amount = CASE WHEN $8 THEN attendance_daily.penalty_amount ELSE 0 END,
                    late_minutes = CASE WHEN $8 THEN attendance_daily.late_minutes ELSE 0 END,
                    early_minutes = CASE WHEN $8 THEN attendance_daily.early_minutes ELSE 0 END,
                    notes = $5, adjustment_reason = $6, adjusted_by = $7, is_manually_adjusted = true, adjusted_at = NOW()
            `, [r.employee_id, ds, value, r.leave_type || 'PAID_LEAVE', note, `Đơn nghỉ #${r.id}: ${String(r.reason || '').slice(0, 200)}`, approver.name, half]);
            periods.add(ds.slice(0, 7));
            n++;
        }
        // tính lại tổng hợp công tháng (hàm chuẩn của module Chấm công)
        if (typeof att.calculateAndSaveMonthlySummary === 'function') {
            const pol = await client.query(`SELECT * FROM attendance_policies LIMIT 1`);
            for (const p of periods) await att.calculateAndSaveMonthlySummary(client, p, pol.rows[0] || {}, r.employee_id);
        }
        await client.query(`UPDATE employee_requests SET applied_at = NOW(), applied_note = $2 WHERE id = $1`, [r.id, `Đã ghi ${n} ngày vào bảng công`]);
        await client.query('COMMIT');
        return { applied: true, note: `Đã tự ghi ${n} ngày nghỉ vào bảng công.` };
    } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
    } finally { client.release(); }
}

/** Giải trình: dùng đúng chức năng "Điều chỉnh công" (/api/attendance/adjust) – ghi log điều chỉnh + phạt quên quét vân tay và chuyển thu nhập cộng thêm cho kế toán */
async function applyExplain(r, approver) {
    const ds = String(r.from_date).slice(0, 10);
    const period = ds.slice(0, 7);
    const ex = await pool.query(`SELECT leave_type, to_char(first_check_in, 'YYYY-MM-DD HH24:MI:SS') AS fi, to_char(last_check_out, 'YYYY-MM-DD HH24:MI:SS') AS lo FROM attendance_daily WHERE employee_id = $1 AND work_date = $2`, [r.employee_id, ds]).catch(() => ({ rows: [] }));
    const cur = ex.rows[0] || {};

    // Tìm thông tin nhân viên được điều chỉnh
    const empRes = await pool.query(`SELECT id, full_name FROM employees WHERE id = $1`, [r.employee_id]).catch(() => ({ rows: [] }));
    const empName = empRes.rows[0] ? empRes.rows[0].full_name : `NV #${r.employee_id}`;

    // Xác định mức phí phạt nhân viên do quên quét vân tay
    const polRes = await pool.query('SELECT penalty_forgot_scan_adjust FROM attendance_policies LIMIT 1').catch(() => ({ rows: [] }));
    const defaultFee = polRes.rows[0] && polRes.rows[0].penalty_forgot_scan_adjust !== null
        ? parseFloat(polRes.rows[0].penalty_forgot_scan_adjust) : 50000;

    const reasonType = r.explain_reason_type || 'FORGOT_IN';
    const isForgotScan = ['FORGOT_IN', 'FORGOT_OUT', 'FORGOT_ALL'].includes(reasonType);
    const fee = isForgotScan ? Math.round(Number(r.adjustment_fee !== undefined && r.adjustment_fee !== null ? r.adjustment_fee : defaultFee)) : 0;

    // Xác định Kế toán được hưởng thù lao xử lý đơn
    let accountantEmpId = null;
    let accountantName = null;

    // 1. Kiểm tra xem người duyệt có phải là nhân viên kế toán trong hệ thống không
    const approverEmpRes = await pool.query(`
        SELECT e.id, e.full_name, e.position, u.role
        FROM employees e
        LEFT JOIN users u ON u.id = e.user_id
        WHERE e.user_id = $1
    `, [approver.id]).catch(() => ({ rows: [] }));
    if (approverEmpRes.rows[0]) {
        const aEmp = approverEmpRes.rows[0];
        if (approver.role === 'KE_TOAN' || aEmp.role === 'KE_TOAN' || (aEmp.position && aEmp.position.toLowerCase().includes('kế toán'))) {
            accountantEmpId = aEmp.id;
            accountantName = aEmp.full_name;
        }
    }
    // 2. Nếu người duyệt là Giám đốc / Admin không phải kế toán, tìm kế toán phụ trách của công ty
    if (!accountantEmpId) {
        const ktRes = await pool.query(`
            SELECT e.id, e.full_name
            FROM employees e
            LEFT JOIN users u ON u.id = e.user_id
            WHERE (u.role = 'KE_TOAN' OR e.position ILIKE '%kế toán%') AND e.status = 'ACTIVE'
            ORDER BY e.id ASC LIMIT 1
        `).catch(() => ({ rows: [] }));
        if (ktRes.rows[0]) {
            accountantEmpId = ktRes.rows[0].id;
            accountantName = ktRes.rows[0].full_name;
        } else if (approverEmpRes.rows[0]) {
            accountantEmpId = approverEmpRes.rows[0].id;
            accountantName = approverEmpRes.rows[0].full_name;
        }
    }

    const noteAdjust = fee > 0
        ? `Giải trình đơn #${r.id} (Lỗi quên quét vân tay: Phạt ${fee.toLocaleString('vi-VN')}đ chuyển thu nhập kế toán ${accountantName || approver.name}): ${String(r.reason || '').slice(0, 180)}`
        : `Giải trình đơn #${r.id}: ${String(r.reason || '').slice(0, 200)}`;

    // Gọi chức năng Điều chỉnh công (/api/attendance/adjust) với penalty_amount = fee
    const body = {
        employee_id: r.employee_id, work_date: ds,
        first_check_in: r.check_in_time ? `${ds} ${r.check_in_time}:00` : (cur.fi || undefined),
        last_check_out: r.check_out_time ? `${ds} ${r.check_out_time}:00` : (cur.lo && cur.lo !== cur.fi ? cur.lo : undefined),
        leave_type: cur.leave_type || 'NONE',
        adjustment_reason: noteAdjust,
        adjusted_by: approver.name,
        penalty_amount: fee
    };

    const out = await invokeRoute(getAttendanceRouter(), 'POST', '/adjust', body, { id: approver.id, role: approver.role, full_name: approver.name });
    if (!out.data || out.data.success === false) throw new Error((out.data && (out.data.error || out.data.message)) || 'Điều chỉnh công thất bại');

    // Nếu có thù lao và kế toán nhận, ghi nhận vào bảng employee_rewards
    if (fee > 0 && accountantEmpId) {
        const rewardKey = `att_adj_fee:${r.id}`;
        await pool.query(`
            INSERT INTO employee_rewards (employee_id, reward_type, reward_key, amount, period, note, status)
            VALUES ($1, 'ATTENDANCE_ADJUST_FEE', $2, $3, $4, $5, 'ACTIVE')
            ON CONFLICT (reward_key) DO UPDATE SET
                employee_id = EXCLUDED.employee_id,
                amount = EXCLUDED.amount,
                period = EXCLUDED.period,
                note = EXCLUDED.note,
                status = 'ACTIVE'
        `, [
            accountantEmpId, rewardKey, fee, period,
            `Thu nhập cộng thêm: Thù lao xử lý đơn chỉnh công #${r.id} cho NV ${empName} (ngày ${ds})`
        ]);
    }

    const appliedNote = fee > 0
        ? `Đã cập nhật giờ công. Phạt NV ${fee.toLocaleString('vi-VN')}đ, chuyển thu nhập kế toán ${accountantName || approver.name}`
        : 'Đã cập nhật giờ công';

    await pool.query(`
        UPDATE employee_requests
        SET applied_at = NOW(),
            applied_note = $2,
            adjustment_fee = $3,
            accountant_emp_id = $4,
            accountant_name = $5
        WHERE id = $1
    `, [r.id, appliedNote, fee, accountantEmpId, accountantName]);

    // Đồng bộ ngay lập tức vào bảng lương tháng (nếu bảng lương đã được tạo và chưa thanh toán)
    const checkPayroll = await pool.query(`SELECT id, status FROM payrolls WHERE period_key = $1`, [period]).catch(() => ({ rows: [] }));
    if (checkPayroll.rows[0] && checkPayroll.rows[0].status !== 'PAID') {
        const payrollId = checkPayroll.rows[0].id;
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            // Cập nhật deduction_penalty cho nhân viên bị phạt
            const attSum = await client.query(`SELECT total_attendance_penalty FROM attendance_monthly_summary WHERE employee_id = $1 AND period_key = $2`, [r.employee_id, period]);
            if (attSum.rows[0]) {
                const newAttPenalty = parseFloat(attSum.rows[0].total_attendance_penalty) || 0;
                await client.query(`
                    UPDATE payroll_items
                    SET deduction_penalty = $1,
                        net_salary = GREATEST(0, gross_income - total_ins_emp - advance_amount - $1 - personal_tax)
                    WHERE payroll_id = $2 AND employee_id = $3
                `, [newAttPenalty, payrollId, r.employee_id]);
            }
            // Cộng thu nhập cộng thêm cho kế toán
            await applyPayrollExtras(client, payrollId, period, { fresh: false });
            await client.query('COMMIT');
        } catch (pe) {
            await client.query('ROLLBACK').catch(() => {});
            console.error('[self-service] sync payroll error:', pe.message);
        } finally {
            client.release();
        }
    }

    // Gửi thông báo đến Kế toán nhận thù lao
    if (fee > 0 && accountantEmpId) {
        const ktUser = await pool.query(`SELECT user_id FROM employees WHERE id = $1`, [accountantEmpId]).catch(() => ({ rows: [] }));
        if (ktUser.rows[0] && ktUser.rows[0].user_id) {
            notify({
                recipient_id: Number(ktUser.rows[0].user_id),
                title: `💰 Thu nhập cộng thêm: +${fee.toLocaleString('vi-VN')}đ`,
                body: `Bạn nhận được thù lao xử lý đơn điều chỉnh công #${r.id} cho nhân viên ${empName} (ngày ${ds}).`,
                data: { request_id: r.id }
            }).catch(() => {});
        }
    }

    return {
        applied: true,
        note: `Đã cập nhật giờ công ngày ${ds.slice(8, 10)}/${ds.slice(5, 7)}. ${fee > 0 ? `Phạt NV ${fee.toLocaleString('vi-VN')}đ, chuyển vào thu nhập Kế toán ${accountantName || approver.name}.` : ''}`
    };
}

/** Tạm ứng: gắn vào kỳ lương hiện tại (hoặc kỳ sau nếu kỳ này đã chốt) và cộng ngay nếu bảng lương đang ở bản nháp */
async function applyAdvance(r) {
    let period = curPeriod();
    const p = await pool.query(`SELECT id, status FROM payrolls WHERE period_key = $1`, [period]);
    if (p.rows[0] && ['APPROVED', 'PAID'].includes(String(p.rows[0].status))) period = nextPeriod(period);
    await pool.query(`UPDATE employee_requests SET payroll_period = $2, applied_at = NOW(), applied_note = $3 WHERE id = $1`, [r.id, period, `Trừ vào lương kỳ ${period}`]);
    const draft = await pool.query(`SELECT id, status FROM payrolls WHERE period_key = $1`, [period]);
    if (draft.rows[0] && String(draft.rows[0].status) === 'DRAFT') {
        const client = await pool.connect();
        try { await client.query('BEGIN'); await applyPayrollExtras(client, draft.rows[0].id, period, { fresh: false }); await client.query('COMMIT'); }
        catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
    }
    return { applied: true, note: `Sẽ trừ ${fmtVnd(r.amount)} vào lương tháng ${period.slice(5, 7)}/${period.slice(0, 4)}. Nhớ lập phiếu chi khi đưa tiền.` };
}

// ------------------------------------------------------------------ BẢNG LƯƠNG: cộng tạm ứng + thưởng tự động
/**
 * Gọi ở cuối generatePayroll (trong cùng transaction) hoặc khi duyệt tạm ứng.
 * opts.fresh = true khi vừa tính lại bảng lương: dòng KHÔNG sửa tay đã được tính mới (tạm ứng = 0, thưởng chưa gồm thưởng tự động).
 * Không bao giờ ném lỗi ra ngoài (dùng SAVEPOINT) để không làm hỏng việc tính lương.
 */
async function applyPayrollExtras(client, payrollId, period, opts = {}) {
    const fresh = !!opts.fresh;
    try {
        await client.query('SAVEPOINT ss_extras');
        const st = await client.query(`SELECT status FROM payrolls WHERE id = $1`, [payrollId]);
        if (!st.rows[0] || String(st.rows[0].status) === 'PAID') { await client.query('RELEASE SAVEPOINT ss_extras'); return; }
        const reg = await client.query(`SELECT to_regclass('public.employee_requests') AS a, to_regclass('public.employee_rewards') AS b,
                                        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='payroll_items' AND column_name='ss_advance_applied') AS c`);
        if (!reg.rows[0].c) { await client.query('RELEASE SAVEPOINT ss_extras'); return; }
        const adv = {}, rew = {};
        if (reg.rows[0].a) (await client.query(`SELECT employee_id, SUM(amount) AS s FROM employee_requests WHERE request_type = 'ADVANCE' AND status = 'APPROVED' AND payroll_period = $1 GROUP BY employee_id`, [period])).rows.forEach(x => adv[x.employee_id] = num(x.s));
        if (reg.rows[0].b) (await client.query(`SELECT employee_id, SUM(amount) AS s FROM employee_rewards WHERE status = 'ACTIVE' AND period = $1 GROUP BY employee_id`, [period])).rows.forEach(x => rew[x.employee_id] = num(x.s));
        const items = await client.query(`
            SELECT id, employee_id, COALESCE(advance_amount,0) AS advance_amount, COALESCE(bonus_amount,0) AS bonus_amount, COALESCE(gross_income,0) AS gross_income,
                   COALESCE(total_ins_emp,0) AS total_ins_emp, COALESCE(deduction_penalty,0) AS deduction_penalty, COALESCE(personal_tax,0) AS personal_tax,
                   COALESCE(ss_advance_applied,0) AS ss_adv, COALESCE(ss_reward_applied,0) AS ss_rew, COALESCE((to_jsonb(payroll_items)->>'is_manually_edited')::boolean, false) AS manual
            FROM payroll_items WHERE payroll_id = $1`, [payrollId]);
        let changed = 0;
        for (const it of items.rows) {
            const a = adv[it.employee_id] || 0, w = rew[it.employee_id] || 0;
            // Tạm ứng: bảng lương không bao giờ tự xoá cột này → luôn trừ phần đã cộng lần trước.
            // Thưởng & tổng thu nhập: được tính mới khi tính lại dòng KHÔNG sửa tay; còn lại đã gồm phần cộng lần trước.
            const keepOld = !fresh || it.manual;
            const baseAdv = Math.max(0, num(it.advance_amount) - num(it.ss_adv));
            const baseBonus = keepOld ? num(it.bonus_amount) - num(it.ss_rew) : num(it.bonus_amount);
            const baseGross = keepOld ? num(it.gross_income) - num(it.ss_rew) : num(it.gross_income);
            if (!a && !w && !num(it.ss_adv) && !num(it.ss_rew)) continue;
            const newAdv = baseAdv + a, newBonus = baseBonus + w, newGross = baseGross + w;
            const net = Math.max(0, newGross - num(it.total_ins_emp) - newAdv - num(it.deduction_penalty) - num(it.personal_tax));
            await client.query(`UPDATE payroll_items SET advance_amount = $1, bonus_amount = $2, gross_income = $3, net_salary = $4, ss_advance_applied = $5, ss_reward_applied = $6 WHERE id = $7`,
                [Math.round(newAdv), Math.round(newBonus), Math.round(newGross), Math.round(net), Math.round(a), Math.round(w), it.id]);
            changed++;
        }
        if (changed) {
            await client.query(`
                UPDATE payrolls SET
                    total_advance = (SELECT COALESCE(SUM(advance_amount),0) FROM payroll_items WHERE payroll_id = $1),
                    total_bonus = (SELECT COALESCE(SUM(bonus_amount),0) FROM payroll_items WHERE payroll_id = $1),
                    total_gross_salary = (SELECT COALESCE(SUM(gross_income),0) FROM payroll_items WHERE payroll_id = $1),
                    total_net_salary = (SELECT COALESCE(SUM(net_salary),0) FROM payroll_items WHERE payroll_id = $1)
                WHERE id = $1`, [payrollId]);
        }
        await client.query('RELEASE SAVEPOINT ss_extras');
    } catch (e) {
        console.error('[self-service] applyPayrollExtras:', e.message);
        await client.query('ROLLBACK TO SAVEPOINT ss_extras').catch(() => {});
    }
}

// ------------------------------------------------------------------ VIỆC ĐỊNH KỲ
async function userIdsOf(employeeIds) {
    if (!employeeIds.length) return {};
    const r = await pool.query(`SELECT id, user_id FROM employees WHERE id = ANY($1::int[]) AND user_id IS NOT NULL`, [employeeIds]).catch(() => ({ rows: [] }));
    const m = {}; r.rows.forEach(x => m[x.id] = Number(x.user_id)); return m;
}

/** Thông báo phiếu lương khi kế toán chốt / chi trả */
async function jobPayslipNotify() {
    const r = await pool.query(`
        SELECT id, period_key, status FROM payrolls
        WHERE status IN ('APPROVED','PAID') AND approved_at IS NOT NULL AND approved_at >= NOW() - INTERVAL '5 days'`).catch(() => ({ rows: [] }));
    for (const p of r.rows) {
        if (!(await claimJob(`payslip:${p.period_key}:${p.status}`))) continue;
        const items = await pool.query(`SELECT pi.employee_id, pi.net_salary, e.user_id FROM payroll_items pi JOIN employees e ON e.id = pi.employee_id WHERE pi.payroll_id = $1 AND e.user_id IS NOT NULL`, [p.id]).catch(() => ({ rows: [] }));
        const mm = p.period_key.slice(5, 7) + '/' + p.period_key.slice(0, 4);
        for (const it of items.rows) {
            await notify({
                recipient_id: Number(it.user_id),
                title: p.status === 'PAID' ? `💸 Lương tháng ${mm} đã được chi trả` : `🧾 Phiếu lương tháng ${mm} đã chốt`,
                body: `Thực nhận: ${fmtVnd(it.net_salary)}. Mở Trang Cá Nhân để xem chi tiết và tải PDF.`,
                data: { period: p.period_key }
            });
        }
    }
}

const TARGET_LEVELS = [80, 100, 120, 150];
async function checkTargets(period, onlyEmployeeId) {
    await ensureSchema();
    const params = [period];
    let where = `period = $1 AND target_revenue > 0`;
    if (onlyEmployeeId) { params.push(onlyEmployeeId); where += ` AND employee_id = $2`; }
    const t = await pool.query(`SELECT employee_id, target_revenue, notified_levels FROM employee_targets WHERE ${where}`, params).catch(() => ({ rows: [] }));
    if (!t.rows.length) return;
    const rev = await revenueByEmployee(period, t.rows.map(x => x.employee_id));
    const users = await userIdsOf(t.rows.map(x => x.employee_id));
    for (const row of t.rows) {
        const pct = (rev[row.employee_id] ? rev[row.employee_id].revenue : 0) / num(row.target_revenue) * 100;
        const done = Array.isArray(row.notified_levels) ? row.notified_levels : [];
        const hit = TARGET_LEVELS.filter(l => pct >= l && !done.includes(l));
        if (!hit.length) continue;
        const lvl = Math.max(...hit);
        // đánh dấu trước (chống gửi trùng khi nhiều máy chủ)
        const upd = await pool.query(`UPDATE employee_targets SET notified_levels = $3 WHERE employee_id = $1 AND period = $2 AND notified_levels::text = $4 RETURNING 1`,
            [row.employee_id, period, JSON.stringify([...new Set([...done, ...hit])].sort((a, b) => a - b)), JSON.stringify(done)]).catch(() => ({ rows: [] }));
        if (!upd.rows.length || !users[row.employee_id]) continue;
        const r0 = rev[row.employee_id] ? rev[row.employee_id].revenue : 0;
        await notify({
            recipient_id: users[row.employee_id],
            title: lvl >= 100 ? `🏆 Vượt mục tiêu doanh số ${lvl}%!` : `🔥 Sắp đạt mục tiêu: ${Math.floor(pct)}%`,
            body: lvl >= 100 ? `Doanh số ${fmtVnd(r0)} / mục tiêu ${fmtVnd(row.target_revenue)}. Quá xuất sắc!` : `Còn ${fmtVnd(num(row.target_revenue) - r0)} nữa là đạt mục tiêu tháng. Cố lên!`,
            data: { period, level: lvl }
        });
        if (lvl >= 100) {
            const mgr = await pool.query(`SELECT m.user_id, e.full_name FROM employees e JOIN employees m ON m.id = e.manager_id WHERE e.id = $1 AND m.user_id IS NOT NULL`, [row.employee_id]).catch(() => ({ rows: [] }));
            if (mgr.rows[0]) await notify({ recipient_id: Number(mgr.rows[0].user_id), title: `🏆 ${mgr.rows[0].full_name} vượt mục tiêu ${lvl}%`, body: `Doanh số ${fmtVnd(r0)} / mục tiêu ${fmtVnd(row.target_revenue)}.` });
        }
    }
}

function mmdd(d) { return d ? String(d).slice(5, 10) : null; }
/** Sinh nhật & ngày kỷ niệm gắn bó: gửi lời chúc + thưởng tự động (nếu bật) */
async function jobCelebrations() {
    const today = vnToday();
    const hour = vnNow().getUTCHours();
    if (hour < 7) return;                                     // gửi sau 7h sáng
    if (!(await claimJob(`daily:${today}`))) return;
    const st = await getSetting('rewards');
    const md = today.slice(5, 10);
    const y = parseInt(today.slice(0, 4), 10);
    const isLeap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const mds = [md]; if (md === '02-28' && !isLeap) mds.push('02-29');
    const emps = await pool.query(`
        SELECT e.id, e.full_name, e.user_id, e.department_id, to_char(e.dob, 'YYYY-MM-DD') AS dob, to_char(e.start_date, 'YYYY-MM-DD') AS start_date
        FROM employees e WHERE COALESCE(e.status, 'ACTIVE') = 'ACTIVE'
          AND (to_char(e.dob, 'MM-DD') = ANY($1::text[]) OR to_char(e.start_date, 'MM-DD') = ANY($1::text[]))`, [mds]).catch(() => ({ rows: [] }));
    for (const e of emps.rows) {
        const teamIds = st.notify_team && e.department_id ? (await pool.query(`SELECT user_id FROM employees WHERE department_id = $1 AND user_id IS NOT NULL AND id <> $2 AND COALESCE(status,'ACTIVE') = 'ACTIVE'`, [e.department_id, e.id]).catch(() => ({ rows: [] }))).rows.map(x => Number(x.user_id)) : [];
        if (e.dob && mds.includes(mmdd(e.dob))) {
            let bonus = '';
            if (st.birthday_enabled && num(st.birthday_amount) > 0) {
                const ins = await pool.query(`INSERT INTO employee_rewards (employee_id, reward_type, reward_key, amount, period, note) VALUES ($1, 'BIRTHDAY', $2, $3, $4, $5) ON CONFLICT (reward_key) DO NOTHING RETURNING id`,
                    [e.id, `BIRTHDAY:${e.id}:${y}`, num(st.birthday_amount), curPeriod(), `Quà sinh nhật ${y}`]).catch(() => ({ rows: [] }));
                if (ins.rows.length) bonus = ` Công ty tặng bạn ${fmtVnd(st.birthday_amount)}, cộng vào lương tháng này.`;
            }
            if (e.user_id) await notify({ recipient_id: Number(e.user_id), title: `🎂 Chúc mừng sinh nhật ${e.full_name}!`, body: `SUNGO chúc bạn tuổi mới thật nhiều sức khoẻ, niềm vui và thành công.${bonus}` });
            if (teamIds.length) await notify({ target_user_ids: teamIds, title: `🎉 Hôm nay là sinh nhật ${e.full_name}`, body: 'Gửi lời chúc mừng đồng nghiệp trên Workplace nhé!' });
        }
        if (e.start_date && mds.includes(mmdd(e.start_date))) {
            const years = y - parseInt(e.start_date.slice(0, 4), 10);
            if (years >= 1) {
                let bonus = '';
                if (st.anniversary_enabled && num(st.anniversary_amount_per_year) > 0) {
                    const amt = num(st.anniversary_amount_per_year) * years;
                    const ins = await pool.query(`INSERT INTO employee_rewards (employee_id, reward_type, reward_key, amount, period, note) VALUES ($1, 'ANNIVERSARY', $2, $3, $4, $5) ON CONFLICT (reward_key) DO NOTHING RETURNING id`,
                        [e.id, `ANNIV:${e.id}:${y}`, amt, curPeriod(), `Thưởng ${years} năm gắn bó`]).catch(() => ({ rows: [] }));
                    if (ins.rows.length) bonus = ` Thưởng thâm niên ${fmtVnd(amt)} được cộng vào lương tháng này.`;
                }
                if (e.user_id) await notify({ recipient_id: Number(e.user_id), title: `🏅 ${years} năm gắn bó cùng SUNGO!`, body: `Cảm ơn ${e.full_name} đã đồng hành ${years} năm qua.${bonus}` });
                if (teamIds.length) await notify({ target_user_ids: teamIds, title: `🏅 ${e.full_name} tròn ${years} năm gắn bó`, body: 'Cùng chúc mừng đồng nghiệp nhé!' });
            }
        }
    }
    // dọn khoá việc cũ (> 120 ngày) – chỉ bảng mới của module này
    await pool.query(`DELETE FROM self_service_jobs WHERE done_at < NOW() - INTERVAL '120 days'`).catch(() => {});
}

let jobsStarted = false;
function startJobs() {
    if (jobsStarted || process.env.SELF_SERVICE_JOBS === 'off') return;
    jobsStarted = true;
    const tick = async () => {
        try { await ensureSchema(); } catch (e) { return; }
        for (const fn of [jobPayslipNotify, () => checkTargets(curPeriod()), jobCelebrations]) {
            try { await fn(); } catch (e) { console.warn('[self-service] job:', e.message); }
        }
    };
    setTimeout(tick, 20 * 1000).unref?.();
    setInterval(tick, 10 * 60 * 1000).unref?.();
}

// ------------------------------------------------------------------ tiện ích khác
function haversine(lat1, lng1, lat2, lng2) {
    const R = 6371000, toR = x => x * Math.PI / 180;
    const dLat = toR(lat2 - lat1), dLng = toR(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toR(lat1)) * Math.cos(toR(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
}
function clientIp(req) {
    const xf = String((req.headers && (req.headers['x-forwarded-for'] || req.headers['X-Forwarded-For'])) || '').split(',')[0].trim();
    return (xf || req.ip || (req.connection && req.connection.remoteAddress) || '').replace(/^::ffff:/, '');
}
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
function feedbackTicketHash(code) { return sha(SECRET + ':fb:' + String(code || '').trim().toUpperCase()); }
// Mã góp ý tạo trước khi đổi khoá vẫn tra cứu được
function feedbackTicketHashLegacy(code) { return sha(LEGACY_SECRET + ':fb:' + String(code || '').trim().toUpperCase()); }
function feedbackQuotaKey(userId) { return sha(SECRET + ':fbq:' + userId + ':' + vnToday()); }
function newTicketCode() {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const b = crypto.randomBytes(8);
    return 'GY-' + Array.from(b).map(x => abc[x % abc.length]).join('');
}

module.exports = {
    ensureSchema, getSetting, setSetting, claimJob, revenueByEmployee, periodRange, SALE_STATUS_SQL, SALE_DATE_SQL,
    applyApprovedRequest, applyExplain, applyPayrollExtras, checkTargets, startJobs, jobPayslipNotify, jobCelebrations,
    invokeRoute, haversine, clientIp, feedbackTicketHash, feedbackTicketHashLegacy, feedbackQuotaKey, newTicketCode, notify,
    vnToday, curPeriod, nextPeriod, TARGET_LEVELS
};
