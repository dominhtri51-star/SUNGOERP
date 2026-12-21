const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const classifier = require('../services/expenseClassifier.service');

// Helper định dạng timeline theo chu kỳ (đã trừ chi phí hoạt động OPEX & chi phí lãi vay)
function formatTimelineData(period, rows, startDate = null, endDate = null, expenseRows = [], interestExpenses = 0, interestData = null) {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = now.getMonth(); // 0-indexed

    const map = {};
    (rows || []).forEach(r => {
        const k = String(r.time_key);
        if (!map[k]) map[k] = { rev: 0, prof: 0, exp: 0 };
        map[k].rev = parseFloat(r.revenue) || 0;
        map[k].prof = parseFloat(r.profit) || 0;
    });

    (expenseRows || []).forEach(r => {
        const k = String(r.time_key);
        if (!map[k]) map[k] = { rev: 0, prof: 0, exp: 0 };
        map[k].exp = (map[k].exp || 0) + (parseFloat(r.expenses) || 0);
    });

    if (period === 'year') {
        const labels = [];
        const revenue = [];
        const profit = [];
        const expenses = [];
        const netProfit = [];
        const loanDetails = (interestData && interestData.details) || [];

        for (let m = 1; m <= 12; m++) {
            labels.push(`Tháng ${m}`);
            const item = map[String(m)] || { rev: 0, prof: 0, exp: 0 };
            revenue.push(item.rev);
            profit.push(item.prof);
            expenses.push(item.exp);

            // Tính lãi vay phát sinh trong tháng m
            let monthInterest = 0;
            const mStart = new Date(yyyy, m - 1, 1);
            const mEnd = new Date(yyyy, m, 0); // ngày cuối tháng m
            loanDetails.forEach(ld => {
                const disb = ld.disbursement_date ? new Date(ld.disbursement_date) : null;
                const mat = ld.maturity_date ? new Date(ld.maturity_date) : null;
                if ((!disb || disb <= mEnd) && (!mat || mat >= mStart)) {
                    monthInterest += Math.round((ld.principal || 0) * ((ld.rate || 0) / 100) / 12);
                }
            });

            netProfit.push(item.prof - item.exp - monthInterest);
        }
        return { labels, revenue, profit, expenses, netProfit };
    }

    if (period === 'week') {
        // Thứ 2 đến Chủ Nhật của tuần hiện tại
        const currentDay = now.getDay(); // 0 is Sunday, 1 is Monday...
        const distanceToMonday = (currentDay + 6) % 7;
        const monday = new Date(now);
        monday.setDate(now.getDate() - distanceToMonday);

        const dayNames = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
        const labels = [];
        const revenue = [];
        const profit = [];
        const expenses = [];
        const netProfit = [];
        const dailyInterest = interestExpenses > 0 ? Math.round(interestExpenses / 7) : 0;

        for (let i = 0; i < 7; i++) {
            const d = new Date(monday);
            d.setDate(monday.getDate() + i);
            const dY = d.getFullYear();
            const dM = String(d.getMonth() + 1).padStart(2, '0');
            const dD = String(d.getDate()).padStart(2, '0');
            const key = `${dY}-${dM}-${dD}`;
            labels.push(`${dayNames[i]} (${dD}/${dM})`);
            const item = map[key] || { rev: 0, prof: 0, exp: 0 };
            revenue.push(item.rev);
            profit.push(item.prof);
            expenses.push(item.exp);
            netProfit.push(item.prof - item.exp - dailyInterest);
        }
        return { labels, revenue, profit, expenses, netProfit };
    }

    if (period === 'month') {
        // Tất cả các ngày trong tháng hiện tại
        const daysInMonth = new Date(yyyy, mm + 1, 0).getDate();
        const labels = [];
        const revenue = [];
        const profit = [];
        const expenses = [];
        const netProfit = [];
        const monthStr = String(mm + 1).padStart(2, '0');
        const dailyInterest = daysInMonth > 0 ? Math.round(interestExpenses / daysInMonth) : 0;

        for (let d = 1; d <= daysInMonth; d++) {
            const dateStr = String(d).padStart(2, '0');
            const key = `${yyyy}-${monthStr}-${dateStr}`;
            labels.push(`${dateStr}/${monthStr}`);
            const item = map[key] || { rev: 0, prof: 0, exp: 0 };
            revenue.push(item.rev);
            profit.push(item.prof);
            expenses.push(item.exp);
            netProfit.push(item.prof - item.exp - dailyInterest);
        }
        return { labels, revenue, profit, expenses, netProfit };
    }

    if (period === 'last_month') {
        // Tất cả các ngày trong tháng trước
        let lastMonthYear = yyyy;
        let lastMonthIndex = mm - 1; // 0-indexed
        if (lastMonthIndex < 0) {
            lastMonthIndex = 11;
            lastMonthYear--;
        }
        const daysInLastMonth = new Date(lastMonthYear, lastMonthIndex + 1, 0).getDate();
        const monthStr = String(lastMonthIndex + 1).padStart(2, '0');

        const labels = [];
        const revenue = [];
        const profit = [];
        const expenses = [];
        const netProfit = [];
        const dailyInterest = daysInLastMonth > 0 ? Math.round(interestExpenses / daysInLastMonth) : 0;

        for (let d = 1; d <= daysInLastMonth; d++) {
            const dateStr = String(d).padStart(2, '0');
            const key = `${lastMonthYear}-${monthStr}-${dateStr}`;
            labels.push(`${dateStr}/${monthStr}`);
            const item = map[key] || { rev: 0, prof: 0, exp: 0 };
            revenue.push(item.rev);
            profit.push(item.prof);
            expenses.push(item.exp);
            netProfit.push(item.prof - item.exp - dailyInterest);
        }
        return { labels, revenue, profit, expenses, netProfit };
    }

    if (period === 'custom' && startDate && endDate) {
        const start = new Date(startDate);
        const end = new Date(endDate);
        const diffMs = end - start;
        const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24)) + 1;

        const labels = [];
        const revenue = [];
        const profit = [];
        const expenses = [];
        const netProfit = [];
        const dailyInterest = diffDays > 0 ? Math.round(interestExpenses / diffDays) : 0;

        if (diffDays <= 1) {
            const intPerSlot = Math.round(interestExpenses / 9);
            for (let h = 6; h <= 22; h += 2) {
                const hourStr = String(h).padStart(2, '0') + ':00';
                labels.push(hourStr);
                let revSum = 0, profSum = 0, expSum = 0;
                for (let sub = h; sub < h + 2 && sub <= 23; sub++) {
                    const subStr = String(sub).padStart(2, '0') + ':00';
                    if (map[subStr]) {
                        revSum += map[subStr].rev;
                        profSum += map[subStr].prof;
                        expSum += map[subStr].exp;
                    }
                }
                revenue.push(revSum);
                profit.push(profSum);
                expenses.push(expSum);
                netProfit.push(profSum - expSum - intPerSlot);
            }
        } else if (diffDays <= 31) {
            let curr = new Date(start);
            while (curr <= end) {
                const dY = curr.getFullYear();
                const dM = String(curr.getMonth() + 1).padStart(2, '0');
                const dD = String(curr.getDate()).padStart(2, '0');
                const key = `${dY}-${dM}-${dD}`;
                labels.push(`${dD}/${dM}`);
                const item = map[key] || { rev: 0, prof: 0, exp: 0 };
                revenue.push(item.rev);
                profit.push(item.prof);
                expenses.push(item.exp);
                netProfit.push(item.prof - item.exp - dailyInterest);
                curr.setDate(curr.getDate() + 1);
            }
        } else {
            let curr = new Date(start.getFullYear(), start.getMonth(), 1);
            const endMonth = new Date(end.getFullYear(), end.getMonth(), 1);
            const monthCount = Math.max(1, Math.round(diffDays / 30));
            const monthInterest = Math.round(interestExpenses / monthCount);

            while (curr <= endMonth) {
                const dY = curr.getFullYear();
                const dM = String(curr.getMonth() + 1).padStart(2, '0');
                const key = `${dY}-${dM}`;
                labels.push(`T${dM}/${dY}`);
                const item = map[key] || { rev: 0, prof: 0, exp: 0 };
                revenue.push(item.rev);
                profit.push(item.prof);
                expenses.push(item.exp);
                netProfit.push(item.prof - item.exp - monthInterest);
                curr.setMonth(curr.getMonth() + 1);
            }
        }

        return { labels, revenue, profit, expenses, netProfit };
    }

    // Mặc định: 'day' - Chia theo các khung giờ (06:00 đến 22:00)
    const labels = [];
    const revenue = [];
    const profit = [];
    const expenses = [];
    const netProfit = [];
    const intPerSlot = Math.round(interestExpenses / 9);

    for (let h = 6; h <= 22; h += 2) {
        const hourStr = String(h).padStart(2, '0') + ':00';
        labels.push(hourStr);
        let revSum = 0, profSum = 0, expSum = 0;
        for (let sub = h; sub < h + 2 && sub <= 23; sub++) {
            const subStr = String(sub).padStart(2, '0') + ':00';
            if (map[subStr]) {
                revSum += map[subStr].rev;
                profSum += map[subStr].prof;
                expSum += map[subStr].exp;
            }
        }
        revenue.push(revSum);
        profit.push(profSum);
        expenses.push(expSum);
        netProfit.push(profSum - expSum - intPerSlot);
    }
    return { labels, revenue, profit, expenses, netProfit };
}

