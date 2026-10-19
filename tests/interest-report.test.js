const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('http');
const reportsRoute = require('../api/reports.route');

function makeApp() {
    const app = express();
    app.use(express.json());
    // Giả lập middleware auth nếu cần
    app.use((req, res, next) => {
        req.user = { id: 1, username: 'admin', role: 'ADMIN' };
        next();
    });
    app.use('/api/reports', reportsRoute);
    return app;
}

function fetchJson(port, path) {
    return new Promise((resolve, reject) => {
        request.get(`http://127.0.0.1:${port}${path}`, (res) => {
            let body = '';
            res.on('data', chunk => body += chunk);
            res.on('end', () => {
                try {
                    resolve(JSON.parse(body));
                } catch (e) {
                    reject(new Error(`Failed to parse JSON: ${body}`));
                }
            });
        }).on('error', reject);
    });
}

test('BÁO CÁO TÀI CHÍNH: Lợi nhuận ròng phải trừ chi phí lãi vay ngân hàng', async (t) => {
    const app = makeApp();
    const server = app.listen(0);
    const port = server.address().port;

    t.after(() => {
        server.close();
    });

    await t.test('1. Kỳ Tháng trước (last_month): Chi phí lãi vay phát sinh từ 8 khế ước Techcombank và trừ đúng vào Net Profit', async () => {
        const res = await fetchJson(port, '/api/reports/quick?period=last_month');
        assert.equal(res.success, true);
        assert.ok(res.data.interestExpenses > 0, 'Chi phí lãi vay phải > 0 đ');
        
        // Kiểm tra số tiền lãi vay tháng trước xấp xỉ ~38.4 triệu (8 khoản vay Techcombank lãi suất 11.29%)
        assert.ok(res.data.interestExpenses >= 38000000 && res.data.interestExpenses <= 39000000, `Lãi vay tháng trước phải ~38.4M, thực tế: ${res.data.interestExpenses}`);
        
        // Kiểm tra công thức lợi nhuận ròng: Net Profit = Gross Profit - OPEX - Interest Expenses
        const expectedNet = res.data.profit - res.data.operatingExpenses - res.data.interestExpenses;
        assert.ok(Math.abs(res.data.netProfit - expectedNet) < 0.01, `Lợi nhuận ròng (${res.data.netProfit}) phải bằng Gross (${res.data.profit}) - OPEX (${res.data.operatingExpenses}) - Lãi vay (${res.data.interestExpenses})`);

        // Tỷ suất ròng phải tính trên Net Profit sau khi trừ lãi vay
        if (res.data.revenue > 0) {
            const expectedNetMargin = parseFloat(((expectedNet / res.data.revenue) * 100).toFixed(1));
            assert.equal(res.data.netMarginPct, expectedNetMargin);
        }

        // Cán cân thu chi: Chi phải gồm cả Giá vốn + OPEX + Lãi vay
        const expectedChi = res.data.cogs + res.data.operatingExpenses + res.data.interestExpenses;
        assert.ok(Math.abs(res.data.chi - expectedChi) < 0.01, `Tổng chi (${res.data.chi}) phải gồm Giá vốn + OPEX + Lãi vay (${expectedChi})`);

        // Chi tiết khế ước vay
        assert.ok(res.data.interestExpensesDetails, 'Phải có trường interestExpensesDetails');
        assert.equal(res.data.interestExpensesDetails.activeLoansCount, 8, 'Phải ghi nhận đủ 8 khoản vay đang hoạt động');
        assert.ok(res.data.interestExpensesDetails.details.length >= 8, 'Danh sách chi tiết phải có tối thiểu 8 khoản vay');
    });

    await t.test('2. Kỳ Hôm nay (day): Lãi vay 1 ngày được tính tỷ lệ theo khế ước vay', async () => {
        const res = await fetchJson(port, '/api/reports/quick?period=day');
        assert.equal(res.success, true);
        assert.ok(res.data.interestExpenses > 0, 'Lãi vay 1 ngày phải > 0 đ');
        // 1 ngày lãi ~ 1.2M - 1.3M
        assert.ok(res.data.interestExpenses >= 1200000 && res.data.interestExpenses <= 1350000, `Lãi vay 1 ngày phải ~1.26M, thực tế: ${res.data.interestExpenses}`);

        const expectedNet = res.data.profit - res.data.operatingExpenses - res.data.interestExpenses;
        assert.ok(Math.abs(res.data.netProfit - expectedNet) < 0.01);
    });

    await t.test('3. Kỳ Tháng này (month): Lãi vay tháng này và công thức lợi nhuận ròng chính xác', async () => {
        const res = await fetchJson(port, '/api/reports/quick?period=month');
        assert.equal(res.success, true);
        assert.ok(res.data.interestExpenses >= 38000000 && res.data.interestExpenses <= 39000000);
        
        const expectedNet = res.data.profit - res.data.operatingExpenses - res.data.interestExpenses;
        assert.ok(Math.abs(res.data.netProfit - expectedNet) < 0.01);
    });

    await t.test('4. Biểu đồ Timeline: Đường Net Profit trên timeline cũng được trừ chi phí lãi vay phân bổ', async () => {
        const res = await fetchJson(port, '/api/reports/quick?period=last_month');
        assert.equal(res.success, true);
        assert.ok(res.data.timeline, 'Phải có dữ liệu timeline');
        assert.ok(Array.isArray(res.data.timeline.netProfit), 'Timeline netProfit phải là mảng');
        assert.ok(res.data.timeline.netProfit.length > 0, 'Timeline netProfit không được rỗng');

        // Tổng net profit trên timeline phải xấp xỉ Net Profit tổng kỳ (sai số làm tròn ngày < 500 đ)
        const timelineNetSum = res.data.timeline.netProfit.reduce((a, b) => a + b, 0);
        assert.ok(Math.abs(timelineNetSum - res.data.netProfit) < 1000, `Tổng timeline Net Profit (${timelineNetSum}) phải khớp Net Profit tổng kỳ (${res.data.netProfit})`);
    });
});
