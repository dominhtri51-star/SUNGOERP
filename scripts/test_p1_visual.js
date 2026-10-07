const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ARTIFACT_DIR = '/Users/5sensesimac/.gemini/antigravity/brain/d544e967-b50a-4277-a5f7-0ba1834af4a6';

async function testP1Limits() {
    for (const p1Limit of [6, 7]) {
        console.log(`\n🧪 Testing P1_LIMIT = ${p1Limit}...`);
        const browser = await puppeteer.launch({
            executablePath: CHROME_PATH,
            headless: true,
            args: ['--no-sandbox', '--disable-setuid-sandbox']
        });

        const page = await browser.newPage();
        await page.setViewport({ width: 393, height: 852, isMobile: true, deviceScaleFactor: 3 });

        await page.goto('http://localhost:3000/index.html', { waitUntil: 'networkidle2' });
        const uInput = await page.$('#username');
        if (uInput) {
            await page.type('#username', 'admin_tong');
            await page.type('#password', 'sungo@2026');
            await page.click('#btn-login');
            await page.waitForNavigation({ waitUntil: 'networkidle2' }).catch(() => {});
        }

        await page.goto('http://localhost:3000/dashboard.html#sale-boq-hybrid', { waitUntil: 'networkidle2' });
        await new Promise(r => setTimeout(r, 1500));
        await page.evaluate(() => window.loadModule('sale-boq-hybrid', 'Báo Giá Hybrid'));
        await new Promise(r => setTimeout(r, 2000));

        // Dynamically override P1_LIMIT and re-render
        await page.evaluate((lim) => {
            const oldRender = window.modSaleHybrid.renderBOQTable;
            // modify P1_LIMIT inside renderBOQTable logic
            const fmt = window.modSaleHybrid.formatVND;
            const margin = window.modSaleHybrid.MIN_PROFIT_MARGIN;

            const tbodyP1 = document.getElementById('detail-items-body');
            const tbodyP2 = document.getElementById('detail-items-body-p2');
            const p2Wrapper = document.getElementById('boq-table-p2-wrapper');

            const allItems = window.modSaleHybrid.currentCalculatedItems || [];
            const P1_LIMIT = lim;
            let page1Items = allItems.slice(0, P1_LIMIT);
            let page2Items = allItems.slice(P1_LIMIT);

            const renderRowHtml = (item, realIdx, displaySTT) => {
                const minPrice = Math.ceil(item.wholesale_price * margin);
                const isInvalid = item.unit_price < minPrice;
                const borderClass = isInvalid ? 'border-2 border-red-500 bg-red-50 font-bold text-red-600' : 'border border-amber-300 bg-amber-50/40 font-semibold text-slate-800';
                const shortDesc = item.description || 'Vật tư tiêu chuẩn chuyên dụng cho hệ thống điện mặt trời.';

                return `
                    <tr class="even:bg-slate-50/40 hover:bg-amber-50/30 transition border-b border-slate-100">
                        <td class="py-1 px-1.5 text-center font-bold text-slate-800 text-xs">${displaySTT}</td>
                        <td class="py-1 px-2">
                            <div class="flex items-center gap-1.5 flex-wrap">
                                ${item.sku ? `<span class="px-1.5 py-0.2 rounded-full bg-blue-50 text-blue-700 text-[9px] font-mono font-bold border border-blue-200">${item.sku}</span>` : ''}
                                <strong class="font-bold text-slate-900 text-xs leading-snug">${item.product_name}</strong>
                            </div>
                            ${shortDesc ? `<p class="text-[9px] text-slate-500 font-normal leading-tight mt-0.5 max-w-xl line-clamp-2">${shortDesc}</p>` : ''}
                        </td>
                        <td class="py-1 px-1.5 text-center text-slate-600 font-medium text-xs">${item.unit || 'Bộ'}</td>
                        <td class="py-1 px-1.5 text-center">
                            <span class="price-print-only font-bold text-slate-900 text-xs">${item.quantity}</span>
                        </td>
                        <td class="py-1 px-1.5 text-right">
                            <span class="price-print-only font-normal text-slate-900 text-xs">${fmt(item.unit_price)}</span>
                        </td>
                        <td class="py-1 px-1.5 text-right font-bold text-slate-900 pr-2 text-xs font-mono">${fmt(item.quantity * item.unit_price)}</td>
                    </tr>
                `;
            };

            if (tbodyP1) tbodyP1.innerHTML = page1Items.map((item, idx) => renderRowHtml(item, idx, idx + 1)).join('');
            if (tbodyP2) {
                if (page2Items.length > 0) {
                    if (p2Wrapper) p2Wrapper.classList.remove('hidden');
                    tbodyP2.innerHTML = page2Items.map((item, idx) => renderRowHtml(item, idx + page1Items.length, idx + page1Items.length + 1)).join('');
                } else {
                    if (p2Wrapper) p2Wrapper.classList.add('hidden');
                    tbodyP2.innerHTML = '';
                }
            }
        }, p1Limit);

        await new Promise(r => setTimeout(r, 500));

        // Get print HTML
        const fullHtml = await page.evaluate(() => {
            window.modSaleHybrid.switchTab('boq');
            const printNode = document.getElementById('printable-quotation');
            const clone = printNode.cloneNode(true);
            clone.querySelectorAll('.no-print').forEach(el => el.remove());
            clone.querySelectorAll('.boq-page').forEach(el => {
                el.style.minHeight = '0';
                el.style.height = 'auto';
            });
            return clone.outerHTML;
        });

        const printPage = await browser.newPage();
        await printPage.setViewport({ width: 800, height: 1130 });
        await printPage.setContent(`<!DOCTYPE html>
<html>
<head>
    <meta name="viewport" content="width=800, user-scalable=yes">
    <script src="https://cdn.tailwindcss.com"></script>
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css">
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">
    <style>
        * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; box-sizing: border-box; }
        @page { size: A4 portrait; margin: 4mm 5mm 4mm 5mm !important; }
        html, body { margin: 0; padding: 0; background: #fff; }
        .boq-page { margin: 0 auto; padding: 4mm 6mm; width: 100%; max-width: 800px; display: flex; flex-direction: column; justify-content: flex-start; }
        .boq-page-1 { page-break-after: always; break-after: page; }
        .boq-page-2 { page-break-before: always; break-before: page; margin-top: 0; }
        .print-header-row { display: flex; flex-direction: row; justify-content: space-between; align-items: center; width: 100%; }
        .print-info-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; width: 100%; }
        table { width: 100%; border-collapse: collapse; }
    </style>
</head>
<body>
    <div style="max-width: 800px; margin: 0 auto;">
        ${fullHtml}
    </div>
</body>
</html>`, { waitUntil: 'networkidle2' });

        const pdfPath = path.join(ARTIFACT_DIR, `test_p1_limit_${p1Limit}.pdf`);
        await printPage.pdf({
            path: pdfPath,
            format: 'A4',
            printBackground: true,
            margin: { top: '4mm', right: '5mm', bottom: '4mm', left: '5mm' }
        });

        const pages = parseInt(execSync(`python3 -c "import pypdf; print(len(pypdf.PdfReader('${pdfPath}').pages))"`).toString().trim());
        console.log(`Page count with P1_LIMIT = ${p1Limit}: ${pages} pages!`);

        // Render page 1 and page 2 as images
        execSync(`sips -s format png ${pdfPath} --out ${path.join(ARTIFACT_DIR, `test_p1_limit_${p1Limit}.png`)}`);

        await browser.close();
    }
}

testP1Limits().catch(console.error);
