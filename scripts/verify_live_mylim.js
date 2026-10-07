const puppeteer = require('puppeteer-core');
const path = require('path');

const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ARTIFACT_DIR = '/Users/5sensesimac/.gemini/antigravity/brain/d544e967-b50a-4277-a5f7-0ba1834af4a6';
const LIVE_URL = 'https://app.sungo.vn';

(async () => {
    const browser = await puppeteer.launch({
        executablePath: CHROME_PATH,
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--window-size=1500,950']
    });

    try {
        const page = await browser.newPage();
        await page.setViewport({ width: 1500, height: 950 });
        page.on('dialog', async d => await d.accept());

        // 1. ĐĂNG NHẬP
        await page.goto(`${LIVE_URL}/index.html`, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await new Promise(r => setTimeout(r, 2000));

        const uInput = await page.$('#username');
        if (uInput) {
            await page.type('#username', 'admin_tong');
            await page.type('#password', 'sungo@2026');
            await page.click('#btn-login');
            await new Promise(r => setTimeout(r, 3000));
        }

        // 2. VÀO BẢNG LƯƠNG
        console.log('Truy cập bảng lương...');
        await page.goto(`${LIVE_URL}/dashboard.html#payroll-manager`, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await new Promise(r => setTimeout(r, 4000));

        // Chọn kỳ 2026-09
        await page.evaluate(async () => {
            const picker = document.getElementById('payroll-period-picker');
            if (picker) {
                picker.value = '2026-09';
                await window.modPayroll.changePeriod();
            }
        });
        await new Promise(r => setTimeout(r, 3500));

        const myLimPayroll = await page.evaluate(() => {
            const rows = Array.from(document.querySelectorAll('#payroll-items-tbody tr'));
            const r = rows.find(row => row.innerText.includes('Mỹ Lâm') || row.innerText.includes('VP05'));
            return r ? r.innerText.replace(/\s+/g, ' ') : 'NOT_FOUND';
        });
        console.log('Mỹ Lâm row on live payroll 2026-09:');
        console.log(myLimPayroll);

        await page.screenshot({ path: path.join(ARTIFACT_DIR, 'proof_live_mylim_payroll.png') });

        // 3. VÀO CHẤM CÔNG
        console.log('Truy cập chấm công...');
        await page.goto(`${LIVE_URL}/dashboard.html#attendance-manager`, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await new Promise(r => setTimeout(r, 4000));

        await page.evaluate(() => {
            const sel = document.getElementById('att-month-select');
            if (sel) {
                sel.value = '2026-09';
                sel.dispatchEvent(new Event('change'));
            }
        });
        await new Promise(r => setTimeout(r, 3000));

        await page.screenshot({ path: path.join(ARTIFACT_DIR, 'proof_live_mylim_attendance.png') });
        console.log('✅ Đã chụp ảnh xong proof_live_mylim_payroll.png và proof_live_mylim_attendance.png');

    } finally {
        await browser.close();
        process.exit(0);
    }
})();
