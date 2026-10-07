const fs = require('fs');
const path = require('path');

function buildOngridModule() {
    console.log('Building upgraded public/modules/sale-boq-ongrid.html from hybrid gold standard...');
    let content = fs.readFileSync(path.join(__dirname, '../public/modules/sale-boq-hybrid.html'), 'utf8');

    // 1. Module name replacements
    content = content.replace(/window\.modSaleHybrid/g, 'window.modSaleOngrid');
    content = content.replace(/modSaleHybrid/g, 'modSaleOngrid');

    // 2. Navigation bar: set active button to On-grid / Bám Tải
    content = content.replace(
        '<button class="bg-amber-500 text-slate-950 font-black text-xs px-3.5 py-2 rounded-xl shadow-md border border-amber-400 cursor-default flex items-center gap-1.5">\n' +
        '                <i class="fas fa-bolt"></i> Hybrid VIP\n' +
        '            </button>',
        '<button onclick="loadModule(\'sale-boq-hybrid\', \'Báo Giá Hybrid\')" class="bg-slate-800/80 hover:bg-slate-800 hover:text-amber-400 text-slate-300 font-bold text-xs px-3.5 py-2 rounded-xl transition border border-slate-700/60 flex items-center gap-1.5">\n' +
        '                <i class="fas fa-bolt"></i> Hybrid VIP\n' +
        '            </button>'
    );
    content = content.replace(
        '<button onclick="loadModule(\'sale-boq-ongrid\', \'Báo Giá Bám Tải\')" class="bg-slate-800/80 hover:bg-slate-800 hover:text-amber-400 text-slate-300 font-bold text-xs px-3.5 py-2 rounded-xl transition border border-slate-700/60 flex items-center gap-1.5">\n' +
        '                <i class="fas fa-sun"></i> Bám Tải\n' +
        '            </button>',
        '<button class="bg-amber-500 text-slate-950 font-black text-xs px-3.5 py-2 rounded-xl shadow-md border border-amber-400 cursor-default flex items-center gap-1.5">\n' +
        '                <i class="fas fa-sun"></i> Bám Tải\n' +
        '            </button>'
    );

    // 3. Top title and descriptions
    content = content.replace('BÁO GIÁ HYBRID VIP', 'BÁO GIÁ BÁM TẢI ON-GRID');
    content = content.replace('Bóc tách vật tư tự động, tính toán tài chính 20 năm & xuất PDF báo giá chuyên nghiệp', 'Tiết kiệm trực tiếp tiền điện ban ngày, hoàn vốn nhanh, không cần pin lưu trữ');
    content = content.replace('<i class="fas fa-bolt"></i>', '<i class="fas fa-sun"></i>');

    // 4. Default prefix and code
    content = content.replace(/HYB-/g, 'ONG-');
    content = content.replace(/HYB-000000/g, 'ONG-000000');
    content = content.replace(/HYB-QUOTE/g, 'ONG-QUOTE');
    content = content.replace(/Báo Giá Hybrid/g, 'Báo Giá Bám Tải');
    content = content.replace(/allRawHybridQuotes/g, 'allRawOngridQuotes');

    // 5. System type and brand tag
    content = content.replace("system_type: 'HYBRID'", "system_type: 'ONGRID'");
    content = content.replace("system_type === 'HYBRID'", "system_type === 'ONGRID'");
    content = content.replace("brand_name: 'SUNGO HYBRID'", "brand_name: 'SUNGO ON-GRID'");
    content = content.replace(/RMS HYBRID TECHNOLOGY/g, 'RMS ZERO-EXPORT TECHNOLOGY');
    content = content.replace(/BẢNG BÁO GIÁ HỆ THỐNG ĐIỆN MẶT TRỜI HYBRID LƯU TRỮ/g, 'BẢNG BÁO GIÁ HỆ THỐNG ĐIỆN MẶT TRỜI HÒA LƯỚI BÁM TẢI');
    content = content.replace(/HỆ THỐNG DÂN DỤNG CAO CẤP/g, 'ZERO EXPORT SYSTEM');
    content = content.replace(/Lưu & Xuất Báo Giá Hybrid/g, 'Lưu & Xuất Báo Giá On-Grid');

    // 6. Project summary Card 2 & Card 4 for On-grid (No battery)
    content = content.replace(
        '<strong id="pdf-tech-solution" class="text-slate-900 text-xs font-black block mt-1 truncate">HYBRID ATS BACKUP</strong>',
        '<strong id="pdf-tech-solution" class="text-slate-900 text-xs font-black block mt-1 truncate">HÒA LƯỚI BÁM TẢI (ZERO-EXPORT)</strong>'
    );
    content = content.replace(
        '<span id="pdf-tech-desc" class="text-[10px] text-slate-500 block truncate">Tự động chuyển nguồn 10ms</span>',
        '<span id="pdf-tech-desc" class="text-[10px] text-slate-500 block truncate">Chống phát ngược lưới 100%</span>'
    );
    content = content.replace(
        '<span id="pdf-tech-extra" class="text-[10px] text-amber-700 font-bold block truncate">Không gián đoạn tải ưu tiên</span>',
        '<span id="pdf-tech-extra" class="text-[10px] text-amber-700 font-bold block truncate">Tiết kiệm trực tiếp tiền điện</span>'
    );

    // Card 4: Thay Lithium thành Smart Meter Zero-Export
    content = content.replace(
        '<span class="text-slate-500 text-[9px] font-bold uppercase tracking-wider block">DUNG LƯỢNG LƯU TRỮ</span>',
        '<span class="text-slate-500 text-[9px] font-bold uppercase tracking-wider block">THIẾT BỊ BÁM TẢI</span>'
    );
    content = content.replace(
        '<strong id="pdf-bat-capacity" class="text-slate-900 text-xs font-black block mt-1 truncate">16 kWh Lithium</strong>',
        '<strong id="pdf-bat-capacity" class="text-slate-900 text-xs font-black block mt-1 truncate">Smart Meter Zero-Export</strong>'
    );
    content = content.replace(
        '<span id="pdf-bat-model" class="text-[10px] text-slate-500 block truncate">1 Bộ Pin LiFePO4</span>',
        '<span id="pdf-bat-model" class="text-[10px] text-slate-500 block truncate">Đo đếm dòng điện 1 Pha/3 Pha</span>'
    );
    content = content.replace(
        '<span id="pdf-bat-cycles" class="text-[10px] text-emerald-700 font-bold block truncate">Chu kỳ sạc/xả 6000 lần</span>',
        '<span id="pdf-bat-cycles" class="text-[10px] text-emerald-700 font-bold block truncate">Chính xác Class 1.0 (CT kẹp)</span>'
    );

    // 7. Technical Roof selection (Mái tôn, Khung sắt, Mái ngói) in sidebar
    const techRoofBlock = `
            <!-- THIẾT BỊ KỸ THUẬT & KHUNG MÁI ON-GRID -->
            <div class="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-sm space-y-3">
                <div class="flex items-center justify-between border-b border-slate-100 pb-2">
                    <h2 class="font-black text-slate-900 text-xs uppercase tracking-wider flex items-center gap-1.5">
                        <i class="fas fa-solar-panel text-amber-500"></i> Thiết Bị & Khung Mái
                    </h2>
                    <span class="text-[10px] bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-md font-bold">Kỹ Thuật</span>
                </div>

                <div>
                    <label class="block text-[11px] font-bold text-slate-600 mb-1">🏗️ Kết Cấu Khung Giá Đỡ Mái</label>
                    <select id="roof-type-select" class="w-full bg-slate-50 text-slate-800 border border-slate-200 rounded-xl p-2.5 text-xs font-bold outline-none focus:border-amber-500 cursor-pointer" onchange="window.modSaleOngrid.updateOnGridLabor()">
                        <option value="ROOF_TIN_LOW" selected>1. Áp Mái Tôn Thấp (Mái bằng / Tôn chuẩn)</option>
                        <option value="ROOF_STEEL_LOW">2. Khung Sắt Thấp (Chân nghiêng ≤ 1.5m)</option>
                        <option value="ROOF_STEEL_HIGH">3. Khung Cao Sân Thượng (> 1.5m)</option>
                        <option value="ROOF_TILE">4. Mái Ngói / Mái Thái (Móc Inox + Keo)</option>
                    </select>
                </div>

                <div>
                    <div class="flex justify-between items-center mb-1">
                        <label class="block text-[11px] font-bold text-slate-600">Công suất giàn PV</label>
                        <span class="text-[11px] font-black text-blue-600" id="display-kwp">14.8 kWp</span>
                    </div>
                    <div class="flex items-center gap-2">
                        <input type="number" id="kwp" value="14.8" min="1" step="0.5" class="w-full bg-slate-50 border border-slate-200 rounded-xl p-2 text-xs font-black text-slate-900 outline-none focus:border-blue-500" oninput="window.modSaleOngrid.calcBOQ()">
                        <span class="text-xs font-bold text-slate-500">kWp</span>
                    </div>
                </div>

                <div>
                    <label class="block text-[11px] font-bold text-slate-600 mb-1">☀️ Tấm Pin Mặt Trời (PV Panels)</label>
                    <select id="select-panel" class="w-full bg-slate-50 border border-slate-200 rounded-xl p-2 text-xs outline-none focus:border-amber-500 cursor-pointer" onchange="window.modSaleOngrid.calcBOQ()"></select>
                </div>

                <div>
                    <label class="block text-[11px] font-bold text-slate-600 mb-1">⚡ Biến Tần Inverter Bám Tải (On-Grid)</label>
                    <select id="select-inverter" class="w-full bg-slate-50 border border-slate-200 rounded-xl p-2 text-xs font-bold text-slate-900 outline-none focus:border-amber-500 cursor-pointer" onchange="window.modSaleOngrid.calcBOQ()"></select>
                </div>

                <!-- Hidden inputs for compatibility -->
                <div class="hidden" style="display:none !important;">
                    <select id="select-battery"></select>
                    <input type="number" id="bat-qty" value="0">
                </div>
            </div>`;

    // Replace ONLY the hidden dummy technical div in hybrid with real On-grid technical inputs
    content = content.replace(
        /<!-- CÁC THÔNG SỐ KỸ THUẬT CŨ ĐƯỢC ẨN AN TOÀN ĐỂ KHÔNG PHÁ VỠ HÀM JS -->\s*<div class="hidden" style="display:none !important;">[\s\S]*?<\/div>/,
        techRoofBlock.trim()
    );

    // 8. Warranty Card notes for On-grid
    const ongridWarrantyNotes = `
                            <div id="pdf-quote-notes" class="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-0.5 text-[9px] text-slate-700 leading-tight">
                                <p>1. Tấm pin mặt trời: 12 năm vật lý, 30 năm hiệu suất trên 80%.</p>
                                <p>2. Biến tần Inverter On-Grid: 05 năm chính hãng.</p>
                                <p>3. Đồng hồ đo Smart Meter bám tải: 02 năm đổi mới.</p>
                                <p>4. Tủ điện phân phối & hệ thống an toàn: 02 năm trọn gói.</p>
                            </div>`;
    content = content.replace(/<div id="pdf-quote-notes"[\s\S]*?<\/div>/, ongridWarrantyNotes.trim());

    // 9. Update calculation logic in JS object
    const ongridLaborFn = `
    updateOnGridLabor: () => {
        const roofType = document.getElementById('roof-type-select')?.value || 'ROOF_TIN_LOW';
        const kwpTarget = parseFloat(document.getElementById('kwp')?.value) || 14.8;
        const totalWp = Math.round(kwpTarget * 1000);

        let baseLaborPrice = 400; // 400 đ/Wp
        let frameCost = 1500000;
        let frameName = "Gia cố chân U nhôm / Bát Z áp mái tôn tiêu chuẩn";
        let transportCost = 2000000;

        if (roofType === 'ROOF_STEEL_LOW') {
            baseLaborPrice = 450; frameCost = 4500000; frameName = "Hàn gia cố chân sắt hộp mạ kẽm nghiêng chịu lực (≤ 1.5m)";
        } else if (roofType === 'ROOF_STEEL_HIGH') {
            baseLaborPrice = 550; frameCost = 7500000; frameName = "Hàn giàn kết cấu khung sắt cao chịu lực, cột chống & xà gồ (>1.5m sân thượng)"; transportCost = 2500000;
        } else if (roofType === 'ROOF_TILE') {
            baseLaborPrice = 500; frameCost = 3500000; frameName = "Bộ bát móc ngói Inox 304, keo silicone chống rò nước & tháo/móc ngói";
        }

        window.modSaleOngrid.laborItems = [
            { id: 'L1', name: 'Nhân công kéo cáp DC, lắp giàn pin PV & treo Inverter On-Grid', unit: 'Wp', qty: totalWp, price: baseLaborPrice, wholesale: baseLaborPrice },
            { id: 'L2', name: frameName, unit: 'Trọn gói', qty: 1, price: frameCost, wholesale: frameCost },
            { id: 'L3', name: 'Thi công tủ điện đóng cắt AC/DC chống sét & kết nối đồng hồ Meter Zero-Export', unit: 'Bộ', qty: 1, price: 2000000, wholesale: 2000000 },
            { id: 'L4', name: 'Thi công hệ thống tiếp địa an toàn & cọc đồng tiếp địa thoát sét', unit: 'Bộ', qty: 1, price: 1200000, wholesale: 1200000 },
            { id: 'L5', name: 'Chi phí xe cẩu, vận chuyển trọn gói vật tư & an toàn lao động', unit: 'Chuyến', qty: 1, price: transportCost, wholesale: transportCost }
        ];
        window.modSaleOngrid.renderLaborTable();
        window.modSaleOngrid.calcBOQ();
    },
    updateHybridLabor: function() { return window.modSaleOngrid.updateOnGridLabor(); },
`;

    const ongridCalcBOQ = `
    calcBOQ: () => {
        const dbP = window.modSaleOngrid.dbProducts;
        const kwpTarget = parseFloat(document.getElementById('kwp')?.value) || 0;
        const panelSku = document.getElementById('select-panel')?.value;
        const invSku = document.getElementById('select-inverter')?.value;

        const panel = dbP.find(p => p.sku === panelSku) || dbP.find(p => p.sku === 'SP0266') || dbP[0];
        const inv = dbP.find(p => p.sku === invSku) || dbP.find(p => (p.category || '').toLowerCase().includes('inverter') || (p.product_name || '').toLowerCase().includes('inverter')) || dbP[1];
        
        const meter = dbP.find(p => (p.product_name || '').toLowerCase().includes('meter') || p.sku === 'MTR-01') || { sku: 'MTR-01', product_name: 'Smart Meter đo đếm bám tải Zero-Export & CT', unit: 'Bộ', wholesale_price: 2100000, retail_price: 2600000, description: 'Đo đếm dòng điện 1 Pha/3 Pha, chống phát ngược lưới 100%.' };
        const box = dbP.find(p => (p.product_name || '').toLowerCase().includes('bám tải') || p.sku === 'BOX-ONG-01' || p.sku === 'SP0123') || { sku: 'BOX-ONG-01', product_name: 'Tủ điện bám tải AC/DC chống sét lan truyền SPD', unit: 'Bộ', wholesale_price: 2200000, retail_price: 2750000, description: 'Tủ điện tiêu chuẩn chuyên dụng bảo vệ hệ thống bám tải.' };
        const dcRed = dbP.find(p => p.sku === 'SP0361') || dbP.find(p => (p.product_name || '').toLowerCase().includes('dây dc') && (p.product_name || '').toLowerCase().includes('đỏ')) || { sku: 'SP0361', product_name: 'Dây DC Leader 4mm Đỏ', unit: 'Mét', wholesale_price: 16000, retail_price: 25000, description: 'Vật tư tiêu chuẩn chuyên dụng cho hệ thống điện mặt trời.' };
        const dcBlack = dbP.find(p => p.sku === 'SP0362') || dbP.find(p => (p.product_name || '').toLowerCase().includes('dây dc') && (p.product_name || '').toLowerCase().includes('đen')) || { sku: 'SP0362', product_name: 'Dây DC Leader 4mm Đen', unit: 'Mét', wholesale_price: 16000, retail_price: 25000, description: 'Vật tư tiêu chuẩn chuyên dụng cho hệ thống điện mặt trời.' };
        const batZ = dbP.find(p => p.sku === 'SP0385') || dbP.find(p => (p.product_name || '').toLowerCase().includes('bát z')) || { sku: 'SP0385', product_name: 'Bát Z mạ kẽm cao 100mm dài 200mm loại dày chắc chắn', unit: 'Cái', wholesale_price: 15000, retail_price: 25000, description: 'Vật tư tiêu chuẩn chuyên dụng cho hệ thống điện mặt trời.' };
        const midClamp = dbP.find(p => p.sku === 'PG') || dbP.find(p => (p.product_name || '').toLowerCase().includes('kẹp giữa')) || { sku: 'PG', product_name: 'Kẹp giữa', unit: 'Bộ', wholesale_price: 10000, retail_price: 15000, description: 'Vật tư tiêu chuẩn chuyên dụng cho hệ thống điện mặt trời.' };
        const endClamp = dbP.find(p => p.sku === 'PC' || p.sku === 'PC35') || dbP.find(p => (p.product_name || '').toLowerCase().includes('kẹp biên')) || { sku: 'PC', product_name: 'Kẹp biên 30mm', unit: 'Bộ', wholesale_price: 10000, retail_price: 15000, description: 'Vật tư tiêu chuẩn chuyên dụng cho hệ thống điện mặt trời.' };
        const mc4 = dbP.find(p => p.sku === 'SP0033') || dbP.find(p => (p.product_name || '').toLowerCase().includes('mc4')) || { sku: 'SP0033', product_name: 'Jack MC4 Sunpeace chính hãng', unit: 'bộ', wholesale_price: 18000, retail_price: 25000, description: 'Vật tư tiêu chuẩn chuyên dụng cho hệ thống điện mặt trời.' };

        if (!panel || !inv) return 0;

        let panelWatt = 620;
        const matchWatt = (panel.product_name || '').match(/(\\d{3})W/i);
        if (matchWatt && matchWatt[1]) panelWatt = parseInt(matchWatt[1]);

        const panelQty = Math.max(4, Math.ceil((kwpTarget * 1000) / panelWatt));
        const actualKwp = ((panelQty * panelWatt) / 1000).toFixed(2);
        
        const kwpEl = document.getElementById('display-kwp');
        if (kwpEl) kwpEl.innerText = \`\${actualKwp} kWp (\${panelQty} Tấm)\`;
        const pdfKwpEl = document.getElementById('pdf-kwp');
        if (pdfKwpEl) pdfKwpEl.innerText = \`\${actualKwp} kWp (\${panelQty} Tấm)\`;

        const dcRedMeters = Math.ceil(panelQty * 3.78);
        const dcBlackMeters = Math.ceil(panelQty * 3.70);
        const batZQty = Math.ceil(panelQty * 2.22);
        const midQty = panelQty * 6;
        const endQty = Math.ceil(panelQty * 1.33);
        const mc4Pairs = Math.max(4, Math.ceil(panelQty / 3) + 1);

        const getCost = window.modSaleOngrid.getProductCostPrice;

        let items = [
            { 
                categoryKey: 'PANEL',
                sku: panel.sku, 
                product_name: panel.product_name, 
                unit: panel.unit || 'Tấm', 
                quantity: panelQty, 
                wholesale_price: getCost(panel, panel.retail_price), 
                unit_price: parseFloat(panel.retail_price || 0),
                image_url: window.modSaleOngrid.getProductImage(panel, 'PANEL'),
                description: window.modSaleOngrid.getProductShortDesc(panel, 'PANEL')
            },
            { 
                categoryKey: 'INVERTER',
                sku: inv.sku, 
                product_name: inv.product_name, 
                unit: inv.unit || 'Bộ', 
                quantity: 1, 
                wholesale_price: getCost(inv, inv.retail_price), 
                unit_price: parseFloat(inv.retail_price || 0),
                image_url: window.modSaleOngrid.getProductImage(inv, 'INVERTER'),
                description: window.modSaleOngrid.getProductShortDesc(inv, 'INVERTER')
            },
            { 
                categoryKey: 'METER',
                sku: meter.sku, 
                product_name: meter.product_name, 
                unit: meter.unit || 'Bộ', 
                quantity: 1, 
                wholesale_price: getCost(meter, meter.retail_price), 
                unit_price: parseFloat(meter.retail_price || 0),
                image_url: window.modSaleOngrid.getProductImage(meter, 'BOX'),
                description: window.modSaleOngrid.getProductShortDesc(meter, 'BOX')
            },
            { 
                categoryKey: 'BOX',
                sku: box.sku, 
                product_name: box.product_name, 
                unit: box.unit || 'Bộ', 
                quantity: 1, 
                wholesale_price: getCost(box, box.retail_price), 
                unit_price: parseFloat(box.retail_price || 0),
                image_url: window.modSaleOngrid.getProductImage(box, 'BOX'),
                description: window.modSaleOngrid.getProductShortDesc(box, 'BOX')
            },
            { 
                categoryKey: 'DC_RED',
                sku: dcRed.sku, 
                product_name: dcRed.product_name, 
                unit: dcRed.unit || 'Mét', 
                quantity: dcRedMeters, 
                wholesale_price: getCost(dcRed, dcRed.retail_price), 
                unit_price: parseFloat(dcRed.retail_price || 0),
                image_url: window.modSaleOngrid.getProductImage(dcRed, 'DC_CABLE'),
                description: window.modSaleOngrid.getProductShortDesc(dcRed, 'DC_CABLE')
            },
            { 
                categoryKey: 'DC_BLACK',
                sku: dcBlack.sku, 
                product_name: dcBlack.product_name, 
                unit: dcBlack.unit || 'Mét', 
                quantity: dcBlackMeters, 
                wholesale_price: getCost(dcBlack, dcBlack.retail_price), 
                unit_price: parseFloat(dcBlack.retail_price || 0),
                image_url: window.modSaleOngrid.getProductImage(dcBlack, 'DC_CABLE'),
                description: window.modSaleOngrid.getProductShortDesc(dcBlack, 'DC_CABLE')
            },
            { 
                categoryKey: 'BAT_Z',
                sku: batZ.sku, 
                product_name: batZ.product_name, 
                unit: batZ.unit || 'Cái', 
                quantity: batZQty, 
                wholesale_price: getCost(batZ, batZ.retail_price), 
                unit_price: parseFloat(batZ.retail_price || 0),
                image_url: window.modSaleOngrid.getProductImage(batZ, 'ACCESSORY'),
                description: window.modSaleOngrid.getProductShortDesc(batZ, 'ACCESSORY')
            },
            { 
                categoryKey: 'CLAMP_MID',
                sku: midClamp.sku, 
                product_name: midClamp.product_name, 
                unit: midClamp.unit || 'Bộ', 
                quantity: midQty, 
                wholesale_price: getCost(midClamp, midClamp.retail_price), 
                unit_price: parseFloat(midClamp.retail_price || 0),
                image_url: window.modSaleOngrid.getProductImage(midClamp, 'ACCESSORY'),
                description: window.modSaleOngrid.getProductShortDesc(midClamp, 'ACCESSORY')
            },
            { 
                categoryKey: 'CLAMP_END',
                sku: endClamp.sku, 
                product_name: endClamp.product_name, 
                unit: endClamp.unit || 'Bộ', 
                quantity: endQty, 
                wholesale_price: getCost(endClamp, endClamp.retail_price), 
                unit_price: parseFloat(endClamp.retail_price || 0),
                image_url: window.modSaleOngrid.getProductImage(endClamp, 'ACCESSORY'),
                description: window.modSaleOngrid.getProductShortDesc(endClamp, 'ACCESSORY')
            },
            { 
                categoryKey: 'MC4',
                sku: mc4.sku, 
                product_name: mc4.product_name, 
                unit: mc4.unit || 'bộ', 
                quantity: mc4Pairs, 
                wholesale_price: getCost(mc4, mc4.retail_price), 
                unit_price: parseFloat(mc4.retail_price || 0),
                image_url: window.modSaleOngrid.getProductImage(mc4, 'ACCESSORY'),
                description: window.modSaleOngrid.getProductShortDesc(mc4, 'ACCESSORY')
            }
        ];

        window.modSaleOngrid.currentCalculatedItems = window.modSaleOngrid.sortQuotationItems(items);
        window.modSaleOngrid.renderBOQTable();
        window.modSaleOngrid.recalculateTotals();
    },
`;

    // Replace updateHybridLabor only
    content = content.replace(
        /updateHybridLabor:\s*\(\)\s*=>\s*\{[\s\S]*?calcBOQ\(\);\s*\},/,
        ongridLaborFn.trim()
    );

    // Replace calcBOQ only
    content = content.replace(
        /calcBOQ:\s*\(\)\s*=>\s*\{[\s\S]*?renderBOQTable\(\);\s*window\.modSaleOngrid\.recalculateTotals\(\);\s*\},/,
        ongridCalcBOQ.trim()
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

    // Make financial calc elements safe
    content = content.replace(
        "document.getElementById('calc-bank-20y').innerText = fmt(fin.totalBankInterest20Y);",
        "const cBank = document.getElementById('calc-bank-20y'); if (cBank) cBank.innerText = fmt(fin.totalBankInterest20Y);"
    );
    content = content.replace(
        "document.getElementById('calc-solar-20y').innerText = fmt(fin.totalSolarCash20Y);",
        "const cSolar = document.getElementById('calc-solar-20y'); if (cSolar) cSolar.innerText = fmt(fin.totalSolarCash20Y);"
    );
    content = content.replace(
        "document.getElementById('calc-diff-note').innerText = `👉 Lời hơn gửi ngân hàng: +${fmt(fin.totalSolarCash20Y - fin.totalBankInterest20Y)}`;",
        "const cDiff = document.getElementById('calc-diff-note'); if (cDiff) cDiff.innerText = `👉 Lời hơn gửi ngân hàng: +${fmt(fin.totalSolarCash20Y - fin.totalBankInterest20Y)}`;"
    );
    content = content.replace(
        "document.getElementById('calc-payback').innerText = `${fin.paybackYears} năm`;",
        "const cPay = document.getElementById('calc-payback'); if (cPay) cPay.innerText = `${fin.paybackYears} năm`;"
    );
    content = content.replace(
        "document.getElementById('calc-roe').innerText = `${fin.roePercent}%/năm`;",
        "const cRoe = document.getElementById('calc-roe'); if (cRoe) cRoe.innerText = `${fin.roePercent}%/năm`;"
    );
    content = content.replace(
        "document.getElementById('calc-npv').innerText = `${(fin.npvAmount / 1000000).toFixed(1)} Tr VNĐ`;",
        "const cNpv = document.getElementById('calc-npv'); if (cNpv) cNpv.innerText = `${(fin.npvAmount / 1000000).toFixed(1)} Tr VNĐ`;"
    );
    content = content.replace(
        "document.getElementById('pdf-date-now').innerText = `${d.getDate()}/${d.getMonth()+1}/${d.getFullYear()}`;",
        "const dEl = document.getElementById('pdf-date-now'); if (dEl) dEl.innerText = `${d.getDate()}/${d.getMonth()+1}/${d.getFullYear()}`;"
    );

    // Save to public/modules/sale-boq-ongrid.html
    const outPath = path.join(__dirname, '../public/modules/sale-boq-ongrid.html');
    fs.writeFileSync(outPath, content, 'utf8');
    console.log(`✅ Created ${outPath} (${content.length} bytes)`);
}

buildOngridModule();
