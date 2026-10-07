const express = require('express');
const path = require('path');
const puppeteer = require('puppeteer-core');
const pool = require('../config/database');

(async () => {
    console.log('🚀 Bắt đầu kiểm thử toàn diện tính năng Cấu hình KPI Thu Nợ Doanh Nghiệp...');

    // 1. Khởi tạo express server test local
    const app = express();
    app.use(express.json());
    app.use(express.static(path.join(__dirname, '..', 'public')));
    app.use('/api/debt-kpi', require('../api/debt-kpi.route'));
    app.use('/api/hr/employees', async (req, res) => {
        const r = await pool.query('SELECT id, full_name, emp_code, position FROM employees ORDER BY id ASC LIMIT 20');
        res.json({ success: true, data: r.rows });
    });

    const server = app.listen(0);
    const port = server.address().port;
    const localUrl = `http://localhost:${port}`;
    console.log(`Local test server running at ${localUrl}`);

    // 2. Test API backend trực tiếp
    const fetch = (...args) => import('node-fetch').then(({default: f}) => f(...args));

    // 2.1 GET policy
    let res = await fetch(`${localUrl}/api/debt-kpi/policy`);
    let json = await res.json();
    console.log('1. Test GET /policy:', json.success ? '✅ THÀNH CÔNG' : '❌ LỖI', json.data?.policy_name);

    // 2.2 PUT policy với cấu hình doanh nghiệp tùy chỉnh
    res = await fetch(`${localUrl}/api/debt-kpi/policy`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            policy_name: 'Quy Chế KPI Thu Nợ SUNGO 2026 (Đã Cấu Hình)',
            debt_calc_method: 'AUTO_ORDER_CASH',
            tier1_max_rate: 75,
            tier1_name: 'Chưa Đạt Yêu Cầu Thu Nợ',
            tier1_amount: -1500000,
            tier1_desc: 'Không hoàn thành chỉ tiêu thu nợ tối thiểu theo quy chế 2026',
            tier2_min_rate: 75,
            tier2_max_rate: 85,
            tier2_name: 'Hoàn Thành Cơ Bản',
            tier2_amount: 0,
            tier3_min_rate: 86,
            tier3_max_rate: 95,
            tier3_name: 'Thu Nợ Đạt Mức Khá',
            tier3_amount: 2000000,
            tier4_min_rate: 96,
            tier4_name: 'Thu Nợ Xuất Sắc',
            tier4_amount: 3500000,
            notes: 'Ban hành theo quyết định số 88/QĐ-SUNGO của Tổng Giám Đốc'
        })
    });
    json = await res.json();
    console.log('2. Test PUT /policy:', json.success ? '✅ THÀNH CÔNG' : '❌ LỖI', {
        name: json.data?.policy_name,
        t1: json.data?.tier1_amount,
        t3: json.data?.tier3_amount,
        t4: json.data?.tier4_amount
    });

    // 3. Khởi tạo Puppeteer kiểm thử giao diện UI
    const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const browser = await puppeteer.launch({
        executablePath: CHROME_PATH,
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    });

    try {
        const page = await browser.newPage();
        await page.setViewport({ width: 1440, height: 900 });

        const jwt = require('jsonwebtoken');
        const JWT_SECRET = 'SUNGO_ERP_JWT_SUPER_SECRET_KEY_2026_@#!$';
        const token = jwt.sign({ id: 1, role: 'ADMIN' }, JWT_SECRET);

        await page.evaluateOnNewDocument((token) => {
            localStorage.setItem('sungo_token', token);
            localStorage.setItem('sungo_user', JSON.stringify({ id: 1, role: 'ADMIN' }));
        }, token);

        // Load dashboard với module debt-kpi
        await page.goto(`${localUrl}/dashboard.html#debt-kpi`, { waitUntil: 'networkidle2' });
        await new Promise(r => setTimeout(r, 2000));

        // Kiểm tra nút "Cấu Hình Doanh Nghiệp"
        const btnExists = await page.evaluate(() => {
            const btns = Array.from(document.querySelectorAll('button'));
            const polBtn = btns.find(b => b.textContent.includes('Cấu Hình Doanh Nghiệp'));
            return !!polBtn;
        });
        console.log('3. Nút [Cấu Hình Doanh Nghiệp] hiển thị:', btnExists ? '✅ CÓ' : '❌ KHÔNG');

        // Bấm mở modal cấu hình doanh nghiệp
        await page.evaluate(() => {
            window.modDebtKpi.openPolicyModal();
        });
        await new Promise(r => setTimeout(r, 500));

        // Kiểm tra modal đã mở và các trường input có giá trị cấu hình không
        const modalState = await page.evaluate(() => {
            const m = document.getElementById('debt-kpi-policy-modal');
            const isOpen = m && !m.classList.contains('hidden');
            const nameVal = document.getElementById('pol-name')?.value;
            const t1Amt = document.getElementById('pol-t1-amt')?.value;
            const t3Amt = document.getElementById('pol-t3-amt')?.value;
            const t4Amt = document.getElementById('pol-t4-amt')?.value;
            return { isOpen, nameVal, t1Amt, t3Amt, t4Amt };
        });
        console.log('4. Modal [Cấu Hình Doanh Nghiệp] mở thành công:', modalState);

        // Chụp ảnh bằng chứng modal mở
        const artifactDir = '/Users/5sensesimac/.gemini/antigravity/brain/d544e967-b50a-4277-a5f7-0ba1834af4a6';
        await page.screenshot({ path: `${artifactDir}/proof_debt_kpi_policy_modal.png` });
        console.log('📸 Đã chụp ảnh proof_debt_kpi_policy_modal.png');

        // Đóng modal cấu hình
        await page.evaluate(() => {
            window.modDebtKpi.closePolicyModal();
        });
        await new Promise(r => setTimeout(r, 500));

        // Kiểm tra 4 thẻ quy tắc ngoài màn hình chính đã render theo đúng cấu hình chưa
        const cardsContent = await page.evaluate(() => {
            const container = document.getElementById('debt-kpi-tier-cards');
            return container ? container.innerText : '';
        });
        console.log('5. Nội dung 4 thẻ quy tắc sau cấu hình:');
        console.log(cardsContent);

        await page.screenshot({ path: `${artifactDir}/proof_debt_kpi_cards_updated.png` });
        console.log('📸 Đã chụp ảnh proof_debt_kpi_cards_updated.png');

        // Khôi phục lại chính sách chuẩn nếu cần
        await fetch(`${localUrl}/api/debt-kpi/policy`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                policy_name: 'Chính sách KPI Thu Hồi Công Nợ Doanh Nghiệp',
                debt_calc_method: 'AUTO_ORDER_CASH',
                tier1_max_rate: 70,
                tier1_name: 'Cảnh Cáo / Phạt KPI',
                tier1_amount: -1000000,
                tier1_desc: 'Đánh giá không hoàn thành nhiệm vụ thu nợ. Trừ điểm KPI hoặc trừ phụ cấp trách nhiệm.',
                tier2_min_rate: 70,
                tier2_max_rate: 84,
                tier2_name: 'Hưởng 100% Lương',
                tier2_amount: 0,
                tier2_desc: 'Đạt mức thu nợ chuẩn thông thường. Hưởng đầy đủ lương cứng và phụ cấp, không có thưởng thêm.',
                tier3_min_rate: 85,
                tier3_max_rate: 94,
                tier3_name: 'Thưởng Thu Nợ Tốt (Mức 1)',
                tier3_amount: 1500000,
                tier3_desc: 'Thu hồi nợ hiệu quả, giảm rủi ro chiếm dụng vốn. Động lực thúc đẩy nhân sự Back-office.',
                tier4_min_rate: 95,
                tier4_name: 'Thưởng Vượt Trội (Xuất Sắc)',
                tier4_amount: 3000000,
                tier4_desc: 'Tỷ lệ thu hồi nợ gần như tuyệt đối, bảo toàn dòng tiền cho công ty cực kỳ xuất sắc!',
                notes: 'Quy chế đánh giá KPI thu hồi công nợ ban hành theo quyết định của Ban Giám Đốc.'
            })
        });
        console.log('✅ Đã hoàn tất và đưa về chuẩn mặc định an toàn.');

    } finally {
        await browser.close();
        server.close();
        process.exit(0);
    }
})();
