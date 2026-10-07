const pool = require('../config/database');
const puppeteer = require('puppeteer-core');
const jwt = require('jsonwebtoken');

(async () => {
    console.log('🚀 Bắt đầu kiểm thử toàn diện Cơ chế Bán hàng không bảo hành (Đại lý tự bảo hành)...');

    const TEST_SERIAL = 'SN-INVERTER-NOWAR-9999';
    const TEST_ORDER_CODE = 'DH-TEST-NOWAR-01';
    const TEST_CUSTOMER = 'Đại Lý Điện Mặt Trời Miền Tây';

    try {
        // 1. Dọn dẹp dữ liệu test cũ nếu có
        await pool.query('DELETE FROM warranties WHERE serial_number = $1', [TEST_SERIAL]);
        await pool.query('DELETE FROM order_items WHERE serial_number LIKE $1', ['%' + TEST_SERIAL + '%']);
        await pool.query('DELETE FROM orders WHERE order_code = $1', [TEST_ORDER_CODE]);

        // 2. Lấy 1 sản phẩm bất kỳ để tạo đơn
        const prodRes = await pool.query('SELECT id, sku, product_name, retail_price FROM products LIMIT 1');
        const product = prodRes.rows[0];

        // 3. Tạo đơn hàng với mặt hàng KHÔNG BẢO HÀNH
        const ordRes = await pool.query(`
            INSERT INTO orders (
                order_code, customer_name, total_amount, paid_amount, status, created_at, quote_sign_token
            ) VALUES (
                $1, $2, 15000000, 15000000, 'DELIVERED', NOW(), 'token_test_nowar_9999'
            ) RETURNING id, order_code, quote_sign_token
        `, [TEST_ORDER_CODE, TEST_CUSTOMER]);
        const testOrder = ordRes.rows[0];

        // 4. Thêm order_item với warranty_type = 'NO_WARRANTY'
        await pool.query(`
            INSERT INTO order_items (
                order_id, product_id, sku, product_name, quantity, price, total, serial_number, warranty_type, warranty_months
            ) VALUES (
                $1, $2, $3, $4, 1, 15000000, 15000000, $5, 'NO_WARRANTY', 0
            )
        `, [testOrder.id, product.id, product.sku, product.product_name, TEST_SERIAL]);

        // 5. Ghi nhận chốt chặn vào bảng warranties
        await pool.query(`
            INSERT INTO warranties (
                serial_number, sku, customer_name, warranty_months, activated_at, product_id, status, notes, order_id, order_code
            ) VALUES (
                $1, $2, $3, 0, NOW(), $4, 'NO_WARRANTY',
                'Bán giá sỉ không bảo hành - Đại lý tự chịu trách nhiệm kỹ thuật và bảo hành với khách lẻ',
                $5, $6
            )
            ON CONFLICT (serial_number) DO UPDATE
            SET status = 'NO_WARRANTY', warranty_months = 0, order_id = EXCLUDED.order_id, order_code = EXCLUDED.order_code
        `, [TEST_SERIAL, product.sku, TEST_CUSTOMER, product.id, testOrder.id, testOrder.order_code]);

        console.log('✅ Đã tạo thành công đơn hàng test và chốt chặn Serial NO_WARRANTY');

        // 6. Test API GET /api/warranties/public/check/:serial
        const checkRes = await fetch(`http://localhost:3000/api/warranties/public/check/${TEST_SERIAL}`);
        const checkData = await checkRes.json();
        console.log('--- KẾT QUẢ TRA CỨU BẢO HÀNH ---');
        console.log('Success:', checkData.success);
        console.log('Found:', checkData.found);
        console.log('Is No Warranty:', checkData.is_no_warranty);
        console.log('Status:', checkData.data?.status);
        console.log('Message:', checkData.message);

        if (!checkData.is_no_warranty || checkData.data?.status !== 'NO_WARRANTY') {
            throw new Error('API check bảo hành không nhận diện đúng NO_WARRANTY!');
        }

        // 7. Test API POST /api/warranties/public/activate (Phải bị chặn 400)
        const actRes = await fetch('http://localhost:3000/api/warranties/public/activate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                serial_number: TEST_SERIAL,
                customer_name: 'Khách Lẻ Mua Lại',
                customer_phone: '0988776655'
            })
        });
        const actData = await actRes.json();
        console.log('--- KẾT QUẢ THỬ KÍCH HOẠT BẢO HÀNH ---');
        console.log('HTTP Status:', actRes.status);
        console.log('Activation Error Message:', actData.error);

        if (actRes.status !== 400 || !actData.error || !actData.error.includes('không kèm bảo hành')) {
            throw new Error('Hệ thống chưa chặn kích hoạt đúng như cam kết!');
        }

        console.log('✅ API Test thành công 100%! Tiếp tục chụp ảnh giao diện xác thực...');

        // 8. Chụp ảnh màn hình các giao diện bằng Puppeteer
        const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
        const browser = await puppeteer.launch({ executablePath: CHROME_PATH, headless: 'new' });
        const page = await browser.newPage();
        await page.setViewport({ width: 1280, height: 900 });

        // Chụp Cổng Tra Cứu Bảo Hành (warranty.html)
        await page.goto(`http://localhost:3000/warranty.html`, { waitUntil: 'networkidle2' });
        await page.evaluate(async (sn) => {
            document.getElementById('input-check-serial').value = sn;
            await performCheckSerial();
        }, TEST_SERIAL);
        await new Promise(r => setTimeout(r, 2000));

        const artifactDir = '/Users/5sensesimac/.gemini/antigravity/brain/d544e967-b50a-4277-a5f7-0ba1834af4a6';
        await page.screenshot({ path: `${artifactDir}/proof_warranty_check_no_warranty.png`, fullPage: false });
        console.log('📸 Đã chụp ảnh Cổng tra cứu bảo hành: proof_warranty_check_no_warranty.png');

        // Chụp Link Ký Báo Giá Điện Tử (sign-quote.html)
        await page.goto(`http://localhost:3000/sign-quote.html?token=${testOrder.quote_sign_token}`, { waitUntil: 'networkidle2' });
        await new Promise(r => setTimeout(r, 1500));
        await page.screenshot({ path: `${artifactDir}/proof_sign_quote_no_warranty.png`, fullPage: true });
        console.log('📸 Đã chụp ảnh Link ký báo giá: proof_sign_quote_no_warranty.png');

        // Chụp Mẫu in hóa đơn đơn hàng (order-history.html)
        const JWT_SECRET = 'SUNGO_ERP_JWT_SUPER_SECRET_KEY_2026_@#!$';
        const token = jwt.sign({ id: 1, role: 'ADMIN' }, JWT_SECRET);
        await page.evaluateOnNewDocument((t) => {
            localStorage.setItem('sungo_token', t);
            localStorage.setItem('sungo_user', JSON.stringify({ id: 1, role: 'ADMIN' }));
        }, token);

        await page.goto(`http://localhost:3000/dashboard.html#order-history`, { waitUntil: 'networkidle2' });
        await new Promise(r => setTimeout(r, 2000));

        // Mở đơn hàng test và in
        await page.evaluate(async (ordId) => {
            await window.modOrders.openDetail(ordId);
        }, testOrder.id);
        await new Promise(r => setTimeout(r, 1500));

        await page.screenshot({ path: `${artifactDir}/proof_order_detail_no_warranty.png`, fullPage: false });
        console.log('📸 Đã chụp ảnh Chi tiết đơn hàng có nhãn Không BH: proof_order_detail_no_warranty.png');

        // Mở popup in báo giá
        await page.evaluate(async () => {
            await window.modOrders.printQuotation();
        });
        await new Promise(r => setTimeout(r, 1500));

        await page.screenshot({ path: `${artifactDir}/proof_order_print_no_warranty.png`, fullPage: false });
        console.log('📸 Đã chụp ảnh Mẫu in hóa đơn có nhãn Không BH: proof_order_print_no_warranty.png');

        await browser.close();

        // Dọn dẹp dữ liệu test
        await pool.query('DELETE FROM warranties WHERE serial_number = $1', [TEST_SERIAL]);
        await pool.query('DELETE FROM order_items WHERE serial_number LIKE $1', ['%' + TEST_SERIAL + '%']);
        await pool.query('DELETE FROM orders WHERE order_code = $1', [TEST_ORDER_CODE]);

        console.log('🎉 TẤT CẢ KIỂM THỬ ĐÃ HOÀN TẤT VÀ VƯỢT QUA 100%!');
        process.exit(0);

    } catch (err) {
        console.error('❌ Thất bại:', err);
        process.exit(1);
    }
})();
