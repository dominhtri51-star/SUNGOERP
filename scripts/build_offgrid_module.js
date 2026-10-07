const fs = require('fs');
const path = require('path');

function buildOffgridModule() {
    console.log('Building upgraded public/modules/sale-boq-offgrid.html from hybrid gold standard...');
    let content = fs.readFileSync(path.join(__dirname, '../public/modules/sale-boq-hybrid.html'), 'utf8');

    // 1. Module name replacements
    content = content.replace(/window\.modSaleHybrid/g, 'window.modSaleOffgrid');
    content = content.replace(/modSaleHybrid/g, 'modSaleOffgrid');

    // 2. Navigation bar: set active button to Off-grid / Độc Lập
    content = content.replace(
        '<button class="bg-amber-500 text-slate-950 font-black text-xs px-3.5 py-2 rounded-xl shadow-md border border-amber-400 cursor-default flex items-center gap-1.5">\n' +
        '                <i class="fas fa-bolt"></i> Hybrid VIP\n' +
        '            </button>',
        '<button onclick="loadModule(\'sale-boq-hybrid\', \'Báo Giá Hybrid\')" class="bg-slate-800/80 hover:bg-slate-800 hover:text-amber-400 text-slate-300 font-bold text-xs px-3.5 py-2 rounded-xl transition border border-slate-700/60 flex items-center gap-1.5">\n' +
        '                <i class="fas fa-bolt"></i> Hybrid VIP\n' +
        '            </button>'
    );
    content = content.replace(
        '<button onclick="loadModule(\'sale-boq-offgrid\', \'Báo Giá Độc Lập\')" class="bg-slate-800/80 hover:bg-slate-800 hover:text-amber-400 text-slate-300 font-bold text-xs px-3.5 py-2 rounded-xl transition border border-slate-700/60 flex items-center gap-1.5">\n' +
        '                <i class="fas fa-battery-full"></i> Độc Lập\n' +
        '            </button>',
        '<button class="bg-amber-500 text-slate-950 font-black text-xs px-3.5 py-2 rounded-xl shadow-md border border-amber-400 cursor-default flex items-center gap-1.5">\n' +
        '                <i class="fas fa-battery-full"></i> Độc Lập\n' +
        '            </button>'
    );

    // 3. Top title and descriptions
    content = content.replace('BÁO GIÁ HYBRID VIP', 'BÁO GIÁ ĐIỆN MẶT TRỜI ĐỘC LẬP (OFF-GRID)');
    content = content.replace('Bóc tách vật tư tự động, tính toán tài chính 20 năm & xuất PDF báo giá chuyên nghiệp', 'Tự chủ nguồn điện 100% cho vùng chưa có lưới điện, trang trại, nhà vườn & hải đảo');
    content = content.replace('<i class="fas fa-bolt"></i>', '<i class="fas fa-battery-full"></i>');

    // Default customer info
    content = content.replace('Anh Toàn (Tân Phú, TP.HCM)', 'Anh Tư (Trang Trại Vùng Sâu, Lâm Đồng)');
    content = content.replace('0908.776.889', '0918.334.556');

    // 4. Default prefix and code
    content = content.replace(/HYB-/g, 'OFF-');
    content = content.replace(/HYB-000000/g, 'OFF-000000');
    content = content.replace(/HYB-QUOTE/g, 'OFF-QUOTE');
    content = content.replace(/Báo Giá Hybrid/g, 'Báo Giá Độc Lập');
    content = content.replace(/allRawHybridQuotes/g, 'allRawOffgridQuotes');

    // 5. System type and brand tag
    content = content.replace("system_type: 'HYBRID'", "system_type: 'OFFGRID'");
    content = content.replace("system_type === 'HYBRID'", "system_type === 'OFFGRID'");
    content = content.replace("brand_name: 'SUNGO HYBRID'", "brand_name: 'SUNGO OFF-GRID'");
    content = content.replace(/RMS HYBRID TECHNOLOGY/g, 'RMS OFF-GRID TECHNOLOGY');
    content = content.replace(/BẢNG BÁO GIÁ HỆ THỐNG ĐIỆN MẶT TRỜI HYBRID LƯU TRỮ/g, 'BẢNG BÁO GIÁ HỆ THỐNG ĐIỆN MẶT TRỜI ĐỘC LẬP');
    content = content.replace(/HỆ THỐNG DÂN DỤNG CAO CẤP/g, 'STANDALONE OFF-GRID SYSTEM');
    content = content.replace(/Lưu & Xuất Báo Giá Hybrid/g, 'Lưu & Xuất Báo Giá Độc Lập');

    // 6. Project summary Card 2 & Card 4 for Offgrid
    content = content.replace(
        '<strong id="pdf-tech-solution" class="text-slate-900 font-black text-xs block mt-1 truncate">HYBRID ATS BACKUP</strong>\n' +
        '                                <span id="pdf-tech-desc" class="text-[10px] text-slate-500 block">Tự động chuyển nguồn 10ms</span>\n' +
        '                                <span class="text-[10px] text-slate-500 block">Không gián đoạn tải ưu tiên</span>',
        '<strong id="pdf-tech-solution" class="text-slate-900 font-black text-xs block mt-1 truncate">ĐỘC LẬP (OFF-GRID) PURE SINE</strong>\n' +
        '                                <span id="pdf-tech-desc" class="text-[10px] text-slate-500 block">Tự chủ nguồn điện 100%</span>\n' +
        '                                <span class="text-[10px] text-slate-500 block">Sóng Sin chuẩn tinh khiết</span>'
    );

    // ROI Box: Chạy dầu Diesel 20 năm vs Hệ Độc Lập SUNGO
    content = content.replace(
        'GỬI NGÂN HÀNG LÃI SUẤT 7.0%/NĂM (20 NĂM)',
        'CHI PHÍ CHẠY MÁY NỔ DIESEL (20 NĂM)'
    );
    content = content.replace(
        'Lãi đơn định kỳ tích lũy thông thường',
        'Ước tính tiêu hao nhiên liệu máy nổ Diesel'
    );
    content = content.replace(
        'ĐẦU TƯ ĐIỆN MẶT TRỜI RMS HYBRID SUNGO',
        'ĐẦU TƯ ĐIỆN MẶT TRỜI ĐỘC LẬP SUNGO'
    );

    // 7. Sidebar Inputs for Offgrid
    const offgridSidebarBlock = `
            <!-- CẤU HÌNH NHU CẦU & THIẾT BỊ ĐỘC LẬP -->
            <div class="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-sm space-y-3">
                <div class="flex items-center justify-between border-b border-slate-100 pb-2">
                    <h2 class="font-black text-slate-900 text-xs uppercase tracking-wider flex items-center gap-1.5">
                        <i class="fas fa-sliders-h text-emerald-600"></i> Nhu Cầu & Thiết Bị Độc Lập
                    </h2>
                    <span class="text-[10px] bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-md font-bold">Kỹ Thuật</span>
                </div>

                <div class="bg-emerald-50/60 p-3 rounded-xl border border-emerald-200/80 space-y-1">
                    <div class="flex justify-between items-center">
                        <label class="block text-[11px] font-bold text-emerald-900">⚡ Tiêu Thụ Điện Dự Kiến / Ngày</label>
                        <span class="text-[10px] text-emerald-700 font-bold">kWh/ngày</span>
                    </div>
                    <input type="number" id="daily-kwh" value="15" min="1" step="1" class="w-full bg-white border border-emerald-300 rounded-lg p-2 text-sm font-black text-emerald-800 outline-none text-right focus:border-emerald-500" oninput="window.modSaleOffgrid.calcFromDailyKwh()">
                    <p class="text-[10px] text-emerald-700 italic">👉 Tự động đề xuất dung lượng pin & số tấm pin</p>
                </div>

                <div>
                    <label class="block text-[11px] font-bold text-slate-600 mb-1">🏗️ Kiểu Lắp Đặt Khung Giá</label>
                    <select id="roof-type-select" class="w-full bg-slate-50 text-slate-800 border border-slate-200 rounded-xl p-2.5 text-xs font-bold outline-none focus:border-emerald-500 cursor-pointer" onchange="window.modSaleOffgrid.updateOffgridLabor()">
                        <option value="ROOF_AP" selected>1. Áp Mái (Mái Tôn / Mái Nhà Sẵn Có)</option>
                        <option value="ROOF_KHUNG">2. Khung Sắt Chống Nghiêng Sân Bãi (>1.5m)</option>
                    </select>
                </div>

                <div>
                    <div class="flex justify-between items-center mb-1">
                        <label class="block text-[11px] font-bold text-slate-600">Công suất giàn PV</label>
                        <span class="text-[11px] font-black text-emerald-700" id="display-kwp">7.44 kWp (12 Tấm)</span>
                    </div>
                    <div class="flex items-center gap-2">
                        <input type="number" id="panel-qty" value="12" min="1" max="100" class="w-full bg-slate-50 border border-slate-200 rounded-xl p-2 text-xs font-black text-slate-900 outline-none focus:border-emerald-500 text-center" oninput="window.modSaleOffgrid.calcOffgridBOQ()">
                        <span class="text-xs font-bold text-slate-500">Tấm</span>
                    </div>
                </div>

                <div>
                    <label class="block text-[11px] font-bold text-slate-600 mb-1">☀️ Tấm Pin Mặt Trời (PV Panels)</label>
                    <select id="select-panel" class="w-full bg-slate-50 border border-slate-200 rounded-xl p-2 text-xs outline-none focus:border-emerald-500 cursor-pointer" onchange="window.modSaleOffgrid.calcOffgridBOQ()"></select>
                </div>

                <div>
                    <label class="block text-[11px] font-bold text-slate-600 mb-1">⚡ Biến Tần Inverter Độc Lập (Off-Grid)</label>
                    <select id="select-inverter" class="w-full bg-slate-50 border border-slate-200 rounded-xl p-2 text-xs font-bold text-slate-900 outline-none focus:border-emerald-500 cursor-pointer" onchange="window.modSaleOffgrid.calcOffgridBOQ()"></select>
                </div>

                <div class="bg-emerald-50/40 p-3 rounded-xl border border-emerald-200/80 space-y-2">
                    <label class="block text-[11px] font-bold text-emerald-900 flex items-center gap-1.5">
                        <i class="fas fa-battery-three-quarters text-emerald-600"></i> Pin Lưu Trữ Lithium (Ắc Quy Off-Grid)
                    </label>
                    <select id="select-battery" class="w-full bg-white border border-emerald-300 text-slate-800 rounded-xl p-2 text-xs font-bold outline-none focus:border-emerald-500 cursor-pointer" onchange="window.modSaleOffgrid.calcOffgridBOQ()"></select>
                    <div class="flex justify-between items-center text-[11px] text-slate-600 pt-1 border-t border-emerald-200/60">
                        <span>Số bộ lắp đặt:</span>
                        <div class="flex items-center gap-1.5">
                            <input type="number" id="bat-qty" value="1" min="1" max="10" class="w-14 bg-white border border-emerald-300 text-emerald-900 font-black text-center rounded-lg p-1 text-xs outline-none focus:border-emerald-500" oninput="window.modSaleOffgrid.calcOffgridBOQ()">
                            <span class="text-xs text-emerald-800 font-bold">Bộ</span>
                        </div>
                    </div>
                </div>

                <!-- Hidden inputs for compatibility -->
                <div class="hidden" style="display:none !important;">
                    <input type="number" id="kwp" value="7.44">
                </div>
            </div>`;

    // Replace ONLY the hidden dummy technical div in hybrid with real Offgrid technical inputs
    content = content.replace(
        /<!-- CÁC THÔNG SỐ KỸ THUẬT CŨ ĐƯỢC ẨN AN TOÀN ĐỂ KHÔNG PHÁ VỠ HÀM JS -->\s*<div class="hidden" style="display:none !important;">[\s\S]*?<\/div>/,
        offgridSidebarBlock.trim()
    );

    // 8. Warranty Card notes for Offgrid
    const offgridWarrantyNotes = `
                            <div id="pdf-quote-notes" class="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-0.5 text-[9px] text-slate-700 leading-tight">
                                <p>1. Tấm pin mặt trời: 12 năm vật lý, 30 năm hiệu suất trên 80%.</p>
                                <p>2. Biến tần Inverter Off-Grid: 03 năm chính hãng (Bảo vệ quá tải).</p>
                                <p>3. Bộ pin lưu trữ Lithium: 05 năm chính hãng (BMS đa tầng).</p>
                                <p>4. Tủ điện phân phối & hệ thống an toàn: 02 năm trọn gói.</p>
                            </div>`;
    content = content.replace(/<div id="pdf-quote-notes"[\s\S]*?<\/div>/, offgridWarrantyNotes.trim());

    // 9. Update calculation logic in JS object
    const offgridLaborFn = `
    calcFromDailyKwh: () => {
        const kwhDay = parseFloat(document.getElementById('daily-kwh')?.value) || 15;
        const kwpNeeded = (kwhDay / 4.0).toFixed(1);
        const panelCount = Math.max(4, Math.ceil((kwpNeeded * 1000) / 620));
        const pQty = document.getElementById('panel-qty');
        if (pQty) pQty.value = panelCount;
        window.modSaleOffgrid.calcOffgridBOQ();
    },

    updateOffgridLabor: () => {
        const roofType = document.getElementById('roof-type-select')?.value || 'ROOF_AP';
        const panelCount = parseInt(document.getElementById('panel-qty')?.value) || 12;
        const totalWp = panelCount * 620;

        let baseLaborPrice = 500;
        let frameCost = 1500000;
        let frameName = "Bộ phụ kiện chân Z nhôm áp mái tôn sẵn có";
        let transportCost = 2000000;

        if (roofType === 'ROOF_KHUNG') {
            baseLaborPrice = 650; 
            frameCost = 5500000; 
            frameName = "Gia công khung sắt hộp chịu lực dựng sân bãi/vườn (chống ngập & góc nghiêng 12°)"; 
            transportCost = 3000000;
        }

        window.modSaleOffgrid.laborItems = [
            { id: 'L1', name: 'Nhân công lắp giàn pin PV, đi cáp DC & treo Inverter Độc Lập', unit: 'Wp', qty: totalWp, price: baseLaborPrice, wholesale: baseLaborPrice },
            { id: 'L2', name: frameName, unit: 'Trọn gói', qty: 1, price: frameCost, wholesale: frameCost },
            { id: 'L3', name: 'Đấu nối tủ pin Lithium / Ắc quy chuyên dụng dòng xả lớn', unit: 'Bộ', qty: 1, price: 1500000, wholesale: 1500000 },
            { id: 'L4', name: 'Thi công tủ điện DC/AC bảo vệ chống sét & kéo nguồn cấp tải', unit: 'Bộ', qty: 1, price: 1500000, wholesale: 1500000 },
            { id: 'L5', name: 'Vận chuyển trọn gói vật tư vào trang trại/vùng sâu', unit: 'Chuyến', qty: 1, price: transportCost, wholesale: transportCost }
        ];
        window.modSaleOffgrid.renderLaborTable();
        window.modSaleOffgrid.calcOffgridBOQ();
    },
    updateHybridLabor: function() { return window.modSaleOffgrid.updateOffgridLabor(); },
`;

    const offgridCalcBOQ = `
    calcOffgridBOQ: () => {
        const dbP = window.modSaleOffgrid.dbProducts;
        const panelQty = parseInt(document.getElementById('panel-qty')?.value) || 12;
        const panelSku = document.getElementById('select-panel')?.value;
        const invSku = document.getElementById('select-inverter')?.value;
        const batSku = document.getElementById('select-battery')?.value;
        const batQty = parseInt(document.getElementById('bat-qty')?.value) || 1;

        const panel = dbP.find(p => p.sku === panelSku) || dbP.find(p => p.sku === 'SP0266') || dbP[0];
        const inv = dbP.find(p => p.sku === invSku) || dbP.find(p => (p.category || '').toLowerCase().includes('độc lập') || (p.product_name || '').toLowerCase().includes('độc lập') || (p.category || '').toLowerCase().includes('inverter')) || dbP[1];
        const bat = dbP.find(p => p.sku === batSku) || dbP.find(p => (p.category || '').toLowerCase().includes('lưu trữ') || (p.product_name || '').toLowerCase().includes('lithium') || (p.product_name || '').toLowerCase().includes('apess')) || dbP[2];
        
        const box = dbP.find(p => p.sku === 'BOX-OFF-01' || p.sku === 'SP0123') || { sku: 'BOX-OFF-01', product_name: 'Tủ điện độc lập bảo vệ DC/AC chống sét SPD', unit: 'Bộ', wholesale_price: 2200000, retail_price: 2750000, description: 'Tủ điện tiêu chuẩn chuyên dụng bảo vệ hệ thống độc lập.' };
        const dcRed = dbP.find(p => p.sku === 'SP0361') || { sku: 'SP0361', product_name: 'Dây DC Leader 4mm Đỏ', unit: 'Mét', wholesale_price: 16000, retail_price: 25000, description: 'Cáp DC chuyên dụng chống tia UV, chịu nhiệt +120°C.' };
        const dcBlack = dbP.find(p => p.sku === 'SP0362') || { sku: 'SP0362', product_name: 'Dây DC Leader 4mm Đen', unit: 'Mét', wholesale_price: 16000, retail_price: 25000, description: 'Cáp DC chuyên dụng chống tia UV, chịu nhiệt +120°C.' };
        const batZ = dbP.find(p => p.sku === 'SP0385') || { sku: 'SP0385', product_name: 'Bát Z mạ kẽm cao 100mm dài 200mm loại dày', unit: 'Cái', wholesale_price: 15000, retail_price: 25000, description: 'Vật tư giá đỡ chuyên dụng ngoài trời.' };
        const midClamp = dbP.find(p => p.sku === 'PG') || { sku: 'PG', product_name: 'Kẹp giữa nhôm chuyên dụng', unit: 'Bộ', wholesale_price: 10000, retail_price: 15000, description: 'Kẹp giữa nhôm kèm bu lông Inox 304 chống rỉ sét.' };
        const endClamp = dbP.find(p => p.sku === 'PC' || p.sku === 'PC35') || { sku: 'PC', product_name: 'Kẹp biên nhôm 30mm', unit: 'Bộ', wholesale_price: 10000, retail_price: 15000, description: 'Kẹp biên nhôm kèm bu lông Inox 304 an toàn.' };
        const mc4 = dbP.find(p => p.sku === 'SP0033') || { sku: 'SP0033', product_name: 'Jack MC4 Sunpeace chính hãng', unit: 'bộ', wholesale_price: 18000, retail_price: 25000, description: 'Đầu nối MC4 1000V/1500V 30A chống nước IP68.' };

        if (!panel || !inv) return 0;

        let panelWatt = 620;
        const matchWatt = (panel.product_name || '').match(/(\\d{3})W/i);
        if (matchWatt && matchWatt[1]) panelWatt = parseInt(matchWatt[1]);

        const totalKwp = ((panelQty * panelWatt) / 1000);
        const kwpDisp = Number.isInteger(totalKwp) ? totalKwp : totalKwp.toFixed(2);
        
        const kwpEl = document.getElementById('display-kwp');
        if (kwpEl) kwpEl.innerText = \`\${kwpDisp} kWp (\${panelQty} Tấm)\`;
        const pdfKwpEl = document.getElementById('pdf-kwp');
        if (pdfKwpEl) pdfKwpEl.innerText = \`\${kwpDisp} kWp (\${panelQty} Tấm)\`;

        if (bat && batQty > 0) {
            let unitKwh = 16;
            const matchKwh = (bat.product_name || '').match(/(\\d+(?:\\.\\d+)?)\\s*kwh/i);
            if (matchKwh && matchKwh[1]) unitKwh = parseFloat(matchKwh[1]);
            const totalBatKwh = (unitKwh * batQty).toFixed(2).replace(/\\.00$/, '');
            const batEl = document.getElementById('pdf-bat-capacity');
            if (batEl) batEl.innerText = \`\${totalBatKwh} kWh Lithium\`;
            const batSub = document.getElementById('pdf-bat-sub1');
            if (batSub) batSub.innerText = \`\${batQty} Bộ \${bat.product_name.split(' ')[0] || 'Lithium'} LiFePO4\`;
        }

        const dcMeters = Math.ceil(panelQty * 3.75);
        const batZQty = Math.ceil(panelQty * 2.2);
        const midQty = panelQty * 2;
        const endQty = 4;
        const mc4Pairs = Math.max(3, Math.ceil(panelQty / 4) + 1);

        const getCost = window.modSaleOffgrid.getProductCostPrice;

        let items = [
            { 
                categoryKey: 'PANEL',
                sku: panel.sku, 
                product_name: panel.product_name, 
                unit: panel.unit || 'Tấm', 
                quantity: panelQty, 
                wholesale_price: getCost(panel, panel.retail_price), 
                unit_price: parseFloat(panel.retail_price || 0),
                image_url: window.modSaleOffgrid.getProductImage(panel, 'PANEL'),
                description: window.modSaleOffgrid.getProductShortDesc(panel, 'PANEL')
            },
            { 
                categoryKey: 'INVERTER',
                sku: inv.sku, 
                product_name: inv.product_name, 
                unit: inv.unit || 'Bộ', 
                quantity: 1, 
                wholesale_price: getCost(inv, inv.retail_price), 
                unit_price: parseFloat(inv.retail_price || 0),
                image_url: window.modSaleOffgrid.getProductImage(inv, 'INVERTER'),
                description: window.modSaleOffgrid.getProductShortDesc(inv, 'INVERTER')
            }
        ];

        if (bat && batQty > 0) {
            items.push({ 
                categoryKey: 'BATTERY',
                sku: bat.sku, 
                product_name: bat.product_name, 
                unit: bat.unit || 'Bộ', 
                quantity: batQty, 
                wholesale_price: getCost(bat, bat.retail_price), 
                unit_price: parseFloat(bat.retail_price || 0),
                image_url: window.modSaleOffgrid.getProductImage(bat, 'BATTERY'),
                description: window.modSaleOffgrid.getProductShortDesc(bat, 'BATTERY')
            });
        }

        items.push(
            { 
                categoryKey: 'BOX',
                sku: box.sku, 
                product_name: box.product_name, 
                unit: box.unit || 'Bộ', 
                quantity: 1, 
                wholesale_price: getCost(box, box.retail_price), 
                unit_price: parseFloat(box.retail_price || 0),
                image_url: window.modSaleOffgrid.getProductImage(box, 'BOX'),
                description: window.modSaleOffgrid.getProductShortDesc(box, 'BOX')
            },
            { 
                categoryKey: 'DC_RED',
                sku: dcRed.sku, 
                product_name: dcRed.product_name, 
                unit: dcRed.unit || 'Mét', 
                quantity: dcMeters, 
                wholesale_price: getCost(dcRed, dcRed.retail_price), 
                unit_price: parseFloat(dcRed.retail_price || 0),
                image_url: window.modSaleOffgrid.getProductImage(dcRed, 'DC_CABLE'),
                description: window.modSaleOffgrid.getProductShortDesc(dcRed, 'DC_CABLE')
            },
            { 
                categoryKey: 'DC_BLACK',
                sku: dcBlack.sku, 
                product_name: dcBlack.product_name, 
                unit: dcBlack.unit || 'Mét', 
                quantity: dcMeters, 
                wholesale_price: getCost(dcBlack, dcBlack.retail_price), 
                unit_price: parseFloat(dcBlack.retail_price || 0),
                image_url: window.modSaleOffgrid.getProductImage(dcBlack, 'DC_CABLE'),
                description: window.modSaleOffgrid.getProductShortDesc(dcBlack, 'DC_CABLE')
            },
            { 
                categoryKey: 'BAT_Z',
                sku: batZ.sku, 
                product_name: batZ.product_name, 
                unit: batZ.unit || 'Cái', 
                quantity: batZQty, 
                wholesale_price: getCost(batZ, batZ.retail_price), 
                unit_price: parseFloat(batZ.retail_price || 0),
                image_url: window.modSaleOffgrid.getProductImage(batZ, 'ACCESSORY'),
                description: window.modSaleOffgrid.getProductShortDesc(batZ, 'ACCESSORY')
            },
            { 
                categoryKey: 'CLAMP_MID',
                sku: midClamp.sku, 
                product_name: midClamp.product_name, 
                unit: midClamp.unit || 'Bộ', 
                quantity: midQty, 
                wholesale_price: getCost(midClamp, midClamp.retail_price), 
                unit_price: parseFloat(midClamp.retail_price || 0),
                image_url: window.modSaleOffgrid.getProductImage(midClamp, 'ACCESSORY'),
                description: window.modSaleOffgrid.getProductShortDesc(midClamp, 'ACCESSORY')
            },
            { 
                categoryKey: 'CLAMP_END',
                sku: endClamp.sku, 
                product_name: endClamp.product_name, 
                unit: endClamp.unit || 'Bộ', 
                quantity: endQty, 
                wholesale_price: getCost(endClamp, endClamp.retail_price), 
                unit_price: parseFloat(endClamp.retail_price || 0),
                image_url: window.modSaleOffgrid.getProductImage(endClamp, 'ACCESSORY'),
                description: window.modSaleOffgrid.getProductShortDesc(endClamp, 'ACCESSORY')
            },
            { 
                categoryKey: 'MC4',
                sku: mc4.sku, 
                product_name: mc4.product_name, 
                unit: mc4.unit || 'bộ', 
                quantity: mc4Pairs, 
                wholesale_price: getCost(mc4, mc4.retail_price), 
                unit_price: parseFloat(mc4.retail_price || 0),
                image_url: window.modSaleOffgrid.getProductImage(mc4, 'ACCESSORY'),
                description: window.modSaleOffgrid.getProductShortDesc(mc4, 'ACCESSORY')
            }
        );

        window.modSaleOffgrid.currentCalculatedItems = window.modSaleOffgrid.sortQuotationItems(items);
        window.modSaleOffgrid.renderBOQTable();
        window.modSaleOffgrid.recalculateTotals();
    },
    calcBOQ: function() { return window.modSaleOffgrid.calcOffgridBOQ(); },
`;

    // Replace updateHybridLabor only
    content = content.replace(
        /updateHybridLabor:\s*\(\)\s*=>\s*\{[\s\S]*?calcBOQ\(\);\s*\},/,
        offgridLaborFn.trim()
    );

    // Replace calcBOQ only
    content = content.replace(
        /calcBOQ:\s*\(\)\s*=>\s*\{[\s\S]*?renderBOQTable\(\);\s*window\.modSaleOffgrid\.recalculateTotals\(\);\s*\},/,
        offgridCalcBOQ.trim()
    );

    // Financial calculations for Diesel Generator vs Standalone Offgrid
    const offgridFinCalc = `
        const monthlyFuelEstimate = 3500000; // 3.5 triệu/tháng tiền dầu máy nổ
        const dieselCost20Y = monthlyFuelEstimate * 12 * 20;
        const diffSavings = Math.max(0, dieselCost20Y - finalTotal);
        const paybackYears = (finalTotal / (monthlyFuelEstimate * 12)).toFixed(1);
        const roeEst = Math.min(50, Math.round(((monthlyFuelEstimate * 12) / Math.max(1, finalTotal)) * 100));

        const cBank = document.getElementById('calc-bank-20y'); if (cBank) cBank.innerText = fmt(dieselCost20Y);
        const cSolar = document.getElementById('calc-solar-20y'); if (cSolar) cSolar.innerText = fmt(finalTotal);
        const cDiff = document.getElementById('calc-diff-note'); if (cDiff) cDiff.innerText = \`👉 Tiết kiệm dầu & bảo dưỡng trọn đời: +\${fmt(diffSavings)}\`;
        const cPay = document.getElementById('calc-payback'); if (cPay) cPay.innerText = \`\${paybackYears} năm\`;
        const cRoe = document.getElementById('calc-roe'); if (cRoe) cRoe.innerText = \`\${roeEst}%/năm\`;
        const cNpv = document.getElementById('calc-npv'); if (cNpv) cNpv.innerText = \`\${(diffSavings / 1000000).toFixed(1)} Tr VNĐ\`;
`;

    content = content.replace(
        /const fin = window\.modSaleHybrid\.computeFinancials[\s\S]*?document\.getElementById\('calc-npv'\)\.innerText = `\$\{\(fin\.npvAmount \/ 1000000\)\.toFixed\(1\)\} Tr VNĐ`;/,
        offgridFinCalc.trim()
    );

    // Ensure safe DOM handling in recalculateTotals
    content = content.replace(
        "document.getElementById('side-total-price').innerText = fmt(finalTotal);",
        "const sTot = document.getElementById('side-total-price'); if (sTot) sTot.innerText = fmt(finalTotal);"
    );
    content = content.replace(
        "document.getElementById('side-profit').innerText = fmt(profit);",
        "const sProf = document.getElementById('side-profit'); if (sProf) sProf.innerText = fmt(profit);"
    );
    content = content.replace(
        "document.getElementById('side-commission').innerText = fmt(commission);",
        "const sComm = document.getElementById('side-commission'); if (sComm) sComm.innerText = fmt(commission);"
    );
    content = content.replace(
        "document.getElementById('pdf-total-amount').innerText = fmt(finalTotal);",
        "const pdfTot = document.getElementById('pdf-total-amount'); if (pdfTot) pdfTot.innerText = fmt(finalTotal);"
    );
    content = content.replace(
        "document.getElementById('pdf-date-now').innerText = `${d.getDate()}/${d.getMonth()+1}/${d.getFullYear()}`;",
        "const dEl = document.getElementById('pdf-date-now'); if (dEl) dEl.innerText = `${d.getDate()}/${d.getMonth()+1}/${d.getFullYear()}`;"
    );

    // Save to public/modules/sale-boq-offgrid.html
    const outPath = path.join(__dirname, '../public/modules/sale-boq-offgrid.html');
    fs.writeFileSync(outPath, content, 'utf8');
    console.log(`✅ Created ${outPath} (${content.length} bytes)`);
}

buildOffgridModule();
