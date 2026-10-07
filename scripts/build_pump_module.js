const fs = require('fs');
const path = require('path');

function buildPumpModule() {
    console.log('Building upgraded public/modules/sale-boq-pump.html from hybrid gold standard...');
    let content = fs.readFileSync(path.join(__dirname, '../public/modules/sale-boq-hybrid.html'), 'utf8');

    // 1. Module name replacements
    content = content.replace(/window\.modSaleHybrid/g, 'window.modSalePump');
    content = content.replace(/modSaleHybrid/g, 'modSalePump');

    // 2. Navigation bar: set active button to Solar Pump
    content = content.replace(
        '<button class="bg-amber-500 text-slate-950 font-black text-xs px-3.5 py-2 rounded-xl shadow-md border border-amber-400 cursor-default flex items-center gap-1.5">\n' +
        '                <i class="fas fa-bolt"></i> Hybrid VIP\n' +
        '            </button>',
        '<button onclick="loadModule(\'sale-boq-hybrid\', \'Báo Giá Hybrid\')" class="bg-slate-800/80 hover:bg-slate-800 hover:text-amber-400 text-slate-300 font-bold text-xs px-3.5 py-2 rounded-xl transition border border-slate-700/60 flex items-center gap-1.5">\n' +
        '                <i class="fas fa-bolt"></i> Hybrid VIP\n' +
        '            </button>'
    );
    content = content.replace(
        '<button onclick="loadModule(\'sale-boq-pump\', \'Báo Giá Bơm Nước\')" class="bg-slate-800/80 hover:bg-slate-800 hover:text-amber-400 text-slate-300 font-bold text-xs px-3.5 py-2 rounded-xl transition border border-slate-700/60 flex items-center gap-1.5">\n' +
        '                <i class="fas fa-tint"></i> Bơm Nước\n' +
        '            </button>',
        '<button class="bg-amber-500 text-slate-950 font-black text-xs px-3.5 py-2 rounded-xl shadow-md border border-amber-400 cursor-default flex items-center gap-1.5">\n' +
        '                <i class="fas fa-tint"></i> Bơm Nước\n' +
        '            </button>'
    );

    // 3. Top title and descriptions
    content = content.replace('BÁO GIÁ HYBRID VIP', 'BÁO GIÁ BƠM NƯỚC NĂNG LƯỢNG MẶT TRỜI');
    content = content.replace('Bóc tách vật tư tự động, tính toán tài chính 20 năm & xuất PDF báo giá chuyên nghiệp', 'Tưới tiêu nông nghiệp & cấp thoát nước tự động 100%, không tốn tiền điện & dầu Diesel');
    content = content.replace('<i class="fas fa-bolt"></i>', '<i class="fas fa-tint"></i>');

    // Default customer info
    content = content.replace('Anh Toàn (Tân Phú, TP.HCM)', 'Anh Ba (Trang Trại Cà Phê & Sầu Riêng, Đắk Lắk)');
    content = content.replace('0908.776.889', '0938.667.889');

    // 4. Default prefix and code
    content = content.replace(/HYB-/g, 'PMP-');
    content = content.replace(/HYB-000000/g, 'PMP-000000');
    content = content.replace(/HYB-QUOTE/g, 'PMP-QUOTE');
    content = content.replace(/Báo Giá Hybrid/g, 'Báo Giá Bơm Nước');
    content = content.replace(/allRawHybridQuotes/g, 'allRawPumpQuotes');

    // 5. System type and brand tag
    content = content.replace("system_type: 'HYBRID'", "system_type: 'PUMP'");
    content = content.replace("system_type === 'HYBRID'", "system_type === 'PUMP'");
    content = content.replace("brand_name: 'SUNGO HYBRID'", "brand_name: 'SUNGO SOLAR PUMP'");
    content = content.replace(/RMS HYBRID TECHNOLOGY/g, 'RMS SOLAR PUMP TECHNOLOGY');
    content = content.replace(/BẢNG BÁO GIÁ HỆ THỐNG ĐIỆN MẶT TRỜI HYBRID LƯU TRỮ/g, 'BẢNG BÁO GIÁ HỆ THỐNG BƠM NƯỚC NĂNG LƯỢNG MẶT TRỜI');
    content = content.replace(/HỆ THỐNG DÂN DỤNG CAO CẤP/g, 'SOLAR WATER PUMPING SYSTEM');
    content = content.replace(/Lưu & Xuất Báo Giá Hybrid/g, 'Lưu & Xuất Báo Giá Bơm Nước');

    // 6. Project summary Card 2 & Card 4 for Solar Pump
    content = content.replace(
        '<strong id="pdf-tech-solution" class="text-slate-900 font-black text-xs block mt-1 truncate">HYBRID ATS BACKUP</strong>\n' +
        '                                <span id="pdf-tech-desc" class="text-[10px] text-slate-500 block">Tự động chuyển nguồn 10ms</span>\n' +
        '                                <span class="text-[10px] text-slate-500 block">Không gián đoạn tải ưu tiên</span>',
        '<strong id="pdf-tech-solution" class="text-slate-900 font-black text-xs block mt-1 truncate">SOLAR VFD BIẾN TẦN BƠM</strong>\n' +
        '                                <span id="pdf-tech-desc" class="text-[10px] text-slate-500 block">Khởi động mềm Soft-start</span>\n' +
        '                                <span class="text-[10px] text-slate-500 block">Hoạt động 100% bằng nắng</span>'
    );

    // Card 4: Thay Lithium thành Phao Chống Cạn & Tràn
    content = content.replace(
        '<span class="text-slate-500 text-[9px] font-bold uppercase tracking-wider block">DUNG LƯỢNG LƯU TRỮ</span>\n' +
        '                                    <span class="text-emerald-500 text-xs">🔋</span>\n' +
        '                                </div>\n' +
        '                                <strong id="pdf-bat-capacity" class="text-slate-900 text-xs font-black block mt-1">16.00 kWh Lithium</strong>\n' +
        '                                <span id="pdf-bat-sub1" class="text-[10px] text-slate-500 block">1 Bộ Apess LiFePO4</span>\n' +
        '                                <span class="text-[10px] text-slate-500 block">Chu kỳ sạc/xả 6000 lần</span>',
        '<span class="text-slate-500 text-[9px] font-bold uppercase tracking-wider block">CẢM BIẾN & NGUỒN NƯỚC</span>\n' +
        '                                    <span class="text-blue-500 text-xs">💧</span>\n' +
        '                                </div>\n' +
        '                                <strong id="pdf-bat-capacity" class="text-slate-900 text-xs font-black block mt-1">Phao Chống Cạn & Tràn</strong>\n' +
        '                                <span id="pdf-bat-sub1" class="text-[10px] text-slate-500 block">Tự ngắt bảo vệ motor 24/7</span>\n' +
        '                                <span class="text-[10px] text-slate-500 block">Cột áp đẩy cao chuyên dụng</span>'
    );

    // ROI Box: Chạy dầu Diesel 20 năm vs Bơm Solar SUNGO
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
        'ĐẦU TƯ BƠM NĂNG LƯỢNG MẶT TRỜI SUNGO'
    );

    // 7. Sidebar Inputs for Pump
    const pumpSidebarBlock = `
            <!-- CẤU HÌNH NGUỒN NƯỚC & BƠM -->
            <div class="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-sm space-y-3">
                <div class="flex items-center justify-between border-b border-slate-100 pb-2">
                    <h2 class="font-black text-slate-900 text-xs uppercase tracking-wider flex items-center gap-1.5">
                        <i class="fas fa-sliders-h text-blue-600"></i> Nguồn Nước & Động Cơ Bơm
                    </h2>
                    <span class="text-[10px] bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-md font-bold">1. Thủy Lực</span>
                </div>

                <!-- LOẠI NGUỒN NƯỚC & ĐỊA HÌNH -->
                <div>
                    <label class="block text-[11px] font-bold text-slate-600 mb-1">💧 Mô Hình Nguồn Nước & Địa Hình</label>
                    <select id="water-source-type" class="w-full bg-slate-50 border border-slate-200 text-slate-800 rounded-xl p-2 text-xs font-bold outline-none focus:border-blue-500 cursor-pointer" onchange="window.modSalePump.onWaterSourceChange()">
                        <option value="GIENG_KHOAN" selected>1. Giếng Khoan Sâu (Cột áp 40m - 120m, Bơm Hỏa Tiễn)</option>
                        <option value="SONG_HO">2. Sông / Suối / Hồ / Đập Chứa (Cột áp 10m - 35m, Lưu lượng lớn)</option>
                        <option value="DOI_DOC">3. Đẩy Đồi Dốc Cao / Tưới Béc Tự Động (Cột áp > 60m)</option>
                        <option value="NUOI_TOM">4. Sục Khí / Cấp Thoát Nước Vuông Nuôi Tôm Thủy Sản</option>
                    </select>
                </div>

                <!-- PHƯƠNG ÁN THIẾT BỊ BƠM -->
                <div>
                    <label class="block text-[11px] font-bold text-blue-900 mb-1">🛠️ Phương Án Cung Cấp Thiết Bị</label>
                    <select id="pump-supply-mode" class="w-full bg-blue-50 border border-blue-200 text-blue-900 rounded-xl p-2 text-xs font-bold outline-none focus:border-blue-500 cursor-pointer" onchange="window.modSalePump.calcPumpBOQ()">
                        <option value="INVERTER_ONLY">1. Khách Đã Có Sẵn Motor (Chỉ Biến Tần + Giàn Pin)</option>
                        <option value="FULL_PACKAGE" selected>2. Trọn Gói Thân Bơm Mới (Bơm Inox + Biến Tần + Pin)</option>
                    </select>
                </div>

                <!-- CÔNG SUẤT MOTOR BƠM -->
                <div>
                    <div class="flex justify-between items-center mb-1">
                        <label class="text-[11px] font-bold text-slate-700">⚙️ Công Suất Motor Bơm</label>
                        <span id="pump-hp-badge" class="text-[10px] bg-blue-600 text-white px-2 py-0.5 rounded font-black">7.5 HP (5.5 kW)</span>
                    </div>
                    <select id="motor-hp" class="w-full bg-slate-50 border border-slate-200 text-slate-900 rounded-xl p-2 text-xs font-bold outline-none focus:border-blue-500 cursor-pointer" onchange="window.modSalePump.onMotorChange()">
                        <option value="1">1.0 HP (~0.75 kW - 1P/DC) ➔ Giàn PV: 1.2 kWp (2 Tấm)</option>
                        <option value="2">2.0 HP (~1.5 kW - 1P/3P 220V) ➔ Giàn PV: 2.5 kWp (4 Tấm)</option>
                        <option value="3">3.0 HP (~2.2 kW - 3P 220V/380V) ➔ Giàn PV: 3.7 kWp (6 Tấm)</option>
                        <option value="5.5">5.5 HP (~4.0 kW - 3P 380V) ➔ Giàn PV: 5.6 kWp (9 Tấm)</option>
                        <option value="7.5" selected>7.5 HP (~5.5 kW - 3P 380V) ➔ Giàn PV: 7.4 kWp (12 Tấm)</option>
                        <option value="10">10.0 HP (~7.5 kW - 3P 380V) ➔ Giàn PV: 10.0 kWp (16 Tấm)</option>
                        <option value="15">15.0 HP (~11.0 kW - 3P 380V) ➔ Giàn PV: 15.0 kWp (24 Tấm)</option>
                        <option value="20">20.0 HP (~15.0 kW - 3P 380V) ➔ Giàn PV: 20.0 kWp (32 Tấm)</option>
                        <option value="30">30.0 HP (~22.0 kW - 3P 380V) ➔ Giàn PV: 30.0 kWp (48 Tấm)</option>
                    </select>
                </div>
            </div>

            <!-- THIẾT BỊ KỸ THUẬT & KHUNG GIÁ ĐỠ BƠM -->
            <div class="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-sm space-y-3">
                <div class="flex items-center justify-between border-b border-slate-100 pb-2">
                    <h2 class="font-black text-slate-900 text-xs uppercase tracking-wider flex items-center gap-1.5">
                        <i class="fas fa-solar-panel text-amber-500"></i> Thiết Bị & Khung Giàn
                    </h2>
                    <span class="text-[10px] bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-md font-bold">2. Kỹ Thuật</span>
                </div>

                <div>
                    <label class="block text-[11px] font-bold text-slate-600 mb-1">🏗️ Kiểu Kết Cấu Khung Giàn Pin</label>
                    <select id="roof-type-select" class="w-full bg-slate-50 text-slate-800 border border-slate-200 rounded-xl p-2.5 text-xs font-bold outline-none focus:border-amber-500 cursor-pointer" onchange="window.modSalePump.updatePumpLabor()">
                        <option value="ROOF_KHUNG_DAT" selected>1. Khung Giàn Đất / Bờ Kênh (Nghiêng 12°)</option>
                        <option value="ROOF_KHUNG_CAO">2. Khung Giàn Cao >1.8m (Lối đi / Chòi nghỉ)</option>
                        <option value="ROOF_AP">3. Áp Mái Tôn Nhà Chòi / Nhà Rẫy Sẵn Có</option>
                    </select>
                </div>

                <div>
                    <div class="flex justify-between items-center mb-1">
                        <label class="block text-[11px] font-bold text-slate-600">Số Lượng Tấm Pin PV</label>
                        <span class="text-[11px] font-black text-blue-600" id="display-kwp">7.4 kWp (12 Tấm)</span>
                    </div>
                    <div class="flex items-center gap-2">
                        <input type="number" id="custom-panel-qty" value="12" min="1" max="200" class="w-full bg-slate-50 border border-slate-200 rounded-xl p-2 text-xs font-black text-slate-900 outline-none focus:border-blue-500 text-center" oninput="window.modSalePump.calcPumpBOQ()">
                        <span class="text-xs font-bold text-slate-500">Tấm</span>
                    </div>
                </div>

                <div>
                    <label class="block text-[11px] font-bold text-slate-600 mb-1">☀️ Tấm Pin Mặt Trời (PV Panels)</label>
                    <select id="select-panel" class="w-full bg-slate-50 border border-slate-200 rounded-xl p-2 text-xs outline-none focus:border-amber-500 cursor-pointer" onchange="window.modSalePump.calcPumpBOQ()"></select>
                </div>

                <div>
                    <label class="block text-[11px] font-bold text-slate-600 mb-1">⚡ Biến Tần Bơm (Solar Pump Inverter)</label>
                    <select id="select-inverter" class="w-full bg-slate-50 border border-slate-200 rounded-xl p-2 text-xs font-bold text-slate-900 outline-none focus:border-amber-500 cursor-pointer" onchange="window.modSalePump.calcPumpBOQ()"></select>
                </div>

                <!-- Hidden inputs for compatibility -->
                <div class="hidden" style="display:none !important;">
                    <input type="number" id="kwp" value="7.4">
                    <select id="select-battery"></select>
                    <input type="number" id="bat-qty" value="0">
                </div>
            </div>`;

    // Replace ONLY the hidden dummy technical div in hybrid with real Pump technical inputs
    content = content.replace(
        /<!-- CÁC THÔNG SỐ KỸ THUẬT CŨ ĐƯỢC ẨN AN TOÀN ĐỂ KHÔNG PHÁ VỠ HÀM JS -->\s*<div class="hidden" style="display:none !important;">[\s\S]*?<\/div>/,
        pumpSidebarBlock.trim()
    );

    // 8. Warranty Card notes for Solar Pump
    const pumpWarrantyNotes = `
                            <div id="pdf-quote-notes" class="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-0.5 text-[9px] text-slate-700 leading-tight">
                                <p>1. Tấm pin mặt trời: 12 năm vật lý, 30 năm hiệu suất trên 80%.</p>
                                <p>2. Biến tần Solar VFD: 03 năm chính hãng (Bảo vệ chống kẹt/chống sét).</p>
                                <p>3. Thân bơm Inox & Cảm biến phao điện: 02 năm đổi mới.</p>
                                <p>4. Tủ điện ngoài trời IP65 & hệ thống an toàn: 02 năm trọn gói.</p>
                            </div>`;
    content = content.replace(/<div id="pdf-quote-notes"[\s\S]*?<\/div>/, pumpWarrantyNotes.trim());

    // 9. Update calculation logic in JS object
    const pumpLaborFn = `
    HP_PRESETS: {
        '1':   { kw: 0.75, panels: 2,  invDesc: 'Biến tần bơm chuyên dụng 1.5kW 1P/DC MPPT', pumpDesc: 'Bơm hỏa tiễn / Bơm nổi 1.0 HP (0.75 kW)' },
        '2':   { kw: 1.5,  panels: 4,  invDesc: 'Biến tần bơm chuyên dụng 2.2kW 1P/3P 220V MPPT', pumpDesc: 'Bơm hỏa tiễn / Bơm ly tâm 2.0 HP (1.5 kW)' },
        '3':   { kw: 2.2,  panels: 6,  invDesc: 'Biến tần bơm chuyên dụng 3.7kW 3P 220V/380V MPPT', pumpDesc: 'Bơm hỏa tiễn / Bơm ly tâm 3.0 HP (2.2 kW)' },
        '5.5': { kw: 4.0,  panels: 9,  invDesc: 'Biến tần bơm chuyên dụng 5.5kW 3P 380V MPPT', pumpDesc: 'Bơm hỏa tiễn / Bơm ly tâm 5.5 HP (4.0 kW)' },
        '7.5': { kw: 5.5,  panels: 12, invDesc: 'Biến tần bơm chuyên dụng 7.5kW 3P 380V MPPT', pumpDesc: 'Bơm hỏa tiễn / Bơm ly tâm 7.5 HP (5.5 kW)' },
        '10':  { kw: 7.5,  panels: 16, invDesc: 'Biến tần bơm chuyên dụng 11kW 3P 380V MPPT', pumpDesc: 'Bơm hỏa tiễn / Bơm ly tâm 10.0 HP (7.5 kW)' },
        '15':  { kw: 11.0, panels: 24, invDesc: 'Biến tần bơm chuyên dụng 15kW 3P 380V MPPT', pumpDesc: 'Bơm hỏa tiễn / Bơm ly tâm 15.0 HP (11.0 kW)' },
        '20':  { kw: 15.0, panels: 32, invDesc: 'Biến tần bơm chuyên dụng 22kW 3P 380V MPPT', pumpDesc: 'Bơm hỏa tiễn / Bơm ly tâm 20.0 HP (15.0 kW)' },
        '30':  { kw: 22.0, panels: 48, invDesc: 'Biến tần bơm chuyên dụng 30kW 3P 380V MPPT', pumpDesc: 'Bơm hỏa tiễn / Bơm ly tâm 30.0 HP (22.0 kW)' }
    },

    onWaterSourceChange: () => {
        const srcType = document.getElementById('water-source-type')?.value;
        const dispEl = document.getElementById('pdf-bat-sub1');
        if (dispEl) {
            if (srcType === 'GIENG_KHOAN') dispEl.innerText = 'Giếng Khoan Sâu (Cột áp 40-120m)';
            else if (srcType === 'SONG_HO') dispEl.innerText = 'Sông / Suối / Hồ (Lưu lượng lớn)';
            else if (srcType === 'DOI_DOC') dispEl.innerText = 'Đẩy Đồi Dốc Cao / Tưới Béc';
            else if (srcType === 'NUOI_TOM') dispEl.innerText = 'Sục Khí / Cấp Nước Vuông Tôm';
        }
        window.modSalePump.calcPumpBOQ();
    },

    onMotorChange: () => {
        const hpKey = document.getElementById('motor-hp')?.value || '7.5';
        const preset = window.modSalePump.HP_PRESETS[hpKey] || { kw: 5.5, panels: 12 };
        const badge = document.getElementById('pump-hp-badge');
        if (badge) badge.innerText = \`\${hpKey} HP (\${preset.kw} kW)\`;
        const pQty = document.getElementById('custom-panel-qty');
        if (pQty) pQty.value = preset.panels;
        window.modSalePump.updatePumpLabor();
    },

    updatePumpLabor: () => {
        const roofType = document.getElementById('roof-type-select')?.value || 'ROOF_KHUNG_DAT';
        const panelCount = parseInt(document.getElementById('custom-panel-qty')?.value) || 12;
        const totalWp = panelCount * 620;

        let baseLaborPrice = 450;
        let frameCost = 2500000;
        let frameName = "Thi công khung giàn đất mạ kẽm nghiêng 12° & đổ chân trụ bê tông";
        let transportCost = 2000000;

        if (roofType === 'ROOF_KHUNG_CAO') {
            baseLaborPrice = 600; 
            frameCost = 6500000; 
            frameName = "Hàn giàn khung sắt hộp cao >1.8m chịu bão & kết cấu xà gồ vững chắc"; 
            transportCost = 3000000;
        } else if (roofType === 'ROOF_AP') {
            frameCost = 1500000;
            frameName = "Bộ chân Z nhôm áp mái tôn nhà chòi / nhà rẫy sẵn có";
        }

        window.modSalePump.laborItems = [
            { id: 'L1', name: 'Nhân công lắp giàn pin PV & kéo dây cáp DC ngoài trời', unit: 'Wp', qty: totalWp, price: baseLaborPrice, wholesale: baseLaborPrice },
            { id: 'L2', name: frameName, unit: 'Trọn gói', qty: 1, price: frameCost, wholesale: frameCost },
            { id: 'L3', name: 'Đấu nối tủ biến tần bơm, cài đặt Soft-start chống búa nước & phao thông minh', unit: 'Bộ', qty: 1, price: 1800000, wholesale: 1800000 },
            { id: 'L4', name: 'Đóng cọc đồng & thi công hệ thống tiếp địa an toàn chống sét', unit: 'Bộ', qty: 1, price: 1200000, wholesale: 1200000 },
            { id: 'L5', name: 'Vận chuyển trọn gói thiết bị & vật tư đến tận trang trại/vườn', unit: 'Chuyến', qty: 1, price: transportCost, wholesale: transportCost }
        ];
        window.modSalePump.renderLaborTable();
        window.modSalePump.calcPumpBOQ();
    },
    updateHybridLabor: function() { return window.modSalePump.updatePumpLabor(); },
`;

    const pumpCalcBOQ = `
    calcPumpBOQ: () => {
        const dbP = window.modSalePump.dbProducts;
        const panelQty = parseInt(document.getElementById('custom-panel-qty')?.value) || 12;
        const hpKey = document.getElementById('motor-hp')?.value || '7.5';
        const hp = parseFloat(hpKey) || 7.5;
        const supplyMode = document.getElementById('pump-supply-mode')?.value || 'FULL_PACKAGE';
        const srcType = document.getElementById('water-source-type')?.value || 'GIENG_KHOAN';

        const panelSku = document.getElementById('select-panel')?.value;
        const invSku = document.getElementById('select-inverter')?.value;

        const panel = dbP.find(p => p.sku === panelSku) || dbP.find(p => p.sku === 'SP0266') || dbP[0];
        const inv = dbP.find(p => p.sku === invSku) || dbP.find(p => (p.category || '').toLowerCase().includes('bơm') || (p.product_name || '').toLowerCase().includes('bơm')) || dbP[1];
        
        const box = dbP.find(p => p.sku === 'BOX-PMP-01' || p.sku === 'SP0123') || { sku: 'BOX-PMP-01', product_name: 'Tủ điện điều khiển bơm ngoài trời chống sét SPD & Relay', unit: 'Bộ', wholesale_price: 2200000, retail_price: 2850000, description: 'Tủ điện ngoài trời kín nước IP65 tích hợp chống sét SPD & MCB.' };
        const floatSensor = dbP.find(p => p.sku === 'SNS-FLOAT-01') || { sku: 'SNS-FLOAT-01', product_name: 'Bộ cảm biến phao thông minh chống cạn đáy giếng & ngắt bồn đầy', unit: 'Bộ', wholesale_price: 650000, retail_price: 950000, description: 'Cảm biến chống cạn đáy giếng & ngắt bồn nước tràn, tự động hóa 100%.' };
        const waterCable = dbP.find(p => p.sku === 'CBL-WATER-3X4') || { sku: 'CBL-WATER-3X4', product_name: 'Cáp điện cao su 3 pha chuyên dụng ngâm nước giếng khoan', unit: 'Mét', wholesale_price: 45000, retail_price: 58000, description: 'Cáp điện bọc cao su chống nước chuyên dụng ngâm sâu dưới giếng khoan.' };
        const steelRope = dbP.find(p => p.sku === 'ROP-SS304-4MM') || { sku: 'ROP-SS304-4MM', product_name: 'Dây cáp Inox 304 treo giữ bơm chìm chống đứt kèm khóa cáp', unit: 'Mét', wholesale_price: 22000, retail_price: 28000, description: 'Cáp thép Inox 304 treo giữ bơm chìm chống đứt rơi kèm khóa siết Inox.' };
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
        
        const preset = window.modSalePump.HP_PRESETS[hpKey] || { kw: (hp * 0.746).toFixed(1) };
        const techSolEl = document.getElementById('pdf-tech-solution');
        if (techSolEl) techSolEl.innerText = \`SOLAR PUMP \${hp} HP (\${preset.kw} kW)\`;

        // Ước tính lưu lượng nước thực tế theo công suất và nguồn nước
        let flowMin = Math.round(hp * 16);
        let flowMax = Math.round(hp * 22);
        if (srcType === 'SONG_HO') {
            flowMin = Math.round(hp * 25);
            flowMax = Math.round(hp * 35);
        } else if (srcType === 'DOI_DOC') {
            flowMin = Math.round(hp * 12);
            flowMax = Math.round(hp * 18);
        }
        const estEl = document.getElementById('pdf-kwp-est');
        if (estEl) estEl.innerText = \`Lưu lượng: ~\${flowMin} - \${flowMax} m³/ngày\`;

        const dcMeters = Math.ceil(panelQty * 3.5);
        const batZQty = Math.ceil(panelQty * 2.2);
        const midQty = panelQty * 2;
        const endQty = 4;
        const mc4Pairs = Math.max(3, Math.ceil(panelQty / 4) + 1);

        const getCost = window.modSalePump.getProductCostPrice;

        let items = [
            { 
                categoryKey: 'PANEL',
                sku: panel.sku, 
                product_name: panel.product_name, 
                unit: panel.unit || 'Tấm', 
                quantity: panelQty, 
                wholesale_price: getCost(panel, panel.retail_price), 
                unit_price: parseFloat(panel.retail_price || 0),
                image_url: window.modSalePump.getProductImage(panel, 'PANEL'),
                description: window.modSalePump.getProductShortDesc(panel, 'PANEL')
            },
            { 
                categoryKey: 'INVERTER',
                sku: inv.sku, 
                product_name: inv.product_name, 
                unit: inv.unit || 'Bộ', 
                quantity: 1, 
                wholesale_price: getCost(inv, inv.retail_price), 
                unit_price: parseFloat(inv.retail_price || 0),
                image_url: window.modSalePump.getProductImage(inv, 'INVERTER'),
                description: window.modSalePump.getProductShortDesc(inv, 'INVERTER')
            }
        ];

        // Nếu chọn cung cấp trọn gói cả Thân Bơm Mới
        if (supplyMode === 'FULL_PACKAGE') {
            const pumpPrice = Math.round(hp * 1800000 + 3500000);
            const pumpWs = Math.round(pumpPrice * 0.85);
            items.push({
                categoryKey: 'PUMP',
                sku: 'PUMP-HP-' + hp,
                product_name: \`Thân Bơm Nước Chuyên Dụng \${hp} HP (\${preset.kw} kW) - Toàn Thân Inox 304\`,
                unit: 'Bộ',
                quantity: 1,
                wholesale_price: pumpWs,
                unit_price: pumpPrice,
                image_url: 'https://images.unsplash.com/photo-1581092160607-ee22621dd758?w=100&auto=format&fit=crop&q=60',
                description: 'Thân bơm Inox 304 cao cấp, cánh bơm chịu cát mài mòn, bạc đạn gốm chịu nhiệt ngâm sâu.'
            });
        }

        // Tủ điện & Cảm biến phao
        items.push(
            { 
                categoryKey: 'BOX',
                sku: box.sku, 
                product_name: box.product_name, 
                unit: box.unit || 'Bộ', 
                quantity: 1, 
                wholesale_price: getCost(box, box.retail_price), 
                unit_price: parseFloat(box.retail_price || 0),
                image_url: window.modSalePump.getProductImage(box, 'BOX'),
                description: window.modSalePump.getProductShortDesc(box, 'BOX')
            },
            { 
                categoryKey: 'FLOAT',
                sku: floatSensor.sku, 
                product_name: floatSensor.product_name, 
                unit: floatSensor.unit || 'Bộ', 
                quantity: 1, 
                wholesale_price: getCost(floatSensor, floatSensor.retail_price || 950000), 
                unit_price: parseFloat(floatSensor.retail_price || 950000),
                image_url: 'https://images.unsplash.com/photo-1581092160607-ee22621dd758?w=100&auto=format&fit=crop&q=60',
                description: window.modSalePump.getProductShortDesc(floatSensor, 'FLOAT')
            }
        );

        // Cáp ngâm nước & dây treo Inox
        if (srcType === 'GIENG_KHOAN' || srcType === 'DOI_DOC') {
            const cableLen = Math.min(60, Math.max(30, Math.round(hp * 5)));
            items.push(
                { 
                    categoryKey: 'WATER_CABLE',
                    sku: waterCable.sku, 
                    product_name: waterCable.product_name, 
                    unit: waterCable.unit || 'Mét', 
                    quantity: cableLen, 
                    wholesale_price: getCost(waterCable, waterCable.retail_price || 58000), 
                    unit_price: parseFloat(waterCable.retail_price || 58000),
                    image_url: 'https://images.unsplash.com/photo-1558494949-ef010cbdcc31?w=100&auto=format&fit=crop&q=60',
                    description: window.modSalePump.getProductShortDesc(waterCable, 'WATER_CABLE')
                },
                { 
                    categoryKey: 'STEEL_ROPE',
                    sku: steelRope.sku, 
                    product_name: steelRope.product_name, 
                    unit: steelRope.unit || 'Mét', 
                    quantity: cableLen, 
                    wholesale_price: getCost(steelRope, steelRope.retail_price || 28000), 
                    unit_price: parseFloat(steelRope.retail_price || 28000),
                    image_url: 'https://images.unsplash.com/photo-1558494949-ef010cbdcc31?w=100&auto=format&fit=crop&q=60',
                    description: window.modSalePump.getProductShortDesc(steelRope, 'STEEL_ROPE')
                }
            );
        }

        // Vật tư đấu nối
        items.push(
            { 
                categoryKey: 'DC_RED',
                sku: dcRed.sku, 
                product_name: dcRed.product_name, 
                unit: dcRed.unit || 'Mét', 
                quantity: dcMeters, 
                wholesale_price: getCost(dcRed, dcRed.retail_price), 
                unit_price: parseFloat(dcRed.retail_price || 0),
                image_url: window.modSalePump.getProductImage(dcRed, 'DC_CABLE'),
                description: window.modSalePump.getProductShortDesc(dcRed, 'DC_CABLE')
            },
            { 
                categoryKey: 'DC_BLACK',
                sku: dcBlack.sku, 
                product_name: dcBlack.product_name, 
                unit: dcBlack.unit || 'Mét', 
                quantity: dcMeters, 
                wholesale_price: getCost(dcBlack, dcBlack.retail_price), 
                unit_price: parseFloat(dcBlack.retail_price || 0),
                image_url: window.modSalePump.getProductImage(dcBlack, 'DC_CABLE'),
                description: window.modSalePump.getProductShortDesc(dcBlack, 'DC_CABLE')
            },
            { 
                categoryKey: 'BAT_Z',
                sku: batZ.sku, 
                product_name: batZ.product_name, 
                unit: batZ.unit || 'Cái', 
                quantity: batZQty, 
                wholesale_price: getCost(batZ, batZ.retail_price), 
                unit_price: parseFloat(batZ.retail_price || 0),
                image_url: window.modSalePump.getProductImage(batZ, 'ACCESSORY'),
                description: window.modSalePump.getProductShortDesc(batZ, 'ACCESSORY')
            },
            { 
                categoryKey: 'CLAMP_MID',
                sku: midClamp.sku, 
                product_name: midClamp.product_name, 
                unit: midClamp.unit || 'Bộ', 
                quantity: midQty, 
                wholesale_price: getCost(midClamp, midClamp.retail_price), 
                unit_price: parseFloat(midClamp.retail_price || 0),
                image_url: window.modSalePump.getProductImage(midClamp, 'ACCESSORY'),
                description: window.modSalePump.getProductShortDesc(midClamp, 'ACCESSORY')
            },
            { 
                categoryKey: 'CLAMP_END',
                sku: endClamp.sku, 
                product_name: endClamp.product_name, 
                unit: endClamp.unit || 'Bộ', 
                quantity: endQty, 
                wholesale_price: getCost(endClamp, endClamp.retail_price), 
                unit_price: parseFloat(endClamp.retail_price || 0),
                image_url: window.modSalePump.getProductImage(endClamp, 'ACCESSORY'),
                description: window.modSalePump.getProductShortDesc(endClamp, 'ACCESSORY')
            },
            { 
                categoryKey: 'MC4',
                sku: mc4.sku, 
                product_name: mc4.product_name, 
                unit: mc4.unit || 'bộ', 
                quantity: mc4Pairs, 
                wholesale_price: getCost(mc4, mc4.retail_price), 
                unit_price: parseFloat(mc4.retail_price || 0),
                image_url: window.modSalePump.getProductImage(mc4, 'ACCESSORY'),
                description: window.modSalePump.getProductShortDesc(mc4, 'ACCESSORY')
            }
        );

        window.modSalePump.currentCalculatedItems = window.modSalePump.sortQuotationItems(items);
        window.modSalePump.renderBOQTable();
        window.modSalePump.recalculateTotals();
    },
    calcBOQ: function() { return window.modSalePump.calcPumpBOQ(); },
`;

    // Replace updateHybridLabor only
    content = content.replace(
        /updateHybridLabor:\s*\(\)\s*=>\s*\{[\s\S]*?calcBOQ\(\);\s*\},/,
        pumpLaborFn.trim()
    );

    // Replace calcBOQ only
    content = content.replace(
        /calcBOQ:\s*\(\)\s*=>\s*\{[\s\S]*?renderBOQTable\(\);\s*window\.modSalePump\.recalculateTotals\(\);\s*\},/,
        pumpCalcBOQ.trim()
    );

    // Replace sortQuotationItems for Solar Pump priority
    const pumpSortItems = `
    sortQuotationItems: (items) => {
        const priorityOrder = {
            'PANEL': 1,
            'INVERTER': 2,
            'PUMP': 3,
            'BOX': 4,
            'FLOAT': 5,
            'WATER_CABLE': 6,
            'STEEL_ROPE': 7,
            'DC_RED': 8,
            'DC_BLACK': 9,
            'BAT_Z': 10,
            'CLAMP_MID': 11,
            'CLAMP_END': 12,
            'MC4': 13
        };

        const getItemRank = (item) => {
            if (item.categoryKey && priorityOrder[item.categoryKey]) {
                return priorityOrder[item.categoryKey];
            }
            const sku = (item.sku || '').toUpperCase();
            const name = (item.product_name || '').toLowerCase();
            if (sku === 'SP0266' || sku.startsWith('PAN-') || name.startsWith('tấm pin') || name.includes('jinko')) return 1;
            if (sku.startsWith('INV-') || name.includes('inverter') || name.includes('biến tần')) return 2;
            if (sku.startsWith('PUMP-') || name.includes('thân bơm') || name.includes('hỏa tiễn') || name.includes('motor')) return 3;
            if (sku.startsWith('BOX-') || name.includes('tủ điện')) return 4;
            if (sku.startsWith('SNS-') || name.includes('phao') || name.includes('cảm biến')) return 5;
            if (sku.startsWith('CBL-WATER') || name.includes('ngâm nước') || name.includes('cáp điện cao su')) return 6;
            if (sku.startsWith('ROP-') || name.includes('cáp inox') || name.includes('dây cáp inox')) return 7;
            if (sku === 'SP0361' || (name.includes('dây dc') && name.includes('đỏ'))) return 8;
            if (sku === 'SP0362' || (name.includes('dây dc') && name.includes('đen'))) return 9;
            if (sku === 'SP0385' || name.includes('bát z')) return 10;
            if (sku === 'PG' || name.includes('kẹp giữa')) return 11;
            if (sku === 'PC' || sku === 'PC35' || name.includes('kẹp biên')) return 12;
            if (sku === 'SP0033' || name.includes('mc4')) return 13;
            return 99;
        };

        return items.slice().sort((a, b) => {
            const rankA = getItemRank(a);
            const rankB = getItemRank(b);
            if (rankA !== rankB) return rankA - rankB;
            const totalA = (a.quantity || 1) * (a.unit_price || 0);
            const totalB = (b.quantity || 1) * (b.unit_price || 0);
            return totalB - totalA;
        });
    },
`;

    content = content.replace(
        /sortQuotationItems:\s*\(items\)\s*=>\s*\{[\s\S]*?return items\.slice\(\)\.sort[\s\S]*?return totalB - totalA;\s*\}\);\s*\},/,
        pumpSortItems.trim()
    );

    // Set P1_LIMIT = 7 so Page 1 takes 7 main items and Page 2 takes 6 items + labor
    content = content.replace('const P1_LIMIT = 5;', 'const P1_LIMIT = 7;');

    // Financial calculations for Diesel vs Solar Pump
    const pumpFinCalc = `
        const hpVal = parseFloat(document.getElementById('motor-hp')?.value) || 7.5;
        const monthlyFuelEstimate = Math.round(hpVal * 600000 + 1000000); // 4.5 - 5.5 triệu/tháng
        const dieselCost20Y = monthlyFuelEstimate * 12 * 20;
        const diffSavings = Math.max(0, dieselCost20Y - finalTotal);
        const paybackYears = (finalTotal / (monthlyFuelEstimate * 12)).toFixed(1);
        const roeEst = Math.min(65, Math.round(((monthlyFuelEstimate * 12) / Math.max(1, finalTotal)) * 100));

        const cBank = document.getElementById('calc-bank-20y'); if (cBank) cBank.innerText = fmt(dieselCost20Y);
        const cSolar = document.getElementById('calc-solar-20y'); if (cSolar) cSolar.innerText = fmt(finalTotal);
        const cDiff = document.getElementById('calc-diff-note'); if (cDiff) cDiff.innerText = \`👉 Tiết kiệm dầu trọn đời: +\${fmt(diffSavings)}\`;
        const cPay = document.getElementById('calc-payback'); if (cPay) cPay.innerText = \`\${paybackYears} năm\`;
        const cRoe = document.getElementById('calc-roe'); if (cRoe) cRoe.innerText = \`\${roeEst}%/năm\`;
        const cNpv = document.getElementById('calc-npv'); if (cNpv) cNpv.innerText = \`\${(diffSavings / 1000000).toFixed(1)} Tr VNĐ\`;
`;

    content = content.replace(
        /const fin = window\.modSaleHybrid\.computeFinancials[\s\S]*?document\.getElementById\('calc-npv'\)\.innerText = `\$\{\(fin\.npvAmount \/ 1000000\)\.toFixed\(1\)\} Tr VNĐ`;/,
        pumpFinCalc.trim()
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

    // In renderSelects: don't crash on select-battery
    content = content.replace(
        "const batList = batteries.length > 0 ? batteries : dbP.slice(10, 15);",
        "const batEl = document.getElementById('select-battery'); if (!batEl) return window.modSalePump.updatePumpLabor();\n        const batList = batteries.length > 0 ? batteries : dbP.slice(10, 15);"
    );

    // Remove battery update in recalculateTotals
    content = content.replace(
        /const batItem = window\.modSaleHybrid\.currentCalculatedItems\.find[\s\S]*?if \(batSub\) batSub\.innerText = `\$\{bQty\} Bộ \$\{batItem\.product_name\.split\(' '\)\[0\] \|\| 'Lithium'\} LiFePO4`;\s*\}/,
        '// Solar Pump has no battery'
    );

    // Save to public/modules/sale-boq-pump.html
    const outPath = path.join(__dirname, '../public/modules/sale-boq-pump.html');
    fs.writeFileSync(outPath, content, 'utf8');
    console.log(`✅ Created ${outPath} (${content.length} bytes)`);
}

buildPumpModule();
