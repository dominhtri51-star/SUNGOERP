const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const pool = require('../config/database');

const fallbackFile = path.join(__dirname, '../data/boq-combos.json');

// =========================================================================
// 1. PHÂN QUYỀN QUẢN TRỊ MẪU BÁO GIÁ / COMBO BOQ
// =========================================================================
function canManageBoqCombos(req) {
    if (!req.user) return false;
    const activeCode = String(req.user.active_company_code || (req.company && req.company.code) || 'HQ').toUpperCase().trim();
    // Mẫu Combo BOQ dùng chung Tập đoàn — chỉ Hội sở mới được tạo/sửa/xóa
    if (!req.user.is_holding_admin && activeCode !== 'HQ') return false;
    const role = String(req.user.hq_role || req.user.role || '').toUpperCase().trim();
    const managerRoles = [
        'ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR',
        'SALE_ADMIN', 'TRUONG_PHONG_KD', 'SALE_LEAD'
    ];
    if (managerRoles.includes(role)) return true;

    let customMods = req.user.custom_modules || [];
    if (typeof customMods === 'string') {
        try { customMods = JSON.parse(customMods); } catch (_) { customMods = []; }
    }
    if (Array.isArray(customMods)) {
        if (customMods.some(m => [
            '*', '*:EDIT', 'all', 'admin-boq-combos', 'admin-boq-combos:EDIT'
        ].includes(String(m).trim()))) {
            return true;
        }
    }
    return false;
}

// =========================================================================
// 2. AI QUOTE VISUAL STYLE ENGINE (100% CONTENT & PRICE INVARIANT)
// Học hỏi & nâng cấp từ kiến trúc VattuSolar: Chỉ biến đổi token bố cục,
// phông chữ, bảng màu & khung bảng. Tuyệt đối KHÔNG chạm vào tên SP, SL, giá!
// =========================================================================
const QUOTE_LAYOUT_ARCHETYPES = [
    {
        id: 'minimal-swiss',
        name: 'Kỹ Thuật Tối Giản Bắc Âu',
        shortDesc: 'Bố cục thoáng sạch kiểu kiến trúc Bắc Âu, bảng kẻ ngang thanh mảnh tinh tế'
    },
    {
        id: 'executive-split',
        name: 'Doanh Nghiệp Hiện Đại',
        shortDesc: 'Header chia 2 cột đối xứng, dải màu thương hiệu đỉnh trang, tiêu đề viền dọc nổi bật'
    },
    {
        id: 'banner-hero',
        name: 'Tập Đoàn Năng Lượng',
        shortDesc: 'Banner đầu trang tràn viền sang trọng, khung thông tin khách hàng nổi bật'
    },
    {
        id: 'classic-contract',
        name: 'Hồ Sơ Dự Thầu Truyền Thống',
        shortDesc: 'Chữ Serif trang trọng, khung viền đôi chuẩn hợp đồng & hồ sơ thầu kỹ thuật Việt Nam'
    },
    {
        id: 'sidebar-accent',
        name: 'Studio Kỹ Sư Solar',
        shortDesc: 'Thanh màu dọc chạy suốt mép trái trang A4, thẻ thông tin 3 cột chuyên nghiệp'
    },
    {
        id: 'industrial-grid',
        name: 'Bản Vẽ Cơ Điện M&E',
        shortDesc: 'Khung tên kỹ thuật dạng bản vẽ CAD / M&E công nghiệp, lưới ô rõ ràng sắc nét'
    },
    {
        id: 'luxury-villa',
        name: 'Biệt Thự Cao Cấp',
        shortDesc: 'Tiêu đề căn giữa thanh lịch, hoa văn phân cách tinh tế dành cho chủ biệt thự'
    },
    {
        id: 'compact-pro',
        name: 'Báo Giá Tinh Gọn 1 Trang A4',
        shortDesc: 'Tối ưu khoảng cách gọn gàng, đặt Ghi chú & Tổng kết vừa khít trên 1 trang A4'
    }
];

const QUOTE_COLOR_PALETTES = [
    {
        id: 'teal-ocean',
        name: 'Xanh Ngọc Biển (Deep Teal)',
        primary: '#0d9488',
        primaryDark: '#134e4a',
        primarySoft: '#f0fdfa',
        accent: '#0f766e',
        accentSoft: '#f0fdfa',
        accentBorder: '#99f6e4',
        accentText: '#115e59',
        border: '#cbd5e1',
        surfaceAlt: '#f8fafc'
    },
    {
        id: 'sungo-gold',
        name: 'Vàng Hoàng Kim (Sungo Gold)',
        primary: '#d97706',
        primaryDark: '#0f172a',
        primarySoft: '#fffbeb',
        accent: '#f59e0b',
        accentSoft: '#fef3c7',
        accentBorder: '#fcd34d',
        accentText: '#78350f',
        border: '#cbd5e1',
        surfaceAlt: '#fffdf5'
    },
    {
        id: 'emerald-solar',
        name: 'Xanh Năng Lượng (Emerald)',
        primary: '#059669',
        primaryDark: '#064e3b',
        primarySoft: '#ecfdf5',
        accent: '#d97706',
        accentSoft: '#fffbeb',
        accentBorder: '#fde68a',
        accentText: '#78350f',
        border: '#cbd5e1',
        surfaceAlt: '#f8fafc'
    },
    {
        id: 'navy-executive',
        name: 'Xanh Hải Quân (Royal Navy)',
        primary: '#1d4ed8',
        primaryDark: '#1e3a8a',
        primarySoft: '#eff6ff',
        accent: '#0284c7',
        accentSoft: '#f0f9ff',
        accentBorder: '#bae6fd',
        accentText: '#0c4a6e',
        border: '#cbd5e1',
        surfaceAlt: '#f8fafc'
    },
    {
        id: 'slate-obsidian',
        name: 'Đen Than Chì (Obsidian)',
        primary: '#334155',
        primaryDark: '#0f172a',
        primarySoft: '#f1f5f9',
        accent: '#ca8a04',
        accentSoft: '#fefce8',
        accentBorder: '#fef08a',
        accentText: '#713f12',
        border: '#cbd5e1',
        surfaceAlt: '#f8fafc'
    },
    {
        id: 'amber-bronze',
        name: 'Đồng Hoàng Gia (Solar Bronze)',
        primary: '#b45309',
        primaryDark: '#78350f',
        primarySoft: '#fffbeb',
        accent: '#92400e',
        accentSoft: '#fef3c7',
        accentBorder: '#fcd34d',
        accentText: '#78350f',
        border: '#d6d3d1',
        surfaceAlt: '#fafaf9'
    },
    {
        id: 'indigo-tech',
        name: 'Xanh Công Nghệ (Indigo Tech)',
        primary: '#4338ca',
        primaryDark: '#312e81',
        primarySoft: '#eef2ff',
        accent: '#6366f1',
        accentSoft: '#f5f3ff',
        accentBorder: '#c7d2fe',
        accentText: '#312e81',
        border: '#cbd5e1',
        surfaceAlt: '#f8fafc'
    },
    {
        id: 'burgundy-trust',
        name: 'Đỏ Đô Doanh Nghiệp (Burgundy)',
        primary: '#be123c',
        primaryDark: '#881337',
        primarySoft: '#fff1f2',
        accent: '#9f1239',
        accentSoft: '#fff1f2',
        accentBorder: '#fecdd3',
        accentText: '#881337',
        border: '#d4d4d8',
        surfaceAlt: '#fafafa'
    },
    {
        id: 'cobalt-cyan',
        name: 'Xanh Điện Tử (Cobalt M&E)',
        primary: '#0369a1',
        primaryDark: '#0c4a6e',
        primarySoft: '#e0f2fe',
        accent: '#0891b2',
        accentSoft: '#ecfeff',
        accentBorder: '#a5f3fc',
        accentText: '#164e63',
        border: '#cbd5e1',
        surfaceAlt: '#f8fafc'
    },
    {
        id: 'graphite-orange',
        name: 'Xám Kỹ Thuật & Cam Năng Lượng',
        primary: '#ea580c',
        primaryDark: '#18181b',
        primarySoft: '#fff7ed',
        accent: '#c2410c',
        accentSoft: '#fff7ed',
        accentBorder: '#fed7aa',
        accentText: '#7c2d12',
        border: '#d4d4d8',
        surfaceAlt: '#fafafa'
    }
];

const QUOTE_FONTS = {
    'clean-system': {
        name: 'Hiện đại sắc nét (System Sans)',
        bodyFont: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif',
        headingFont: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif'
    },
    'modern-sans': {
        name: 'Tối giản thanh lịch (Inter/Helvetica)',
        bodyFont: '"Inter", "Helvetica Neue", Helvetica, "Segoe UI", Arial, sans-serif',
        headingFont: '"Inter", "Helvetica Neue", Helvetica, "Segoe UI", Arial, sans-serif'
    },
    'classic-serif': {
        name: 'Hợp đồng trang trọng (Serif)',
        bodyFont: '"Times New Roman", Georgia, Cambria, serif',
        headingFont: 'Georgia, "Times New Roman", serif'
    },
    'editorial-mix': {
        name: 'Tiêu đề sang trọng + Bảng hiện đại',
        bodyFont: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        headingFont: 'Georgia, "Palatino Linotype", "Times New Roman", serif'
    },
    'tech-grotesk': {
        name: 'Kỹ thuật Cơ Điện (Tech Sans)',
        bodyFont: '"Trebuchet MS", "Segoe UI", Roboto, Arial, sans-serif',
        headingFont: '"Arial Black", "Segoe UI", Roboto, sans-serif'
    }
};