/**
 * Tính toán Chi phí Lãi vay ngân hàng (Interest Expense) trong kỳ báo cáo
 * - Đối với các khoản vay đang hoạt động trong kỳ:
 *   + Nếu đã phát sinh chứng từ thanh toán lãi thực tế (loan_repayments): lấy theo thực tế đã trả.
 *   + Nếu chưa ghi nhận chứng từ thanh toán lãi: tính lãi suất phát sinh theo khế ước vay
 *     (current_principal * interest_rate / 100 * activeDays / 365, hoặc / 12 đối với kỳ trọn tháng).
 * - Kết hợp thêm các chi phí lãi vay độc lập trong bảng expenses (category = 'CHI PHÍ LÃI VAY').
 */
async function calculateInterestExpenses(pool, period, customStart = null, customEnd = null) {
    try {
        const boundsRes = await pool.query(`
            SELECT 
                (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS today_vn,
                date_trunc('week', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS week_start,
                (date_trunc('week', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + 6) AS week_end,
                date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS month_start,
                (date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh' + INTERVAL '1 month')::date - 1) AS month_end,
                date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh' - INTERVAL '1 month')::date AS last_month_start,
                (date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - 1) AS last_month_end,
                date_trunc('year', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS year_start,
                (date_trunc('year', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh' + INTERVAL '1 year')::date - 1) AS year_end
        `);
        const b = boundsRes.rows[0];
        let pStart, pEnd, isFullMonth = false, diffDays = 1;

        if (period === 'day') {
            pStart = b.today_vn;
            pEnd = b.today_vn;
            diffDays = 1;
        } else if (period === 'week') {
            pStart = b.week_start;
            pEnd = b.week_end;
            diffDays = 7;
        } else if (period === 'month') {
            pStart = b.month_start;
            pEnd = b.month_end;
            isFullMonth = true;
            diffDays = Math.round((new Date(pEnd) - new Date(pStart)) / (1000 * 60 * 60 * 24)) + 1;
        } else if (period === 'last_month') {
            pStart = b.last_month_start;
            pEnd = b.last_month_end;
            isFullMonth = true;
            diffDays = Math.round((new Date(pEnd) - new Date(pStart)) / (1000 * 60 * 60 * 24)) + 1;
        } else if (period === 'year') {
            pStart = b.year_start;
            pEnd = b.year_end;
            diffDays = 365;
        } else if (period === 'custom' && customStart && customEnd) {
            pStart = customStart;
            pEnd = customEnd;
            diffDays = Math.max(1, Math.ceil((new Date(pEnd) - new Date(pStart)) / (1000 * 60 * 60 * 24)) + 1);
            if (diffDays >= 28 && diffDays <= 31) isFullMonth = true;
        } else {
            pStart = b.today_vn;
            pEnd = b.today_vn;
            diffDays = 1;
        }

        const loansRes = await pool.query(`
            SELECT * FROM bank_loans 
            WHERE disbursement_date <= $2 AND (status = 'ACTIVE' OR maturity_date >= $1)
            ORDER BY id ASC
        `, [pStart, pEnd]);

        const repsRes = await pool.query(`
            SELECT loan_id, COALESCE(SUM(interest_paid), 0) AS total_interest_paid
            FROM loan_repayments
            WHERE repayment_date >= $1 AND repayment_date <= $2
            GROUP BY loan_id
        `, [pStart, pEnd]);
        const repsMap = {};
        repsRes.rows.forEach(r => {
            repsMap[r.loan_id] = parseFloat(r.total_interest_paid) || 0;
        });

        let totalInterest = 0;
        let totalPrincipal = 0;
        let weightedRateSum = 0;
        let actualPaidCount = 0;
        const details = [];

        const pStartDate = new Date(pStart);
        const pEndDate = new Date(pEnd);

        for (const l of loansRes.rows) {
            const curP = parseFloat(l.current_principal) || 0;
            const rate = parseFloat(l.interest_rate) || 0;
            const disbDate = new Date(l.disbursement_date);
            const matDate = l.maturity_date ? new Date(l.maturity_date) : null;

            totalPrincipal += curP;
            weightedRateSum += curP * rate;

            const actualInterest = repsMap[l.id] || 0;
            let loanInterest = 0;
            let isActual = false;

            if (actualInterest > 0) {
                loanInterest = actualInterest;
                isActual = true;
                actualPaidCount++;
            } else {
                if (isFullMonth) {
                    loanInterest = Math.round(curP * (rate / 100) / 12);
                } else {
                    const activeStart = disbDate > pStartDate ? disbDate : pStartDate;
                    const activeEnd = (matDate && matDate < pEndDate) ? matDate : pEndDate;
                    const activeDays = Math.max(1, Math.min(diffDays, Math.ceil((activeEnd - activeStart) / (1000 * 60 * 60 * 24)) + 1));
                    loanInterest = Math.round(curP * (rate / 100) * activeDays / 365);
                }
            }

            totalInterest += loanInterest;
            details.push({
                id: l.id,
                code: l.loan_code,
                lender: l.lender_name,
                principal: curP,
                rate: rate,
                disbursement_date: l.disbursement_date,
                maturity_date: l.maturity_date,
                interest: loanInterest,
                is_actual: isActual
            });
        }

        const expInterestRes = await pool.query(`
            SELECT COALESCE(SUM(total_amount), 0) AS standalone_interest
            FROM expenses
            WHERE UPPER(category) = 'CHI PHÍ LÃI VAY'
              AND expense_date >= $1 AND expense_date <= $2
              AND (description IS NULL OR description NOT LIKE '%[Mã TT: #%')
        `, [pStart, pEnd]);
        const standaloneInterest = parseFloat(expInterestRes.rows[0]?.standalone_interest) || 0;
        totalInterest += standaloneInterest;

        const avgRate = totalPrincipal > 0 ? parseFloat((weightedRateSum / totalPrincipal).toFixed(2)) : 0;

        return {
            totalInterest,
            standaloneInterest,
            totalPrincipal,
            avgRate,
            activeLoansCount: loansRes.rows.length,
            actualPaidCount,
            isActual: actualPaidCount > 0 && actualPaidCount === loansRes.rows.length,
            details,
            pStart,
            pEnd,
            diffDays,
            isFullMonth
        };
    } catch (e) {
        console.error("Lỗi calculateInterestExpenses:", e.message);
        return { totalInterest: 0, standaloneInterest: 0, totalPrincipal: 0, avgRate: 0, activeLoansCount: 0, actualPaidCount: 0, isActual: false, details: [], pStart: null, pEnd: null, diffDays: 1, isFullMonth: false };
    }
}

