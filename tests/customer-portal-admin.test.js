const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('http');
const pool = require('../config/database');
const portalAdminRoute = require('../api/customer-portal-admin.route');

function makeApp(userRole = 'ADMIN') {
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = { id: 1, full_name: 'Test Admin', role: userRole };
        next();
    });
    app.use('/api/customer-portal-admin', portalAdminRoute);
    return app;
}

function reqApi(port, method, path, data = null) {
    return new Promise((resolve, reject) => {
        const payload = data ? JSON.stringify(data) : null;
        const options = {
            hostname: '127.0.0.1',
            port,
            path: '/api/customer-portal-admin' + path,
            method,
            headers: {
                'Content-Type': 'application/json'
            }
        };
        if (payload) {
            options.headers['Content-Length'] = Buffer.byteLength(payload);
        }

        const req = request.request(options, (res) => {
            let body = '';
            res.on('data', chunk => body += chunk);
            res.on('end', () => {
                try {
                    resolve({ status: res.statusCode, data: JSON.parse(body) });
                } catch (e) {
                    resolve({ status: res.statusCode, raw: body });
                }
            });
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

test('QUẢN TRỊ PORTAL: Cho phép xem & sửa cấu hình tài khoản khách hàng', async (t) => {
    // Tìm hoặc tạo 1 khách hàng mẫu để test
    let testCustId;
    const existing = await pool.query(`SELECT id FROM customers WHERE portal_status = 'active' LIMIT 1`);
    if (existing.rows.length) {
        testCustId = existing.rows[0].id;
    } else {
        const ins = await pool.query(`
            INSERT INTO customers (customer_code, name, full_name, phone, tier, vip_level, debt_limit, portal_status)
            VALUES ('TEST_CFG_01', 'Khách Test Cấu Hình', 'Khách Test Cấu Hình', '0999888777', 2, 2, 0, 'active')
            RETURNING id
        `);
        testCustId = ins.rows[0].id;
    }

    const app = makeApp('ADMIN');
    const server = app.listen(0);
    const port = server.address().port;

    t.after(async () => {
        server.close();
    });

    await t.test('1. GET /accounts/:id trả về đầy đủ thông tin cấu hình tài khoản', async () => {
        const res = await reqApi(port, 'GET', `/accounts/${testCustId}`);
        assert.equal(res.status, 200);
        assert.equal(res.data.success, true);
        assert.ok(res.data.account);
        assert.equal(res.data.account.id, testCustId);
        assert.ok('tier' in res.data.account);
        assert.ok('debt_limit' in res.data.account);
        assert.ok('portal_status' in res.data.account);
        assert.equal(res.data.can_set_tier, true);
    });

    await t.test('2. PUT /accounts/:id cho phép Admin cập nhật Hạng Giá (Tier 4) & Hạn Mức Nợ (50.000.000 đ)', async () => {
        const updateBody = {
            tier: 4,
            debt_limit: 50000000,
            portal_status: 'active',
            full_name: 'Đại Lý VIP Test',
            company_name: 'Công ty Năng Lượng VIP Test',
            tax_code: '0123456789',
            note: 'Nâng hạng VIP và cấp hạn mức nợ 50tr'
        };
        const res = await reqApi(port, 'PUT', `/accounts/${testCustId}`, updateBody);
        assert.equal(res.status, 200);
        assert.equal(res.data.success, true);
        assert.ok(res.data.changes.length > 0);

        // Kiểm tra lại trong DB
        const check = await pool.query(`SELECT tier, vip_level, debt_limit, company_name, tax_code FROM customers WHERE id = $1`, [testCustId]);
        assert.equal(Number(check.rows[0].tier), 4);
        assert.equal(Number(check.rows[0].vip_level), 4);
        assert.equal(Number(check.rows[0].debt_limit), 50000000);
        assert.equal(check.rows[0].company_name, 'Công ty Năng Lượng VIP Test');
        assert.equal(check.rows[0].tax_code, '0123456789');
    });

    await t.test('3. PUT /accounts/:id cho phép đặt lại mật khẩu trực tiếp (tối thiểu 6 ký tự)', async () => {
        const updateBody = {
            new_password: 'TestPassword@2026'
        };
        const res = await reqApi(port, 'PUT', `/accounts/${testCustId}`, updateBody);
        assert.equal(res.status, 200);
        assert.equal(res.data.success, true);

        const check = await pool.query(`SELECT password_hash, password_set_at FROM customers WHERE id = $1`, [testCustId]);
        assert.ok(check.rows[0].password_hash);
        assert.ok(check.rows[0].password_set_at);
    });

    await t.test('4. Phân quyền: Nhân viên thường (SALE_LEAD) không được tự ý đổi hạng giá sỉ', async () => {
        const saleApp = makeApp('SALE_LEAD');
        const saleServer = saleApp.listen(0);
        const salePort = saleServer.address().port;

        try {
            const updateBody = {
                tier: 6 // Cố tình đổi lên Cấp 6
            };
            const res = await reqApi(salePort, 'PUT', `/accounts/${testCustId}`, updateBody);
            assert.equal(res.status, 403);
            assert.equal(res.data.success, false);
            assert.match(res.data.message, /Chỉ Admin \/ Giám đốc/);
        } finally {
            saleServer.close();
        }
    });

    await t.test('5. POST /accounts/:id/update-config tương thích cả phương thức POST', async () => {
        const updateBody = {
            debt_limit: 80000000
        };
        const res = await reqApi(port, 'POST', `/accounts/${testCustId}/update-config`, updateBody);
        assert.equal(res.status, 200);
        assert.equal(res.data.success, true);

        const check = await pool.query(`SELECT debt_limit FROM customers WHERE id = $1`, [testCustId]);
        assert.equal(Number(check.rows[0].debt_limit), 80000000);
    });
});