const TABLE_VARIANTS = ['striped', 'clean-line', 'full-grid', 'soft-cards'];
const CORNER_STYLES = ['sharp', 'soft', 'modern'];
const FONT_IDS = Object.keys(QUOTE_FONTS);

function generateAiQuoteStyleVariation(opts = {}) {
    const candidateArchetypes = opts.preferredArchetype && QUOTE_LAYOUT_ARCHETYPES.some(a => a.id === opts.preferredArchetype)
        ? QUOTE_LAYOUT_ARCHETYPES.filter(a => a.id === opts.preferredArchetype)
        : QUOTE_LAYOUT_ARCHETYPES.filter(a => a.id !== opts.excludeArchetype);

    const arch = candidateArchetypes[Math.floor(Math.random() * candidateArchetypes.length)] || QUOTE_LAYOUT_ARCHETYPES[0];

    const candidatePalettes = QUOTE_COLOR_PALETTES.filter(p => p.id !== opts.excludePaletteId);
    const pal = candidatePalettes[Math.floor(Math.random() * candidatePalettes.length)] || QUOTE_COLOR_PALETTES[0];

    let fontId = 'clean-system';
    let tableVariant = 'striped';
    let cornerStyle = 'modern';

    switch (arch.id) {
        case 'classic-contract':
            fontId = 'classic-serif';
            tableVariant = 'full-grid';
            cornerStyle = 'sharp';
            break;
        case 'industrial-grid':
            fontId = 'tech-grotesk';
            tableVariant = 'full-grid';
            cornerStyle = 'sharp';
            break;
        case 'luxury-villa':
            fontId = 'editorial-mix';
            tableVariant = 'clean-line';
            cornerStyle = 'soft';
            break;
        case 'minimal-swiss':
            fontId = 'modern-sans';
            tableVariant = Math.random() > 0.45 ? 'striped' : 'clean-line';
            cornerStyle = 'sharp';
            break;
        case 'banner-hero':
            fontId = 'clean-system';
            tableVariant = Math.random() > 0.5 ? 'striped' : 'soft-cards';
            cornerStyle = 'modern';
            break;
        case 'sidebar-accent':
            fontId = Math.random() > 0.5 ? 'modern-sans' : 'clean-system';
            tableVariant = 'striped';
            cornerStyle = 'soft';
            break;
        case 'compact-pro':
            fontId = 'clean-system';
            tableVariant = Math.random() > 0.5 ? 'full-grid' : 'striped';
            cornerStyle = 'soft';
            break;
        default:
            fontId = Math.random() > 0.5 ? 'clean-system' : 'modern-sans';
            tableVariant = Math.random() > 0.5 ? 'striped' : 'clean-line';
            cornerStyle = 'modern';
            break;
    }

    return {
        archetype: arch.id,
        paletteId: pal.id,
        fontId,
        tableVariant,
        cornerStyle,
        styleLabel: `${arch.name} • ${pal.name}`,
        aiReason: arch.shortDesc,
        source: 'generative-engine'
    };
}

function sanitizeQuoteVisualStyle(raw, fallback) {
    const base = fallback || generateAiQuoteStyleVariation();
    if (!raw || typeof raw !== 'object') return base;

    const archetype = QUOTE_LAYOUT_ARCHETYPES.some(a => a.id === raw.archetype) ? raw.archetype : base.archetype;
    const pal = QUOTE_COLOR_PALETTES.find(p => p.id === raw.paletteId)
        || QUOTE_COLOR_PALETTES.find(p => p.id === base.paletteId)
        || QUOTE_COLOR_PALETTES[0];
    const fontId = FONT_IDS.includes(raw.fontId) ? raw.fontId : base.fontId;
    const tableVariant = TABLE_VARIANTS.includes(raw.tableVariant) ? raw.tableVariant : base.tableVariant;
    const cornerStyle = CORNER_STYLES.includes(raw.cornerStyle) ? raw.cornerStyle : base.cornerStyle;
    const archInfo = QUOTE_LAYOUT_ARCHETYPES.find(a => a.id === archetype) || QUOTE_LAYOUT_ARCHETYPES[0];

    return {
        archetype,
        paletteId: pal.id,
        fontId,
        tableVariant,
        cornerStyle,
        styleLabel: `${archInfo.name} • ${pal.name}`,
        aiReason: typeof raw.aiReason === 'string' && raw.aiReason.trim()
            ? raw.aiReason.trim().slice(0, 180)
            : archInfo.shortDesc,
        source: raw.source === 'ai-llm' ? 'ai-llm' : 'ai-free'
    };
}

// =========================================================================
// 3. CẤU HÌNH MẶC ĐỊNH & GÓI COMBO MẪU KHỞI TẠO (DÙNG SKU THỰC TẾ TRONG KHO)
// =========================================================================
const DEFAULT_CALCULATOR_CONFIG = {
    match_combo_first: true,
    combo_tolerance_pct: 22,
    panel_sku: 'SP0366',
    battery_sku: 'SP0165',
    inverters: {
        HYBRID_1P: {
            up_to_5kw: 'SP0404',
            up_to_8kw: 'SP0404',
            up_to_12kw: 'SP0500',
            over_12kw: 'SP0500'
        },
        HYBRID_3P: {
            up_to_10kw: '',
            up_to_15kw: '',
            over_15kw: ''
        },
        ONGRID_1P: {
            up_to_5kw: 'SP0041',
            up_to_10kw: 'SP0041'
        },
        ONGRID_3P: {
            up_to_15kw: '',
            over_15kw: ''
        }
    },
    cabinets: {
        HYBRID_1P: 'SP0428',
        HYBRID_3P: '',
        ONGRID_1P: '',
        ONGRID_3P: ''
    },
    extra_items: []
};

function sanitizeCalculatorConfig(raw) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const cleanSku = (v) => String(v || '').trim().toUpperCase().slice(0, 60);
    const tol = Number(src.combo_tolerance_pct);

    const invSrc = (src.inverters && typeof src.inverters === 'object') ? src.inverters : {};
    const cabSrc = (src.cabinets && typeof src.cabinets === 'object') ? src.cabinets : {};

    const extraRaw = Array.isArray(src.extra_items) ? src.extra_items : [];
    const extraItems = extraRaw
        .map(it => ({
            sku: cleanSku(it && it.sku),
            role_label: String((it && it.role_label) || 'VẬT TƯ PHỤ & PHỤ KIỆN LẮP ĐẶT').trim().slice(0, 90),
            qty_mode: ['FIXED', 'PER_PANEL', 'PER_KWP'].includes(String(it && it.qty_mode).toUpperCase())
                ? String(it.qty_mode).toUpperCase()
                : 'FIXED',
            qty_factor: Math.max(0.05, Math.min(500, Number(it && it.qty_factor) || 1))
        }))
        .filter(it => it.sku)
        .slice(0, 15);

    return {
        match_combo_first: src.match_combo_first !== false,
        combo_tolerance_pct: Number.isFinite(tol) ? Math.max(5, Math.min(50, Math.round(tol))) : DEFAULT_CALCULATOR_CONFIG.combo_tolerance_pct,
        panel_sku: src.panel_sku !== undefined ? cleanSku(src.panel_sku) : DEFAULT_CALCULATOR_CONFIG.panel_sku,
        battery_sku: src.battery_sku !== undefined ? cleanSku(src.battery_sku) : DEFAULT_CALCULATOR_CONFIG.battery_sku,
        inverters: {
            HYBRID_1P: {
                up_to_5kw: invSrc.HYBRID_1P?.up_to_5kw !== undefined ? cleanSku(invSrc.HYBRID_1P.up_to_5kw) : DEFAULT_CALCULATOR_CONFIG.inverters.HYBRID_1P.up_to_5kw,
                up_to_8kw: invSrc.HYBRID_1P?.up_to_8kw !== undefined ? cleanSku(invSrc.HYBRID_1P.up_to_8kw) : DEFAULT_CALCULATOR_CONFIG.inverters.HYBRID_1P.up_to_8kw,
                up_to_12kw: invSrc.HYBRID_1P?.up_to_12kw !== undefined ? cleanSku(invSrc.HYBRID_1P.up_to_12kw) : DEFAULT_CALCULATOR_CONFIG.inverters.HYBRID_1P.up_to_12kw,
                over_12kw: invSrc.HYBRID_1P?.over_12kw !== undefined ? cleanSku(invSrc.HYBRID_1P.over_12kw) : DEFAULT_CALCULATOR_CONFIG.inverters.HYBRID_1P.over_12kw
            },
            HYBRID_3P: {
                up_to_10kw: cleanSku(invSrc.HYBRID_3P?.up_to_10kw),
                up_to_15kw: cleanSku(invSrc.HYBRID_3P?.up_to_15kw),
                over_15kw: cleanSku(invSrc.HYBRID_3P?.over_15kw)
            },
            ONGRID_1P: {
                up_to_5kw: invSrc.ONGRID_1P?.up_to_5kw !== undefined ? cleanSku(invSrc.ONGRID_1P.up_to_5kw) : DEFAULT_CALCULATOR_CONFIG.inverters.ONGRID_1P.up_to_5kw,
                up_to_10kw: invSrc.ONGRID_1P?.up_to_10kw !== undefined ? cleanSku(invSrc.ONGRID_1P.up_to_10kw) : DEFAULT_CALCULATOR_CONFIG.inverters.ONGRID_1P.up_to_10kw
            },
            ONGRID_3P: {
                up_to_15kw: cleanSku(invSrc.ONGRID_3P?.up_to_15kw),
                over_15kw: cleanSku(invSrc.ONGRID_3P?.over_15kw)
            }
        },
        cabinets: {
            HYBRID_1P: cabSrc.HYBRID_1P !== undefined ? cleanSku(cabSrc.HYBRID_1P) : DEFAULT_CALCULATOR_CONFIG.cabinets.HYBRID_1P,
            HYBRID_3P: cleanSku(cabSrc.HYBRID_3P),
            ONGRID_1P: cleanSku(cabSrc.ONGRID_1P),
            ONGRID_3P: cleanSku(cabSrc.ONGRID_3P)
        },
        extra_items: extraItems
    };
}

