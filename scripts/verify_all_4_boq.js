const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ARTIFACT_DIR = '/Users/5sensesimac/.gemini/antigravity/brain/d544e967-b50a-4277-a5f7-0ba1834af4a6';

const MODULES_TO_TEST = [
    {
        id: 'sale-boq-hybrid',
        title: 'Báo Giá Hybrid',
        modKey: 'modSaleHybrid',
        pdfPrefix: 'hybrid'
    },
    {
        id: 'sale-boq-ongrid',
        title: 'Báo Giá Bám Tải',
        modKey: 'modSaleOngrid',
        pdfPrefix: 'ongrid'
    },
    {
        id: 'sale-boq-pump',
        title: 'Báo Giá Bơm Nước',
        modKey: 'modSalePump',
        pdfPrefix: 'pump'
    },
    {
        id: 'sale-boq-offgrid',
        title: 'Báo Giá Độc Lập',
        modKey: 'modSaleOffgrid',
        pdfPrefix: 'offgrid'
    }
];

async function verifyAllModules() {
    console.log('🚀 ========================================================');
    console.log('🚀 VERIFYING ALL 4 SOLAR BOQ QUOTATION MODULES');
    console.log('🚀 ========================================================');

    const browser = await puppeteer.launch({
        executablePath: CHROME_PATH,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--window-size=1440,900']
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });

    // 1. Login
    await page.goto('http://localhost:3000/index.html', { waitUntil: 'networkidle2' });
    const uInput = await page.$('#username');
    if (uInput) {
        await page.type('#username', 'admin_tong');
        await page.type('#password', 'sungo@2026');
        await page.click('#btn-login');
        await page.waitForNavigation({ waitUntil: 'networkidle2' }).catch(() => {});
    }
    await page.goto('http://localhost:3000/dashboard.html', { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 1000));

    const report = [];

    for (const modConfig of MODULES_TO_TEST) {
        console.log(`\n📌 Testing Module: ${modConfig.title} (#${modConfig.id})...`);
        await page.evaluate((id, title) => {
            if (typeof window.loadModule === 'function') {
                window.loadModule(id, title);
            }
        }, modConfig.id, modConfig.title);
        await new Promise(r => setTimeout(r, 2000));

        // State with labor ON
        const stateWithLabor = await page.evaluate((modKey) => {
            const mod = window[modKey];
            const p1Rows = document.querySelectorAll('#detail-items-body tr').length;
            const p2Rows = document.querySelectorAll('#detail-items-body-p2 tr').length;
            const laborRows = document.querySelectorAll('#labor-items-body tr').length;
            const chkLabor = document.getElementById('chk-include-labor')?.checked;
            const totalAmount = document.getElementById('pdf-total-amount')?.innerText;
            const totalLabel = document.getElementById('pdf-grand-total-label')?.innerText;
            const quoteCode = document.getElementById('pdf-q-code')?.innerText;
            return { hasMod: !!mod, p1Rows, p2Rows, laborRows, chkLabor, totalAmount, totalLabel, quoteCode };
        }, modConfig.modKey);

        // Print with labor ON
        await page.evaluate((modKey) => window[modKey].triggerPrint(), modConfig.modKey);
        await new Promise(r => setTimeout(r, 1000));

        const iframeHtml = await page.evaluate(() => {
            const iframe = document.getElementById('boq-print-hidden-iframe');
            return iframe ? (iframe.contentDocument || iframe.contentWindow.document).documentElement.outerHTML : null;
        });

        let pagesWithLabor = 0;
        if (iframeHtml) {
            const p = await browser.newPage();
            await p.setContent(iframeHtml, { waitUntil: 'networkidle2' });
            const pdfPath = path.join(ARTIFACT_DIR, `${modConfig.pdfPrefix}_all_with_labor.pdf`);
            await p.pdf({
                path: pdfPath,
                format: 'A4',
                printBackground: true,
                margin: { top: '4mm', right: '5mm', bottom: '4mm', left: '5mm' }
            });
            pagesWithLabor = parseInt(execSync(`python3 -c "import pypdf; print(len(pypdf.PdfReader('${pdfPath}').pages))"`).toString().trim());
            await p.close();
        }

        // Toggle labor OFF
        await page.evaluate(() => {
            const chk = document.getElementById('chk-include-labor');
            if (chk) chk.click();
        });
        await new Promise(r => setTimeout(r, 1000));

        const stateNoLabor = await page.evaluate(() => {
            const chkLabor = document.getElementById('chk-include-labor')?.checked;
            const isLaborHidden = document.getElementById('labor-table-wrapper')?.classList.contains('hidden');
            const isNoticeVisible = !document.getElementById('labor-excluded-notice')?.classList.contains('hidden');
            const totalAmount = document.getElementById('pdf-total-amount')?.innerText;
            const totalLabel = document.getElementById('pdf-grand-total-label')?.innerText;
            return { chkLabor, isLaborHidden, isNoticeVisible, totalAmount, totalLabel };
        });

        // Print with labor OFF
        await page.evaluate((modKey) => window[modKey].triggerPrint(), modConfig.modKey);
        await new Promise(r => setTimeout(r, 1000));

        const iframeHtmlNoLabor = await page.evaluate(() => {
            const iframe = document.getElementById('boq-print-hidden-iframe');
            return iframe ? (iframe.contentDocument || iframe.contentWindow.document).documentElement.outerHTML : null;
        });

        let pagesNoLabor = 0;
        if (iframeHtmlNoLabor) {
            const p2 = await browser.newPage();
            await p2.setContent(iframeHtmlNoLabor, { waitUntil: 'networkidle2' });
            const pdfPathNoLabor = path.join(ARTIFACT_DIR, `${modConfig.pdfPrefix}_all_no_labor.pdf`);
            await p2.pdf({
                path: pdfPathNoLabor,
                format: 'A4',
                printBackground: true,
                margin: { top: '4mm', right: '5mm', bottom: '4mm', left: '5mm' }
            });
            pagesNoLabor = parseInt(execSync(`python3 -c "import pypdf; print(len(pypdf.PdfReader('${pdfPathNoLabor}').pages))"`).toString().trim());
            await p2.close();
        }

        // Test theme
        let themePass = true;
        for (const th of ['ruby', 'purple', 'blue', 'green', 'gold']) {
            await page.evaluate((modKey, t) => window[modKey].setQuotationTheme(t), modConfig.modKey, th);
            const hasCls = await page.evaluate((t) => document.getElementById('printable-quotation')?.classList.contains(`boq-theme-${t}`), th);
            if (!hasCls) themePass = false;
        }

        const modResult = {
            id: modConfig.id,
            title: modConfig.title,
            quoteCode: stateWithLabor.quoteCode,
            totalWithLabor: stateWithLabor.totalAmount,
            pagesWithLabor,
            totalNoLabor: stateNoLabor.totalAmount,
            pagesNoLabor,
            laborToggleOk: !stateNoLabor.chkLabor && stateNoLabor.isLaborHidden && stateNoLabor.isNoticeVisible,
            themePass,
            passed: pagesWithLabor === 2 && pagesNoLabor === 2 && stateWithLabor.hasMod && themePass
        };

        report.push(modResult);
        console.log(`Result for ${modConfig.title}:`, modResult);
    }

    await browser.close();

    console.log('\n========================================================');
    console.log('🏁 FINAL VERIFICATION SUMMARY TABLE');
    console.log('========================================================');
    console.table(report);

    const allPassed = report.every(r => r.passed);
    if (allPassed) {
        console.log('\n🎉 ALL 4 BOQ QUOTATION MODULES PASSED 100% PERFECTLY!');
        process.exit(0);
    } else {
        console.error('\n❌ SOME MODULES FAILED VERIFICATION!');
        process.exit(1);
    }
}

verifyAllModules().catch(e => {
    console.error('Fatal verification error:', e);
    process.exit(1);
});
