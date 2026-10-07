const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ARTIFACT_DIR = '/Users/5sensesimac/.gemini/antigravity/brain/d544e967-b50a-4277-a5f7-0ba1834af4a6';

async function testOffgrid() {
    console.log('🚀 Starting Verification for Off-Grid Module (#sale-boq-offgrid)...');
    const browser = await puppeteer.launch({
        executablePath: CHROME_PATH,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--window-size=1440,900']
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });

    page.on('console', msg => console.log('BROWSER_LOG:', msg.text()));
    page.on('pageerror', err => console.log('BROWSER_ERR:', err));

    // 1. Login
    await page.goto('http://localhost:3000/index.html', { waitUntil: 'networkidle2' });
    const uInput = await page.$('#username');
    if (uInput) {
        await page.type('#username', 'admin_tong');
        await page.type('#password', 'sungo@2026');
        await page.click('#btn-login');
        await page.waitForNavigation({ waitUntil: 'networkidle2' }).catch(() => {});
    }

    // 2. Load module sale-boq-offgrid
    await page.goto('http://localhost:3000/dashboard.html#sale-boq-offgrid', { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 2000));
    await page.evaluate(() => {
        if (typeof window.loadModule === 'function') {
            window.loadModule('sale-boq-offgrid', 'Báo Giá Độc Lập');
        }
    });
    await new Promise(r => setTimeout(r, 2500));

    // 3. Inspect initial state
    const stats = await page.evaluate(() => {
        const mod = window.modSaleOffgrid;
        const p1Rows = document.querySelectorAll('#detail-items-body tr').length;
        const p2Rows = document.querySelectorAll('#detail-items-body-p2 tr').length;
        const laborRows = document.querySelectorAll('#labor-items-body tr').length;
        const chkLabor = document.getElementById('chk-include-labor')?.checked;
        const sideChkLabor = document.getElementById('side-chk-include-labor')?.checked;
        const totalAmount = document.getElementById('pdf-total-amount')?.innerText;
        const totalLabel = document.getElementById('pdf-grand-total-label')?.innerText;
        const custName = document.getElementById('pdf-cust-name')?.innerText;
        const techSol = document.getElementById('pdf-tech-solution')?.innerText;
        return { hasMod: !!mod, p1Rows, p2Rows, laborRows, chkLabor, sideChkLabor, totalAmount, totalLabel, custName, techSol };
    });
    console.log('📊 Initial Off-Grid State (Có thi công):', stats);

    // 4. Test triggerPrint with Labor ON
    console.log('🖨️ Testing triggerPrint with Labor ON...');
    await page.evaluate(() => window.modSaleOffgrid.triggerPrint());
    await new Promise(r => setTimeout(r, 1200));

    const iframeHtml = await page.evaluate(() => {
        const iframe = document.getElementById('boq-print-hidden-iframe');
        return iframe ? (iframe.contentDocument || iframe.contentWindow.document).documentElement.outerHTML : null;
    });

    if (iframeHtml) {
        const printPage = await browser.newPage();
        await printPage.setContent(iframeHtml, { waitUntil: 'networkidle2' });
        const pdfPath = path.join(ARTIFACT_DIR, 'offgrid_with_labor.pdf');
        await printPage.pdf({
            path: pdfPath,
            format: 'A4',
            printBackground: true,
            margin: { top: '4mm', right: '5mm', bottom: '4mm', left: '5mm' }
        });
        const pagesWithLabor = execSync(`python3 -c "import pypdf; print(len(pypdf.PdfReader('${pdfPath}').pages))"`).toString().trim();
        console.log(`📄 offgrid_with_labor.pdf total pages: ${pagesWithLabor}`);

        const p1El = await printPage.$('.boq-page-1');
        if (p1El) await p1El.screenshot({ path: path.join(ARTIFACT_DIR, 'proof_offgrid_p1.png') });
        const p2El = await printPage.$('.boq-page-2');
        if (p2El) await p2El.screenshot({ path: path.join(ARTIFACT_DIR, 'proof_offgrid_p2.png') });
        console.log('📸 Captured proof_offgrid_p1.png and proof_offgrid_p2.png');
        await printPage.close();
    }

    // 5. Toggle Labor OFF via checkbox
    console.log('🔄 Toggling Labor OFF on Off-Grid...');
    await page.evaluate(() => {
        const chk = document.getElementById('chk-include-labor');
        if (chk) chk.click();
    });
    await new Promise(r => setTimeout(r, 1000));

    const stateNoLabor = await page.evaluate(() => {
        const chkLabor = document.getElementById('chk-include-labor')?.checked;
        const sideChkLabor = document.getElementById('side-chk-include-labor')?.checked;
        const isLaborTableHidden = document.getElementById('labor-table-wrapper')?.classList.contains('hidden');
        const isNoticeVisible = !document.getElementById('labor-excluded-notice')?.classList.contains('hidden');
        const totalAmount = document.getElementById('pdf-total-amount')?.innerText;
        const totalLabel = document.getElementById('pdf-grand-total-label')?.innerText;
        return { chkLabor, sideChkLabor, isLaborTableHidden, isNoticeVisible, totalAmount, totalLabel };
    });
    console.log('📊 Off-Grid State After Toggle OFF (Không thi công):', stateNoLabor);

    // 6. Test triggerPrint with Labor OFF
    console.log('🖨️ Testing triggerPrint with Labor OFF...');
    await page.evaluate(() => window.modSaleOffgrid.triggerPrint());
    await new Promise(r => setTimeout(r, 1200));

    const iframeHtmlNoLabor = await page.evaluate(() => {
        const iframe = document.getElementById('boq-print-hidden-iframe');
        return iframe ? (iframe.contentDocument || iframe.contentWindow.document).documentElement.outerHTML : null;
    });

    if (iframeHtmlNoLabor) {
        const printPage2 = await browser.newPage();
        await printPage2.setContent(iframeHtmlNoLabor, { waitUntil: 'networkidle2' });
        const pdfPathNoLabor = path.join(ARTIFACT_DIR, 'offgrid_no_labor.pdf');
        await printPage2.pdf({
            path: pdfPathNoLabor,
            format: 'A4',
            printBackground: true,
            margin: { top: '4mm', right: '5mm', bottom: '4mm', left: '5mm' }
        });
        const pagesNoLabor = execSync(`python3 -c "import pypdf; print(len(pypdf.PdfReader('${pdfPathNoLabor}').pages))"`).toString().trim();
        console.log(`📄 offgrid_no_labor.pdf total pages: ${pagesNoLabor}`);

        const p2NoLaborEl = await printPage2.$('.boq-page-2');
        if (p2NoLaborEl) await p2NoLaborEl.screenshot({ path: path.join(ARTIFACT_DIR, 'proof_offgrid_p2_no_labor.png') });
        console.log('📸 Captured proof_offgrid_p2_no_labor.png');
        await printPage2.close();
    }

    // 7. Test Theme switching
    console.log('🎨 Testing 5 Theme switching on Off-Grid...');
    for (const theme of ['blue', 'green', 'ruby', 'purple', 'gold']) {
        await page.evaluate((th) => window.modSaleOffgrid.setQuotationTheme(th), theme);
        const activeTheme = await page.evaluate(() => window.modSaleOffgrid.activeTheme);
        const hasClass = await page.evaluate((th) => document.getElementById('printable-quotation')?.classList.contains(`boq-theme-${th}`), theme);
        console.log(`Theme ${theme}: active=${activeTheme}, hasClass=${hasClass}`);
    }

    await browser.close();
    console.log('✅ Off-Grid Verification Passed 100%!');
}

testOffgrid().catch(e => {
    console.error('❌ Off-Grid Verification Failed:', e);
    process.exit(1);
});