const DEFAULT_STRATEGY = {
    featured_skus: [
        'SP0366', 'SP0404', 'SP0294', 'SP0165', 'SP0391',
        'SP0333', 'SP0529', 'SP0318', 'SP0066', 'SP0261', 'SP0372'
    ],
    sku_badges: {
        'SP0366': '🔥 Sẵn kho lớn - Chủ lực',
        'SP0404': '⭐ Hybrid 6kW IP65 bán chạy',
        'SP0294': '⚡ Luxpower 6.5kW BH 6 năm',
        'SP0165': '🔥 Lưu trữ 16kWh BH 5 năm',
        'SP0391': '🛡️ Lưu trữ 16kWh BH 10 năm IP65',
        'SP0333': '🛡️ Sungrow 6kW BH 10 năm',
        'SP0529': '🔥 Cergy 12kW 1 đổi 1',
        'SP0318': '💧 Bơm Solpump 5.5kW sẵn kho',
        'SP0066': '💧 Motor bơm DC 1.5kW sẵn kho',
        'SP0261': '🔋 Độc lập 6.5kW giá tối ưu'
    },
    default_by_system: {
        HYBRID: { panel_sku: 'SP0366', inverter_sku: 'SP0404', battery_sku: 'SP0165' },
        ONGRID: { panel_sku: 'SP0366', inverter_sku: 'SP0041', battery_sku: '' },
        PUMP: { panel_sku: 'SP0366', inverter_sku: 'SP0318', battery_sku: '' },
        OFFGRID: { panel_sku: 'SP0366', inverter_sku: 'SP0261', battery_sku: 'SP0372' }
    },
    calculator_config: DEFAULT_CALCULATOR_CONFIG,
    auto_ai_pdf_default: true,
    promo_note: 'Ưu tiên tư vấn các cấu hình sẵn kho dưới đây để xuất hàng ngay trong ngày & tối ưu biên lợi nhuận.'
};

