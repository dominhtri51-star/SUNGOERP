/**
 * SUNGO SHOP WEB — TRUNG TÂM BÁO GIÁ, TÍNH CÔNG SUẤT, COMBO & BÁO GIÁ PDF AI (A4)
 * Đồng bộ 100% logic & API với ứng dụng di động SUNGO Shop v2.1.0 (iOS & Android):
 *  - Kết hợp Cách 2 (Ưu tiên Mẫu Combo BOQ chuẩn trên ERP) + Cách 1 (Thiết bị chủ lực theo dải kW)
 *  - Chống cộng dồn trùng lặp giỏ hàng khi chọn gói cài sẵn (hỏi Đặt riêng gói mới / Gộp thêm)
 *  - Báo giá PDF AI đa phong cách (8 bố cục × 10 bảng màu), chèn ảnh khảo sát & mô tả phương án
 *  - Bảo mật tuyệt đối giá sỉ Đại lý (chỉ tính báo giá khách từ retail_price × hệ số điều chỉnh)
 */
(function () {
    'use strict';

    const BRAND_STORAGE_KEY = 'sungo_shop_web_dealer_brand_v1';
    const SAVED_COMBOS_PREFIX = 'sungo_shop_saved_combos_v1_';

    function savedCombosStorageKey() {
        const cid = window.STATE && window.STATE.customer && window.STATE.customer.id;
        return SAVED_COMBOS_PREFIX + (cid ? String(cid) : 'guest');
    }

    const ARCHETYPES = [
        { id: 'executive-split', name: 'Doanh Nghiệp Hiện Đại', desc: 'Header đối xứng 2 cột, dải màu đỉnh trang & tiêu đề viền dọc' },
        { id: 'banner-hero', name: 'Tập Đoàn Năng Lượng', desc: 'Banner thương hiệu tràn viền sang trọng, nổi bật gói giải pháp' },
        { id: 'minimal-swiss', name: 'Kiến Trúc Tối Giản Bắc Âu', desc: 'Bố cục thoáng sạch, đường kẻ thanh mảnh tinh tế' },
        { id: 'sidebar-accent', name: 'Studio Kỹ Sư Solar', desc: 'Thanh màu dọc chạy suốt mép trái trang A4 chuyên nghiệp' },
        { id: 'industrial-grid', name: 'Hồ Sơ Kỹ Thuật Cơ Điện M&E', desc: 'Đóng khung chuẩn bản vẽ kỹ thuật M&E, lưới bảng rõ ràng' },
        { id: 'luxury-villa', name: 'Biệt Thự Cao Cấp Đối Xứng', desc: 'Tiêu đề căn giữa trang trọng, hoa văn tinh tế cho biệt thự' },
        { id: 'classic-contract', name: 'Hồ Sơ Dự Thầu Truyền Thống', desc: 'Phông chữ Serif trang trọng, khung viền đôi chuẩn hợp đồng' },
        { id: 'compact-pro', name: 'Báo Giá Tinh Gọn 1 Trang', desc: 'Cô đọng toàn bộ thông số & bảng thiết bị gọn trên 1 mặt A4' }
    ];

    const PALETTES = [
        { id: 'emerald-solar', name: 'Xanh Năng Lượng', primary: '#059669', primaryDark: '#064e3b', primarySoft: '#ecfdf5', accent: '#d97706', accentSoft: '#fffbeb', accentBorder: '#fde68a', accentText: '#78350f' },
        { id: 'navy-executive', name: 'Xanh Hải Quân', primary: '#1d4ed8', primaryDark: '#1e3a8a', primarySoft: '#eff6ff', accent: '#0284c7', accentSoft: '#f0f9ff', accentBorder: '#bae6fd', accentText: '#0c4a6e' },
        { id: 'teal-ocean', name: 'Xanh Ngọc Biển', primary: '#0d9488', primaryDark: '#134e4a', primarySoft: '#f0fdfa', accent: '#0f766e', accentSoft: '#f0fdfa', accentBorder: '#99f6e4', accentText: '#115e59' },
        { id: 'sungo-gold', name: 'Vàng Hoàng Kim', primary: '#d97706', primaryDark: '#0f172a', primarySoft: '#fffbeb', accent: '#f59e0b', accentSoft: '#fef3c7', accentBorder: '#fcd34d', accentText: '#78350f' },
        { id: 'slate-obsidian', name: 'Đen Than Chì', primary: '#334155', primaryDark: '#0f172a', primarySoft: '#f1f5f9', accent: '#ca8a04', accentSoft: '#fefce8', accentBorder: '#fef08a', accentText: '#713f12' },
        { id: 'indigo-tech', name: 'Xanh Công Nghệ', primary: '#4338ca', primaryDark: '#312e81', primarySoft: '#eef2ff', accent: '#6366f1', accentSoft: '#f5f3ff', accentBorder: '#c7d2fe', accentText: '#312e81' },
        { id: 'amber-bronze', name: 'Đồng Hoàng Gia', primary: '#b45309', primaryDark: '#78350f', primarySoft: '#fffbeb', accent: '#92400e', accentSoft: '#fef3c7', accentBorder: '#fcd34d', accentText: '#78350f' },
        { id: 'burgundy-trust', name: 'Đỏ Đô Doanh Nghiệp', primary: '#be123c', primaryDark: '#881337', primarySoft: '#fff1f2', accent: '#9f1239', accentSoft: '#fff1f2', accentBorder: '#fecdd3', accentText: '#881337' },
        { id: 'cobalt-cyan', name: 'Xanh Điện Tử M&E', primary: '#0369a1', primaryDark: '#0c4a6e', primarySoft: '#e0f2fe', accent: '#0891b2', accentSoft: '#ecfeff', accentBorder: '#a5f3fc', accentText: '#164e63' },
        { id: 'graphite-orange', name: 'Xám Titan & Cam Nắng', primary: '#ea580c', primaryDark: '#18181b', primarySoft: '#fff7ed', accent: '#c2410c', accentSoft: '#fff7ed', accentBorder: '#fed7aa', accentText: '#7c2d12' }
    ];

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function fmtVND(n) {
        return new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0)) + ' ₫';
    }

    function fmtCompact(n) {
        const v = Number(n) || 0;
        if (v >= 1_000_000_000) return (v / 1_000_000_000).toFixed(2).replace(/\.?0+$/, '') + ' tỷ';
        if (v >= 1_000_000) return (v / 1_000_000).toFixed(1).replace(/\.0$/, '') + ' tr';
        if (v >= 1_000) return Math.round(v / 1_000) + 'k';
        return fmtVND(v);
    }

    function foldText(s) {
        return String(s || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/đ/g, 'd')
            .replace(/Đ/g, 'D')
            .toLowerCase();
    }

    function extractWatt(str) {
        const m = foldText(str).match(/(\d{3})\s*w(?:p)?\b/);
        const w = m ? Number(m[1]) : 585;
        return w >= 350 && w <= 850 ? w : 585;
    }

    function extractInvKw(str) {
        const m = foldText(str).match(/(\d+(?:[.,]\d+)?)\s*kw(?!h)\b/);
        const kw = m ? parseFloat(m[1].replace(',', '.')) : 6;
        return kw >= 1.5 && kw <= 150 ? kw : 6;
    }

    function extractBatKwh(str) {
        const txt = foldText(str);
        const mKwh = txt.match(/(\d+(?:[.,]\d+)?)\s*kwh\b/);
        if (mKwh) {
            const v = parseFloat(mKwh[1].replace(',', '.'));
            if (v >= 2 && v <= 120) return v;
        }
        const mAh = txt.match(/(\d{2,3})\s*ah\b/);
        if (mAh) {
            const ah = Number(mAh[1]);
            if (ah >= 280) return Number(((ah * 51.2) / 1000).toFixed(2));
            if (ah >= 180) return 10.24;
            return 5.12;
        }
        return 5.12;
    }

    function getAuthHeaders() {
        const h = { 'Accept': 'application/json', 'Content-Type': 'application/json' };
        const tok = (window.STATE && window.STATE.token) || localStorage.getItem('sungo_portal_token');
        if (tok) h['Authorization'] = 'Bearer ' + tok;
        return h;
    }

    function loadSavedBrand() {
        const cust = (window.STATE && window.STATE.customer) || {};
        let parsed = {};
        try {
            parsed = JSON.parse(localStorage.getItem(BRAND_STORAGE_KEY) || '{}') || {};
        } catch (_) {}
        return {
            shopName: parsed.shopName || cust.full_name || '',
            phone: parsed.phone || cust.phone || '',
            address: parsed.address || cust.address || ''
        };
    }

    function saveBrand(b) {
        try {
            localStorage.setItem(BRAND_STORAGE_KEY, JSON.stringify(b));
        } catch (_) {}
    }

    function pickLocalStyle(excludeArch, excludePal) {
        const aPool = ARCHETYPES.filter(a => a.id !== excludeArch);
        const arch = aPool[Math.floor(Math.random() * aPool.length)] || ARCHETYPES[0];
        const pPool = PALETTES.filter(p => p.id !== excludePal);
        const pal = pPool[Math.floor(Math.random() * pPool.length)] || PALETTES[0];
        let fontId = 'clean-system';
        let tableVariant = 'striped';
        if (arch.id === 'classic-contract') { fontId = 'classic-serif'; tableVariant = 'full-grid'; }
        else if (arch.id === 'industrial-grid') { fontId = 'tech-grotesk'; tableVariant = 'full-grid'; }
        else if (arch.id === 'luxury-villa') { fontId = 'editorial-mix'; tableVariant = 'clean-line'; }
        else if (arch.id === 'minimal-swiss') { fontId = 'modern-sans'; tableVariant = 'clean-line'; }
        else if (arch.id === 'banner-hero') { tableVariant = 'soft-cards'; }
        return {
            archetype: arch.id,
            archetypeName: arch.name,
            archetypeDesc: arch.desc,
            paletteId: pal.id,
            paletteName: pal.name,
            palette: pal,
            fontId,
            tableVariant,
            styleLabel: `${arch.name} • ${pal.name}`
        };
    }

    const Studio = {
        isOpen: false,
        activeView: 'hub', // 'hub' | 'calculator' | 'combos' | 'pdf'
        brand: loadSavedBrand(),

        // Combos state
        combos: [],
        comboFilter: 'ALL',
        combosLoaded: false,

        // Calculator state
        calc: {
            monthlyBill: 3500000,
            systemMode: 'HYBRID', // 'HYBRID' | 'ON_GRID'
            phaseMode: '1P',      // '1P' | '3P'
            dayRatio: 0.5,
            mode: 'auto',         // 'auto' | 'equipment'
            loading: false,
            source: 'ERP_STRATEGY',
            matchedCombo: null,
            nearbyCombos: [],
            sizing: null,
            items: [],
            alternatives: {},
            hasManualEdits: false,
            swapIdx: null,
            swapSearchResults: []
        },

        // PDF Builder state
        pdf: {
            quoteCode: '',
            projectTitle: 'Hệ Thống Điện Năng Lượng Mặt Trời',
            clientName: '',
            clientPhone: '',
            clientAddress: '',
            items: [],
            priceAdjPct: 0,
            installFee: 3500000,
            vatPct: 0,
            introText: 'Kính gửi Quý Chủ đầu tư, chúng tôi trân trọng gửi tới Quý khách phương án kỹ thuật & bảng dự toán hệ thống Điện Mặt Trời đồng bộ hiệu suất cao.',
            customDescription: '',
            notes: '• Thiết bị mới 100%, chính hãng, kích hoạt bảo hành điện tử theo số Serial nhà sản xuất.\n• Hỗ trợ theo dõi sản lượng điện trực tiếp 24/7 qua điện thoại.',
            photos: [], // [{ id, uri, caption }]
            showProductImages: true,
            techHighlights: null,
            style: pickLocalStyle(),
            switchingStyle: false,
            showEditPanel: false,
            showDescModal: false,
            showPickerModal: false,
            pickerResults: []
        },

        // Confirm Cart Replace vs Merge Dialog state
        pendingCartPackage: null, // { title, items: [{ product_id, sku, product_name, image_url, unit, price, retail_price, quantity }] }

        ensureMounted() {
            if (document.getElementById('sungo-quote-studio-modal')) return;
            const wrap = document.createElement('div');
            wrap.id = 'sungo-quote-studio-modal';
            wrap.className = 'fixed inset-0 z-[90] hidden bg-slate-900/75 backdrop-blur-sm flex items-center justify-center p-0 sm:p-3 md:p-5';
            wrap.innerHTML = `
                <div class="bg-slate-50 w-full h-full sm:h-[94vh] sm:max-w-6xl sm:rounded-3xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden relative">
                    <!-- Top Studio Navigation -->
                    <div class="bg-white border-b border-slate-200 px-3.5 sm:px-6 py-3 flex items-center justify-between gap-2 shrink-0">
                        <div class="flex items-center gap-2 sm:gap-3 min-w-0">
                            <button type="button" id="sqs-back-btn" onclick="window.SungoQuoteStudio.handleBack()" class="w-9 h-9 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center transition cursor-pointer shrink-0">
                                <i class="fas fa-arrow-left text-sm"></i>
                            </button>
                            <div class="min-w-0">
                                <h2 id="sqs-header-title" class="text-sm sm:text-base font-black text-slate-900 truncate">Công Cụ Báo Giá & Giải Pháp</h2>
                                <p id="sqs-header-sub" class="text-[11px] text-slate-500 font-medium truncate">Trợ lý chốt đơn nhanh cho Thợ & Đại lý SUNGO</p>
                            </div>
                        </div>

                        <!-- Quick Nav Tabs (Desktop) -->
                        <div class="hidden md:flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200 text-xs font-bold">
                            <button type="button" data-sqs-tab="hub" onclick="window.SungoQuoteStudio.switchView('hub')" class="px-3 py-1.5 rounded-lg transition cursor-pointer">Tổng quan</button>
                            <button type="button" data-sqs-tab="calculator" onclick="window.SungoQuoteStudio.switchView('calculator')" class="px-3 py-1.5 rounded-lg transition cursor-pointer">⚡ Tính công suất</button>
                            <button type="button" data-sqs-tab="combos" onclick="window.SungoQuoteStudio.switchView('combos')" class="px-3 py-1.5 rounded-lg transition cursor-pointer">📦 Gói Combo</button>
                            <button type="button" data-sqs-tab="pdf" onclick="window.SungoQuoteStudio.switchView('pdf')" class="px-3 py-1.5 rounded-lg transition cursor-pointer">✨ Báo giá PDF AI</button>
                        </div>

                        <button type="button" onclick="window.SungoQuoteStudio.close()" class="w-9 h-9 rounded-xl bg-slate-100 hover:bg-rose-100 text-slate-600 hover:text-rose-600 flex items-center justify-center transition cursor-pointer shrink-0" title="Đóng">
                            <i class="fas fa-xmark text-base"></i>
                        </button>
                    </div>

                    <!-- Dynamic Body -->
                    <div id="sqs-body" class="flex-1 overflow-y-auto p-3 sm:p-5"></div>
                </div>

                <!-- Sub-Modal Overlay (Brand / Desc & Photos / Swap Product / Cart Replace Confirm) -->
                <div id="sqs-submodal" class="hidden fixed inset-0 z-[100] bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"></div>
            `;
            document.body.appendChild(wrap);
        },

        open(view = 'hub') {
            this.ensureMounted();
            this.brand = loadSavedBrand();
            this.isOpen = true;
            document.getElementById('sungo-quote-studio-modal').classList.remove('hidden');
            document.body.style.overflow = 'hidden';

            if (!this.combosLoaded) {
                this.fetchCombos();
            }
            if (view === 'pdf-from-cart') {
                this.loadPdfFromCurrentCart();
                this.switchView('pdf');
            } else {
                this.switchView(view);
            }
        },

        close() {
            this.isOpen = false;
            const el = document.getElementById('sungo-quote-studio-modal');
            if (el) el.classList.add('hidden');
            this.closeSubModal();
            document.body.style.overflow = '';
            if (typeof window.syncMobileBottomNavActive === 'function') {
                window.syncMobileBottomNavActive('home');
            }
        },

        handleBack() {
            if (this.activeView !== 'hub') {
                this.switchView('hub');
            } else {
                this.close();
            }
        },

        switchView(view) {
            this.activeView = view;
            const titleEl = document.getElementById('sqs-header-title');
            const subEl = document.getElementById('sqs-header-sub');
            const titles = {
                hub: ['Công Cụ Báo Giá & Kinh Doanh', 'Tạo combo & xuất file báo giá PDF chuyên nghiệp gửi khách'],
                calculator: ['Tính Công Suất Điện Mặt Trời', 'Đồng bộ cấu hình Combo & thiết bị chủ lực từ SUNGO ERP'],
                combos: ['Combo Điện Mặt Trời Trọn Gói', 'Gói vật tư đồng bộ sẵn kho — Báo giá hoặc đặt hàng 1 chạm'],
                pdf: ['Báo Giá PDF AI Đa Phong Cách', this.pdf.style.styleLabel]
            };
            const [t, s] = titles[view] || titles.hub;
            if (titleEl) titleEl.textContent = t;
            if (subEl) subEl.textContent = s;

            document.querySelectorAll('[data-sqs-tab]').forEach(btn => {
                const on = btn.getAttribute('data-sqs-tab') === view;
                btn.className = on
                    ? 'px-3 py-1.5 rounded-lg bg-emerald-700 text-white shadow-xs transition cursor-pointer'
                    : 'px-3 py-1.5 rounded-lg text-slate-600 hover:bg-slate-200/70 transition cursor-pointer';
            });

            if (view === 'calculator' && this.calc.items.length === 0 && !this.calc.loading) {
                this.fetchCalculatorRecommendation();
            }
            if (view === 'combos' && !this.combosLoaded) {
                this.fetchCombos();
            }
            if (view === 'pdf' && !this.pdf.quoteCode) {
                this.pdf.quoteCode = `BG-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;
            }
            this.render();
        },

        async fetchCombos() {
            try {
                const res = await fetch('/api/portal/combos', { headers: getAuthHeaders() });
                const json = await res.json();
                if (json && json.success) {
                    this.combos = json.combos || [];
                    this.combosLoaded = true;
                    if (this.isOpen && (this.activeView === 'hub' || this.activeView === 'combos')) {
                        this.render();
                    }
                }
            } catch (_) {}
        },

        async fetchCalculatorRecommendation() {
            this.calc.loading = true;
            this.render();
            try {
                const qs = new URLSearchParams({
                    monthly_bill: String(Math.round(this.calc.monthlyBill)),
                    system_mode: this.calc.systemMode,
                    phase_mode: this.calc.phaseMode,
                    day_ratio: String(this.calc.dayRatio),
                    mode: this.calc.mode
                });
                const res = await fetch(`/api/portal/solar-calculator/recommend?${qs.toString()}`, {
                    headers: getAuthHeaders()
                });
                const json = await res.json();
                if (json && json.success) {
                    this.calc.source = json.source;
                    this.calc.matchedCombo = json.matched_combo;
                    this.calc.nearbyCombos = json.nearby_combos || [];
                    this.calc.sizing = json.sizing;
                    this.calc.items = json.items || [];
                    this.calc.alternatives = json.alternatives || {};
                    this.calc.hasManualEdits = false;
                }
            } catch (_) {
                if (typeof window.showToast === 'function') {
                    window.showToast('Không thể kết nối máy chủ tính công suất!', 'error');
                }
            } finally {
                this.calc.loading = false;
                if (this.isOpen && this.activeView === 'calculator') {
                    this.render();
                }
            }
        },

        getEffectiveCalcSizing() {
            const base = this.calc.sizing || {
                monthly_bill: this.calc.monthlyBill,
                est_consumption_kwh: Math.round(this.calc.monthlyBill / 2900),
                system_kwp: 6,
                panel_count: 10,
                panel_watt: 585,
                inverter_kw: 6,
                battery_kwh: this.calc.systemMode === 'HYBRID' ? 16 : 0,
                roof_area_m2: 27,
                monthly_gen_kwh: 720,
                monthly_savings_vnd: Math.round(this.calc.monthlyBill * 0.8),
                payback_years: 3.5,
                install_fee_suggest: 5500000,
                phase_hint: '',
                technical_notes: ''
            };
            const pLine = this.calc.items.find(x => x.role_key === 'PANEL');
            const iLine = this.calc.items.find(x => x.role_key === 'INVERTER');
            const bLine = this.calc.items.find(x => x.role_key === 'BATTERY');

            const panelWatt = pLine ? extractWatt(pLine.product.product_name) : base.panel_watt;
            const panelCount = pLine ? pLine.qty : base.panel_count;
            const systemKwp = pLine ? Number(((panelCount * panelWatt) / 1000).toFixed(2)) : base.system_kwp;
            const inverterKw = iLine ? Number((extractInvKw(iLine.product.product_name) * iLine.qty).toFixed(1)) : base.inverter_kw;
            const batteryKwh = this.calc.systemMode === 'HYBRID'
                ? (bLine ? Number((extractBatKwh(bLine.product.product_name) * bLine.qty).toFixed(2)) : base.battery_kwh)
                : 0;
            const roofArea = Math.ceil(panelCount * (panelWatt >= 600 ? 2.75 : 2.62));
            const genKwh = Math.round(systemKwp * 120);
            const avgTariff = this.calc.monthlyBill > 4000000 ? 3150 : 2850;
            const saveVnd = Math.min(
                Math.round(this.calc.monthlyBill * 0.93),
                Math.round(genKwh * avgTariff * (this.calc.systemMode === 'HYBRID' ? 0.95 : 0.85))
            );
            const retailSum = this.calc.items.reduce((s, it) => s + Math.max(Number(it.product.retail_price) || 0, Number(it.product.price) || 0) * it.qty, 0);
            const payback = Number(Math.max(2.1, Math.min(6.8, (retailSum + (base.install_fee_suggest || 0)) / Math.max(1, saveVnd * 12))).toFixed(1));

            return {
                ...base,
                panel_watt: panelWatt,
                panel_count: panelCount,
                system_kwp: systemKwp,
                inverter_kw: inverterKw,
                battery_kwh: batteryKwh,
                roof_area_m2: roofArea,
                monthly_gen_kwh: genKwh,
                monthly_savings_vnd: saveVnd,
                payback_years: payback
            };
        },

        // =============================================================
        // NẠP DỮ LIỆU SANG BÁO GIÁ PDF AI (TÁCH RIÊNG VỚI GIỎ HÀNG!)
        // =============================================================
        loadPdfFromCalculator() {
            const sz = this.getEffectiveCalcSizing();
            const modeName = this.calc.systemMode === 'HYBRID' ? 'Hybrid Lưu Trữ' : 'Hòa Lưới Bám Tải';
            const phaseName = this.calc.phaseMode === '3P' ? '3 Pha' : '1 Pha';
            this.pdf.quoteCode = `BG-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;
            this.pdf.projectTitle = (this.calc.matchedCombo && !this.calc.hasManualEdits)
                ? this.calc.matchedCombo.title
                : `Hệ Thống Điện Mặt Trời ${modeName} ${sz.system_kwp} kWp (${phaseName})`;
            this.pdf.installFee = sz.install_fee_suggest || 4500000;
            this.pdf.notes = sz.technical_notes || this.pdf.notes;
            this.pdf.items = this.calc.items.map(it => {
                const buy = Number(it.product.price) || Number(it.product.retail_price) || 0;
                const retail = Math.max(buy, Number(it.product.retail_price) || buy);
                return {
                    product_id: it.product.id,
                    sku: it.product.sku || `SP-${it.product.id}`,
                    product_name: it.product.product_name,
                    image_url: it.product.image_url || '',
                    unit: it.product.unit || 'Bộ',
                    quantity: it.qty,
                    price: buy,
                    retail_price: retail
                };
            });
            this.pdf.techHighlights = {
                systemKwp: sz.system_kwp,
                systemModeLabel: `${this.calc.systemMode === 'HYBRID' ? 'Hybrid' : 'Hòa lưới'} • ${phaseName}`,
                monthlyGenKwh: sz.monthly_gen_kwh,
                monthlySavingsVnd: sz.monthly_savings_vnd,
                paybackYears: sz.payback_years,
                roofAreaM2: sz.roof_area_m2
            };
            this.pdf.showEditPanel = false;
            this.switchView('pdf');
        },

        // =============================================================
        // COMBO TÙY CHỈNH ĐÃ LƯU RIÊNG CỦA SHOP (KHÔNG LỘ COMBO NỘI BỘ ERP)
        // =============================================================
        getSavedCombos() {
            try {
                const raw = localStorage.getItem(savedCombosStorageKey());
                const arr = JSON.parse(raw || '[]');
                return Array.isArray(arr) ? arr : [];
            } catch (_) {
                return [];
            }
        },

        setSavedCombos(list) {
            try {
                localStorage.setItem(savedCombosStorageKey(), JSON.stringify(Array.isArray(list) ? list : []));
            } catch (_) {}
        },

        saveCurrentPdfAsShopCombo() {
            if (!Array.isArray(this.pdf.items) || this.pdf.items.length === 0) {
                if (typeof window.showToast === 'function') window.showToast('Vui lòng thêm ít nhất 1 thiết bị trước khi lưu Combo!', 'warning');
                return;
            }
            const defaultName = (this.pdf.projectTitle || 'Combo tùy chỉnh của Shop').trim();
            const title = window.prompt('Đặt tên cho gói Combo của Shop bạn:', defaultName);
            if (!title || !title.trim()) return;

            const sum = this.computeQuoteSummary();
            const cleanItems = this.pdf.items.map(it => ({
                product_id: it.product_id,
                sku: it.sku || '',
                product_name: it.product_name,
                image_url: it.image_url || '',
                unit: it.unit || 'Bộ',
                quantity: Math.max(1, Math.round(Number(it.quantity) || 1)),
                price: Number(it.price) || 0,
                retail_price: Math.max(Number(it.retail_price) || 0, Number(it.price) || 0)
            }));

            const entry = {
                id: 'scb_' + Date.now(),
                title: title.trim().slice(0, 120),
                system_type: (this.pdf.techHighlights && this.pdf.techHighlights.systemModeLabel) || 'TÙY CHỈNH',
                system_kwp: Number(this.pdf.techHighlights && this.pdf.techHighlights.systemKwp) || 0,
                installFee: Number(this.pdf.installFee) || 0,
                vatPct: Number(this.pdf.vatPct) || 0,
                priceAdjPct: Number(this.pdf.priceAdjPct) || 0,
                notes: this.pdf.notes || '',
                total_retail_price: sum.grandTotal || sum.equipSub || 0,
                items: cleanItems,
                savedAt: new Date().toISOString()
            };

            const list = this.getSavedCombos();
            list.unshift(entry);
            this.setSavedCombos(list.slice(0, 50));
            if (typeof window.showToast === 'function') {
                window.showToast(`💾 Đã lưu "${entry.title}" vào danh sách Combo riêng của Shop!`);
            }
            this.render();
        },

        saveCalcAsShopCombo() {
            if (!Array.isArray(this.calc.items) || this.calc.items.length === 0) {
                if (typeof window.showToast === 'function') window.showToast('Chưa có thiết bị nào để lưu!', 'warning');
                return;
            }
            const sz = this.getEffectiveCalcSizing();
            const sysLabel = this.calc.systemMode === 'HYBRID' ? 'HYBRID' : 'ONGRID';
            const defName = `Combo ${sysLabel} ${sz.system_kwp}kWp (${fmtCompact(this.calc.monthlyBill)} tiền điện)`;
            const title = window.prompt('Đặt tên cho gói Combo lưu riêng của Shop:', defName);
            if (!title || !title.trim()) return;

            let totalRetail = 0;
            const cleanItems = this.calc.items.map(it => {
                const pr = Number(it.product.price) || Number(it.product.retail_price) || 0;
                const rp = Math.max(pr, Number(it.product.retail_price) || pr);
                const qty = Math.max(1, Math.round(Number(it.qty) || 1));
                totalRetail += rp * qty;
                return {
                    product_id: it.product.id,
                    sku: it.product.sku || '',
                    product_name: it.product.product_name,
                    image_url: it.product.image_url || '',
                    unit: it.product.unit || 'Bộ',
                    quantity: qty,
                    price: pr,
                    retail_price: rp
                };
            });

            const entry = {
                id: 'scb_' + Date.now(),
                title: title.trim().slice(0, 120),
                system_type: sysLabel,
                system_kwp: Number(sz.system_kwp) || 0,
                installFee: Number(sz.install_fee_suggest) || 4500000,
                vatPct: 0,
                priceAdjPct: 0,
                notes: `Cấu hình lưu riêng theo hóa đơn điện ~${fmtVND(this.calc.monthlyBill)}/tháng.`,
                total_retail_price: totalRetail + (Number(sz.install_fee_suggest) || 0),
                items: cleanItems,
                savedAt: new Date().toISOString()
            };

            const list = this.getSavedCombos();
            list.unshift(entry);
            this.setSavedCombos(list.slice(0, 50));
            if (typeof window.showToast === 'function') {
                window.showToast(`💾 Đã lưu "${entry.title}" vào danh sách Combo riêng của Shop!`);
            }
            this.render();
        },

        loadPdfFromSavedCombo(savedId) {
            const cb = this.getSavedCombos().find(c => String(c.id) === String(savedId));
            if (!cb) return;
            const kwp = Number(cb.system_kwp) || 0;
            this.pdf.quoteCode = `BG-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;
            this.pdf.projectTitle = cb.title;
            this.pdf.installFee = Number(cb.installFee) || 0;
            this.pdf.vatPct = Number(cb.vatPct) || 0;
            this.pdf.priceAdjPct = Number(cb.priceAdjPct) || 0;
            this.pdf.notes = cb.notes || '';
            this.pdf.items = (cb.items || []).map(it => ({ ...it }));
            this.pdf.techHighlights = kwp > 0 ? {
                systemKwp: kwp,
                systemModeLabel: cb.system_type || 'Hybrid',
                monthlyGenKwh: Math.round(kwp * 120),
                monthlySavingsVnd: Math.round(kwp * 120 * 2850 * 0.88),
                paybackYears: 3.4,
                roofAreaM2: Math.ceil(kwp * 4.5)
            } : null;
            this.pdf.showEditPanel = false;
            this.switchView('pdf');
        },

        selectSavedComboToCart(savedId) {
            const cb = this.getSavedCombos().find(c => String(c.id) === String(savedId));
            if (!cb) return;
            this.promptPutPackageToCart(cb.title, (cb.items || []).map(it => ({ ...it })));
        },

        deleteSavedCombo(savedId) {
            const list = this.getSavedCombos();
            const target = list.find(c => String(c.id) === String(savedId));
            if (!target) return;
            if (!confirm(`Xóa gói Combo đã lưu "${target.title}"?`)) return;
            this.setSavedCombos(list.filter(c => String(c.id) !== String(savedId)));
            if (typeof window.showToast === 'function') window.showToast('Đã xóa gói Combo đã lưu.');
            this.render();
        },

        loadPdfFromCombo(comboId) {
            const cb = this.combos.find(c => Number(c.id) === Number(comboId));
            if (!cb) return;
            const kwp = Number(cb.system_kwp) || 0;
            this.pdf.quoteCode = `BG-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;
            this.pdf.projectTitle = cb.title;
            this.pdf.installFee = kwp > 0 ? Math.round((kwp * 900000) / 100000) * 100000 : 4500000;
            this.pdf.notes = cb.subtitle || `Gói Combo đồng bộ chính hãng SUNGO (Bảo hành ${cb.warranty_years || 5} năm).`;
            this.pdf.items = (cb.items || []).map(it => ({
                product_id: it.product_id,
                sku: it.sku || `SP-${it.product_id}`,
                product_name: it.product_name,
                image_url: it.image_url || '',
                unit: it.unit || 'Bộ',
                quantity: it.quantity,
                price: Number(it.price) || 0,
                retail_price: Math.max(Number(it.retail_price) || 0, Number(it.price) || 0)
            }));
            this.pdf.techHighlights = kwp > 0 ? {
                systemKwp: kwp,
                systemModeLabel: String(cb.system_type).toUpperCase() === 'ONGRID' ? 'Hòa lưới' : (String(cb.system_type).toUpperCase() === 'PUMP' ? 'Bơm Solar' : 'Hybrid'),
                monthlyGenKwh: Math.round(kwp * 120),
                monthlySavingsVnd: cb.monthly_bill_suggest > 0 ? Math.round(cb.monthly_bill_suggest * 0.85) : Math.round(kwp * 120 * 2850 * 0.88),
                paybackYears: 3.4,
                roofAreaM2: Math.ceil(kwp * 4.5)
            } : null;
            this.pdf.showEditPanel = false;
            this.switchView('pdf');
        },

        loadPdfFromCurrentCart() {
            const cart = (window.STATE && Array.isArray(window.STATE.cart)) ? window.STATE.cart : [];
            this.pdf.quoteCode = `BG-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;
            this.pdf.projectTitle = 'Hệ Thống Điện Năng Lượng Mặt Trời';
            this.pdf.techHighlights = null;
            this.pdf.items = cart.map(it => ({
                product_id: it.product_id,
                sku: it.sku || `SP-${it.product_id}`,
                product_name: it.product_name,
                image_url: it.image_url || '',
                unit: it.unit || 'Bộ',
                quantity: Number(it.quantity) || 1,
                price: Number(it.price) || 0,
                retail_price: Math.max(Number(it.retail_price) || 0, Number(it.price) || 0)
            }));
            this.pdf.showEditPanel = this.pdf.items.length === 0;
        },

        // =============================================================
        // ĐƯA GÓI CÀI SẴN VÀO GIỎ HÀNG CHUẨN LOGIC (CHỐNG CỘNG DỒN TIỀN TỶ!)
        // =============================================================
        promptPutPackageToCart(title, items) {
            if (!items || items.length === 0) return;
            const currentCart = (window.STATE && Array.isArray(window.STATE.cart)) ? window.STATE.cart : [];
            this.pendingCartPackage = { title, items };

            if (currentCart.length === 0) {
                this.commitPackageToCart('replace');
                return;
            }

            const sub = document.getElementById('sqs-submodal');
            sub.classList.remove('hidden');
            sub.innerHTML = `
                <div class="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-5 shadow-2xl border border-slate-200 space-y-4">
                    <div class="flex items-start gap-3">
                        <div class="w-10 h-10 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                            <i class="fas fa-cart-flatbed-suitcase"></i>
                        </div>
                        <div>
                            <h3 class="text-sm sm:text-base font-black text-slate-900">Đưa gói cấu hình vào Giỏ hàng</h3>
                            <p class="text-xs text-slate-600 mt-1 leading-relaxed">
                                Giỏ hàng của bạn đang có sẵn <b>${currentCart.length} hạng mục</b> trước đó. Bạn muốn <b>đặt riêng gói mới này</b> (thay giỏ cũ để không bị cộng dồn tiền) hay gộp thêm?
                            </p>
                        </div>
                    </div>
                    <div class="space-y-2 pt-1">
                        <button type="button" onclick="window.SungoQuoteStudio.commitPackageToCart('replace')" class="w-full py-3 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-black text-xs sm:text-sm shadow-md transition cursor-pointer">
                            ✅ Đặt riêng gói này (Thay giỏ cũ)
                        </button>
                        <button type="button" onclick="window.SungoQuoteStudio.commitPackageToCart('merge')" class="w-full py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs transition cursor-pointer">
                            ➕ Gộp thêm vào giỏ hiện tại
                        </button>
                        <button type="button" onclick="window.SungoQuoteStudio.closeSubModal()" class="w-full py-2 text-slate-500 hover:text-slate-700 font-bold text-xs cursor-pointer">
                            Hủy bỏ
                        </button>
                    </div>
                </div>
            `;
        },

        commitPackageToCart(mode) {
            const pkg = this.pendingCartPackage;
            this.closeSubModal();
            if (!pkg || !window.STATE) return;

            if (mode === 'replace') {
                window.STATE.cart = pkg.items.map(it => ({ ...it }));
            } else {
                const map = new Map(window.STATE.cart.map(it => [Number(it.product_id), { ...it }]));
                pkg.items.forEach(it => {
                    const cur = map.get(Number(it.product_id));
                    if (cur) {
                        cur.quantity += it.quantity;
                        cur.price = it.price;
                        cur.retail_price = it.retail_price;
                    } else {
                        map.set(Number(it.product_id), { ...it });
                    }
                });
                window.STATE.cart = Array.from(map.values());
            }

            if (typeof window.saveCart === 'function') window.saveCart();
            if (typeof window.updateCartBadge === 'function') window.updateCartBadge();
            this.close();
            if (typeof window.toggleCartDrawer === 'function') window.toggleCartDrawer(true);
            if (typeof window.showToast === 'function') {
                window.showToast(mode === 'replace' ? `Đã đặt riêng "${pkg.title}" vào giỏ hàng!` : `Đã gộp thêm "${pkg.title}" vào giỏ hàng!`);
            }
        },

        closeSubModal() {
            const sub = document.getElementById('sqs-submodal');
            if (sub) {
                sub.classList.add('hidden');
                sub.innerHTML = '';
            }
        },

        // =============================================================
        // 1 CHẠM ĐỔI KIỂU BÀI TRÍ & VĂN PHONG AI KHÔNG TRÙNG LẶP
        // =============================================================
        async triggerAiStyleSwitch(alsoUpdateNotes = false) {
            if (this.pdf.switchingStyle) return;
            this.pdf.switchingStyle = true;
            this.render();
            try {
                const res = await fetch('/api/portal/quote-ai-style', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        exclude_archetype: this.pdf.style.archetype,
                        exclude_palette: this.pdf.style.paletteId,
                        dealer_name: this.brand.shopName || 'Đơn vị Điện Mặt Trời',
                        client_name: this.pdf.clientName || 'Quý Chủ đầu tư',
                        project_title: this.pdf.projectTitle,
                        system_kwp: this.pdf.techHighlights ? this.pdf.techHighlights.systemKwp : 0,
                        monthly_savings: this.pdf.techHighlights ? this.pdf.techHighlights.monthlySavingsVnd : 0,
                        generate_copy: true
                    })
                });
                const json = await res.json();
                if (json && json.success && json.style) {
                    this.pdf.style = json.style;
                    if (json.copy && json.copy.intro) this.pdf.introText = json.copy.intro;
                    if (alsoUpdateNotes && json.copy && json.copy.notes) this.pdf.notes = json.copy.notes;
                } else {
                    this.pdf.style = pickLocalStyle(this.pdf.style.archetype, this.pdf.style.paletteId);
                }
            } catch (_) {
                this.pdf.style = pickLocalStyle(this.pdf.style.archetype, this.pdf.style.paletteId);
            } finally {
                this.pdf.switchingStyle = false;
                const subEl = document.getElementById('sqs-header-sub');
                if (subEl && this.activeView === 'pdf') subEl.textContent = this.pdf.style.styleLabel;
                this.render();
            }
        },

        // Chọn & nén ảnh khảo sát mái nhà / công trình (tối đa 3 ảnh)
        handlePhotoFiles(fileList) {
            if (!fileList || !fileList.length) return;
            const remain = 3 - this.pdf.photos.length;
            if (remain <= 0) {
                if (typeof window.showToast === 'function') window.showToast('Tối đa 3 hình ảnh để trang PDF A4 cân đối đẹp nhất!', 'warning');
                return;
            }
            const files = Array.from(fileList).slice(0, remain);
            files.forEach(file => {
                const reader = new FileReader();
                reader.onload = (ev) => {
                    const img = new Image();
                    img.onload = () => {
                        const maxW = 1100;
                        const scale = img.width > maxW ? maxW / img.width : 1;
                        const canvas = document.createElement('canvas');
                        canvas.width = Math.round(img.width * scale);
                        canvas.height = Math.round(img.height * scale);
                        const ctx = canvas.getContext('2d');
                        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                        const dataUri = canvas.toDataURL('image/jpeg', 0.76);
                        this.pdf.photos.push({
                            id: 'ph_' + Date.now() + '_' + Math.floor(Math.random() * 999),
                            uri: dataUri,
                            caption: ''
                        });
                        this.render();
                        if (!document.getElementById('sqs-submodal').classList.contains('hidden')) {
                            this.openDescAndPhotosModal();
                        }
                    };
                    img.src = ev.target.result;
                };
                reader.readAsDataURL(file);
            });
        },

        // Tính toán tổng tiền báo giá khách (100% từ retail_price, giấu kín giá sỉ đại lý!)
        computeQuoteSummary() {
            const mult = 1 + (Number(this.pdf.priceAdjPct) || 0) / 100;
            const installFee = this.pdf.items.length > 0 ? Math.max(0, Math.round(Number(this.pdf.installFee) || 0)) : 0;
            const vatPct = Number(this.pdf.vatPct) || 0;
            let equipSub = 0;
            let dealerBuyCost = 0;

            const lines = this.pdf.items.map((it, idx) => {
                const qty = Math.max(1, Math.round(Number(it.quantity) || 1));
                const baseRetail = Math.max(Number(it.retail_price) || 0, Number(it.price) || 0);
                const quotedUnit = Math.round((baseRetail * mult) / 1000) * 1000;
                const lineTotal = quotedUnit * qty;
                const buyUnit = Math.max(0, Number(it.price) || baseRetail);
                equipSub += lineTotal;
                dealerBuyCost += buyUnit * qty;
                return {
                    index: idx + 1,
                    product_id: it.product_id,
                    sku: it.sku || `SP-${it.product_id}`,
                    product_name: it.product_name,
                    image_url: it.image_url || '',
                    unit: it.unit || 'Bộ',
                    quantity: qty,
                    quoted_unit_price: quotedUnit,
                    line_total: lineTotal
                };
            });

            const preTax = equipSub + installFee;
            const vatAmt = Math.round((preTax * vatPct) / 100);
            const grandTotal = preTax + vatAmt;
            const margin = Math.max(0, preTax - dealerBuyCost);

            return {
                quoteCode: this.pdf.quoteCode || 'BG-SUNGO',
                createdAt: new Date().toLocaleDateString('vi-VN'),
                dealer: {
                    shopName: this.brand.shopName || 'ĐƠN VỊ TƯ VẤN & LẮP ĐẶT ĐIỆN MẶT TRỜI',
                    phone: this.brand.phone || '',
                    address: this.brand.address || ''
                },
                clientName: this.pdf.clientName || 'Quý Khách Hàng',
                clientPhone: this.pdf.clientPhone || '',
                clientAddress: this.pdf.clientAddress || '',
                projectTitle: this.pdf.projectTitle || 'Hệ Thống Điện Năng Lượng Mặt Trời',
                lines,
                equipmentSubtotal: equipSub,
                installationFee: installFee,
                vatPercent: vatPct,
                vatAmount: vatAmt,
                grandTotal,
                estimatedDealerMargin: margin,
                introText: this.pdf.introText,
                customDescription: this.pdf.customDescription,
                notes: this.pdf.notes,
                photos: this.pdf.photos,
                techHighlights: this.pdf.techHighlights,
                showProductImages: this.pdf.showProductImages,
                style: this.pdf.style
            };
        },

        // Xây dựng HTML chuẩn A4 Đa Phong Cách (dùng chung cho Khung Xem Trước & Cửa sổ In/Lưu PDF)
        buildA4HtmlDocument(sum, forPrintWindow = false) {
            const st = sum.style || pickLocalStyle();
            const pal = st.palette || PALETTES[0];
            const showThumb = sum.showProductImages !== false;
            const radius = ['classic-contract', 'industrial-grid', 'minimal-swiss'].includes(st.archetype) ? '2px' : '10px';
            const fontMap = {
                'classic-serif': ['"Times New Roman", Georgia, serif', 'Georgia, "Times New Roman", serif'],
                'editorial-mix': ['"Plus Jakarta Sans", -apple-system, sans-serif', 'Georgia, "Times New Roman", serif'],
                'tech-grotesk': ['"Trebuchet MS", "Segoe UI", sans-serif', '"Arial Black", "Segoe UI", sans-serif'],
                'modern-sans': ['"Helvetica Neue", Helvetica, Arial, sans-serif', '"Helvetica Neue", Helvetica, Arial, sans-serif'],
                'clean-system': ['"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif', '"Plus Jakarta Sans", -apple-system, sans-serif']
            };
            const [bodyFont, headFont] = fontMap[st.fontId] || fontMap['clean-system'];

            const rowsHtml = sum.lines.map(ln => `
                <tr class="item-row">
                    <td class="c">${ln.index}</td>
                    ${showThumb ? `<td class="c col-img">${ln.image_url ? `<img class="pimg" src="${esc(ln.image_url)}" alt="">` : `<span class="pimg-ph">☀</span>`}</td>` : ''}
                    <td>
                        <div class="pname">${esc(ln.product_name)}</div>
                        <div class="psku">Mã: ${esc(ln.sku)}</div>
                    </td>
                    <td class="c">${esc(ln.unit)}</td>
                    <td class="c" style="font-weight:700">${ln.quantity}</td>
                    <td class="r">${esc(fmtVND(ln.quoted_unit_price))}</td>
                    <td class="r" style="font-weight:700">${esc(fmtVND(ln.line_total))}</td>
                </tr>
            `).join('');

            const installRow = sum.installationFee > 0 ? `
                <tr class="item-row">
                    <td class="c">${sum.lines.length + 1}</td>
                    ${showThumb ? `<td class="c col-img"><span class="pimg-ph">🛠</span></td>` : ''}
                    <td><div class="pname">Nhân công lắp đặt, vận chuyển &amp; vật tư phụ trọn gói</div></td>
                    <td class="c">Gói</td>
                    <td class="c" style="font-weight:700">1</td>
                    <td class="r">${esc(fmtVND(sum.installationFee))}</td>
                    <td class="r" style="font-weight:700">${esc(fmtVND(sum.installationFee))}</td>
                </tr>
            ` : '';

            const th = sum.techHighlights;
            const techHtml = th ? `
                <div class="tech-grid">
                    <div class="tech-card"><div class="tech-k">Công suất hệ</div><div class="tech-v">${esc(th.systemKwp)} kWp • ${esc(th.systemModeLabel)}</div></div>
                    <div class="tech-card"><div class="tech-k">Sản lượng dự kiến</div><div class="tech-v">~${esc(th.monthlyGenKwh.toLocaleString('vi-VN'))} kWh/tháng</div></div>
                    <div class="tech-card"><div class="tech-k">Tiết kiệm điện</div><div class="tech-v">~${esc(fmtVND(th.monthlySavingsVnd))}/tháng</div></div>
                    <div class="tech-card"><div class="tech-k">Hoàn vốn • Mái cần</div><div class="tech-v">~${esc(th.paybackYears)} năm • ~${esc(th.roofAreaM2)} m²</div></div>
                </div>
            ` : '';

            const photos = (sum.photos || []).filter(p => p && p.uri);
            const pCols = photos.length === 1 ? '1fr' : (photos.length === 2 ? '1fr 1fr' : '1fr 1fr 1fr');
            const photosHtml = photos.length > 0 ? `
                <div class="photo-section">
                    <div class="desc-title">HÌNH ẢNH HIỆN TRẠNG / MINH HỌA PHƯƠNG ÁN LẮP ĐẶT</div>
                    <div class="photo-grid" style="grid-template-columns:${pCols}">
                        ${photos.map(ph => `
                            <div class="photo-card">
                                <img src="${esc(ph.uri)}" class="photo-img" style="height:${photos.length === 1 ? '210px' : '145px'}" alt="">
                                ${ph.caption ? `<div class="photo-cap">${esc(ph.caption)}</div>` : ''}
                            </div>
                        `).join('')}
                    </div>
                </div>
            ` : '';

            const css = `
                .a4-quote-root {
                    --primary: ${pal.primary};
                    --primary-dark: ${pal.primaryDark};
                    --primary-soft: ${pal.primarySoft};
                    --accent: ${pal.accent};
                    --accent-soft: ${pal.accentSoft};
                    --accent-border: ${pal.accentBorder};
                    --accent-text: ${pal.accentText};
                    --border: #cbd5e1;
                    --surface-alt: #f8fafc;
                    --radius: ${radius};
                    font-family: ${bodyFont};
                    color: #1e293b;
                    font-size: 12.2px;
                    line-height: 1.48;
                    background: #fff;
                }
                .a4-quote-root h1, .a4-quote-root .brand, .a4-quote-root .desc-title { font-family: ${headFont}; }
                .a4-sheet { position: relative; background: #fff; padding: ${forPrintWindow ? '4px' : '24px 28px'}; border-radius: ${forPrintWindow ? '0' : '14px'}; }
                .a4-sheet .top-stripe, .a4-sheet .left-rail, .a4-sheet .ornament { display: none; }
                .a4-sheet .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2.5px solid var(--primary); padding-bottom: 11px; margin-bottom: 13px; gap: 16px; }
                .a4-sheet .brand { font-size: 17.5px; font-weight: 900; color: var(--primary-dark); text-transform: uppercase; }
                .a4-sheet .sub { font-size: 11.5px; color: #475569; margin-top: 2px; }
                .a4-sheet .qmeta { text-align: right; font-size: 11.4px; color: #334155; flex-shrink: 0; }
                .a4-sheet .qtitle { text-align: center; margin: 10px 0 12px; }
                .a4-sheet .qtitle h1 { margin: 0; font-size: 18.5px; font-weight: 900; color: var(--primary-dark); text-transform: uppercase; }
                .a4-sheet .qtitle p { margin: 4px 0 0; font-size: 12.8px; font-weight: 700; color: var(--primary); }
                .a4-sheet .intro-line { font-size: 11.8px; color: #334155; font-style: italic; margin-bottom: 11px; }
                .a4-sheet .client-box { background: var(--surface-alt); border: 1px solid var(--border); border-radius: var(--radius); padding: 10px 14px; margin-bottom: 12px; display: grid; grid-template-columns: 1.2fr 0.8fr; gap: 4px 16px; font-size: 12px; }
                .a4-sheet .client-addr { grid-column: 1 / -1; }
                .a4-sheet .tech-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin-bottom: 12px; }
                @media (min-width: 640px) { .a4-sheet .tech-grid { grid-template-columns: repeat(4, 1fr); } }
                @media print { .a4-sheet .tech-grid { grid-template-columns: repeat(4, 1fr) !important; } }
                .a4-sheet .tech-card { background: var(--primary-soft); border: 1px solid var(--border); border-top: 3px solid var(--primary); border-radius: var(--radius); padding: 7px 9px; }
                .a4-sheet .tech-k { font-size: 10px; color: #475569; text-transform: uppercase; font-weight: 700; }
                .a4-sheet .tech-v { font-size: 11.6px; color: var(--primary-dark); font-weight: 900; margin-top: 2px; }
                .a4-sheet .desc-box { background: #fff; border: 1px solid var(--border); border-left: 4px solid var(--primary); border-radius: var(--radius); padding: 9px 13px; margin-bottom: 12px; page-break-inside: avoid; }
                .a4-sheet .desc-title { font-size: 10.5px; font-weight: 900; color: var(--primary-dark); letter-spacing: 0.04em; margin-bottom: 4px; }
                .a4-sheet .desc-body { font-size: 11.7px; color: #334155; white-space: pre-line; }
                .a4-sheet .photo-section { margin-bottom: 13px; page-break-inside: avoid; }
                .a4-sheet .photo-grid { display: grid; gap: 10px; margin-top: 5px; }
                .a4-sheet .photo-card { border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; background: var(--surface-alt); }
                .a4-sheet .photo-img { width: 100%; object-fit: cover; display: block; }
                .a4-sheet .photo-cap { padding: 5px 8px; font-size: 10.8px; color: #334155; font-weight: 600; text-align: center; }
                .a4-sheet table.items-table { width: 100%; border-collapse: collapse; margin-bottom: 12px; font-size: 11.8px; }
                .a4-sheet table.items-table th { background: var(--primary-dark); color: #fff; padding: 8px 7px; font-size: 10.5px; text-transform: uppercase; text-align: left; }
                .a4-sheet table.items-table td { padding: 8px 7px; border-bottom: 1px solid #e2e8f0; vertical-align: middle; }
                .a4-sheet .c { text-align: center !important; }
                .a4-sheet .r { text-align: right !important; white-space: nowrap; font-variant-numeric: tabular-nums; }
                .a4-sheet .pname { font-weight: 700; color: #0f172a; line-height: 1.32; }
                .a4-sheet .psku { font-size: 10.2px; color: #64748b; margin-top: 2px; }
                .a4-sheet .pimg { width: 34px; height: 34px; object-fit: contain; border-radius: 5px; border: 1px solid #e2e8f0; background: #fff; padding: 2px; display: block; margin: 0 auto; }
                .a4-sheet .pimg-ph { font-size: 13px; color: var(--primary); }
                .a4-sheet[data-table="striped"] table.items-table tbody tr.item-row:nth-child(even) td { background: var(--surface-alt); }
                .a4-sheet[data-table="full-grid"] table.items-table th, .a4-sheet[data-table="full-grid"] table.items-table td { border: 1px solid #94a3b8; }
                .a4-sheet .summary-wrap { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 14px; page-break-inside: avoid; }
                .a4-sheet .note-box { flex: 1; min-width: 240px; background: var(--accent-soft); border: 1px solid var(--accent-border); border-radius: var(--radius); padding: 10px 13px; font-size: 11.3px; color: var(--accent-text); white-space: pre-line; }
                .a4-sheet .summary { width: 280px; margin-left: auto; border: 1.5px solid var(--primary); border-radius: var(--radius); overflow: hidden; }
                .a4-sheet .sum-row { display: flex; justify-content: space-between; padding: 7px 11px; border-bottom: 1px solid #e2e8f0; font-size: 11.8px; }
                .a4-sheet .sum-total { background: var(--primary-soft); color: var(--primary-dark); font-weight: 900; font-size: 13.8px; border-bottom: none; border-top: 1.5px solid var(--primary); }
                .a4-sheet .signatures { display: flex; justify-content: space-between; margin-top: 22px; text-align: center; page-break-inside: avoid; }
                .a4-sheet .sig-col { width: 45%; }

                /* 8 ARCHETYPES */
                .a4-sheet[data-archetype="executive-split"] .top-stripe { display: block; height: 6px; background: linear-gradient(90deg, var(--primary-dark), var(--primary), var(--accent)); margin-bottom: 14px; border-radius: 3px; }
                .a4-sheet[data-archetype="executive-split"] .qmeta-box { background: var(--primary-soft); border: 1px solid var(--border); padding: 7px 12px; border-radius: var(--radius); display: inline-block; }
                .a4-sheet[data-archetype="executive-split"] .qtitle { text-align: left; border-left: 5px solid var(--primary); padding-left: 13px; }

                .a4-sheet[data-archetype="banner-hero"] .head { background: linear-gradient(135deg, var(--primary-dark), var(--primary)); color: #fff; padding: 16px 18px; border-radius: 10px; border-bottom: none; align-items: center; }
                .a4-sheet[data-archetype="banner-hero"] .brand { color: #fff; }
                .a4-sheet[data-archetype="banner-hero"] .sub, .a4-sheet[data-archetype="banner-hero"] .qmeta { color: rgba(255,255,255,0.92); }
                .a4-sheet[data-archetype="banner-hero"] .qtitle { text-align: left; }

                .a4-sheet[data-archetype="minimal-swiss"] .head { border-bottom: 1px solid #cbd5e1; }
                .a4-sheet[data-archetype="minimal-swiss"] .brand, .a4-sheet[data-archetype="minimal-swiss"] .qtitle h1 { color: #0f172a; }
                .a4-sheet[data-archetype="minimal-swiss"] .qtitle { text-align: left; }
                .a4-sheet[data-archetype="minimal-swiss"] .client-box { background: transparent; border: none; border-top: 1px solid #cbd5e1; border-bottom: 1px solid #cbd5e1; border-radius: 0; padding: 9px 0; }
                .a4-sheet[data-archetype="minimal-swiss"] table.items-table th { background: transparent; color: #0f172a; border-top: 2px solid #0f172a; border-bottom: 1.5px solid #0f172a; }

                .a4-sheet[data-archetype="sidebar-accent"] { padding-left: 34px; }
                .a4-sheet[data-archetype="sidebar-accent"] .left-rail { display: block; position: absolute; left: 0; top: 0; bottom: 0; width: 9px; background: linear-gradient(180deg, var(--primary-dark), var(--primary), var(--accent)); }
                .a4-sheet[data-archetype="sidebar-accent"] .qtitle { text-align: left; background: var(--primary-soft); padding: 10px 14px; border-radius: var(--radius); }

                .a4-sheet[data-archetype="industrial-grid"] .head { border: 2px solid var(--primary-dark); padding: 10px 14px; background: var(--surface-alt); }
                .a4-sheet[data-archetype="industrial-grid"] .qtitle { background: var(--primary-dark); color: #fff; padding: 9px 14px; text-align: left; display: flex; justify-content: space-between; align-items: center; }
                .a4-sheet[data-archetype="industrial-grid"] .qtitle h1 { color: #fff; font-size: 16px; }
                .a4-sheet[data-archetype="industrial-grid"] .qtitle p { color: #e2e8f0; margin: 0; }

                .a4-sheet[data-archetype="luxury-villa"] .head { flex-direction: column; align-items: center; text-align: center; border-bottom: 1px solid var(--border); }
                .a4-sheet[data-archetype="luxury-villa"] .ornament { display: block; text-align: center; color: var(--accent); letter-spacing: 0.35em; margin: 2px 0 4px; }
                .a4-sheet[data-archetype="luxury-villa"] .client-box { background: var(--primary-soft); border: 1px solid var(--primary); }

                .a4-sheet[data-archetype="classic-contract"] { border: 1.5px solid #64748b; }
                .a4-sheet[data-archetype="classic-contract"] .head { border-bottom: 4px double var(--primary-dark); }
                .a4-sheet[data-archetype="classic-contract"] .qtitle h1 { text-decoration: underline; text-underline-offset: 4px; }

                .a4-sheet[data-archetype="compact-pro"] table.items-table th, .a4-sheet[data-archetype="compact-pro"] table.items-table td { padding: 5.5px 6px; font-size: 11.2px; }
            `;

            const sheetBody = `
                <div class="a4-quote-root">
                    <div class="a4-sheet" data-archetype="${esc(st.archetype)}" data-table="${esc(st.tableVariant)}">
                        <div class="top-stripe"></div>
                        <div class="left-rail"></div>
                        <div class="head">
                            <div>
                                <div class="brand">${esc(sum.dealer.shopName)}</div>
                                ${sum.dealer.phone ? `<div class="sub">Hotline / Zalo: <strong>${esc(sum.dealer.phone)}</strong></div>` : ''}
                                ${sum.dealer.address ? `<div class="sub">Địa chỉ: ${esc(sum.dealer.address)}</div>` : ''}
                            </div>
                            <div class="qmeta">
                                <div class="qmeta-box">
                                    <div>Mã báo giá: <strong>${esc(sum.quoteCode)}</strong></div>
                                    <div>Ngày lập: ${esc(sum.createdAt)}</div>
                                    <div>Hiệu lực: 7 ngày</div>
                                </div>
                            </div>
                        </div>
                        <div class="ornament">✦ ✦ ✦</div>
                        <div class="qtitle">
                            <h1>BẢNG BÁO GIÁ HỆ THỐNG ĐIỆN MẶT TRỜI</h1>
                            <p>${esc(sum.projectTitle)}</p>
                        </div>
                        ${sum.introText ? `<div class="intro-line">${esc(sum.introText)}</div>` : ''}
                        <div class="client-box">
                            <div><strong>Kính gửi Chủ đầu tư:</strong> ${esc(sum.clientName)}</div>
                            <div>${sum.clientPhone ? `<strong>Điện thoại:</strong> ${esc(sum.clientPhone)}` : ''}</div>
                            ${sum.clientAddress ? `<div class="client-addr"><strong>Địa điểm lắp đặt:</strong> ${esc(sum.clientAddress)}</div>` : ''}
                        </div>
                        ${techHtml}
                        ${sum.customDescription ? `<div class="desc-box"><div class="desc-title">PHƯƠNG ÁN KHẢO SÁT &amp; THI CÔNG</div><div class="desc-body">${esc(sum.customDescription)}</div></div>` : ''}
                        ${photosHtml}
                        <table class="items-table">
                            <thead>
                                <tr>
                                    <th class="c" style="width:36px">STT</th>
                                    ${showThumb ? `<th class="c col-img" style="width:48px">Ảnh</th>` : ''}
                                    <th>Tên thiết bị / Quy cách kỹ thuật</th>
                                    <th class="c" style="width:52px">ĐVT</th>
                                    <th class="c" style="width:44px">SL</th>
                                    <th class="r" style="width:104px">Đơn giá</th>
                                    <th class="r" style="width:116px">Thành tiền</th>
                                </tr>
                            </thead>
                            <tbody>${rowsHtml}${installRow}</tbody>
                        </table>
                        <div class="summary-wrap">
                            <div class="note-box"><strong>Ghi chú &amp; Cam kết bảo hành:</strong>\n${esc(sum.notes)}</div>
                            <div class="summary">
                                <div class="sum-row"><span>Cộng tiền thiết bị:</span><strong>${esc(fmtVND(sum.equipmentSubtotal))}</strong></div>
                                ${sum.installationFee > 0 ? `<div class="sum-row"><span>Nhân công &amp; Lắp đặt:</span><strong>${esc(fmtVND(sum.installationFee))}</strong></div>` : ''}
                                ${sum.vatPercent > 0 ? `<div class="sum-row"><span>Thuế GTGT (${sum.vatPercent}%):</span><strong>${esc(fmtVND(sum.vatAmount))}</strong></div>` : ''}
                                <div class="sum-row sum-total"><span>TỔNG CỘNG:</span><span>${esc(fmtVND(sum.grandTotal))}</span></div>
                            </div>
                        </div>
                        <div class="signatures">
                            <div class="sig-col"><strong>XÁC NHẬN CỦA CHỦ ĐẦU TƯ</strong><div style="font-size:11px;color:#64748b">(Ký và ghi rõ họ tên)</div></div>
                            <div class="sig-col"><strong>ĐẠI DIỆN ĐƠN VỊ BÁO GIÁ</strong><div style="font-size:11px;color:#64748b">${esc(sum.dealer.shopName)}</div></div>
                        </div>
                    </div>
                </div>
            `;

            if (!forPrintWindow) {
                return `<style>${css}</style>${sheetBody}`;
            }

            return `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><title>Báo Giá ${esc(sum.quoteCode)}</title>
                <style>@page { size: A4 portrait; margin: 11mm 12mm; } * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; } body { margin: 0; background: #fff; } ${css}</style>
            </head><body>${sheetBody}<script>window.onload=function(){setTimeout(function(){window.print();},280);};<\/script></body></html>`;
        },

        exportPdfPrint() {
            if (this.pdf.items.length === 0) {
                if (typeof window.showToast === 'function') window.showToast('Vui lòng chọn ít nhất 1 thiết bị trước khi xuất PDF!', 'warning');
                this.openProductPickerModal();
                return;
            }
            const sum = this.computeQuoteSummary();
            const fullHtml = this.buildA4HtmlDocument(sum, true);
            const win = window.open('', '_blank');
            if (win) {
                win.document.open();
                win.document.write(fullHtml);
                win.document.close();
            } else {
                // Fallback iframe print nếu trình duyệt chặn popup
                let ifr = document.getElementById('sqs-print-iframe');
                if (!ifr) {
                    ifr = document.createElement('iframe');
                    ifr.id = 'sqs-print-iframe';
                    ifr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
                    document.body.appendChild(ifr);
                }
                ifr.contentDocument.open();
                ifr.contentDocument.write(fullHtml);
                ifr.contentDocument.close();
            }
        },

        // =============================================================
        // CÁC MODAL PHỤ GỌN GÀNG (THƯƠNG HIỆU / MÔ TẢ & ẢNH / ĐỔI VẬT TƯ)
        // =============================================================
        openBrandModal() {
            const sub = document.getElementById('sqs-submodal');
            sub.classList.remove('hidden');
            sub.innerHTML = `
                <div class="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-5 shadow-2xl border border-slate-200 space-y-3.5">
                    <div class="flex items-center justify-between">
                        <h3 class="text-base font-black text-slate-900">Thương hiệu của bạn trên Báo giá</h3>
                        <button type="button" onclick="window.SungoQuoteStudio.closeSubModal()" class="w-8 h-8 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center cursor-pointer"><i class="fas fa-xmark"></i></button>
                    </div>
                    <p class="text-xs text-slate-500">Tên đơn vị, SĐT và địa chỉ này sẽ tự động in trang trọng ở đầu mọi file Báo giá PDF gửi khách hàng.</p>
                    <div>
                        <label class="block text-xs font-bold text-slate-700 mb-1">Tên công ty / cửa hàng / đội thi công</label>
                        <input id="sqs-brand-name" type="text" value="${esc(this.brand.shopName)}" placeholder="VD: Điện Mặt Trời Hưng Thịnh" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold focus:border-emerald-600 outline-none">
                    </div>
                    <div>
                        <label class="block text-xs font-bold text-slate-700 mb-1">Số điện thoại / Zalo liên hệ</label>
                        <input id="sqs-brand-phone" type="tel" value="${esc(this.brand.phone)}" placeholder="VD: 0909 123 456" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold focus:border-emerald-600 outline-none">
                    </div>
                    <div>
                        <label class="block text-xs font-bold text-slate-700 mb-1">Địa chỉ (tùy chọn)</label>
                        <input id="sqs-brand-addr" type="text" value="${esc(this.brand.address)}" placeholder="VD: TP. Thủ Đức, TP.HCM" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold focus:border-emerald-600 outline-none">
                    </div>
                    <button type="button" onclick="window.SungoQuoteStudio.saveBrandFromModal()" class="w-full py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-black text-sm shadow-md cursor-pointer">Lưu thông tin báo giá</button>
                </div>
            `;
        },

        saveBrandFromModal() {
            this.brand = {
                shopName: (document.getElementById('sqs-brand-name')?.value || '').trim(),
                phone: (document.getElementById('sqs-brand-phone')?.value || '').trim(),
                address: (document.getElementById('sqs-brand-addr')?.value || '').trim()
            };
            saveBrand(this.brand);
            this.closeSubModal();
            this.render();
            if (typeof window.showToast === 'function') window.showToast('Đã lưu thông tin thương hiệu báo giá!');
        },

        openDescAndPhotosModal() {
            const sub = document.getElementById('sqs-submodal');
            sub.classList.remove('hidden');
            sub.innerHTML = `
                <div class="bg-white w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl p-5 shadow-2xl border border-slate-200 space-y-3.5 max-h-[90vh] overflow-y-auto">
                    <div class="flex items-center justify-between">
                        <h3 class="text-base font-black text-slate-900">Mô tả phương án &amp; Hình ảnh khảo sát</h3>
                        <button type="button" onclick="window.SungoQuoteStudio.closeSubModal()" class="w-8 h-8 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center cursor-pointer"><i class="fas fa-xmark"></i></button>
                    </div>
                    <div>
                        <div class="flex items-center justify-between mb-1">
                            <label class="text-xs font-bold text-slate-700">Lời mở đầu báo giá</label>
                            <button type="button" onclick="window.SungoQuoteStudio.triggerAiStyleSwitch(true); setTimeout(()=>window.SungoQuoteStudio.openDescAndPhotosModal(), 650);" class="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 text-[11px] font-extrabold cursor-pointer">✨ AI viết câu khác</button>
                        </div>
                        <textarea id="sqs-f-intro" rows="2" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-medium outline-none focus:border-emerald-600">${esc(this.pdf.introText)}</textarea>
                    </div>
                    <div>
                        <label class="block text-xs font-bold text-slate-700 mb-1">Mô tả khảo sát / Phương án thi công riêng (tùy chọn)</label>
                        <textarea id="sqs-f-desc" rows="3" placeholder="VD: Lắp áp mái ngói khung nhôm định hình hướng Nam, đi ống gen thẩm mỹ, bàn giao trong 2 ngày..." class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-medium outline-none focus:border-emerald-600">${esc(this.pdf.customDescription)}</textarea>
                    </div>
                    <div>
                        <label class="block text-xs font-bold text-slate-700 mb-1">Ghi chú &amp; Cam kết bảo hành</label>
                        <textarea id="sqs-f-notes" rows="3" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-medium outline-none focus:border-emerald-600">${esc(this.pdf.notes)}</textarea>
                    </div>
                    <div class="space-y-2">
                        <div class="flex items-center justify-between">
                            <span class="text-xs font-bold text-slate-700">Hình ảnh đính kèm trong PDF (${this.pdf.photos.length}/3)</span>
                            ${this.pdf.photos.length < 3 ? `
                                <label class="px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 text-[11px] font-extrabold cursor-pointer">
                                    + Chọn ảnh <input type="file" accept="image/*" multiple class="hidden" onchange="window.SungoQuoteStudio.saveDescFieldsSilently(); window.SungoQuoteStudio.handlePhotoFiles(this.files)">
                                </label>
                            ` : ''}
                        </div>
                        ${this.pdf.photos.map((ph, idx) => `
                            <div class="flex items-center gap-2.5 bg-slate-50 p-2 rounded-xl border border-slate-200">
                                <img src="${esc(ph.uri)}" class="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0" alt="">
                                <input type="text" value="${esc(ph.caption || '')}" oninput="window.SungoQuoteStudio.pdf.photos[${idx}].caption=this.value" placeholder="Chú thích ảnh ${idx + 1} (VD: Hiện trạng mái nhà)..." class="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs bg-white outline-none">
                                <button type="button" onclick="window.SungoQuoteStudio.saveDescFieldsSilently(); window.SungoQuoteStudio.pdf.photos.splice(${idx},1); window.SungoQuoteStudio.openDescAndPhotosModal(); window.SungoQuoteStudio.render();" class="text-rose-500 hover:text-rose-700 px-2 cursor-pointer"><i class="fas fa-trash-can"></i></button>
                            </div>
                        `).join('')}
                    </div>
                    <label class="flex items-center gap-2 text-xs font-bold text-slate-700 pt-1 cursor-pointer">
                        <input id="sqs-f-showimg" type="checkbox" ${this.pdf.showProductImages ? 'checked' : ''} class="w-4 h-4 accent-emerald-600">
                        <span>Hiển thị ảnh nhỏ của từng thiết bị trong bảng báo giá</span>
                    </label>
                    <button type="button" onclick="window.SungoQuoteStudio.saveDescModal()" class="w-full py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-black text-sm shadow-md cursor-pointer">Lưu vào báo giá</button>
                </div>
            `;
        },

        saveDescFieldsSilently() {
            const intro = document.getElementById('sqs-f-intro');
            const desc = document.getElementById('sqs-f-desc');
            const notes = document.getElementById('sqs-f-notes');
            const showImg = document.getElementById('sqs-f-showimg');
            if (intro) this.pdf.introText = intro.value;
            if (desc) this.pdf.customDescription = desc.value;
            if (notes) this.pdf.notes = notes.value;
            if (showImg) this.pdf.showProductImages = showImg.checked;
        },

        saveDescModal() {
            this.saveDescFieldsSilently();
            this.closeSubModal();
            this.render();
        },

        async openSwapModal(lineIdx) {
            this.calc.swapIdx = lineIdx;
            const line = this.calc.items[lineIdx];
            if (!line) return;
            this.calc.swapSearchResults = this.calc.alternatives[line.role_key] || [];
            this.renderSwapModalContent('');
        },

        async searchSwapProducts(kw) {
            const line = this.calc.items[this.calc.swapIdx];
            if (!kw.trim()) {
                this.calc.swapSearchResults = line ? (this.calc.alternatives[line.role_key] || []) : [];
                this.renderSwapModalList();
                return;
            }
            try {
                const res = await fetch(`/api/portal/products?search=${encodeURIComponent(kw.trim())}&limit=20&sort=popular`, {
                    headers: getAuthHeaders()
                });
                const json = await res.json();
                this.calc.swapSearchResults = (json.products || []).filter(p => !p.contact_for_price && (Number(p.price) || Number(p.retail_price)) > 0);
                this.renderSwapModalList();
            } catch (_) {}
        },

        renderSwapModalContent(kw) {
            const line = this.calc.items[this.calc.swapIdx];
            if (!line) return;
            const sub = document.getElementById('sqs-submodal');
            sub.classList.remove('hidden');
            sub.innerHTML = `
                <div class="bg-white w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl p-5 shadow-2xl border border-slate-200 flex flex-col max-h-[88vh]">
                    <div class="flex items-center justify-between mb-3">
                        <h3 class="text-sm sm:text-base font-black text-slate-900 truncate">Đổi thiết bị: ${esc(line.role_label)}</h3>
                        <button type="button" onclick="window.SungoQuoteStudio.closeSubModal()" class="w-8 h-8 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center cursor-pointer"><i class="fas fa-xmark"></i></button>
                    </div>
                    <input type="text" value="${esc(kw)}" oninput="window.SungoQuoteStudio.searchSwapProducts(this.value)" placeholder="Tìm hãng hoặc mã thiết bị khác trong kho SUNGO..." class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs font-semibold mb-3 outline-none focus:border-emerald-600">
                    <div id="sqs-swap-list" class="overflow-y-auto space-y-2 flex-1 pr-1"></div>
                </div>
            `;
            this.renderSwapModalList();
        },

        renderSwapModalList() {
            const box = document.getElementById('sqs-swap-list');
            if (!box) return;
            const line = this.calc.items[this.calc.swapIdx];
            if (this.calc.swapSearchResults.length === 0) {
                box.innerHTML = `<div class="py-10 text-center text-xs text-slate-400">Nhập tên thiết bị để tìm trong kho SUNGO.</div>`;
                return;
            }
            box.innerHTML = this.calc.swapSearchResults.map((p, i) => {
                const isCur = line && Number(line.product.id) === Number(p.id);
                const pr = Number(p.price) || Number(p.retail_price) || 0;
                return `
                    <button type="button" onclick="window.SungoQuoteStudio.selectSwapProduct(${i})" class="w-full text-left p-2.5 rounded-xl border ${isCur ? 'border-emerald-500 bg-emerald-50/60' : 'border-slate-200 hover:bg-slate-50'} flex items-center gap-3 transition cursor-pointer">
                        <img src="${esc(p.image_url || '/assets/no-image.svg')}" onerror="this.src='/assets/no-image.svg'" class="w-11 h-11 rounded-lg object-contain bg-white border border-slate-200 p-1 shrink-0" alt="">
                        <div class="flex-1 min-w-0">
                            <div class="text-xs font-bold text-slate-900 line-clamp-2">${esc(p.product_name)}</div>
                            <div class="text-[11px] font-extrabold text-emerald-700 mt-0.5">${fmtVND(pr)} • ${p.stock_qty > 0 ? 'Sẵn kho' : 'Đặt hàng'}</div>
                        </div>
                        <i class="fas ${isCur ? 'fa-circle-check text-emerald-600' : 'fa-chevron-right text-slate-400'}"></i>
                    </button>
                `;
            }).join('');
        },

        selectSwapProduct(resIdx) {
            const newProd = this.calc.swapSearchResults[resIdx];
            const idx = this.calc.swapIdx;
            if (!newProd || idx === null || !this.calc.items[idx]) return;
            const line = this.calc.items[idx];
            let nextQty = line.qty;
            if (line.role_key === 'PANEL') {
                nextQty = Math.max(4, Math.round((extractWatt(line.product.product_name) * line.qty) / extractWatt(newProd.product_name)));
            } else if (line.role_key === 'BATTERY') {
                nextQty = Math.max(1, Math.round((extractBatKwh(line.product.product_name) * line.qty) / extractBatKwh(newProd.product_name)));
            }
            this.calc.items[idx] = { ...line, qty: nextQty, product: newProd };
            this.calc.hasManualEdits = true;
            this.closeSubModal();
            this.render();
        },

        async openProductPickerModal() {
            const sub = document.getElementById('sqs-submodal');
            sub.classList.remove('hidden');
            sub.innerHTML = `
                <div class="bg-white w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl p-5 shadow-2xl border border-slate-200 flex flex-col max-h-[88vh]">
                    <div class="flex items-center justify-between mb-3">
                        <h3 class="text-base font-black text-slate-900">Thêm thiết bị vào Báo giá</h3>
                        <button type="button" onclick="window.SungoQuoteStudio.closeSubModal()" class="w-8 h-8 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center cursor-pointer"><i class="fas fa-xmark"></i></button>
                    </div>
                    <input type="text" oninput="window.SungoQuoteStudio.searchPickerProducts(this.value)" placeholder="Tìm tấm pin, biến tần, pin lưu trữ, phụ kiện..." class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs font-semibold mb-3 outline-none focus:border-emerald-600">
                    <div id="sqs-picker-list" class="overflow-y-auto space-y-2 flex-1 pr-1"></div>
                </div>
            `;
            await this.searchPickerProducts('');
        },

        async searchPickerProducts(kw) {
            try {
                const res = await fetch(`/api/portal/products?search=${encodeURIComponent(kw.trim())}&limit=25&sort=popular`, {
                    headers: getAuthHeaders()
                });
                const json = await res.json();
                this.pdf.pickerResults = (json.products || []).filter(p => !p.contact_for_price && (Number(p.price) || Number(p.retail_price)) > 0);
                const box = document.getElementById('sqs-picker-list');
                if (!box) return;
                box.innerHTML = this.pdf.pickerResults.map((p, i) => {
                    const retail = Math.max(Number(p.retail_price) || 0, Number(p.price) || 0);
                    const exist = this.pdf.items.find(x => Number(x.product_id) === Number(p.id));
                    return `
                        <div class="p-2.5 rounded-xl border border-slate-200 flex items-center gap-3">
                            <img src="${esc(p.image_url || '/assets/no-image.svg')}" onerror="this.src='/assets/no-image.svg'" class="w-11 h-11 rounded-lg object-contain bg-white border border-slate-200 p-1 shrink-0" alt="">
                            <div class="flex-1 min-w-0">
                                <div class="text-xs font-bold text-slate-900 line-clamp-2">${esc(p.product_name)}</div>
                                <div class="text-[11px] text-slate-500 mt-0.5">Giá lẻ niêm yết: <b class="text-slate-800">${fmtVND(retail)}</b></div>
                            </div>
                            <button type="button" onclick="window.SungoQuoteStudio.addPickedProduct(${i})" class="px-3 py-1.5 rounded-full ${exist ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' : 'bg-emerald-700 text-white'} text-xs font-black shrink-0 cursor-pointer">
                                ${exist ? `Đã chọn (${exist.quantity})` : '+ Thêm'}
                            </button>
                        </div>
                    `;
                }).join('');
            } catch (_) {}
        },

        addPickedProduct(idx) {
            const p = this.pdf.pickerResults[idx];
            if (!p) return;
            const buy = Number(p.price) || Number(p.retail_price) || 0;
            const retail = Math.max(buy, Number(p.retail_price) || buy);
            const exist = this.pdf.items.find(x => Number(x.product_id) === Number(p.id));
            if (exist) {
                exist.quantity += 1;
            } else {
                this.pdf.items.push({
                    product_id: p.id,
                    sku: p.sku || `SP-${p.id}`,
                    product_name: p.product_name,
                    image_url: p.image_url || '',
                    unit: p.unit || 'Bộ',
                    quantity: 1,
                    price: buy,
                    retail_price: retail
                });
            }
            this.render();
            this.searchPickerProducts('');
        },

        // =============================================================
        // RENDER 4 MÀN HÌNH CHÍNH (HUB / CALCULATOR / COMBOS / PDF AI)
        // =============================================================
        render() {
            const body = document.getElementById('sqs-body');
            if (!body) return;
            if (this.activeView === 'calculator') body.innerHTML = this.renderCalculatorView();
            else if (this.activeView === 'combos') body.innerHTML = this.renderCombosView();
            else if (this.activeView === 'pdf') body.innerHTML = this.renderPdfView();
            else body.innerHTML = this.renderHubView();
        },

        renderHubView() {
            const cartLen = (window.STATE && Array.isArray(window.STATE.cart)) ? window.STATE.cart.length : 0;
            const brandTitle = this.brand.shopName || 'Chưa đặt tên cửa hàng / đội thi công của bạn';
            const savedCombos = this.getSavedCombos();
            const sharedCombos = (this.combos || []).slice(0, 6);

            return `
                <div class="max-w-5xl mx-auto space-y-5">
                    <!-- Thẻ thương hiệu đơn vị báo giá -->
                    <div onclick="window.SungoQuoteStudio.openBrandModal()" class="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs flex items-center justify-between gap-3 cursor-pointer hover:border-emerald-400 transition">
                        <div class="flex items-center gap-3 min-w-0">
                            <div class="w-11 h-11 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                                <i class="fas fa-store text-lg"></i>
                            </div>
                            <div class="min-w-0">
                                <div class="text-[10px] font-black uppercase tracking-wider text-emerald-700">Thông tin in trên đầu File Báo giá PDF</div>
                                <div class="text-sm font-black text-slate-900 truncate">${esc(brandTitle)}</div>
                                <div class="text-xs text-slate-500 truncate">${this.brand.phone ? `Hotline / Zalo: ${esc(this.brand.phone)}` : 'Bấm để cài tên cửa hàng & SĐT riêng của bạn'}</div>
                            </div>
                        </div>
                        <span class="px-3 py-1.5 rounded-full bg-emerald-50 text-emerald-800 text-xs font-extrabold shrink-0"><i class="fas fa-pen mr-1"></i>Cài đặt</span>
                    </div>

                    <!-- 3 Tính năng nổi bật chính -->
                    <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <!-- 1. Tính công suất -->
                        <div onclick="window.SungoQuoteStudio.switchView('calculator')" class="md:col-span-1 bg-gradient-to-br from-emerald-900 via-emerald-800 to-teal-900 text-white rounded-2xl p-5 shadow-lg flex flex-col justify-between gap-4 cursor-pointer hover:scale-[1.01] transition">
                            <div class="space-y-2">
                                <span class="inline-block px-2.5 py-0.5 rounded-md bg-amber-400/20 text-amber-300 text-[10px] font-black uppercase tracking-wider">Tư vấn theo tiền điện</span>
                                <h3 class="text-lg font-black leading-snug">⚡ Tính công suất Điện Mặt Trời</h3>
                                <p class="text-xs text-emerald-100 leading-relaxed">Nhập hóa đơn điện hàng tháng → tự tính số kWp, tấm pin, biến tần, lưu trữ, hoàn vốn &amp; gợi ý vật tư chuẩn.</p>
                            </div>
                            <div class="flex items-center justify-between bg-white/10 rounded-xl px-3.5 py-2.5 text-xs font-extrabold">
                                <span>Mở máy tính công suất</span>
                                <i class="fas fa-arrow-right text-amber-300"></i>
                            </div>
                        </div>

                        <!-- 2. Tạo báo giá PDF AI -->
                        <div onclick="window.SungoQuoteStudio.switchView('pdf')" class="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs flex flex-col justify-between gap-4 cursor-pointer hover:border-emerald-500 transition">
                            <div class="space-y-2">
                                <div class="flex items-center justify-between">
                                    <div class="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center"><i class="fas fa-wand-magic-sparkles text-lg"></i></div>
                                    <span class="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-black">Đổi kiểu không trùng</span>
                                </div>
                                <h3 class="text-base font-black text-slate-900">✨ Tạo báo giá PDF AI</h3>
                                <p class="text-xs text-slate-500 leading-relaxed">Tự chọn thiết bị lẻ, lưu thành Combo riêng của Shop, chỉnh % giá báo khách &amp; đổi 8 bố cục A4 độc bản.</p>
                            </div>
                            ${cartLen > 0 ? `
                                <button type="button" onclick="event.stopPropagation(); window.SungoQuoteStudio.loadPdfFromCurrentCart(); window.SungoQuoteStudio.switchView('pdf');" class="w-full py-2.5 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-extrabold text-xs text-left flex items-center justify-between cursor-pointer">
                                    <span>📄 Xuất ngay từ Giỏ hàng (${cartLen} mục)</span>
                                    <i class="fas fa-chevron-right text-[10px]"></i>
                                </button>
                            ` : `
                                <div class="text-xs font-extrabold text-emerald-700 flex items-center justify-between pt-2 border-t border-slate-100">
                                    <span>Tạo &amp; lưu bảng báo giá mới</span><i class="fas fa-arrow-right"></i>
                                </div>
                            `}
                        </div>

                        <!-- 3. Combo đã lưu & chia sẻ -->
                        <div onclick="window.SungoQuoteStudio.switchView('combos')" class="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs flex flex-col justify-between gap-4 cursor-pointer hover:border-amber-400 transition">
                            <div class="space-y-2">
                                <div class="w-10 h-10 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center"><i class="fas fa-cubes text-lg"></i></div>
                                <h3 class="text-base font-black text-slate-900">📦 Combo Của Shop &amp; Gói Chia Sẻ</h3>
                                <p class="text-xs text-slate-500 leading-relaxed">Quản lý các gói Combo tùy chỉnh đã lưu riêng của Shop bạn${sharedCombos.length > 0 ? ` và ${sharedCombos.length} gói mẫu được SUNGO chia sẻ công khai` : ''}.</p>
                            </div>
                            <div class="text-xs font-extrabold text-amber-700 flex items-center justify-between pt-2 border-t border-slate-100">
                                <span>Xem kho Combo (${savedCombos.length + sharedCombos.length})</span><i class="fas fa-arrow-right"></i>
                            </div>
                        </div>
                    </div>

                    <!-- PHẦN 1: COMBO ĐÃ LƯU THEO TÙY CHỈNH CỦA SHOP -->
                    <div class="space-y-3">
                        <div class="flex items-end justify-between gap-2">
                            <div>
                                <h3 class="text-sm sm:text-base font-black text-slate-900">💾 Combo Đã Lưu Của Shop Bạn</h3>
                                <p class="text-xs text-slate-500">Các gói báo giá do chính bạn thiết lập và lưu lại để xuất PDF A4 chỉ bằng 1 chạm</p>
                            </div>
                            <button type="button" onclick="window.SungoQuoteStudio.switchView('pdf')" class="px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-xs font-extrabold shrink-0 cursor-pointer">+ Tạo Combo mới</button>
                        </div>

                        ${savedCombos.length === 0 ? `
                            <div class="bg-white rounded-2xl p-6 border-2 border-dashed border-slate-200 text-center space-y-2.5">
                                <div class="text-xs font-bold text-slate-600">Shop của bạn chưa lưu gói Combo tùy chỉnh nào.</div>
                                <p class="text-[11px] text-slate-400 max-w-md mx-auto">Hãy vào <b>✨ Tạo báo giá PDF AI</b> hoặc <b>⚡ Tính công suất</b>, chọn thiết bị phù hợp rồi bấm <b>💾 Lưu Combo Shop</b> để dùng lại nhanh mỗi lần báo khách!</p>
                                <div class="flex flex-wrap items-center justify-center gap-2 pt-1">
                                    <button type="button" onclick="window.SungoQuoteStudio.switchView('pdf')" class="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold cursor-pointer">✨ Tạo &amp; Lưu Combo ngay</button>
                                    <button type="button" onclick="window.SungoQuoteStudio.switchView('calculator')" class="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer">⚡ Tính theo tiền điện</button>
                                </div>
                            </div>
                        ` : `
                            <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                                ${savedCombos.slice(0, 9).map(cb => `
                                    <div class="bg-white rounded-2xl p-4 border border-emerald-200 shadow-2xs flex flex-col justify-between gap-3">
                                        <div class="space-y-1.5">
                                            <div class="flex items-center justify-between text-[10px] font-black">
                                                <span class="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800">💾 ${esc(cb.system_type || 'SHOP')}${cb.system_kwp > 0 ? ` • ${cb.system_kwp} kWp` : ''}</span>
                                                <span class="text-slate-400">${(cb.items || []).length} hạng mục</span>
                                            </div>
                                            <h4 class="text-xs sm:text-sm font-black text-slate-900 line-clamp-2">${esc(cb.title)}</h4>
                                        </div>
                                        <div class="pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2">
                                            <div>
                                                <div class="text-[10px] text-slate-400">Tổng dự kiến</div>
                                                <div class="text-sm font-black text-emerald-700 font-mono">${fmtVND(cb.total_retail_price)}</div>
                                            </div>
                                            <div class="flex items-center gap-1.5">
                                                <button type="button" onclick="window.SungoQuoteStudio.deleteSavedCombo('${esc(cb.id)}')" class="px-2 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 text-xs font-bold cursor-pointer" title="Xóa combo này"><i class="fas fa-trash-alt"></i></button>
                                                <button type="button" onclick="window.SungoQuoteStudio.loadPdfFromSavedCombo('${esc(cb.id)}')" class="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold cursor-pointer">✨ Xuất PDF</button>
                                            </div>
                                        </div>
                                    </div>
                                `).join('')}
                            </div>
                        `}
                    </div>

                    <!-- PHẦN 2: CHỈ HIỂN THỊ CÁC GÓI COMBO ĐƯỢC HỘI SỞ SUNGO CHỦ ĐỘNG BẬT CHIA SẺ LÊN SHOP -->
                    ${sharedCombos.length > 0 ? `
                        <div class="space-y-3 pt-2 border-t border-slate-200">
                            <div class="flex items-end justify-between">
                                <div>
                                    <h3 class="text-sm sm:text-base font-black text-slate-900">🌐 Gói Combo Mẫu SUNGO Chia Sẻ</h3>
                                    <p class="text-xs text-slate-500">Các gói tham khảo được SUNGO chọn lọc chia sẻ công khai</p>
                                </div>
                                <button type="button" onclick="window.SungoQuoteStudio.switchView('combos')" class="text-xs font-extrabold text-emerald-700 hover:underline cursor-pointer">Xem tất cả →</button>
                            </div>

                            <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                                ${sharedCombos.map(cb => `
                                    <div class="bg-white rounded-2xl p-4 border border-slate-200 shadow-2xs flex flex-col justify-between gap-3">
                                        <div class="space-y-1.5">
                                            <div class="flex items-center justify-between text-[10px] font-black">
                                                <span class="px-2 py-0.5 rounded bg-sky-50 text-sky-800">${esc(cb.system_type)}${cb.system_kwp > 0 ? ` • ${cb.system_kwp} kWp` : ''}</span>
                                                <span class="text-slate-400">${(cb.items || []).length} hạng mục</span>
                                            </div>
                                            <h4 class="text-xs sm:text-sm font-black text-slate-900 line-clamp-2">${esc(cb.title)}</h4>
                                        </div>
                                        <div class="pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2">
                                            <div>
                                                <div class="text-[10px] text-slate-400">Giá lẻ niêm yết</div>
                                                <div class="text-sm font-black text-emerald-700 font-mono">${fmtVND(cb.total_retail_price || cb.total_price)}</div>
                                            </div>
                                            <div class="flex items-center gap-1.5">
                                                <button type="button" onclick="window.SungoQuoteStudio.switchView('combos')" class="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer">Chi tiết</button>
                                                <button type="button" onclick="window.SungoQuoteStudio.loadPdfFromCombo(${cb.id})" class="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold cursor-pointer">✨ Xuất PDF</button>
                                            </div>
                                        </div>
                                    </div>
                                `).join('')}
                            </div>
                        </div>
                    ` : ''}
                </div>
            `;
        },

        renderCalculatorView() {
            const presets = [
                { l: '1.5 tr', v: 1500000 },
                { l: '2.5 tr', v: 2500000 },
                { l: '4 tr', v: 4000000 },
                { l: '6 tr', v: 6000000 },
                { l: '10 tr', v: 10000000 },
                { l: '15 tr', v: 15000000 }
            ];
            const ratios = [
                { l: '30% ban ngày', s: 'Dùng nhiều buổi tối', v: 0.3 },
                { l: '50% cân bằng', s: 'Sinh hoạt cả ngày', v: 0.5 },
                { l: '70% ban ngày', s: 'Văn phòng, cửa hàng', v: 0.7 }
            ];
            const sz = this.getEffectiveCalcSizing();
            const totalEquip = this.calc.items.reduce((s, it) => s + ((Number(it.product.price) || Number(it.product.retail_price) || 0) * it.qty), 0);

            return `
                <div class="max-w-5xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                    <!-- Cột trái: Thông số đầu vào -->
                    <div class="lg:col-span-5 space-y-4">
                        <div class="bg-white rounded-2xl p-4 border border-slate-200 space-y-3">
                            <div class="text-xs sm:text-sm font-black text-slate-900"><i class="fas fa-bolt text-emerald-600 mr-1.5"></i>1. Hóa đơn tiền điện trung bình / tháng</div>
                            <div class="flex flex-wrap gap-1.5">
                                ${presets.map(p => `
                                    <button type="button" onclick="window.SungoQuoteStudio.setCalcBill(${p.v}, true)" class="px-3 py-1.5 rounded-full text-xs font-extrabold border transition cursor-pointer ${this.calc.monthlyBill === p.v ? 'bg-emerald-700 text-white border-emerald-700' : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'}">${p.l}</button>
                                `).join('')}
                            </div>
                            <div class="flex items-center border border-slate-300 rounded-xl px-3 py-2 bg-slate-50">
                                <input type="number" step="100000" value="${this.calc.monthlyBill}" onchange="window.SungoQuoteStudio.setCalcBill(Number(this.value||1500000), false)" class="flex-1 bg-transparent text-sm font-black text-slate-900 outline-none">
                                <span class="text-xs font-extrabold text-emerald-700">${fmtCompact(this.calc.monthlyBill)}/tháng</span>
                            </div>
                            <div class="text-[11px] text-slate-500">Sản lượng tiêu thụ ước tính: ~<b>${sz.est_consumption_kwh.toLocaleString('vi-VN')} kWh/tháng</b></div>
                        </div>

                        <div class="bg-white rounded-2xl p-4 border border-slate-200 space-y-3">
                            <div class="text-xs sm:text-sm font-black text-slate-900"><i class="fas fa-sliders text-emerald-600 mr-1.5"></i>2. Giải pháp vận hành &amp; Nguồn lưới</div>
                            <div class="grid grid-cols-2 gap-2.5">
                                <button type="button" onclick="window.SungoQuoteStudio.calc.systemMode='HYBRID'; window.SungoQuoteStudio.fetchCalculatorRecommendation();" class="p-3 rounded-xl border-2 text-left transition cursor-pointer ${this.calc.systemMode === 'HYBRID' ? 'border-emerald-600 bg-emerald-50/60' : 'border-slate-200 bg-slate-50'}">
                                    <div class="text-xs font-black text-slate-900">🔋 Hybrid (Có lưu trữ)</div>
                                    <div class="text-[11px] text-slate-500 mt-1">Dùng cả ngày &amp; đêm, dự phòng mất điện EVN</div>
                                </button>
                                <button type="button" onclick="window.SungoQuoteStudio.calc.systemMode='ON_GRID'; window.SungoQuoteStudio.fetchCalculatorRecommendation();" class="p-3 rounded-xl border-2 text-left transition cursor-pointer ${this.calc.systemMode === 'ON_GRID' ? 'border-emerald-600 bg-emerald-50/60' : 'border-slate-200 bg-slate-50'}">
                                    <div class="text-xs font-black text-slate-900">☀️ Hòa lưới bám tải</div>
                                    <div class="text-[11px] text-slate-500 mt-1">Vốn đầu tư thấp, giảm mạnh điện ban ngày</div>
                                </button>
                            </div>

                            <div class="grid grid-cols-2 gap-2 bg-slate-100 p-1 rounded-xl">
                                <button type="button" onclick="window.SungoQuoteStudio.calc.phaseMode='1P'; window.SungoQuoteStudio.fetchCalculatorRecommendation();" class="py-2 rounded-lg text-xs font-extrabold transition cursor-pointer ${this.calc.phaseMode === '1P' ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600'}">Điện 1 Pha (220V)</button>
                                <button type="button" onclick="window.SungoQuoteStudio.calc.phaseMode='3P'; window.SungoQuoteStudio.fetchCalculatorRecommendation();" class="py-2 rounded-lg text-xs font-extrabold transition cursor-pointer ${this.calc.phaseMode === '3P' ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600'}">Điện 3 Pha (380V)</button>
                            </div>

                            <div class="grid grid-cols-3 gap-2">
                                ${ratios.map(r => `
                                    <button type="button" onclick="window.SungoQuoteStudio.calc.dayRatio=${r.v}; window.SungoQuoteStudio.fetchCalculatorRecommendation();" class="p-2 rounded-xl border text-center transition cursor-pointer ${this.calc.dayRatio === r.v ? 'border-emerald-600 bg-emerald-50/70' : 'border-slate-200 bg-slate-50'}">
                                        <div class="text-[11px] font-black text-slate-900">${r.l}</div>
                                        <div class="text-[10px] text-slate-500 truncate">${r.s}</div>
                                    </button>
                                `).join('')}
                            </div>
                        </div>
                    </div>

                    <!-- Cột phải: Kết quả kỹ thuật & Danh mục vật tư gợi ý -->
                    <div class="lg:col-span-7 space-y-4">
                        <div class="bg-gradient-to-br from-emerald-950 via-emerald-900 to-teal-950 text-white rounded-2xl p-5 shadow-lg space-y-4">
                            <div class="flex items-start justify-between gap-3">
                                <div>
                                    <div class="text-[10px] font-black uppercase tracking-wider text-emerald-300">Cấu hình khuyến nghị</div>
                                    <div class="text-2xl sm:text-3xl font-black mt-0.5">${sz.system_kwp} kWp <span class="text-sm font-bold text-emerald-300">• ${this.calc.systemMode === 'HYBRID' ? 'Hybrid' : 'Hòa lưới'}</span></div>
                                </div>
                                <div class="bg-white/10 rounded-xl px-3 py-2 text-right">
                                    <div class="text-[10px] text-emerald-200">Tiết kiệm dự kiến</div>
                                    <div class="text-sm font-black text-amber-300">~${fmtCompact(sz.monthly_savings_vnd)}/tháng</div>
                                </div>
                            </div>
                            <div class="grid grid-cols-3 gap-2.5 text-xs">
                                <div class="bg-white/10 rounded-xl p-2.5"><div class="font-black text-sm">${sz.panel_count} tấm</div><div class="text-[10px] text-emerald-200">Pin N-Type ${sz.panel_watt}Wp</div></div>
                                <div class="bg-white/10 rounded-xl p-2.5"><div class="font-black text-sm">${sz.inverter_kw} kW</div><div class="text-[10px] text-emerald-200">Biến tần ${this.calc.phaseMode === '3P' ? '3 Pha' : '1 Pha'}</div></div>
                                <div class="bg-white/10 rounded-xl p-2.5"><div class="font-black text-sm">${this.calc.systemMode === 'HYBRID' ? `${sz.battery_kwh} kWh` : 'Không cần'}</div><div class="text-[10px] text-emerald-200">Lưu trữ Lithium</div></div>
                                <div class="bg-white/10 rounded-xl p-2.5"><div class="font-black text-sm">~${sz.roof_area_m2} m²</div><div class="text-[10px] text-emerald-200">Diện tích mái cần</div></div>
                                <div class="bg-white/10 rounded-xl p-2.5"><div class="font-black text-sm">~${sz.monthly_gen_kwh} kWh</div><div class="text-[10px] text-emerald-200">Sản lượng / tháng</div></div>
                                <div class="bg-white/10 rounded-xl p-2.5"><div class="font-black text-sm">~${sz.payback_years} năm</div><div class="text-[10px] text-emerald-200">Thời gian hoàn vốn</div></div>
                            </div>
                        </div>

                        <div class="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200 space-y-3">
                            <div class="flex items-center justify-between">
                                <h3 class="text-sm font-black text-slate-900"><i class="fas fa-box-open text-emerald-600 mr-1.5"></i>Vật tư thực tế gợi ý từ kho SUNGO</h3>
                                ${this.calc.hasManualEdits ? `<button type="button" onclick="window.SungoQuoteStudio.fetchCalculatorRecommendation()" class="px-2.5 py-1 rounded-lg bg-slate-100 text-emerald-700 text-xs font-bold cursor-pointer">Đặt lại</button>` : ''}
                            </div>

                            ${this.calc.source === 'ERP_COMBO' && this.calc.matchedCombo && !this.calc.hasManualEdits ? `
                                <div class="p-3 rounded-xl bg-emerald-50 border border-emerald-300 flex items-center justify-between gap-2">
                                    <div>
                                        <div class="text-[10px] font-black text-emerald-700 uppercase">⚡ Đang áp dụng Gói Combo chuẩn SUNGO</div>
                                        <div class="text-xs font-black text-slate-900">${esc(this.calc.matchedCombo.title)}</div>
                                    </div>
                                    <button type="button" onclick="window.SungoQuoteStudio.calc.mode='equipment'; window.SungoQuoteStudio.fetchCalculatorRecommendation();" class="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-[11px] font-extrabold text-emerald-800 shrink-0 cursor-pointer">Tính lẻ</button>
                                </div>
                            ` : (this.calc.mode === 'equipment' && this.calc.nearbyCombos.length > 0 ? `
                                <div class="flex items-center justify-between text-xs text-slate-500">
                                    <span>Đang tính lẻ theo thiết bị chủ lực SUNGO</span>
                                    <button type="button" onclick="window.SungoQuoteStudio.calc.mode='auto'; window.SungoQuoteStudio.fetchCalculatorRecommendation();" class="font-extrabold text-emerald-700 cursor-pointer">Ưu tiên gói Combo</button>
                                </div>
                            ` : '')}

                            ${sz.phase_hint ? `
                                <div onclick="window.SungoQuoteStudio.calc.phaseMode='3P'; window.SungoQuoteStudio.fetchCalculatorRecommendation();" class="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-center gap-2 cursor-pointer">
                                    <i class="fas fa-circle-info text-amber-600"></i><span>${esc(sz.phase_hint)}</span>
                                </div>
                            ` : ''}

                            ${this.calc.loading ? `
                                <div class="py-10 text-center text-slate-400 text-xs font-bold"><i class="fas fa-spinner fa-spin text-xl text-emerald-600 mb-2"></i><div>Đang đồng bộ cấu hình từ SUNGO ERP...</div></div>
                            ` : `
                                <div class="divide-y divide-slate-100">
                                    ${this.calc.items.map((line, idx) => {
                                        const up = Number(line.product.price) || Number(line.product.retail_price) || 0;
                                        return `
                                            <div class="py-3 flex items-center gap-3">
                                                <img src="${esc(line.product.image_url || '/assets/no-image.svg')}" onerror="this.src='/assets/no-image.svg'" class="w-13 h-13 rounded-xl object-contain bg-slate-50 border border-slate-200 p-1 shrink-0" style="width:52px;height:52px" alt="">
                                                <div class="flex-1 min-w-0">
                                                    <div class="flex items-center justify-between gap-2">
                                                        <span class="text-[10px] font-black text-emerald-700 uppercase truncate">${esc(line.role_label)}</span>
                                                        <button type="button" onclick="window.SungoQuoteStudio.openSwapModal(${idx})" class="px-2 py-0.5 rounded-full bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[10px] font-extrabold shrink-0 cursor-pointer"><i class="fas fa-arrows-rotate mr-1"></i>Đổi</button>
                                                    </div>
                                                    <div class="text-xs sm:text-sm font-bold text-slate-900 line-clamp-2 mt-0.5">${esc(line.product.product_name)}</div>
                                                    <div class="flex items-center justify-between mt-1.5 gap-2">
                                                        <span class="text-xs text-slate-500 font-medium">${fmtVND(up)} / ${esc(line.product.unit || 'Bộ')}</span>
                                                        <div class="inline-flex items-center border border-slate-300 rounded-lg bg-slate-50">
                                                            <button type="button" onclick="window.SungoQuoteStudio.adjustCalcQty(${idx}, -1)" class="w-6 h-6 text-xs font-black text-slate-700 hover:bg-slate-200 cursor-pointer">-</button>
                                                            <span class="w-8 text-center text-xs font-black">${line.qty}</span>
                                                            <button type="button" onclick="window.SungoQuoteStudio.adjustCalcQty(${idx}, 1)" class="w-6 h-6 text-xs font-black text-slate-700 hover:bg-slate-200 cursor-pointer">+</button>
                                                        </div>
                                                    </div>
                                                </div>
                                                <div class="text-xs sm:text-sm font-black text-emerald-800 font-mono shrink-0">${fmtCompact(up * line.qty)}</div>
                                            </div>
                                        `;
                                    }).join('')}
                                </div>

                                <div class="pt-3 border-t border-slate-200 flex items-center justify-between">
                                    <span class="text-xs sm:text-sm font-bold text-slate-700">Tạm tính vật tư chính:</span>
                                    <span class="text-lg font-black text-emerald-800 font-mono">${fmtVND(totalEquip)}</span>
                                </div>

                                <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                                    <button type="button" onclick="window.SungoQuoteStudio.saveCalcAsShopCombo()" class="py-3 px-3 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border-2 border-amber-400 font-black text-xs flex items-center justify-center gap-1.5 cursor-pointer">
                                        <i class="fas fa-bookmark text-amber-600"></i> Lưu Combo Shop
                                    </button>
                                    <button type="button" onclick="window.SungoQuoteStudio.loadPdfFromCalculator()" class="py-3 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border-2 border-emerald-600 font-black text-xs flex items-center justify-center gap-1.5 cursor-pointer">
                                        <i class="fas fa-wand-magic-sparkles text-emerald-700"></i> Xuất PDF AI
                                    </button>
                                    <button type="button" onclick="window.SungoQuoteStudio.putCalculatorToCart()" class="py-3 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-black text-xs shadow-md flex items-center justify-center gap-1.5 cursor-pointer">
                                        <i class="fas fa-cart-plus"></i> Thêm vào giỏ
                                    </button>
                                </div>
                            `}
                        </div>
                    </div>
                </div>
            `;
        },

        setCalcBill(val, autoPhase) {
            const v = Math.max(300000, Math.min(500000000, Math.round(val)));
            this.calc.monthlyBill = v;
            if (autoPhase) {
                if (v >= 9000000 && this.calc.phaseMode === '1P') this.calc.phaseMode = '3P';
                else if (v <= 4000000 && this.calc.phaseMode === '3P') this.calc.phaseMode = '1P';
            }
            this.fetchCalculatorRecommendation();
        },

        adjustCalcQty(idx, delta) {
            const it = this.calc.items[idx];
            if (!it) return;
            const nq = it.qty + delta;
            if (nq <= 0) this.calc.items.splice(idx, 1);
            else it.qty = nq;
            this.calc.hasManualEdits = true;
            this.render();
        },

        putCalculatorToCart() {
            const sz = this.getEffectiveCalcSizing();
            const items = this.calc.items.map(it => {
                const pr = Number(it.product.price) || Number(it.product.retail_price) || 0;
                const rp = Math.max(pr, Number(it.product.retail_price) || pr);
                return {
                    product_id: it.product.id,
                    sku: it.product.sku || '',
                    product_name: it.product.product_name,
                    image_url: it.product.image_url || '',
                    unit: it.product.unit || 'Bộ',
                    price: pr,
                    retail_price: rp,
                    quantity: it.qty
                };
            });
            this.promptPutPackageToCart(`Cấu hình ${sz.system_kwp} kWp`, items);
        },

        renderCombosView() {
            const savedCombos = this.getSavedCombos();
            const filters = [
                { k: 'ALL', l: 'Tất cả gói' },
                { k: 'HYBRID', l: '⚡ Hybrid Lưu trữ' },
                { k: 'ONGRID', l: '☀️ Hòa lưới' },
                { k: 'PUMP', l: '💧 Bơm Solar' }
            ];
            const list = this.comboFilter === 'ALL'
                ? this.combos
                : this.combos.filter(c => String(c.system_type || '').toUpperCase().includes(this.comboFilter));

            return `
                <div class="max-w-5xl mx-auto space-y-5">
                    <!-- COMBO ĐÃ LƯU RIÊNG CỦA SHOP -->
                    <div class="space-y-3">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <h3 class="text-sm sm:text-base font-black text-slate-900">💾 Combo Đã Lưu Riêng Của Shop (${savedCombos.length})</h3>
                                <p class="text-xs text-slate-500">Các gói thiết bị do chính Shop bạn tự phối &amp; lưu riêng — dùng xuất PDF 1 chạm hoặc đặt hàng nhanh</p>
                            </div>
                            <button type="button" onclick="window.SungoQuoteStudio.switchView('pdf')" class="px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold cursor-pointer">+ Tạo &amp; Lưu Combo mới</button>
                        </div>

                        ${savedCombos.length === 0 ? `
                            <div class="bg-white rounded-2xl p-6 border-2 border-dashed border-slate-200 text-center text-xs text-slate-500">
                                Chưa có gói Combo đã lưu nào. Vào mục <b>Tạo báo giá PDF AI</b> chọn thiết bị rồi bấm <b>💾 Lưu Combo Shop</b> để lưu lại!
                            </div>
                        ` : `
                            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                                ${savedCombos.map(cb => `
                                    <div class="bg-white rounded-2xl border-2 border-emerald-200 shadow-xs p-4 sm:p-5 flex flex-col justify-between gap-4">
                                        <div class="space-y-2.5">
                                            <div class="flex items-center justify-between gap-2">
                                                <span class="px-2.5 py-0.5 rounded-md bg-emerald-50 text-emerald-800 text-[11px] font-black">💾 ${esc(cb.system_type || 'SHOP')}${cb.system_kwp > 0 ? ` • ${cb.system_kwp} kWp` : ''}</span>
                                                <button type="button" onclick="window.SungoQuoteStudio.deleteSavedCombo('${esc(cb.id)}')" class="text-rose-500 hover:text-rose-700 text-xs font-bold cursor-pointer"><i class="fas fa-trash-alt mr-1"></i>Xóa</button>
                                            </div>
                                            <h3 class="text-base font-black text-slate-900 leading-snug">${esc(cb.title)}</h3>
                                            <div class="bg-slate-50 rounded-xl border border-slate-200/80 divide-y divide-slate-200/60 max-h-48 overflow-y-auto">
                                                ${(cb.items || []).map(it => `
                                                    <div class="px-3 py-2 flex items-center gap-2 text-xs">
                                                        <div class="flex-1 min-w-0 font-bold text-slate-800 truncate">${esc(it.product_name)}</div>
                                                        <span class="font-extrabold text-emerald-700 shrink-0">SL: ${it.quantity} ${esc(it.unit || 'Bộ')}</span>
                                                    </div>
                                                `).join('')}
                                            </div>
                                        </div>
                                        <div class="space-y-2.5 pt-2 border-t border-slate-100">
                                            <div class="flex items-center justify-between">
                                                <span class="text-xs font-bold text-slate-500">Tổng báo giá dự kiến:</span>
                                                <span class="text-base font-black text-emerald-700 font-mono">${fmtVND(cb.total_retail_price)}</span>
                                            </div>
                                            <div class="grid grid-cols-2 gap-2">
                                                <button type="button" onclick="window.SungoQuoteStudio.loadPdfFromSavedCombo('${esc(cb.id)}')" class="py-2.5 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-600 font-extrabold text-xs cursor-pointer">✨ Báo giá PDF</button>
                                                <button type="button" onclick="window.SungoQuoteStudio.selectSavedComboToCart('${esc(cb.id)}')" class="py-2.5 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold text-xs cursor-pointer">🛒 Đặt vào giỏ</button>
                                            </div>
                                        </div>
                                    </div>
                                `).join('')}
                            </div>
                        `}
                    </div>

                    <!-- GÓI COMBO MẪU SUNGO CHIA SẺ (CHỈ HIỆN KHI HỘI SỞ BẬT CHIA SẺ) -->
                    ${this.combos.length > 0 ? `
                        <div class="space-y-3 pt-3 border-t border-slate-200">
                            <div>
                                <h3 class="text-sm sm:text-base font-black text-slate-900">🌐 Gói Combo Mẫu SUNGO Chia Sẻ (${this.combos.length})</h3>
                                <p class="text-xs text-slate-500">Các gói tham khảo được SUNGO Hội sở chia sẻ công khai</p>
                            </div>
                            <div class="flex flex-wrap gap-2">
                                ${filters.map(f => `
                                    <button type="button" onclick="window.SungoQuoteStudio.comboFilter='${f.k}'; window.SungoQuoteStudio.render();" class="px-3.5 py-2 rounded-xl text-xs font-extrabold border transition cursor-pointer ${this.comboFilter === f.k ? 'bg-emerald-700 text-white border-emerald-700' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'}">${f.l}</button>
                                `).join('')}
                            </div>

                            ${list.length === 0 ? `
                                <div class="bg-white rounded-2xl p-8 text-center text-slate-400 text-xs font-bold">Không có gói chia sẻ nào thuộc phân hệ này.</div>
                            ` : `
                                <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    ${list.map(cb => `
                                        <div class="bg-white rounded-2xl border border-slate-200 shadow-xs p-4 sm:p-5 flex flex-col justify-between gap-4">
                                            <div class="space-y-2.5">
                                                <div class="flex items-center justify-between gap-2">
                                                    <span class="px-2.5 py-0.5 rounded-md bg-sky-50 text-sky-800 text-[11px] font-black">${esc(cb.system_type)}${cb.system_kwp > 0 ? ` • ${cb.system_kwp} kWp` : ''}</span>
                                                    ${cb.badge_label ? `<span class="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-black">${esc(cb.badge_label)}</span>` : ''}
                                                </div>
                                                <h3 class="text-base font-black text-slate-900 leading-snug">${esc(cb.title)}</h3>
                                                ${cb.subtitle ? `<p class="text-xs text-slate-500">${esc(cb.subtitle)}</p>` : ''}

                                                <div class="bg-slate-50 rounded-xl border border-slate-200/80 divide-y divide-slate-200/60 max-h-60 overflow-y-auto">
                                                    ${(cb.items || []).map(it => `
                                                        <div class="px-3 py-2 flex items-center gap-2.5 text-xs">
                                                            <img src="${esc(it.image_url || '/assets/no-image.svg')}" onerror="this.src='/assets/no-image.svg'" class="w-9 h-9 rounded-lg object-contain bg-white border border-slate-200 p-0.5 shrink-0" alt="">
                                                            <div class="flex-1 min-w-0 font-bold text-slate-800 truncate">${esc(it.product_name)}</div>
                                                            <span class="font-extrabold text-emerald-700 shrink-0">SL: ${it.quantity} ${esc(it.unit || 'Bộ')}</span>
                                                        </div>
                                                    `).join('')}
                                                </div>
                                            </div>

                                            <div class="space-y-3 pt-2 border-t border-slate-100">
                                                <div class="flex items-center justify-between">
                                                    <span class="text-xs font-bold text-slate-500">Tổng vật tư trọn gói:</span>
                                                    <span class="text-lg font-black text-emerald-700 font-mono">${fmtVND(cb.total_price)}</span>
                                                </div>
                                                <div class="grid grid-cols-2 gap-2.5">
                                                    <button type="button" onclick="window.SungoQuoteStudio.loadPdfFromCombo(${cb.id})" class="py-2.5 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-600 font-extrabold text-xs flex items-center justify-center gap-1.5 cursor-pointer">
                                                        <i class="fas fa-wand-magic-sparkles text-emerald-700"></i> Báo giá PDF
                                                    </button>
                                                    <button type="button" onclick="window.SungoQuoteStudio.selectComboToCart(${cb.id})" class="py-2.5 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold text-xs shadow-sm cursor-pointer">
                                                        Chọn gói này
                                                    </button>
                                                </div>
                                            </div>
                                        </div>
                                    `).join('')}
                                </div>
                            `}
                        </div>
                    ` : ''}
                </div>
            `;
        },

        selectComboToCart(comboId) {
            const cb = this.combos.find(c => Number(c.id) === Number(comboId));
            if (!cb) return;
            const items = (cb.items || []).map(it => ({
                product_id: it.product_id,
                sku: it.sku || '',
                product_name: it.product_name,
                image_url: it.image_url || '',
                unit: it.unit || 'Bộ',
                price: Number(it.price) || 0,
                retail_price: Math.max(Number(it.retail_price) || 0, Number(it.price) || 0),
                quantity: it.quantity
            }));
            this.promptPutPackageToCart(cb.title, items);
        },

        renderPdfView() {
            const sum = this.computeQuoteSummary();
            const pal = this.pdf.style.palette || PALETTES[0];
            const adjOpts = [-5, 0, 5, 10, 15];
            const canSeeMargin = window.STATE && window.STATE.canViewWholesale && sum.estimatedDealerMargin > 0;

            return `
                <div class="max-w-5xl mx-auto space-y-3.5">
                    <!-- THANH TÁC VỤ TINH GỌN (ĐỔI KIỂU AI • THÊM ẢNH • MÔ TẢ • SỬA GIÁ & KHÁCH • XUẤT PDF) -->
                    <div class="bg-white rounded-2xl p-2.5 sm:p-3 border border-slate-200 shadow-xs flex flex-wrap items-center justify-between gap-2">
                        <div class="flex flex-wrap items-center gap-2">
                            <button type="button" onclick="window.SungoQuoteStudio.triggerAiStyleSwitch(false)" style="background:${pal.primaryDark}" class="px-3.5 py-2 rounded-xl text-white font-black text-xs flex items-center gap-1.5 shadow-sm hover:opacity-95 transition cursor-pointer">
                                ${this.pdf.switchingStyle ? `<i class="fas fa-spinner fa-spin text-amber-300"></i>` : `<i class="fas fa-wand-magic-sparkles text-amber-300"></i>`}
                                <span>Đổi kiểu AI</span>
                            </button>

                            <label class="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition">
                                <i class="fas fa-image text-emerald-600"></i>
                                <span>${this.pdf.photos.length > 0 ? `Ảnh (${this.pdf.photos.length}/3)` : 'Thêm ảnh'}</span>
                                <input type="file" accept="image/*" multiple class="hidden" onchange="window.SungoQuoteStudio.handlePhotoFiles(this.files)">
                            </label>

                            <button type="button" onclick="window.SungoQuoteStudio.openDescAndPhotosModal()" class="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition">
                                <i class="fas fa-pen-to-square text-emerald-600"></i>
                                <span>${this.pdf.customDescription.trim() ? 'Đã có mô tả' : 'Mô tả'}</span>
                            </button>

                            <button type="button" onclick="window.SungoQuoteStudio.pdf.showEditPanel=!window.SungoQuoteStudio.pdf.showEditPanel; window.SungoQuoteStudio.render();" class="px-3 py-2 rounded-xl ${this.pdf.showEditPanel ? 'bg-emerald-100 text-emerald-900 border border-emerald-400' : 'bg-slate-100 hover:bg-slate-200 text-slate-800'} font-bold text-xs flex items-center gap-1.5 cursor-pointer transition">
                                <i class="fas fa-sliders text-emerald-700"></i>
                                <span>Sửa giá &amp; Khách (${this.pdf.items.length})</span>
                            </button>

                            <button type="button" onclick="window.SungoQuoteStudio.saveCurrentPdfAsShopCombo()" class="px-3 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer transition" title="Lưu cấu hình thiết bị này thành gói Combo riêng của Shop">
                                <i class="fas fa-bookmark text-amber-600"></i>
                                <span>Lưu Combo Shop</span>
                            </button>
                        </div>

                        <button type="button" onclick="window.SungoQuoteStudio.exportPdfPrint()" style="background:${pal.primary}" class="w-full sm:w-auto py-2.5 px-5 rounded-xl text-white font-black text-xs sm:text-sm shadow-md hover:opacity-95 flex items-center justify-center gap-2 cursor-pointer">
                            <i class="fas fa-file-pdf"></i> Xuất &amp; Tải PDF A4
                        </button>
                    </div>

                    <!-- KHUNG CHỈNH NHANH KHÁCH HÀNG, ĐƠN GIÁ & VẬT TƯ (ẨN/HIỆN GỌN GÀNG) -->
                    ${this.pdf.showEditPanel ? `
                        <div class="bg-white rounded-2xl p-4 border border-emerald-200 shadow-xs space-y-4">
                            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                                <div>
                                    <label class="block text-[11px] font-bold text-slate-500 mb-1">Tên hệ thống / gói báo giá</label>
                                    <input type="text" value="${esc(this.pdf.projectTitle)}" oninput="window.SungoQuoteStudio.pdf.projectTitle=this.value" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold outline-none focus:border-emerald-600">
                                </div>
                                <div class="grid grid-cols-2 gap-2">
                                    <div>
                                        <label class="block text-[11px] font-bold text-slate-500 mb-1">Tên khách hàng</label>
                                        <input type="text" value="${esc(this.pdf.clientName)}" oninput="window.SungoQuoteStudio.pdf.clientName=this.value" placeholder="VD: Anh Minh" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold outline-none focus:border-emerald-600">
                                    </div>
                                    <div>
                                        <label class="block text-[11px] font-bold text-slate-500 mb-1">SĐT khách hàng</label>
                                        <input type="tel" value="${esc(this.pdf.clientPhone)}" oninput="window.SungoQuoteStudio.pdf.clientPhone=this.value" placeholder="09xx..." class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold outline-none focus:border-emerald-600">
                                    </div>
                                </div>
                                <div>
                                    <label class="block text-[11px] font-bold text-slate-500 mb-1">Địa điểm lắp đặt</label>
                                    <input type="text" value="${esc(this.pdf.clientAddress)}" oninput="window.SungoQuoteStudio.pdf.clientAddress=this.value" placeholder="Địa chỉ công trình..." class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold outline-none focus:border-emerald-600">
                                </div>
                                <div class="grid grid-cols-2 gap-2">
                                    <div>
                                        <label class="block text-[11px] font-bold text-slate-500 mb-1">Nhân công &amp; lắp đặt (đ)</label>
                                        <input type="number" step="100000" value="${this.pdf.installFee}" onchange="window.SungoQuoteStudio.pdf.installFee=Number(this.value||0); window.SungoQuoteStudio.render();" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold outline-none focus:border-emerald-600">
                                    </div>
                                    <div>
                                        <label class="block text-[11px] font-bold text-slate-500 mb-1">Thuế VAT</label>
                                        <select onchange="window.SungoQuoteStudio.pdf.vatPct=Number(this.value); window.SungoQuoteStudio.render();" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold bg-white outline-none">
                                            <option value="0" ${this.pdf.vatPct === 0 ? 'selected' : ''}>Không VAT (0%)</option>
                                            <option value="8" ${this.pdf.vatPct === 8 ? 'selected' : ''}>VAT 8%</option>
                                            <option value="10" ${this.pdf.vatPct === 10 ? 'selected' : ''}>VAT 10%</option>
                                        </select>
                                    </div>
                                </div>
                            </div>

                            <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                                <div class="flex flex-wrap items-center gap-1.5">
                                    <span class="text-xs font-bold text-slate-600 mr-1">Điều chỉnh giá báo khách (so với giá lẻ):</span>
                                    ${adjOpts.map(v => `
                                        <button type="button" onclick="window.SungoQuoteStudio.pdf.priceAdjPct=${v}; window.SungoQuoteStudio.render();" class="px-2.5 py-1 rounded-full text-xs font-extrabold border cursor-pointer ${this.pdf.priceAdjPct === v ? 'bg-emerald-700 text-white border-emerald-700' : 'bg-slate-50 text-slate-700 border-slate-200'}">${v === 0 ? 'Niêm yết (0%)' : (v > 0 ? `+${v}%` : `${v}%`)}</button>
                                    `).join('')}
                                </div>
                                <div class="flex items-center gap-2">
                                    <button type="button" onclick="window.SungoQuoteStudio.openBrandModal()" class="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer">Sửa tên cửa hàng</button>
                                    <button type="button" onclick="window.SungoQuoteStudio.openProductPickerModal()" class="px-3 py-1.5 rounded-xl bg-emerald-700 text-white text-xs font-extrabold cursor-pointer">+ Thêm thiết bị</button>
                                </div>
                            </div>

                            ${this.pdf.items.length > 0 ? `
                                <div class="divide-y divide-slate-100 max-h-56 overflow-y-auto border border-slate-200 rounded-xl px-3">
                                    ${this.pdf.items.map((it, idx) => `
                                        <div class="py-2 flex items-center justify-between gap-2 text-xs">
                                            <div class="font-bold text-slate-800 truncate flex-1">${idx + 1}. ${esc(it.product_name)}</div>
                                            <div class="inline-flex items-center border border-slate-300 rounded-lg bg-slate-50">
                                                <button type="button" onclick="window.SungoQuoteStudio.adjustPdfItemQty(${idx}, -1)" class="w-6 h-6 font-black cursor-pointer">-</button>
                                                <span class="w-8 text-center font-black">${it.quantity}</span>
                                                <button type="button" onclick="window.SungoQuoteStudio.adjustPdfItemQty(${idx}, 1)" class="w-6 h-6 font-black cursor-pointer">+</button>
                                            </div>
                                            <button type="button" onclick="window.SungoQuoteStudio.pdf.items.splice(${idx},1); window.SungoQuoteStudio.render();" class="text-rose-500 hover:text-rose-700 px-1.5 cursor-pointer"><i class="fas fa-xmark"></i></button>
                                        </div>
                                    `).join('')}
                                </div>
                            ` : ''}

                            <div class="flex justify-end">
                                <button type="button" onclick="window.SungoQuoteStudio.pdf.showEditPanel=false; window.SungoQuoteStudio.render();" class="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-extrabold cursor-pointer">Xong • Cập nhật bản xem trước</button>
                            </div>
                        </div>
                    ` : ''}

                    ${canSeeMargin ? `
                        <div class="bg-amber-50 border border-amber-200 rounded-2xl px-4 py-2.5 flex items-center gap-2.5 text-xs text-amber-900">
                            <i class="fas fa-lock text-amber-600"></i>
                            <span><b>Lợi nhuận gộp dự kiến của bạn: +${fmtVND(sum.estimatedDealerMargin)}</b> (Chỉ hiển thị nội bộ cho tài khoản Đại lý, tuyệt đối không in ra file PDF gửi khách).</span>
                        </div>
                    ` : ''}

                    <!-- TỜ A4 XEM TRƯỚC TRỰC QUAN -->
                    ${this.pdf.items.length === 0 ? `
                        <div class="bg-white rounded-2xl p-12 border border-slate-200 text-center space-y-3">
                            <div class="w-14 h-14 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center mx-auto text-2xl"><i class="fas fa-file-invoice"></i></div>
                            <h3 class="text-base font-black text-slate-900">Chưa có thiết bị nào trong bảng báo giá</h3>
                            <p class="text-xs text-slate-500 max-w-md mx-auto">Chọn vật tư trực tiếp từ kho SUNGO hoặc tính tự động theo hóa đơn tiền điện để xuất báo giá PDF A4.</p>
                            <div class="flex items-center justify-center gap-2.5 pt-2">
                                <button type="button" onclick="window.SungoQuoteStudio.openProductPickerModal()" class="px-4 py-2.5 rounded-xl bg-emerald-700 text-white text-xs font-extrabold cursor-pointer">+ Chọn từ kho vật tư</button>
                                <button type="button" onclick="window.SungoQuoteStudio.switchView('calculator')" class="px-4 py-2.5 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-300 text-xs font-extrabold cursor-pointer">⚡ Tính theo tiền điện</button>
                            </div>
                        </div>
                    ` : `
                        <div class="bg-slate-200/80 p-2 sm:p-5 rounded-2xl border border-slate-300/80">
                            <div class="max-w-[820px] mx-auto shadow-xl rounded-xl overflow-hidden">
                                ${this.buildA4HtmlDocument(sum, false)}
                            </div>
                        </div>
                    `}
                </div>
            `;
        },

        adjustPdfItemQty(idx, delta) {
            const it = this.pdf.items[idx];
            if (!it) return;
            const nq = it.quantity + delta;
            if (nq <= 0) this.pdf.items.splice(idx, 1);
            else it.quantity = nq;
            this.render();
        }
    };

    window.SungoQuoteStudio = Studio;
    window.openShopQuoteHub = function (view) {
        Studio.open(view || 'hub');
    };
})();