router.get('/quick', async (req, res) => {
    try {
        const { period = 'day', startDate, endDate } = req.query; 
        let dateFilter = "1=1"; 
        let orderDateFilter = "1=1";
        let cashDateFilter = "1=1";
        let expDateFilter = "1=1";
        const isValidDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
        
        let customStart = null;
        let customEnd = null;
        let diffDays = 1;

        if (period === 'day') {
            dateFilter = "DATE(o.created_at) = (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date";
            orderDateFilter = "DATE(created_at) = (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date";
            cashDateFilter = "DATE(created_at) = (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date";
            expDateFilter = "expense_date = (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date";
        } else if (period === 'week') {
            dateFilter = "o.created_at >= date_trunc('week', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')";
            orderDateFilter = "created_at >= date_trunc('week', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')";
            cashDateFilter = "created_at >= date_trunc('week', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')";
            expDateFilter = "expense_date >= date_trunc('week', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date";
        } else if (period === 'month') {
            dateFilter = "o.created_at >= date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')";
            orderDateFilter = "created_at >= date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')";
            cashDateFilter = "created_at >= date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')";
            expDateFilter = "expense_date >= date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date";
        } else if (period === 'last_month') {
            dateFilter = "o.created_at >= date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh' - INTERVAL '1 month') AND o.created_at < date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')";
            orderDateFilter = "created_at >= date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh' - INTERVAL '1 month') AND created_at < date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')";
            cashDateFilter = "created_at >= date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh' - INTERVAL '1 month') AND created_at < date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')";
            expDateFilter = "expense_date >= date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh' - INTERVAL '1 month')::date AND expense_date < date_trunc('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date";
        } else if (period === 'year') {
            dateFilter = "o.created_at >= date_trunc('year', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')";
            orderDateFilter = "created_at >= date_trunc('year', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')";
            cashDateFilter = "created_at >= date_trunc('year', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')";
            expDateFilter = "expense_date >= date_trunc('year', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date";
        } else if (period === 'custom') {
            if (isValidDate(startDate) && isValidDate(endDate)) {
                customStart = startDate;
                customEnd = endDate;
            } else if (isValidDate(startDate)) {
                customStart = startDate;
                customEnd = startDate;
            } else {
                const todayStr = new Date().toISOString().slice(0, 10);
                customStart = todayStr;
                customEnd = todayStr;
            }
            dateFilter = `DATE(o.created_at) >= '${customStart}' AND DATE(o.created_at) <= '${customEnd}'`;
            orderDateFilter = `DATE(created_at) >= '${customStart}' AND DATE(created_at) <= '${customEnd}'`;
            cashDateFilter = `DATE(created_at) >= '${customStart}' AND DATE(created_at) <= '${customEnd}'`;
            expDateFilter = `expense_date >= '${customStart}' AND expense_date <= '${customEnd}'`;
            diffDays = Math.ceil((new Date(customEnd) - new Date(customStart)) / (1000 * 60 * 60 * 24)) + 1;
        }

        // 1. TỔNG QUAN DOANH THU & GIÁ VỐN (COGS) — luôn dùng giá vốn đã chốt tại thời điểm bán (oi.cost_price)
        const lockedUnitCostSql = "COALESCE(NULLIF(oi.cost_price, 0), NULLIF(p.import_price::text, '')::numeric, 0)";
        const salesQuery = `
            SELECT 
                COALESCE(SUM(oi.quantity * oi.price), 0) AS revenue,
                COALESCE(SUM(oi.quantity * ${lockedUnitCostSql}), 0) AS cogs,
                COUNT(DISTINCT o.id) AS completed_orders_count
            FROM order_items oi
            JOIN orders o ON oi.order_id = o.id
            LEFT JOIN products p ON oi.product_id = p.id
            WHERE o.status = 'COMPLETED' AND ${dateFilter}
        `;
        
        // 2. TỒN KHO THỰC TẾ
        const invQuery = "SELECT COALESCE(SUM(stock_qty * import_price), 0) AS total_inv_value, COALESCE(SUM(stock_qty), 0) AS total_qty FROM products WHERE stock_qty > 0";
        
        let revenue = 0, cogs = 0, inventoryValue = 0, inventoryQty = 0, completedOrdersCount = 0;
        
        try {
            const salesRes = await pool.query(salesQuery);
            if (salesRes.rows.length > 0) {
                revenue = parseFloat(salesRes.rows[0].revenue) || 0;
                cogs = parseFloat(salesRes.rows[0].cogs) || 0;
                completedOrdersCount = parseInt(salesRes.rows[0].completed_orders_count) || 0;
            }
        } catch(e) {
            console.error("Lỗi salesQuery:", e.message);
        }

        try {
            const invRes = await pool.query(invQuery);
            if (invRes.rows.length > 0) {
                inventoryValue = parseFloat(invRes.rows[0].total_inv_value) || 0;
                inventoryQty = parseInt(invRes.rows[0].total_qty) || 0;
            }
        } catch(e) { console.log("Lỗi truy vấn kho:", e.message); }

        // 3. TỔNG HỢP CHI PHÍ HOẠT ĐỘNG (OPEX)
        // Bản cũ cộng MỌI phiếu CHI trong Sổ Quỹ + bảng expenses → tính cả tiền trả nhà cung cấp, trả nợ gốc,
        // rút vốn, hoàn cọc khách và cộng trùng lương / lãi vay / hoá đơn. Nay phân loại từng khoản
        // (services/expenseClassifier.service.js) và chỉ cộng nhóm OPEX; các nhóm còn lại trả về để đối soát.
        let operatingExpenses = 0;
        let operatingExpensesCount = 0;
        let expenseCategories = [];
        let excludedOutflows = [];
        let cashOutTotal = 0;
        let outflowsSql = null;

        try {
            const feat = await classifier.detectFeatures(pool);
            outflowsSql = classifier.allOutflowsSql(feat, cashDateFilter, expDateFilter);

            const grpRes = await pool.query(`
                SELECT grp, src, COALESCE(SUM(amount), 0) AS total, COUNT(*) AS cnt
                FROM (${outflowsSql}) x
                GROUP BY grp, src
            `);
            const byGroup = {};
            grpRes.rows.forEach(r => {
                const t = parseFloat(r.total) || 0, c = parseInt(r.cnt, 10) || 0;
                if (r.src === 'CASH') cashOutTotal += t;
                if (!byGroup[r.grp]) byGroup[r.grp] = { total: 0, count: 0 };
                byGroup[r.grp].total += t;
                byGroup[r.grp].count += c;
            });
            operatingExpenses = (byGroup.OPEX && byGroup.OPEX.total) || 0;
            operatingExpensesCount = (byGroup.OPEX && byGroup.OPEX.count) || 0;
            excludedOutflows = Object.keys(byGroup).filter(g => g !== 'OPEX').map(g => ({
                group: g,
                label: classifier.GROUP_LABELS[g] || g,
                reason: classifier.GROUP_REASONS[g] || '',
                total: byGroup[g].total,
                count: byGroup[g].count
            })).sort((x, y) => y.total - x.total);

            const catRes = await pool.query(`
                SELECT category, COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count
                FROM (${outflowsSql}) x
                WHERE grp = 'OPEX'
                GROUP BY category
                ORDER BY total DESC
            `);
            expenseCategories = catRes.rows.map(r => ({
                category: r.category || 'Chi phí khác',
                total: parseFloat(r.total) || 0,
                count: parseInt(r.count) || 0
            }));
        } catch(e) {
            console.error("Lỗi operatingExpenses:", e.message);
        }

        // 4. TÍNH TOÁN CHI PHÍ LÃI VAY NGÂN HÀNG (INTEREST EXPENSE)
        // Lấy chi phí lãi vay phát sinh từ các hợp đồng vay ngân hàng đang hoạt động (bank_loans)
        // hoặc các chứng từ thanh toán lãi thực tế trong kỳ (loan_repayments / expenses)
        const interestData = await calculateInterestExpenses(pool, period, customStart, customEnd);
        const interestExpenses = interestData.totalInterest || 0;

        // Nếu trong operatingExpenses đã có khoản thuộc 'CHI PHÍ LÃI VAY' thì khấu trừ ra để không cộng trùng,
        // giúp operatingExpenses thuần túy là chi phí vận hành (OPEX), còn chi phí lãi vay được hạch toán riêng (FinEx)
        const interestInOpEx = expenseCategories.find(c => String(c.category || '').toUpperCase() === 'CHI PHÍ LÃI VAY');
        if (interestInOpEx) {
            operatingExpenses = Math.max(0, operatingExpenses - interestInOpEx.total);
            expenseCategories = expenseCategories.filter(c => String(c.category || '').toUpperCase() !== 'CHI PHÍ LÃI VAY');
        }

        // LỢI NHUẬN GỘP & LỢI NHUẬN RÒNG
        const profit = revenue - cogs; // Lợi nhuận gộp (Gross Profit)
        const netProfit = profit - operatingExpenses - interestExpenses; // Lợi nhuận ròng thực tế (Net Profit = Lợi nhuận gộp - OPEX - Lãi vay)
        const grossMarginPct = revenue > 0 ? parseFloat(((profit / revenue) * 100).toFixed(1)) : 0;
        const netMarginPct = revenue > 0 ? parseFloat(((netProfit / revenue) * 100).toFixed(1)) : 0;
        const expenseRatioPct = revenue > 0 ? parseFloat(((operatingExpenses / revenue) * 100).toFixed(1)) : 0;
        const interestRatioPct = revenue > 0 ? parseFloat(((interestExpenses / revenue) * 100).toFixed(1)) : 0;
        const totalExpenses = operatingExpenses + interestExpenses;
        const thu = revenue;
        const chi = cogs + operatingExpenses + interestExpenses; // Tổng chi ra (Giá vốn hàng bán + Chi phí hoạt động + Chi phí lãi vay)

        // 5. TRUY VẤN TIMELINE CHO BIỂU ĐỒ (Line/Bar Chart)
        let timelineQuery = '';
        let timelineExpenseQuery = '';

        if (period === 'year') {
            timelineQuery = `
                SELECT 
                    EXTRACT(MONTH FROM o.created_at)::text as time_key,
                    COALESCE(SUM(oi.quantity * oi.price), 0) AS revenue,
                    COALESCE(SUM(oi.quantity * (oi.price - ${lockedUnitCostSql})), 0) AS profit
                FROM order_items oi
                JOIN orders o ON oi.order_id = o.id
                LEFT JOIN products p ON oi.product_id = p.id
                WHERE o.status = 'COMPLETED' AND ${dateFilter}
                GROUP BY EXTRACT(MONTH FROM o.created_at)
                ORDER BY EXTRACT(MONTH FROM o.created_at) ASC
            `;
            timelineExpenseQuery = `
                SELECT time_key, COALESCE(SUM(expenses), 0) AS expenses FROM (
                    SELECT 
                        EXTRACT(MONTH FROM created_at)::text as time_key,
                        amount as expenses
                    FROM cash_transactions
                    WHERE type = 'CHI' AND ${cashDateFilter}
                    UNION ALL
                    SELECT 
                        EXTRACT(MONTH FROM expense_date)::text as time_key,
                        total_amount as expenses
                    FROM expenses
                    WHERE ${expDateFilter}
                ) t
                GROUP BY time_key
                ORDER BY time_key::int ASC
            `;
        } else if (period === 'month' || period === 'last_month' || period === 'week') {
            timelineQuery = `
                SELECT 
                    TO_CHAR(o.created_at, 'YYYY-MM-DD') as time_key,
                    COALESCE(SUM(oi.quantity * oi.price), 0) AS revenue,
                    COALESCE(SUM(oi.quantity * (oi.price - ${lockedUnitCostSql})), 0) AS profit
                FROM order_items oi
                JOIN orders o ON oi.order_id = o.id
                LEFT JOIN products p ON oi.product_id = p.id
                WHERE o.status = 'COMPLETED' AND ${dateFilter}
                GROUP BY TO_CHAR(o.created_at, 'YYYY-MM-DD')
                ORDER BY time_key ASC
            `;
            timelineExpenseQuery = `
                SELECT time_key, COALESCE(SUM(expenses), 0) AS expenses FROM (
                    SELECT 
                        TO_CHAR(created_at, 'YYYY-MM-DD') as time_key,
                        amount as expenses
                    FROM cash_transactions
                    WHERE type = 'CHI' AND ${cashDateFilter}
                    UNION ALL
                    SELECT 
                        TO_CHAR(expense_date, 'YYYY-MM-DD') as time_key,
                        total_amount as expenses
                    FROM expenses
                    WHERE ${expDateFilter}
                ) t
                GROUP BY time_key
                ORDER BY time_key ASC
            `;
        } else if (period === 'custom') {
            if (diffDays <= 1) {
                timelineQuery = `
                    SELECT 
                        TO_CHAR(o.created_at, 'HH24:00') as time_key,
                        COALESCE(SUM(oi.quantity * oi.price), 0) AS revenue,
                        COALESCE(SUM(oi.quantity * (oi.price - ${lockedUnitCostSql})), 0) AS profit
                    FROM order_items oi
                    JOIN orders o ON oi.order_id = o.id
                    LEFT JOIN products p ON oi.product_id = p.id
                    WHERE o.status = 'COMPLETED' AND ${dateFilter}
                    GROUP BY TO_CHAR(o.created_at, 'HH24:00')
                    ORDER BY time_key ASC
                `;
                timelineExpenseQuery = `
                    SELECT time_key, COALESCE(SUM(expenses), 0) AS expenses FROM (
                        SELECT 
                            TO_CHAR(created_at, 'HH24:00') as time_key,
                            amount as expenses
                        FROM cash_transactions
                        WHERE type = 'CHI' AND ${cashDateFilter}
                    ) t
                    GROUP BY time_key
                    ORDER BY time_key ASC
                `;
            } else if (diffDays <= 31) {
                timelineQuery = `
                    SELECT 
                        TO_CHAR(o.created_at, 'YYYY-MM-DD') as time_key,
                        COALESCE(SUM(oi.quantity * oi.price), 0) AS revenue,
                        COALESCE(SUM(oi.quantity * (oi.price - ${lockedUnitCostSql})), 0) AS profit
                    FROM order_items oi
                    JOIN orders o ON oi.order_id = o.id
                    LEFT JOIN products p ON oi.product_id = p.id
                    WHERE o.status = 'COMPLETED' AND ${dateFilter}
                    GROUP BY TO_CHAR(o.created_at, 'YYYY-MM-DD')
                    ORDER BY time_key ASC
                `;
                timelineExpenseQuery = `
                    SELECT time_key, COALESCE(SUM(expenses), 0) AS expenses FROM (
                        SELECT 
                            TO_CHAR(created_at, 'YYYY-MM-DD') as time_key,
                            amount as expenses
                        FROM cash_transactions
                        WHERE type = 'CHI' AND ${cashDateFilter}
                        UNION ALL
                        SELECT 
                            TO_CHAR(expense_date, 'YYYY-MM-DD') as time_key,
                            total_amount as expenses
                        FROM expenses
                        WHERE ${expDateFilter}
                    ) t
                    GROUP BY time_key
                    ORDER BY time_key ASC
                `;
            } else {
                timelineQuery = `
                    SELECT 
                        TO_CHAR(o.created_at, 'YYYY-MM') as time_key,
                        COALESCE(SUM(oi.quantity * oi.price), 0) AS revenue,
                        COALESCE(SUM(oi.quantity * (oi.price - ${lockedUnitCostSql})), 0) AS profit
                    FROM order_items oi
                    JOIN orders o ON oi.order_id = o.id
                    LEFT JOIN products p ON oi.product_id = p.id
                    WHERE o.status = 'COMPLETED' AND ${dateFilter}
                    GROUP BY TO_CHAR(o.created_at, 'YYYY-MM')
                    ORDER BY time_key ASC
                `;
                timelineExpenseQuery = `
                    SELECT time_key, COALESCE(SUM(expenses), 0) AS expenses FROM (
                        SELECT 
                            TO_CHAR(created_at, 'YYYY-MM') as time_key,
                            amount as expenses
                        FROM cash_transactions
                        WHERE type = 'CHI' AND ${cashDateFilter}
                        UNION ALL
                        SELECT 
                            TO_CHAR(expense_date, 'YYYY-MM') as time_key,
                            total_amount as expenses
                        FROM expenses
                        WHERE ${expDateFilter}
                    ) t
                    GROUP BY time_key
                    ORDER BY time_key ASC
                `;
            }
        } else { // 'day'
            timelineQuery = `
                SELECT 
                    TO_CHAR(o.created_at, 'HH24:00') as time_key,
                    COALESCE(SUM(oi.quantity * oi.price), 0) AS revenue,
                    COALESCE(SUM(oi.quantity * (oi.price - ${lockedUnitCostSql})), 0) AS profit
                FROM order_items oi
                JOIN orders o ON oi.order_id = o.id
                LEFT JOIN products p ON oi.product_id = p.id
                WHERE o.status = 'COMPLETED' AND ${dateFilter}
                GROUP BY TO_CHAR(o.created_at, 'HH24:00')
                ORDER BY time_key ASC
            `;
            timelineExpenseQuery = `
                SELECT time_key, COALESCE(SUM(expenses), 0) AS expenses FROM (
                    SELECT 
                        TO_CHAR(created_at, 'HH24:00') as time_key,
                        amount as expenses
                    FROM cash_transactions
                    WHERE type = 'CHI' AND ${cashDateFilter}
                ) t
                GROUP BY time_key
                ORDER BY time_key ASC
            `;
        }

        // Chi phí hoạt động trên biểu đồ: dùng CHUNG bộ phân loại với thẻ OPEX (bản cũ cộng mọi phiếu chi)
        if (outflowsSql) {
            let timeKey;
            if (period === 'year') timeKey = `EXTRACT(MONTH FROM ts)::int::text`;
            else if (period === 'month' || period === 'last_month' || period === 'week') timeKey = `TO_CHAR(ts, 'YYYY-MM-DD')`;
            else if (period === 'custom') timeKey = diffDays <= 1 ? `TO_CHAR(ts, 'HH24:00')` : (diffDays <= 31 ? `TO_CHAR(ts, 'YYYY-MM-DD')` : `TO_CHAR(ts, 'YYYY-MM')`);
            else timeKey = `TO_CHAR(ts, 'HH24:00')`;
            timelineExpenseQuery = `
                SELECT ${timeKey} AS time_key, COALESCE(SUM(amount), 0) AS expenses
                FROM (${outflowsSql}) x
                WHERE grp = 'OPEX'
                GROUP BY 1
                ORDER BY 1
            `;
        }

        let timeline = { labels: [], revenue: [], profit: [], expenses: [], netProfit: [] };
        try {
            const timelineRes = await pool.query(timelineQuery);
            let expenseTimelineRows = [];
            if (timelineExpenseQuery) {
                try {
                    const expTimeRes = await pool.query(timelineExpenseQuery);
                    expenseTimelineRows = expTimeRes.rows;
                } catch(eExp) {
                    console.log("Lỗi timelineExpenseQuery:", eExp.message);
                }
            }
            timeline = formatTimelineData(period, timelineRes.rows, customStart, customEnd, expenseTimelineRows, interestExpenses, interestData);
        } catch(e) {
            console.error("Lỗi timelineQuery:", e.message);
        }

        // 5. TRUY VẤN TOÀN BỘ SẢN PHẨM BÁN RA TRONG KỲ (KÈM GIÁ VỐN CHỐT TẠI THỜI ĐIỂM BÁN & LỢI NHUẬN TỪNG SẢN PHẨM)
        let topProducts = [];
        try {
            const topProdRes = await pool.query(`
                SELECT 
                    COALESCE(p.id, oi.product_id) AS id,
                    COALESCE(p.sku, oi.sku, '--') AS sku,
                    COALESCE(p.product_name, oi.product_name, 'Sản phẩm khác') AS product_name,
                    CASE
                        WHEN COALESCE(SUM(oi.quantity), 0) > 0
                        THEN ROUND(COALESCE(SUM(oi.quantity * ${lockedUnitCostSql}), 0) / SUM(oi.quantity))
                        ELSE COALESCE(NULLIF(p.import_price::text, '')::numeric, 0)
                    END::numeric AS unit_cost,
                    COALESCE(SUM(oi.quantity), 0)::numeric AS total_qty,
                    COALESCE(SUM(oi.quantity * oi.price), 0)::numeric AS total_revenue,
                    COALESCE(SUM(oi.quantity * ${lockedUnitCostSql}), 0)::numeric AS total_cost,
                    COALESCE(SUM(oi.quantity * (oi.price - ${lockedUnitCostSql})), 0)::numeric AS total_profit
                FROM order_items oi
                JOIN orders o ON oi.order_id = o.id
                LEFT JOIN products p ON oi.product_id = p.id
                WHERE o.status = 'COMPLETED' AND ${dateFilter}
                GROUP BY COALESCE(p.id, oi.product_id), p.sku, oi.sku, p.product_name, oi.product_name, p.import_price
                ORDER BY total_revenue DESC
                LIMIT 100
            `);
            topProducts = topProdRes.rows.map(r => {
                const total_qty = parseFloat(r.total_qty) || 0;
                const total_revenue = parseFloat(r.total_revenue) || 0;
                const unit_cost = parseFloat(r.unit_cost) || 0;
                const total_cost = parseFloat(r.total_cost) || 0;
                const total_profit = parseFloat(r.total_profit) || 0;
                const is_zero_cost = unit_cost <= 0;
                return {
                    id: r.id,
                    sku: r.sku,
                    product_name: r.product_name,
                    unit_cost,
                    total_qty,
                    total_revenue,
                    total_cost,
                    total_profit,
                    is_zero_cost,
                    margin_pct: total_revenue > 0 ? parseFloat(((total_profit / total_revenue) * 100).toFixed(1)) : 0
                };
            });
        } catch(e) {
            console.error("Lỗi topProdRes:", e.message);
        }

        let zeroCostProductsCount = 0;
        let zeroCostRevenue = 0;
        let zeroCostProfit = 0;

        topProducts.forEach(p => {
            if (p.is_zero_cost) {
                zeroCostProductsCount++;
                zeroCostRevenue += p.total_revenue;
                zeroCostProfit += p.total_profit;
            }
        });

        const realProfit = profit - zeroCostProfit;

        // 6. TRUY VẤN TRẠNG THÁI ĐƠN HÀNG TRONG KỲ
        let orderStatuses = [];
        try {
            const statusRes = await pool.query(`
                SELECT 
                    status,
                    COUNT(id)::int as count,
                    COALESCE(SUM(total_amount), 0)::numeric as total_amount
                FROM orders
                WHERE ${orderDateFilter}
                GROUP BY status
            `);
            orderStatuses = statusRes.rows;
        } catch(e) {
            console.error("Lỗi statusRes:", e.message);
        }

        // 7. GHI NHẬN DOANH THU & LÃI/LỖ DỰ ÁN (Tách rõ Vật tư vs Thi công, Thu thực tế & Chi đội thầu)
        let projectRevenue = {
            won_count: 0,
            contract_revenue: 0,
            construction_revenue: 0,
            project_collected: 0,
            contractor_expenses: 0,
            estimated_cost: 0,
            estimated_profit: 0,
            realized_revenue: 0,
            pending_revenue: 0
        };
        try {
            const qDateFilter = orderDateFilter.replace(/\bcreated_at\b/g, 'COALESCE(q.converted_at, q.updated_at, q.created_at)');
            const projRes = await pool.query(`
                SELECT
                    COUNT(q.id)::int AS won_count,
                    COALESCE(SUM(q.total_amount), 0)::numeric AS contract_revenue,
                    COALESCE(SUM(q.total_cost), 0)::numeric AS estimated_cost,
                    COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' THEN q.total_amount ELSE 0 END), 0)::numeric AS realized_revenue
                FROM quotations q
                LEFT JOIN orders o ON (o.id = q.converted_order_id OR (q.converted_order_code IS NOT NULL AND o.order_code = q.converted_order_code))
                WHERE UPPER(COALESCE(q.status, '')) = 'WON' AND ${qDateFilter}
            `);
            if (projRes.rows.length > 0) {
                const pr = projRes.rows[0];
                const contractRev = parseFloat(pr.contract_revenue) || 0;
                const estCost = parseFloat(pr.estimated_cost) || 0;
                const realizedRev = parseFloat(pr.realized_revenue) || 0;
                projectRevenue.won_count = parseInt(pr.won_count, 10) || 0;
                projectRevenue.contract_revenue = Math.round(contractRev);
                projectRevenue.estimated_cost = Math.round(estCost);
                projectRevenue.estimated_profit = Math.round(Math.max(0, contractRev - estCost));
                projectRevenue.realized_revenue = Math.round(realizedRev);
                projectRevenue.pending_revenue = Math.round(Math.max(0, contractRev - realizedRev));
            }
            // Cộng tổng tiền thi công, đã thu thực tế & chi trả đội thầu từ Hồ sơ Dự án của đúng công ty
            const fsMod = require('fs');
            const pathMod = require('path');
            const projFile = pathMod.join(__dirname, '../data/bidding_projects.json');
            if (fsMod.existsSync(projFile)) {
                const activeCode = String((req.company && req.company.code) || (req.user && req.user.active_company_code) || 'HQ').toUpperCase().trim() || 'HQ';
                const allProjs = JSON.parse(fsMod.readFileSync(projFile, 'utf8') || '[]');
                for (const p of allProjs) {
                    if (String(p.company_code || 'HQ').toUpperCase().trim() !== activeCode) continue;
                    projectRevenue.construction_revenue += Math.round(parseFloat(p.construction_revenue || p.labor_cost || 0) || 0);
                    for (const e of (Array.isArray(p.finance_entries) ? p.finance_entries : [])) {
                        const amt = Math.round(parseFloat(e.amount) || 0);
                        if (e.entry_type === 'INCOME') projectRevenue.project_collected += amt;
                        else if (e.entry_type === 'EXPENSE') projectRevenue.contractor_expenses += amt;
                    }
                }
            }
        } catch (e) {
            console.warn("Lỗi projectRevenue:", e.message);
        }

        res.json({
            success: true,
            data: { 
                revenue, 
                profit, 
                grossProfit: profit,
                cogs,
                projectRevenue,
                operatingExpenses,
                operatingExpensesCount,
                interestExpenses,
                interestExpensesDetails: interestData,
                interestRatioPct,
                totalExpenses,
                expenseCategories,
                excludedOutflows,
                cashOutTotal,
                netProfit,
                grossMarginPct,
                netMarginPct,
                expenseRatioPct,
                zeroCostProductsCount,
                zeroCostRevenue,
                zeroCostProfit,
                realProfit,
                inventoryValue, 
                inventoryQty, 
                thu, 
                chi, 
                completedOrdersCount,
                period,
                startDate: customStart,
                endDate: customEnd,
                timeline,
                topProducts,
                orderStatuses
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;