function getStarterCombos() {
    return [
        {
            combo_code: 'CB-HYB-3TR-5Y',
            title: 'Combo Hybrid 7.38kWp + Pin 16kWh — Tiền Điện ~3 Triệu (BH 5 Năm)',
            subtitle: 'Cấu hình chủ lực sẵn kho dễ chốt nhất cho hộ gia đình dùng điện cả ngày & đêm',
            system_type: 'HYBRID',
            category_tag: 'Combo 5 Năm • Tiền điện 3 Triệu',
            badge_label: '🔥 Hàng Hot Sẵn Kho',
            system_kwp: 7.38,
            monthly_bill_suggest: 3000000,
            warranty_years: 5,
            phase_type: '1_PHASE',
            is_priority: true,
            is_active: true,
            sort_order: 1,
            include_labor: true,
            items: [
                { sku: 'SP0366', quantity: 12, price_mode: 'TIER_2' },
                { sku: 'SP0404', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0165', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0428', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0361', quantity: 50, price_mode: 'TIER_2' },
                { sku: 'SP0400', quantity: 28, price_mode: 'TIER_2' },
                { sku: 'PC35', quantity: 16, price_mode: 'TIER_2' },
                { sku: 'SP0033', quantity: 6, price_mode: 'TIER_2' }
            ],
            labor_items: [
                { name: 'Nhân công lắp đặt giàn pin PV, đấu nối Inverter Hybrid & cấu hình BMS', unit: 'Trọn gói', qty: 1, price: 6500000, wholesale: 5000000 },
                { name: 'Vật tư phụ thi công, tiếp địa chống sét & vận chuyển tận công trình', unit: 'Gói', qty: 1, price: 2500000, wholesale: 2000000 }
            ],
            technical_notes: '• Bảo hành Tấm pin 12 năm vật lý / 25 năm hiệu suất; Inverter & Pin lưu trữ chính hãng 5 năm.\n• Hàng sẵn kho xuất ngay, hỗ trợ giám sát sản lượng 24/7 qua điện thoại.'
        },
        {
            combo_code: 'CB-HYB-3TR-10Y',
            title: 'Combo Hybrid Cao Cấp 7.38kWp + Pin 16kWh IP65 — Bảo Hành 10 Năm',
            subtitle: 'Sungrow MG6RL + Pin GG Power 16kWh IP65 chuẩn chống nước, bảo hành dài hạn 10 năm',
            system_type: 'HYBRID',
            category_tag: 'Combo 10 Năm • Tiền điện 3 Triệu',
            badge_label: '🛡️ Bảo Hành 10 Năm',
            system_kwp: 7.38,
            monthly_bill_suggest: 3200000,
            warranty_years: 10,
            phase_type: '1_PHASE',
            is_priority: true,
            is_active: true,
            sort_order: 2,
            include_labor: true,
            items: [
                { sku: 'SP0366', quantity: 12, price_mode: 'TIER_2' },
                { sku: 'SP0333', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0391', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0428', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0361', quantity: 50, price_mode: 'TIER_2' },
                { sku: 'SP0400', quantity: 28, price_mode: 'TIER_2' },
                { sku: 'SP0033', quantity: 6, price_mode: 'TIER_2' }
            ],
            labor_items: [
                { name: 'Nhân công thi công trọn gói chuẩn kỹ thuật cao cấp & tiếp địa an toàn', unit: 'Trọn gói', qty: 1, price: 7500000, wholesale: 5500000 },
                { name: 'Vật tư phụ tủ điện bảo vệ AC/DC & vận chuyển thiết bị', unit: 'Gói', qty: 1, price: 2500000, wholesale: 2000000 }
            ],
            technical_notes: '• Gói VIP Bảo hành chính hãng 10 năm cho cả Biến tần Hybrid Sungrow & Pin lưu trữ GG Power IP65.\n• Tấm pin 2 mặt kính N-Type bảo hành 12 năm.'
        },
        {
            combo_code: 'CB-HYB-5TR-12KW',
            title: 'Combo Hybrid 12.3kWp + Lưu Trữ 16kWh — Tiền Điện 5–6 Triệu (Cergy 12kW)',
            subtitle: 'Dành cho biệt thự, văn phòng, quán cafe dùng điều hòa công suất lớn (BH 5 năm 1 đổi 1)',
            system_type: 'HYBRID',
            category_tag: 'Combo 5 Năm • Tiền điện 5 Triệu',
            badge_label: '⚡ Công Suất Lớn 12kW',
            system_kwp: 12.3,
            monthly_bill_suggest: 5500000,
            warranty_years: 5,
            phase_type: '1_PHASE',
            is_priority: false,
            is_active: true,
            sort_order: 3,
            include_labor: true,
            items: [
                { sku: 'SP0366', quantity: 20, price_mode: 'TIER_2' },
                { sku: 'SP0529', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0165', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0428', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0361', quantity: 80, price_mode: 'TIER_2' },
                { sku: 'SP0400', quantity: 48, price_mode: 'TIER_2' },
                { sku: 'SP0033', quantity: 8, price_mode: 'TIER_2' }
            ],
            labor_items: [
                { name: 'Nhân công lắp đặt hệ thống Hybrid 12kWp, tủ ATS & cấu hình vận hành', unit: 'Trọn gói', qty: 1, price: 10500000, wholesale: 8000000 },
                { name: 'Tiếp địa chống sét, ống ruột gà & vận chuyển cẩu hàng', unit: 'Gói', qty: 1, price: 3500000, wholesale: 2800000 }
            ],
            technical_notes: '• Biến tần Cergy 12kW bảo hành 5 năm 1 đổi 1; mở rộng song song dễ dàng khi tăng nhu cầu.'
        },
        {
            combo_code: 'CB-ONG-2TR-6KW',
            title: 'Combo Hòa Lưới Bám Tải 6.15kWp — Tiền Điện 2–3 Triệu/Tháng',
            subtitle: 'Giải pháp tiết kiệm điện ban ngày hoàn vốn nhanh nhất cho hộ kinh doanh, văn phòng',
            system_type: 'ONGRID',
            category_tag: 'Tiền điện 2-3 Triệu • Bám Tải',
            badge_label: '⭐ Hoàn Vốn Nhanh',
            system_kwp: 6.15,
            monthly_bill_suggest: 2500000,
            warranty_years: 5,
            phase_type: '1_PHASE',
            is_priority: true,
            is_active: true,
            sort_order: 4,
            include_labor: true,
            items: [
                { sku: 'SP0366', quantity: 10, price_mode: 'TIER_2' },
                { sku: 'SP0041', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0427', quantity: 2, price_mode: 'TIER_2' },
                { sku: 'SP0431', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0425', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0361', quantity: 40, price_mode: 'TIER_2' },
                { sku: 'SP0400', quantity: 24, price_mode: 'TIER_2' },
                { sku: 'SP0033', quantity: 4, price_mode: 'TIER_2' }
            ],
            labor_items: [
                { name: 'Nhân công lắp đặt hệ thống Hòa lưới Bám tải 6kWp & cài đặt chống phát ngược', unit: 'Trọn gói', qty: 1, price: 5500000, wholesale: 4200000 }
            ],
            technical_notes: '• Hệ thống hòa lưới bám tải thông minh, tự động điều tiết theo phụ tải tiêu thụ thực tế.'
        },
        {
            combo_code: 'CB-ONG-5TR-10KW',
            title: 'Combo Hòa Lưới Bám Tải 11.07kWp — Tiền Điện 4–5 Triệu/Tháng',
            subtitle: 'Cấu hình 18 tấm 615Wp + Inverter Senergy 10kW chuyên cho cửa hàng, xưởng nhỏ dùng điện ngày',
            system_type: 'ONGRID',
            category_tag: 'Tiền điện 5 Triệu • Bám Tải',
            badge_label: '☀️ Kinh Doanh Ban Ngày',
            system_kwp: 11.07,
            monthly_bill_suggest: 4800000,
            warranty_years: 5,
            phase_type: '1_PHASE',
            is_priority: false,
            is_active: true,
            sort_order: 5,
            include_labor: true,
            items: [
                { sku: 'SP0366', quantity: 18, price_mode: 'TIER_2' },
                { sku: 'SP0179', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0427', quantity: 2, price_mode: 'TIER_2' },
                { sku: 'SP0431', quantity: 2, price_mode: 'TIER_2' },
                { sku: 'SP0424', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0361', quantity: 70, price_mode: 'TIER_2' },
                { sku: 'SP0400', quantity: 42, price_mode: 'TIER_2' },
                { sku: 'SP0033', quantity: 6, price_mode: 'TIER_2' }
            ],
            labor_items: [
                { name: 'Nhân công lắp đặt hệ Hòa lưới 11kWp, đấu tủ bảo vệ & vận chuyển trọn gói', unit: 'Trọn gói', qty: 1, price: 8500000, wholesale: 6500000 }
            ],
            technical_notes: '• Thời gian hoàn vốn dự kiến chỉ từ 2.5 - 3 năm cho mặt bằng kinh doanh ban ngày.'
        },
        {
            combo_code: 'CB-PUMP-5K5-SOLPUMP',
            title: 'Combo Bơm Nước NLMT 5.5kW (5HP–7.5HP) — Tưới Rẫy Công Suất Lớn',
            subtitle: 'Biến tần bơm Solpump 5.5kW + 12 tấm pin 615Wp chạy trực tiếp nắng không tốn tiền điện/dầu',
            system_type: 'PUMP',
            category_tag: 'Bơm Nước 5.5kW • Sẵn Kho',
            badge_label: '🔥 Bơm Sẵn Kho Bán Chạy',
            system_kwp: 7.38,
            monthly_bill_suggest: 3500000,
            warranty_years: 1,
            phase_type: '3_PHASE',
            is_priority: true,
            is_active: true,
            sort_order: 6,
            include_labor: true,
            items: [
                { sku: 'SP0366', quantity: 12, price_mode: 'TIER_2' },
                { sku: 'SP0318', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0427', quantity: 2, price_mode: 'TIER_2' },
                { sku: 'SP0431', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0361', quantity: 50, price_mode: 'TIER_2' },
                { sku: 'SP0400', quantity: 28, price_mode: 'TIER_2' },
                { sku: 'SP0033', quantity: 4, price_mode: 'TIER_2' }
            ],
            labor_items: [
                { name: 'Nhân công lắp giàn pin bơm nước, đấu tủ biến tần bơm & căn chỉnh tần số MPPT', unit: 'Trọn gói', qty: 1, price: 4500000, wholesale: 3500000 }
            ],
            technical_notes: '• Tương thích bơm hỏa tiễn / bơm ly tâm 3HP - 5.5HP; khởi động mềm bảo vệ cháy cuộn dây motor.'
        },
        {
            combo_code: 'CB-PUMP-DC-1K5',
            title: 'Combo Bơm Nước DC 1.5kW (2HP) Trực Tiếp — Vùng Không Điện Lưới',
            subtitle: 'Motor DC 1.5kW cắm thẳng 4 tấm pin 615Wp chạy êm, siêu bền, cực kỳ dễ lắp đặt',
            system_type: 'PUMP',
            category_tag: 'Bơm DC 2HP • Giá Rẻ Sẵn Kho',
            badge_label: '💧 Gọn Nhẹ Dễ Chốt',
            system_kwp: 2.46,
            monthly_bill_suggest: 1200000,
            warranty_years: 1,
            phase_type: '1_PHASE',
            is_priority: true,
            is_active: true,
            sort_order: 7,
            include_labor: false,
            items: [
                { sku: 'SP0366', quantity: 4, price_mode: 'TIER_2' },
                { sku: 'SP0066', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0427', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0361', quantity: 20, price_mode: 'TIER_2' },
                { sku: 'SP0033', quantity: 2, price_mode: 'TIER_2' }
            ],
            labor_items: [],
            technical_notes: '• Cắm trực tiếp tấm pin mặt trời là chạy, không cần biến tần rời, phù hợp rẫy xa điện lưới.'
        },
        {
            combo_code: 'CB-OFF-6K5-16KWH',
            title: 'Combo Độc Lập Off-Grid 6.5kW + Lưu Trữ 16kWh — Nhà Vườn / Vùng Xa',
            subtitle: 'Biến tần Anern 6500W kèm WiFi + 10 tấm 615Wp + Pin Lithium 16kWh tự chủ điện 24/24',
            system_type: 'OFFGRID',
            category_tag: 'Combo Độc Lập • Sẵn Kho',
            badge_label: '🔋 Tự Chủ Điện 100%',
            system_kwp: 6.15,
            monthly_bill_suggest: 2500000,
            warranty_years: 5,
            phase_type: '1_PHASE',
            is_priority: true,
            is_active: true,
            sort_order: 8,
            include_labor: true,
            items: [
                { sku: 'SP0366', quantity: 10, price_mode: 'TIER_2' },
                { sku: 'SP0261', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0372', quantity: 1, price_mode: 'TIER_2' },
                { sku: 'SP0427', quantity: 2, price_mode: 'TIER_2' },
                { sku: 'SP0361', quantity: 40, price_mode: 'TIER_2' },
                { sku: 'SP0400', quantity: 24, price_mode: 'TIER_2' },
                { sku: 'SP0033', quantity: 4, price_mode: 'TIER_2' }
            ],
            labor_items: [
                { name: 'Nhân công lắp đặt hệ Độc lập Off-Grid 6.5kW & tủ bảo vệ an toàn', unit: 'Trọn gói', qty: 1, price: 5500000, wholesale: 4200000 }
            ],
            technical_notes: '• Hoạt động độc lập hoàn toàn ngay cả nơi chưa kéo điện lưới (hoặc có thể bù lưới dự phòng).'
        }
    ];
}

// =========================================================================
// 4. KHỞI TẠO BẢNG POSTGRESQL & SEED DỮ LIỆU MẪU LẦN ĐẦU
// =========================================================================
let _schemaReady = false;
async function ensureSchemaAndSeed() {
    if (_schemaReady) return;
    if (!pool || typeof pool.query !== 'function') return;

    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS boq_combo_templates (
                id SERIAL PRIMARY KEY,
                combo_code VARCHAR(80) UNIQUE NOT NULL,
                title VARCHAR(255) NOT NULL,
                subtitle VARCHAR(350) DEFAULT '',
                system_type VARCHAR(30) NOT NULL DEFAULT 'HYBRID',
                category_tag VARCHAR(120) DEFAULT '',
                badge_label VARCHAR(100) DEFAULT '',
                system_kwp NUMERIC(10,2) DEFAULT 0,
                monthly_bill_suggest NUMERIC(15,0) DEFAULT 0,
                warranty_years INT DEFAULT 5,
                phase_type VARCHAR(20) DEFAULT '1_PHASE',
                items JSONB DEFAULT '[]'::jsonb,
                labor_items JSONB DEFAULT '[]'::jsonb,
                include_labor BOOLEAN DEFAULT TRUE,
                technical_notes TEXT DEFAULT '',
                is_priority BOOLEAN DEFAULT FALSE,
                is_active BOOLEAN DEFAULT TRUE,
                share_to_shop BOOLEAN NOT NULL DEFAULT FALSE,
                sort_order INT DEFAULT 0,
                created_by VARCHAR(120) DEFAULT 'System',
                created_at TIMESTAMP DEFAULT NOW(),
                updated_at TIMESTAMP DEFAULT NOW()
            );
        `);

        // Bổ sung cột kiểm soát chia sẻ công khai lên SUNGO Shop (mặc định TẮT để bảo mật công thức BOQ nội bộ)
        await pool.query(`ALTER TABLE boq_combo_templates ADD COLUMN IF NOT EXISTS share_to_shop BOOLEAN NOT NULL DEFAULT FALSE;`);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS boq_combo_strategy (
                id INT PRIMARY KEY DEFAULT 1,
                config JSONB NOT NULL DEFAULT '{}'::jsonb,
                seeded_once BOOLEAN DEFAULT FALSE,
                updated_by VARCHAR(120) DEFAULT 'System',
                updated_at TIMESTAMP DEFAULT NOW()
            );
        `);

        const stratRes = await pool.query('SELECT * FROM boq_combo_strategy WHERE id = 1 LIMIT 1');
        let seededOnce = false;
        if (stratRes.rows.length === 0) {
            await pool.query(
                `INSERT INTO boq_combo_strategy (id, config, seeded_once, updated_by)
                 VALUES (1, $1::jsonb, FALSE, 'System') ON CONFLICT (id) DO NOTHING`,
                [JSON.stringify(DEFAULT_STRATEGY)]
            );
        } else {
            seededOnce = !!stratRes.rows[0].seeded_once;
        }

        if (!seededOnce) {
            const countRes = await pool.query('SELECT COUNT(*)::int AS cnt FROM boq_combo_templates');
            if ((countRes.rows[0]?.cnt || 0) === 0) {
                const starters = getStarterCombos();
                for (const cb of starters) {
                    await pool.query(
                        `INSERT INTO boq_combo_templates (
                            combo_code, title, subtitle, system_type, category_tag, badge_label,
                            system_kwp, monthly_bill_suggest, warranty_years, phase_type,
                            items, labor_items, include_labor, technical_notes,
                            is_priority, is_active, sort_order, created_by
                        ) VALUES (
                            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14,$15,$16,$17,'SUNGO Admin'
                        ) ON CONFLICT (combo_code) DO NOTHING`,
                        [
                            cb.combo_code, cb.title, cb.subtitle, cb.system_type, cb.category_tag, cb.badge_label,
                            cb.system_kwp, cb.monthly_bill_suggest, cb.warranty_years, cb.phase_type,
                            JSON.stringify(cb.items), JSON.stringify(cb.labor_items), cb.include_labor, cb.technical_notes,
                            cb.is_priority, cb.is_active, cb.sort_order
                        ]
                    );
                }
            }
            await pool.query('UPDATE boq_combo_strategy SET seeded_once = TRUE WHERE id = 1');
        }

        _schemaReady = true;
    } catch (err) {
        console.error('[BOQ-COMBOS] Lỗi khởi tạo bảng:', err.message);
    }
}

// =========================================================================
// 5. LÀM GIÀU DỮ LIỆU COMBO TỪ BẢNG PRODUCTS TRỰC TIẾP (GIÁ MỨC 2 + TỒN KHO)
// =========================================================================
function parseNum(v) {
    if (v === null || v === undefined || v === '') return 0;
    const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : 0;
}

function getTier2SellPrice(prod, fallback = 0) {
    if (!prod) return parseNum(fallback);
    const p2 = parseNum(prod.price_2);
    if (p2 > 0) return p2;
    const ret = parseNum(prod.retail_price || prod.price || fallback);
    return ret > 0 ? ret : 0;
}

function getBranchCostTierForReq(req) {
    if (!req || !req.company || req.company.is_hq) return null;
    const rawTier = Number(req.company.cost_price_tier);
    return (rawTier >= 2 && rawTier <= 6) ? rawTier : 6;
}

function getCostPrice(prod, sellPrice = 0, branchCostTier = null) {
    if (!prod) return sellPrice > 0 ? Math.round(sellPrice * 0.85) : 0;
    if (branchCostTier) {
        const tierPrice = parseNum(prod[`price_${branchCostTier}`]);
        if (tierPrice > 0) return Math.round(tierPrice);
    }
    const imp = parseNum(prod.import_price);
    if (imp > 0) return imp;
    const ws = parseNum(prod.wholesale_price);
    if (ws > 0 && (sellPrice <= 0 || ws <= sellPrice)) return ws;
    const p6 = parseNum(prod.price_6);
    if (p6 > 0 && (sellPrice <= 0 || p6 <= sellPrice)) return p6;
    return sellPrice > 0 ? Math.round(sellPrice * 0.85) : 0;
}

async function loadProductsLookup() {
    const bySku = new Map();
    const byId = new Map();
    if (!pool || typeof pool.query !== 'function') return { bySku, byId };
    try {
        const res = await (pool.hq || pool).query(`
            SELECT id, sku, product_name, category, brand, unit,
                   retail_price, price_2, price_3, price_4, price_5, price_6, import_price, wholesale_price,
                   stock_qty, stocks, image_url, description
            FROM products
        `);
        for (const p of res.rows) {
            if (p.sku) bySku.set(String(p.sku).trim().toUpperCase(), p);
            if (p.id != null) byId.set(Number(p.id), p);
        }
    } catch (e) {
        console.warn('[BOQ-COMBOS] Không tải được products để enrich:', e.message);
    }
    return { bySku, byId };
}

function enrichComboRow(row, lookup, branchCostTier = null) {
    const rawItems = Array.isArray(row.items)
        ? row.items
        : (typeof row.items === 'string' ? (() => { try { return JSON.parse(row.items); } catch (_) { return []; } })() : []);
    const rawLabor = Array.isArray(row.labor_items)
        ? row.labor_items
        : (typeof row.labor_items === 'string' ? (() => { try { return JSON.parse(row.labor_items); } catch (_) { return []; } })() : []);

    let equipmentTotal = 0;
    let equipmentCost = 0;
    let stockReady = true;
    let minPossibleSets = Infinity;
    const shortageItems = [];

    const enrichedItems = rawItems.map(it => {
        const skuKey = String(it.sku || '').trim().toUpperCase();
        const prod = (skuKey && lookup.bySku.get(skuKey))
            || (it.product_id && lookup.byId.get(Number(it.product_id)))
            || null;

        const qty = Math.max(0.01, parseNum(it.quantity || it.qty || 1));
        const tier2Price = getTier2SellPrice(prod, it.custom_price || it.unit_price || it.price || 0);
        const mode = it.price_mode === 'CUSTOM' ? 'CUSTOM' : 'TIER_2';
        const unitPrice = (mode === 'CUSTOM' && parseNum(it.custom_price) > 0)
            ? parseNum(it.custom_price)
            : tier2Price;
        const costPrice = prod ? getCostPrice(prod, unitPrice, branchCostTier) : parseNum(it.wholesale_price || Math.round(unitPrice * 0.85));

        const lineTotal = Math.round(qty * unitPrice);
        const lineCost = Math.round(qty * costPrice);
        equipmentTotal += lineTotal;
        equipmentCost += lineCost;

        let stockQty = null;
        let stocksByWh = {};
        if (prod) {
            stockQty = parseNum(prod.stock_qty);
            stocksByWh = (prod.stocks && typeof prod.stocks === 'object') ? prod.stocks : {};
            const setsForThisItem = qty > 0 ? Math.floor(stockQty / qty) : 999;
            if (setsForThisItem < minPossibleSets) minPossibleSets = setsForThisItem;
            if (stockQty < qty) {
                stockReady = false;
                shortageItems.push({
                    sku: prod.sku,
                    product_name: prod.product_name,
                    needed: qty,
                    available: stockQty
                });
            }
        }

        let firstImg = it.image_url || '';
        if (prod && prod.image_url) {
            firstImg = String(prod.image_url).split(',')[0].trim();
        }

        return {
            product_id: prod ? prod.id : (it.product_id || null),
            sku: prod ? prod.sku : (it.sku || 'CUSTOM'),
            product_name: (it.product_name && !prod) ? it.product_name : (prod ? prod.product_name : (it.product_name || it.sku || 'Thiết bị')),
            unit: (prod && prod.unit) ? prod.unit : (it.unit || 'Bộ'),
            quantity: qty,
            price_mode: mode,
            custom_price: mode === 'CUSTOM' ? unitPrice : null,
            tier_2_price: tier2Price,
            retail_price: prod ? parseNum(prod.retail_price) : unitPrice,
            unit_price: unitPrice,
            wholesale_price: costPrice,
            line_total: lineTotal,
            stock_qty: stockQty,
            stocks: stocksByWh,
            in_stock: prod ? stockQty >= qty : true,
            image_url: firstImg,
            description: it.description || (prod && prod.description) || ''
        };
    });

    if (!Number.isFinite(minPossibleSets)) minPossibleSets = 0;

    let laborTotal = 0;
    let laborCost = 0;
    const enrichedLabor = rawLabor.map(lb => {
        const qty = Math.max(0, parseNum(lb.qty || lb.quantity || 1));
        const price = Math.max(0, parseNum(lb.price || lb.unit_price || 0));
        const ws = Math.max(0, parseNum(lb.wholesale || lb.cost_price || Math.round(price * 0.75)));
        laborTotal += Math.round(qty * price);
        laborCost += Math.round(qty * ws);
        return {
            name: String(lb.name || 'Hạng mục nhân công & lắp đặt').trim(),
            unit: String(lb.unit || 'Trọn gói').trim(),
            qty,
            price,
            wholesale: ws
        };
    });

    const includeLabor = row.include_labor !== false;
    const grandTotal = equipmentTotal + (includeLabor ? laborTotal : 0);
    const totalCost = equipmentCost + (includeLabor ? laborCost : 0);
    const grossProfit = grandTotal - totalCost;
    const marginPct = grandTotal > 0 ? parseFloat(((grossProfit / grandTotal) * 100).toFixed(1)) : 0;

    return {
        id: row.id,
        combo_code: row.combo_code,
        title: row.title,
        subtitle: row.subtitle || '',
        system_type: String(row.system_type || 'HYBRID').toUpperCase(),
        category_tag: row.category_tag || '',
        badge_label: row.badge_label || '',
        system_kwp: parseNum(row.system_kwp),
        monthly_bill_suggest: parseNum(row.monthly_bill_suggest),
        warranty_years: parseInt(row.warranty_years, 10) || 5,
        phase_type: row.phase_type || '1_PHASE',
        include_labor: includeLabor,
        technical_notes: row.technical_notes || '',
        is_priority: !!row.is_priority,
        is_active: row.is_active !== false,
        share_to_shop: !!row.share_to_shop,
        sort_order: parseInt(row.sort_order, 10) || 0,
        created_by: row.created_by || 'Admin',
        created_at: row.created_at,
        updated_at: row.updated_at,
        items: enrichedItems,
        labor_items: enrichedLabor,
        computed_equipment_total: equipmentTotal,
        computed_labor_total: laborTotal,
        computed_grand_total: grandTotal,
        computed_cost_total: totalCost,
        computed_gross_profit: grossProfit,
        computed_margin_pct: marginPct,
        stock_ready: stockReady && enrichedItems.length > 0,
        max_sets_in_stock: Math.max(0, minPossibleSets),
        shortage_items: shortageItems
    };
}

function sanitizeComboPayload(body = {}) {
    const sys = String(body.system_type || 'HYBRID').toUpperCase().trim();
    const validSys = ['HYBRID', 'ONGRID', 'PUMP', 'OFFGRID'].includes(sys) ? sys : 'HYBRID';

    const title = String(body.title || '').trim().slice(0, 250);
    if (!title) throw new Error('Vui lòng nhập Tên gói Mẫu Báo Giá / Combo!');

    let code = String(body.combo_code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!code) {
        code = `CB-${validSys.slice(0, 3)}-${Date.now().toString(36).toUpperCase().slice(-5)}`;
    }

    const rawItems = Array.isArray(body.items) ? body.items : [];
    const cleanItems = rawItems
        .map(it => ({
            product_id: it.product_id ? Number(it.product_id) : null,
            sku: String(it.sku || '').trim(),
            product_name: String(it.product_name || '').trim().slice(0, 250),
            unit: String(it.unit || 'Bộ').trim().slice(0, 30),
            quantity: Math.max(0.01, parseNum(it.quantity || it.qty || 1)),
            price_mode: it.price_mode === 'CUSTOM' ? 'CUSTOM' : 'TIER_2',
            custom_price: it.price_mode === 'CUSTOM' ? Math.max(0, parseNum(it.custom_price ?? it.unit_price ?? it.price)) : null,
            wholesale_price: Math.max(0, parseNum(it.wholesale_price || 0)),
            description: String(it.description || '').trim().slice(0, 400)
        }))
        .filter(it => it.sku || it.product_name);

    if (cleanItems.length === 0) {
        throw new Error('Mẫu Combo cần có ít nhất 1 thiết bị / vật tư!');
    }

    const rawLabor = Array.isArray(body.labor_items) ? body.labor_items : [];
    const cleanLabor = rawLabor
        .map(lb => ({
            name: String(lb.name || '').trim().slice(0, 250),
            unit: String(lb.unit || 'Trọn gói').trim().slice(0, 40),
            qty: Math.max(0, parseNum(lb.qty || lb.quantity || 1)),
            price: Math.max(0, parseNum(lb.price || lb.unit_price || 0)),
            wholesale: Math.max(0, parseNum(lb.wholesale || lb.cost_price || 0))
        }))
        .filter(lb => lb.name);

    return {
        combo_code: code.slice(0, 75),
        title,
        subtitle: String(body.subtitle || '').trim().slice(0, 340),
        system_type: validSys,
        category_tag: String(body.category_tag || '').trim().slice(0, 115),
        badge_label: String(body.badge_label || '').trim().slice(0, 95),
        system_kwp: Math.max(0, parseNum(body.system_kwp)),
        monthly_bill_suggest: Math.max(0, Math.round(parseNum(body.monthly_bill_suggest))),
        warranty_years: Math.max(0, parseInt(body.warranty_years, 10) || 5),
        phase_type: ['1_PHASE', '3_PHASE'].includes(String(body.phase_type || '').toUpperCase())
            ? String(body.phase_type).toUpperCase()
            : '1_PHASE',
        items: cleanItems,
        labor_items: cleanLabor,
        include_labor: body.include_labor !== false,
        technical_notes: String(body.technical_notes || '').trim().slice(0, 2000),
        is_priority: !!body.is_priority,
        is_active: body.is_active !== false,
        share_to_shop: !!body.share_to_shop,
        sort_order: parseInt(body.sort_order, 10) || 0
    };
}

// =========================================================================
// 6. ROUTES API
// =========================================================================

// [GET] Danh mục 8 Bố cục & 10 Bảng màu AI PDF
router.get('/style-catalog', (req, res) => {
    res.json({
        success: true,
        archetypes: QUOTE_LAYOUT_ARCHETYPES,
        palettes: QUOTE_COLOR_PALETTES,
        fonts: QUOTE_FONTS,
        tableVariants: TABLE_VARIANTS
    });
});

// [POST] AI Phối Bài Trí PDF Không Trùng Mẫu (Tuyệt đối KHÔNG nhận & KHÔNG sửa số liệu/giá!)
router.post('/ai-style', async (req, res) => {
    try {
        const body = req.body || {};
        const contractorBrand = String(body.contractorBrand || 'SUNGO SOLAR').slice(0, 80);
        const quoteTitle = String(body.quoteTitle || 'Dự án Điện Mặt Trời').slice(0, 100);
        const clientHint = String(body.clientHint || 'Chủ đầu tư').slice(0, 80);
        const systemType = String(body.systemType || 'HYBRID').slice(0, 30);
        const excludeArchetype = typeof body.excludeArchetype === 'string' ? body.excludeArchetype : undefined;
        const excludePaletteId = typeof body.excludePaletteId === 'string' ? body.excludePaletteId : undefined;
        const preferredArchetype = typeof body.preferredArchetype === 'string' ? body.preferredArchetype : undefined;

        const fallbackStyle = generateAiQuoteStyleVariation({
            excludeArchetype,
            excludePaletteId,
            preferredArchetype
        });

        if (preferredArchetype && QUOTE_LAYOUT_ARCHETYPES.some(a => a.id === preferredArchetype)) {
            return res.json({ success: true, style: { ...fallbackStyle, source: 'ai-free' } });
        }

        const allowedArchetypes = QUOTE_LAYOUT_ARCHETYPES.map(a => a.id).filter(id => id !== excludeArchetype);
        const allowedPalettes = QUOTE_COLOR_PALETTES.map(p => p.id).filter(id => id !== excludePaletteId);

        const prompt = [
            `Bạn là Giám đốc Mỹ thuật thiết kế mẫu Báo giá Điện mặt trời A4 cho kỹ sư & kinh doanh (mỗi lần xuất cần 1 phong cách bài trí tinh tế, chuyên nghiệp, dễ in A4, tuyệt đối chỉ chọn token giao diện).`,
            `Ngữ cảnh: Đơn vị="${contractorBrand}", Hệ="${systemType}", Dự án="${quoteTitle}", Khách="${clientHint}".`,
            `Hãy chọn sáng tạo 1 tổ hợp khác biệt hoàn toàn lần trước:`,
            `- archetype (chọn 1 trong: ${allowedArchetypes.join(', ')})`,
            `- paletteId (chọn 1 trong: ${allowedPalettes.join(', ')})`,
            `- fontId (chọn 1 trong: ${FONT_IDS.join(', ')})`,
            `- tableVariant (chọn 1 trong: ${TABLE_VARIANTS.join(', ')})`,
            `- cornerStyle (chọn 1 trong: sharp, soft, modern)`,
            `- aiReason (1 câu tiếng Việt ngắn gọn giải thích vì sao phong cách này hợp với dự án)`,
            `Trả về DUY NHẤT JSON thuần không markdown.`
        ].join('\n');

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);

        try {
            let parsed = null;

            // 1. Ưu tiên OpenAI API Key của ERP nếu có cấu hình
            if (process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.startsWith('sk-')) {
                const oaRes = await fetch('https://api.openai.com/v1/chat/completions', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`
                    },
                    signal: controller.signal,
                    body: JSON.stringify({
                        model: 'gpt-4o-mini',
                        temperature: 0.95,
                        response_format: { type: 'json_object' },
                        messages: [
                            { role: 'system', content: 'Return strictly valid JSON object with keys: archetype, paletteId, fontId, tableVariant, cornerStyle, aiReason.' },
                            { role: 'user', content: prompt }
                        ]
                    })
                });
                if (oaRes.ok) {
                    const oaJson = await oaRes.json();
                    const txt = String(oaJson?.choices?.[0]?.message?.content || '').trim();
                    if (txt) parsed = { ...JSON.parse(txt), source: 'ai-llm' };
                }
            }

            // 2. Fallback sang Free AI Engine (giống VattuSolar)
            if (!parsed && typeof fetch === 'function') {
                const aiRes = await fetch('https://text.pollinations.ai/openai', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    signal: controller.signal,
                    body: JSON.stringify({
                        model: 'openai',
                        temperature: 0.95,
                        seed: Math.floor(Math.random() * 1000000),
                        response_format: { type: 'json_object' },
                        messages: [
                            { role: 'system', content: 'Return strictly valid JSON object with keys: archetype, paletteId, fontId, tableVariant, cornerStyle, aiReason.' },
                            { role: 'user', content: prompt }
                        ]
                    })
                });
                if (aiRes.ok) {
                    const aiJson = await aiRes.json();
                    const rawContent = String(aiJson?.choices?.[0]?.message?.content || '')
                        .replace(/^```json\s*/i, '')
                        .replace(/```\s*$/i, '')
                        .trim();
                    if (rawContent) parsed = { ...JSON.parse(rawContent), source: 'ai-free' };
                }
            }

            if (parsed && typeof parsed === 'object') {
                if (parsed.archetype === excludeArchetype) parsed.archetype = fallbackStyle.archetype;
                if (parsed.paletteId === excludePaletteId) parsed.paletteId = fallbackStyle.paletteId;
                const validated = sanitizeQuoteVisualStyle(parsed, fallbackStyle);
                return res.json({ success: true, style: validated });
            }
        } catch (_) {
            // Instant deterministic fallback when offline or timed out
        } finally {
            clearTimeout(timer);
        }

        return res.json({
            success: true,
            style: { ...fallbackStyle, source: 'ai-free' }
        });
    } catch (_) {
        return res.json({
            success: true,
            style: generateAiQuoteStyleVariation()
        });
    }
});

const BOQ_PROFIT_ADMIN_ROLES = new Set(['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR']);

function isBoqProfitAdmin(req) {
    const u = req && req.user;
    if (!u) return false;
    // Giá vốn & lợi nhuận gốc của Mẫu Combo BOQ chỉ dành cho Admin Hội sở
    if (u.is_holding_admin === false) return false;
    const activeCode = String(u.active_company_code || (req.company && req.company.code) || 'HQ').toUpperCase().trim();
    if (!u.is_holding_admin && activeCode !== 'HQ') return false;
    const role = String(u.role || '').toUpperCase().trim();
    const hqRole = String(u.hq_role || '').toUpperCase().trim();
    return BOQ_PROFIT_ADMIN_ROLES.has(role) || (Boolean(u.is_holding_admin) && BOQ_PROFIT_ADMIN_ROLES.has(hqRole));
}

function sanitizeComboForRole(combo, canSeeProfit) {
    if (!combo || canSeeProfit) return combo;
    const copy = { ...combo };
    delete copy.computed_cost_total;
    delete copy.computed_gross_profit;
    delete copy.computed_profit;
    delete copy.computed_margin_pct;
    if (Array.isArray(copy.items)) {
        copy.items = copy.items.map(it => {
            const c = { ...it };
            delete c.wholesale_price;
            delete c.cost_price;
            delete c.import_price;
            return c;
        });
    }
    if (Array.isArray(copy.labor_items)) {
        copy.labor_items = copy.labor_items.map(lb => {
            const c = { ...lb };
            delete c.wholesale;
            delete c.cost_price;
            delete c.wholesale_price;
            return c;
        });
    }
    return copy;
}

// [GET] Lấy toàn bộ Mẫu Combo BOQ (đã làm giàu Giá Mức 2 & Tồn Kho thực tế) + Chiến lược Hàng Hot
router.get('/', async (req, res) => {
    try {
        await ensureSchemaAndSeed();
        const activeOnly = req.query.active_only === '1' || req.query.active_only === 'true';
        const sysFilter = req.query.system_type ? String(req.query.system_type).toUpperCase().trim() : '';

        const lookup = await loadProductsLookup();
        let rows = [];
        let strategy = { ...DEFAULT_STRATEGY };

        if (pool && typeof pool.query === 'function') {
            const conds = [];
            const params = [];
            if (activeOnly) {
                conds.push('is_active = TRUE');
            }
            if (sysFilter && sysFilter !== 'ALL') {
                params.push(sysFilter);
                conds.push(`UPPER(system_type) = $${params.length}`);
            }
            const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
            const dbRes = await pool.query(
                `SELECT * FROM boq_combo_templates
                 ${whereSql}
                 ORDER BY is_priority DESC, sort_order ASC, id DESC`,
                params
            );
            rows = dbRes.rows;

            const stRes = await pool.query('SELECT config, updated_by, updated_at FROM boq_combo_strategy WHERE id = 1 LIMIT 1');
            if (stRes.rows.length > 0 && stRes.rows[0].config) {
                strategy = {
                    ...DEFAULT_STRATEGY,
                    ...stRes.rows[0].config,
                    calculator_config: sanitizeCalculatorConfig(stRes.rows[0].config.calculator_config),
                    updated_by: stRes.rows[0].updated_by,
                    updated_at: stRes.rows[0].updated_at
                };
            }
        } else if (fs.existsSync(fallbackFile)) {
            const fb = JSON.parse(fs.readFileSync(fallbackFile, 'utf8'));
            rows = fb.combos || [];
            strategy = {
                ...DEFAULT_STRATEGY,
                ...(fb.strategy || {}),
                calculator_config: sanitizeCalculatorConfig(fb.strategy && fb.strategy.calculator_config)
            };
        }

        const canSeeProfit = isBoqProfitAdmin(req);
        const branchCostTier = getBranchCostTierForReq(req);
        const combos = rows.map(r => sanitizeComboForRole(enrichComboRow(r, lookup, branchCostTier), canSeeProfit));

        // Làm giàu thêm thông tin tồn kho thực tế cho danh sách featured_skus
        const featuredProducts = (strategy.featured_skus || [])
            .map(sku => {
                const p = lookup.bySku.get(String(sku).trim().toUpperCase());
                if (!p) return null;
                const fp = {
                    id: p.id,
                    sku: p.sku,
                    product_name: p.product_name,
                    category: p.category || '',
                    unit: p.unit || 'Bộ',
                    tier_2_price: getTier2SellPrice(p),
                    retail_price: parseNum(p.retail_price),
                    stock_qty: parseNum(p.stock_qty),
                    stocks: p.stocks || {},
                    badge: (strategy.sku_badges && strategy.sku_badges[p.sku]) || '🔥 Ưu tiên sẵn kho',
                    image_url: p.image_url ? String(p.image_url).split(',')[0].trim() : ''
                };
                if (canSeeProfit) fp.import_price = getCostPrice(p, fp.tier_2_price, branchCostTier);
                return fp;
            })
            .filter(Boolean);

        return res.json({
            success: true,
            can_manage: canManageBoqCombos(req),
            can_save_combo: Boolean(req.user && req.user.id),
            can_view_profit: canSeeProfit,
            combos,
            strategy,
            featured_products: featuredProducts
        });
    } catch (err) {
        console.error('[BOQ-COMBOS] GET error:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
});

// [PUT] Lưu Chiến Lược Đẩy Hàng Hot / Sẵn Kho & Sản Phẩm Mặc Định Theo Hệ BOQ
router.put('/strategy', async (req, res) => {
    try {
        if (!canManageBoqCombos(req)) {
            return res.status(403).json({ success: false, error: 'Chỉ Ban Giám Đốc / Admin / Trưởng phòng KD mới có quyền cài đặt chiến lược Combo & Hàng Hot!' });
        }
        await ensureSchemaAndSeed();

        const raw = (req.body && req.body.strategy) ? req.body.strategy : (req.body || {});
        const featuredSkus = Array.isArray(raw.featured_skus)
            ? Array.from(new Set(raw.featured_skus.map(s => String(s || '').trim()).filter(Boolean))).slice(0, 60)
            : DEFAULT_STRATEGY.featured_skus;

        const skuBadges = {};
        if (raw.sku_badges && typeof raw.sku_badges === 'object') {
            for (const [k, v] of Object.entries(raw.sku_badges)) {
                const sku = String(k || '').trim();
                const badge = String(v || '').trim().slice(0, 80);
                if (sku && badge) skuBadges[sku] = badge;
            }
        }

        const defBySys = { ...DEFAULT_STRATEGY.default_by_system };
        if (raw.default_by_system && typeof raw.default_by_system === 'object') {
            for (const sys of ['HYBRID', 'ONGRID', 'PUMP', 'OFFGRID']) {
                if (raw.default_by_system[sys] && typeof raw.default_by_system[sys] === 'object') {
                    defBySys[sys] = {
                        panel_sku: String(raw.default_by_system[sys].panel_sku || '').trim(),
                        inverter_sku: String(raw.default_by_system[sys].inverter_sku || '').trim(),
                        battery_sku: String(raw.default_by_system[sys].battery_sku || '').trim()
                    };
                }
            }
        }

        const cleanStrategy = {
            featured_skus: featuredSkus,
            sku_badges: skuBadges,
            default_by_system: defBySys,
            calculator_config: sanitizeCalculatorConfig(raw.calculator_config),
            auto_ai_pdf_default: raw.auto_ai_pdf_default !== false,
            promo_note: String(raw.promo_note || '').trim().slice(0, 400)
        };

        const actor = (req.user && (req.user.full_name || req.user.name || req.user.username)) || 'Admin';

        await pool.query(
            `INSERT INTO boq_combo_strategy (id, config, seeded_once, updated_by, updated_at)
             VALUES (1, $1::jsonb, TRUE, $2, NOW())
             ON CONFLICT (id) DO UPDATE SET
                config = EXCLUDED.config,
                updated_by = EXCLUDED.updated_by,
                updated_at = NOW()`,
            [JSON.stringify(cleanStrategy), actor]
        );

        return res.json({
            success: true,
            message: '✅ Đã lưu Chiến lược Thiết bị Chủ lực & Hàng Hot Sẵn Kho thành công!',
            strategy: cleanStrategy
        });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

// [POST] Tạo mới 1 Mẫu Báo Giá / Combo BOQ (Mọi nhân sự đã đăng nhập có thể lưu bảng báo giá thành Combo để dùng lại)
router.post('/', async (req, res) => {
    try {
        if (!req.user || !req.user.id) {
            return res.status(401).json({ success: false, error: 'Chưa đăng nhập!' });
        }
        await ensureSchemaAndSeed();

        const data = sanitizeComboPayload(req.body);
        const actor = (req.user && (req.user.full_name || req.user.name || req.user.username)) || 'Admin';

        // Chống trùng combo_code
        const dup = await pool.query('SELECT id FROM boq_combo_templates WHERE UPPER(combo_code) = UPPER($1) LIMIT 1', [data.combo_code]);
        if (dup.rows.length > 0) {
            data.combo_code = `${data.combo_code}-${Math.floor(100 + Math.random() * 900)}`;
        }

        const allowShareShop = canManageBoqCombos(req) && !!data.share_to_shop;
        const ins = await pool.query(
            `INSERT INTO boq_combo_templates (
                combo_code, title, subtitle, system_type, category_tag, badge_label,
                system_kwp, monthly_bill_suggest, warranty_years, phase_type,
                items, labor_items, include_labor, technical_notes,
                is_priority, is_active, share_to_shop, sort_order, created_by, created_at, updated_at
            ) VALUES (
                $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14,$15,$16,$17,$18,$19,NOW(),NOW()
            ) RETURNING *`,
            [
                data.combo_code, data.title, data.subtitle, data.system_type, data.category_tag, data.badge_label,
                data.system_kwp, data.monthly_bill_suggest, data.warranty_years, data.phase_type,
                JSON.stringify(data.items), JSON.stringify(data.labor_items), data.include_labor, data.technical_notes,
                data.is_priority, data.is_active, allowShareShop, data.sort_order, actor
            ]
        );

        const lookup = await loadProductsLookup();
        const canSeeProfit = isBoqProfitAdmin(req);
        return res.status(201).json({
            success: true,
            can_view_profit: canSeeProfit,
            message: '✅ Đã tạo Mẫu Báo Giá / Combo mới thành công!',
            combo: sanitizeComboForRole(enrichComboRow(ins.rows[0], lookup, getBranchCostTierForReq(req)), canSeeProfit)
        });
    } catch (err) {
        return res.status(400).json({ success: false, error: err.message });
    }
});

// [PUT] Cập nhật Mẫu Báo Giá / Combo BOQ
router.put('/:id', async (req, res) => {
    try {
        if (!canManageBoqCombos(req)) {
            return res.status(403).json({ success: false, error: 'Bạn không có quyền chỉnh sửa Mẫu Báo Giá / Combo!' });
        }
        await ensureSchemaAndSeed();

        const id = parseInt(req.params.id, 10);
        if (!id) return res.status(400).json({ success: false, error: 'ID mẫu combo không hợp lệ!' });

        // Hỗ trợ bật/tắt nhanh is_active hoặc is_priority mà không cần gửi full items
        if (req.body && req.body.quick_toggle) {
            const fields = [];
            const vals = [];
            if (typeof req.body.is_active === 'boolean') {
                vals.push(req.body.is_active);
                fields.push(`is_active = $${vals.length}`);
            }
            if (typeof req.body.is_priority === 'boolean') {
                vals.push(req.body.is_priority);
                fields.push(`is_priority = $${vals.length}`);
            }
            if (typeof req.body.share_to_shop === 'boolean') {
                vals.push(req.body.share_to_shop);
                fields.push(`share_to_shop = $${vals.length}`);
            }
            if (req.body.sort_order !== undefined) {
                vals.push(parseInt(req.body.sort_order, 10) || 0);
                fields.push(`sort_order = $${vals.length}`);
            }
            if (fields.length === 0) {
                return res.status(400).json({ success: false, error: 'Không có trường nào để cập nhật nhanh!' });
            }
            vals.push(id);
            const up = await pool.query(
                `UPDATE boq_combo_templates SET ${fields.join(', ')}, updated_at = NOW() WHERE id = $${vals.length} RETURNING *`,
                vals
            );
            if (!up.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy mẫu combo!' });
            const lookup = await loadProductsLookup();
            const canSeeProfit = isBoqProfitAdmin(req);
            return res.json({ success: true, can_view_profit: canSeeProfit, combo: sanitizeComboForRole(enrichComboRow(up.rows[0], lookup, getBranchCostTierForReq(req)), canSeeProfit) });
        }

        const data = sanitizeComboPayload(req.body);
        const dup = await pool.query(
            'SELECT id FROM boq_combo_templates WHERE UPPER(combo_code) = UPPER($1) AND id <> $2 LIMIT 1',
            [data.combo_code, id]
        );
        if (dup.rows.length > 0) {
            data.combo_code = `${data.combo_code}-${id}`;
        }

        const up = await pool.query(
            `UPDATE boq_combo_templates SET
                combo_code = $1, title = $2, subtitle = $3, system_type = $4,
                category_tag = $5, badge_label = $6, system_kwp = $7,
                monthly_bill_suggest = $8, warranty_years = $9, phase_type = $10,
                items = $11::jsonb, labor_items = $12::jsonb, include_labor = $13,
                technical_notes = $14, is_priority = $15, is_active = $16,
                share_to_shop = $17, sort_order = $18, updated_at = NOW()
             WHERE id = $19
             RETURNING *`,
            [
                data.combo_code, data.title, data.subtitle, data.system_type,
                data.category_tag, data.badge_label, data.system_kwp,
                data.monthly_bill_suggest, data.warranty_years, data.phase_type,
                JSON.stringify(data.items), JSON.stringify(data.labor_items), data.include_labor,
                data.technical_notes, data.is_priority, data.is_active,
                data.share_to_shop, data.sort_order, id
            ]
        );

        if (!up.rows.length) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy Mẫu Combo cần sửa!' });
        }

        const lookup = await loadProductsLookup();
        const canSeeProfit = isBoqProfitAdmin(req);
        return res.json({
            success: true,
            can_view_profit: canSeeProfit,
            message: '✅ Đã cập nhật Mẫu Báo Giá / Combo thành công!',
            combo: sanitizeComboForRole(enrichComboRow(up.rows[0], lookup, getBranchCostTierForReq(req)), canSeeProfit)
        });
    } catch (err) {
        return res.status(400).json({ success: false, error: err.message });
    }
});

// [POST] Nhân bản nhanh 1 Mẫu Combo (VD: nhân bản Combo 5 Năm -> sửa thành Combo 10 Năm)
router.post('/:id/duplicate', async (req, res) => {
    try {
        if (!canManageBoqCombos(req)) {
            return res.status(403).json({ success: false, error: 'Bạn không có quyền nhân bản Mẫu Combo!' });
        }
        await ensureSchemaAndSeed();

        const id = parseInt(req.params.id, 10);
        const orig = await pool.query('SELECT * FROM boq_combo_templates WHERE id = $1 LIMIT 1', [id]);
        if (!orig.rows.length) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy Mẫu Combo gốc!' });
        }

        const src = orig.rows[0];
        const newCode = `${src.combo_code}-COPY-${Math.floor(100 + Math.random() * 900)}`.slice(0, 75);
        const newTitle = `${src.title} (Bản sao)`.slice(0, 250);
        const actor = (req.user && (req.user.full_name || req.user.name || req.user.username)) || 'Admin';

        const ins = await pool.query(
            `INSERT INTO boq_combo_templates (
                combo_code, title, subtitle, system_type, category_tag, badge_label,
                system_kwp, monthly_bill_suggest, warranty_years, phase_type,
                items, labor_items, include_labor, technical_notes,
                is_priority, is_active, share_to_shop, sort_order, created_by
            ) VALUES (
                $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14,$15,$16,FALSE,$17,$18
            ) RETURNING *`,
            [
                newCode, newTitle, src.subtitle, src.system_type, src.category_tag, src.badge_label,
                src.system_kwp, src.monthly_bill_suggest, src.warranty_years, src.phase_type,
                JSON.stringify(src.items || []), JSON.stringify(src.labor_items || []), src.include_labor, src.technical_notes,
                false, true, (parseInt(src.sort_order, 10) || 0) + 1, actor
            ]
        );

        const lookup = await loadProductsLookup();
        const canSeeProfit = isBoqProfitAdmin(req);
        return res.status(201).json({
            success: true,
            can_view_profit: canSeeProfit,
            message: '📋 Đã nhân bản Mẫu Combo thành công!',
            combo: sanitizeComboForRole(enrichComboRow(ins.rows[0], lookup, getBranchCostTierForReq(req)), canSeeProfit)
        });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

// [DELETE] Xóa Mẫu Combo BOQ
router.delete('/:id', async (req, res) => {
    try {
        if (!canManageBoqCombos(req)) {
            return res.status(403).json({ success: false, error: 'Bạn không có quyền xóa Mẫu Combo!' });
        }
        await ensureSchemaAndSeed();

        const id = parseInt(req.params.id, 10);
        const del = await pool.query('DELETE FROM boq_combo_templates WHERE id = $1 RETURNING id, title', [id]);
        if (!del.rows.length) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy Mẫu Combo cần xóa!' });
        }

        return res.json({
            success: true,
            message: `🗑️ Đã xóa Mẫu Combo "${del.rows[0].title}"!`
        });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

router._boqProfitHelpers = {
    BOQ_PROFIT_ADMIN_ROLES,
    isBoqProfitAdmin,
    sanitizeComboForRole
};

module.exports = router;
