/**
 * =========================================================================
 * SUNGO ERP - BOQ COMBO ENGINE & AI MULTI-STYLE PDF STUDIO
 * -------------------------------------------------------------------------
 * 1. Nạp Mẫu Báo Giá / Combo Chuẩn (Hybrid, Hòa Lưới, Bơm Nước, Độc Lập)
 *    chỉ với 1 cú click (tự động áp Giá Mức 2 - Giá chốt + kiểm tra Tồn Kho).
 * 2. Chiến lược Đẩy Hàng Hot / Sẵn Kho: ghim thiết bị ưu tiên lên đầu bộ chọn.
 * 3. Xuất Báo Giá PDF Đa Phong Cách bằng AI (8 Bố Cục × 10 Tông Màu × 4 Khung Bảng):
 *    Lưu trữ 1 định dạng chuẩn cố định trong CSDL, khi xuất PDF biến đổi bố cục
 *    không trùng mẫu nhưng BẢO TOÀN TUYỆT ĐỐI 100% nội dung, mã hàng, SL & Giá!
 * =========================================================================
 */
(function () {
    'use strict';

    const LAST_ARCH_KEY = 'sungo_boq_last_pdf_archetype';
    const LAST_PAL_KEY = 'sungo_boq_last_pdf_palette';
    const AUTO_AI_KEY = 'sungo_boq_auto_ai_pdf_enabled';
    const PREF_ARCH_KEY = 'sungo_boq_preferred_pdf_archetype';

    const ARCHETYPES = [
        { id: 'minimal-swiss', name: 'Kỹ Thuật Tối Giản Bắc Âu', shortDesc: 'Bố cục thoáng sạch kiểu kiến trúc Bắc Âu, bảng kẻ ngang thanh mảnh tinh tế' },
        { id: 'executive-split', name: 'Doanh Nghiệp Hiện Đại', shortDesc: 'Header chia 2 cột đối xứng, dải màu thương hiệu đỉnh trang, tiêu đề viền dọc nổi bật' },
        { id: 'banner-hero', name: 'Tập Đoàn Năng Lượng', shortDesc: 'Banner đầu trang tràn viền sang trọng, khung thông tin khách hàng nổi bật' },
        { id: 'classic-contract', name: 'Hồ Sơ Dự Thầu Truyền Thống', shortDesc: 'Chữ Serif trang trọng, khung viền đôi chuẩn hợp đồng & hồ sơ thầu kỹ thuật Việt Nam' },
        { id: 'sidebar-accent', name: 'Studio Kỹ Sư Solar', shortDesc: 'Thanh màu dọc chạy suốt mép trái trang A4, thẻ thông tin 3 cột chuyên nghiệp' },
        { id: 'industrial-grid', name: 'Bản Vẽ Cơ Điện M&E', shortDesc: 'Khung tên kỹ thuật dạng bản vẽ CAD / M&E công nghiệp, lưới ô rõ ràng sắc nét' },
        { id: 'luxury-villa', name: 'Biệt Thự Cao Cấp', shortDesc: 'Tiêu đề căn giữa thanh lịch, hoa văn phân cách tinh tế dành cho chủ biệt thự' },
        { id: 'compact-pro', name: 'Báo Giá Tinh Gọn 1 Trang A4', shortDesc: 'Tối ưu khoảng cách gọn gàng, đặt Ghi chú & Tổng kết vừa khít trên 1 trang A4' }
    ];

    const PALETTES = [
        { id: 'teal-ocean', name: 'Xanh Ngọc Biển (Deep Teal)', primary: '#0d9488', primaryDark: '#134e4a', primarySoft: '#f0fdfa', accent: '#0f766e', accentSoft: '#f0fdfa', accentBorder: '#99f6e4', accentText: '#115e59', border: '#cbd5e1', surfaceAlt: '#f8fafc' },
        { id: 'sungo-gold', name: 'Vàng Hoàng Kim (Sungo Gold)', primary: '#d97706', primaryDark: '#0f172a', primarySoft: '#fffbeb', accent: '#f59e0b', accentSoft: '#fef3c7', accentBorder: '#fcd34d', accentText: '#78350f', border: '#cbd5e1', surfaceAlt: '#fffdf5' },
        { id: 'emerald-solar', name: 'Xanh Năng Lượng (Emerald)', primary: '#059669', primaryDark: '#064e3b', primarySoft: '#ecfdf5', accent: '#d97706', accentSoft: '#fffbeb', accentBorder: '#fde68a', accentText: '#78350f', border: '#cbd5e1', surfaceAlt: '#f8fafc' },
        { id: 'navy-executive', name: 'Xanh Hải Quân (Royal Navy)', primary: '#1d4ed8', primaryDark: '#1e3a8a', primarySoft: '#eff6ff', accent: '#0284c7', accentSoft: '#f0f9ff', accentBorder: '#bae6fd', accentText: '#0c4a6e', border: '#cbd5e1', surfaceAlt: '#f8fafc' },
        { id: 'slate-obsidian', name: 'Đen Than Chì (Obsidian)', primary: '#334155', primaryDark: '#0f172a', primarySoft: '#f1f5f9', accent: '#ca8a04', accentSoft: '#fefce8', accentBorder: '#fef08a', accentText: '#713f12', border: '#cbd5e1', surfaceAlt: '#f8fafc' },
        { id: 'amber-bronze', name: 'Đồng Hoàng Gia (Solar Bronze)', primary: '#b45309', primaryDark: '#78350f', primarySoft: '#fffbeb', accent: '#92400e', accentSoft: '#fef3c7', accentBorder: '#fcd34d', accentText: '#78350f', border: '#d6d3d1', surfaceAlt: '#fafaf9' },
        { id: 'indigo-tech', name: 'Xanh Công Nghệ (Indigo Tech)', primary: '#4338ca', primaryDark: '#312e81', primarySoft: '#eef2ff', accent: '#6366f1', accentSoft: '#f5f3ff', accentBorder: '#c7d2fe', accentText: '#312e81', border: '#cbd5e1', surfaceAlt: '#f8fafc' },
        { id: 'burgundy-trust', name: 'Đỏ Đô Doanh Nghiệp (Burgundy)', primary: '#be123c', primaryDark: '#881337', primarySoft: '#fff1f2', accent: '#9f1239', accentSoft: '#fff1f2', accentBorder: '#fecdd3', accentText: '#881337', border: '#d4d4d8', surfaceAlt: '#fafafa' },
        { id: 'cobalt-cyan', name: 'Xanh Điện Tử (Cobalt M&E)', primary: '#0369a1', primaryDark: '#0c4a6e', primarySoft: '#e0f2fe', accent: '#0891b2', accentSoft: '#ecfeff', accentBorder: '#a5f3fc', accentText: '#164e63', border: '#cbd5e1', surfaceAlt: '#f8fafc' },
        { id: 'graphite-orange', name: 'Xám Kỹ Thuật & Cam Năng Lượng', primary: '#ea580c', primaryDark: '#18181b', primarySoft: '#fff7ed', accent: '#c2410c', accentSoft: '#fff7ed', accentBorder: '#fed7aa', accentText: '#7c2d12', border: '#d4d4d8', surfaceAlt: '#fafafa' }
    ];

    const FONTS = {
        'clean-system': {
            name: 'Hiện đại sắc nét (System Sans)',
            bodyFont: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif',
            headingFont: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif'
        },
        'modern-sans': {
            name: 'Tối giản thanh lịch (Inter/Helvetica)',
            bodyFont: '"Helvetica Neue", Helvetica, "Segoe UI", Arial, sans-serif',
            headingFont: '"Helvetica Neue", Helvetica, "Segoe UI", Arial, sans-serif'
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

    const SYSTEM_MODULE_MAP = {
        HYBRID: 'sale-boq-hybrid',
        ONGRID: 'sale-boq-ongrid',
        PUMP: 'sale-boq-pump',
        OFFGRID: 'sale-boq-offgrid'
    };

    function esc(raw) {
        return String(raw == null ? '' : raw)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function fmtVND(n) {
        const val = Math.round(Number(n) || 0);
        return new Intl.NumberFormat('vi-VN').format(val) + ' đ';
    }

    function parseNum(v) {
        if (v === null || v === undefined || v === '') return 0;
        const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.-]/g, ''));
        return Number.isFinite(n) ? n : 0;
    }

    function getCurrentUser() {
        try {
            const s = localStorage.getItem('sungo_user') || localStorage.getItem('user');
            return s ? JSON.parse(s) : null;
        } catch (_) {
            return null;
        }
    }

    function isManagerUser() {
        const u = getCurrentUser();
        if (!u) return false;
        const role = String(u.role || '').toUpperCase().trim();
        return [
            'ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'TONG_GIAM_DOC', 'DIRECTOR',
            'SALE_ADMIN', 'TRUONG_PHONG_KD', 'SALE_LEAD'
        ].includes(role);
    }

    function showToast(msg, type = 'success') {
        let box = document.getElementById('sungo-boq-toast');
        if (!box) {
            box = document.createElement('div');
            box.id = 'sungo-boq-toast';
            box.style.cssText = 'position:fixed;top:18px;right:18px;z-index:999999;max-width:420px;transition:all 0.25s ease;pointer-events:none;';
            document.body.appendChild(box);
        }
        const bg = type === 'error' ? '#dc2626' : (type === 'info' ? '#0f172a' : '#059669');
        box.innerHTML = `<div style="background:${bg};color:#fff;padding:12px 16px;border-radius:14px;box-shadow:0 12px 28px rgba(15,23,42,0.28);font-size:12.5px;font-weight:700;line-height:1.4;border:1px solid rgba(255,255,255,0.2);">${esc(msg)}</div>`;
        box.style.opacity = '1';
        box.style.transform = 'translateY(0)';
        clearTimeout(box.__timer);
        box.__timer = setTimeout(() => {
            box.style.opacity = '0';
            box.style.transform = 'translateY(-8px)';
        }, 3400);
    }

    function pickVariation(opts = {}) {
        const cArchs = (opts.preferredArchetype && ARCHETYPES.some(a => a.id === opts.preferredArchetype))
            ? ARCHETYPES.filter(a => a.id === opts.preferredArchetype)
            : ARCHETYPES.filter(a => a.id !== opts.excludeArchetype);
        const arch = cArchs[Math.floor(Math.random() * cArchs.length)] || ARCHETYPES[0];

        const cPals = PALETTES.filter(p => p.id !== opts.excludePaletteId);
        const pal = cPals[Math.floor(Math.random() * cPals.length)] || PALETTES[0];

        let fontId = 'clean-system';
        let tableVariant = 'striped';
        let cornerStyle = 'modern';

        if (arch.id === 'classic-contract') { fontId = 'classic-serif'; tableVariant = 'full-grid'; cornerStyle = 'sharp'; }
        else if (arch.id === 'industrial-grid') { fontId = 'tech-grotesk'; tableVariant = 'full-grid'; cornerStyle = 'sharp'; }
        else if (arch.id === 'luxury-villa') { fontId = 'editorial-mix'; tableVariant = 'clean-line'; cornerStyle = 'soft'; }
        else if (arch.id === 'minimal-swiss') { fontId = 'modern-sans'; tableVariant = 'striped'; cornerStyle = 'sharp'; }
        else if (arch.id === 'banner-hero') { fontId = 'clean-system'; tableVariant = 'soft-cards'; cornerStyle = 'modern'; }
        else if (arch.id === 'compact-pro') { fontId = 'clean-system'; tableVariant = 'full-grid'; cornerStyle = 'soft'; }

        return {
            archetype: arch.id,
            paletteId: pal.id,
            fontId,
            tableVariant,
            cornerStyle,
            styleLabel: `${arch.name} • ${pal.name}`,
            aiReason: arch.shortDesc
        };
    }

    // =========================================================================
    // ENGINE OBJECT
    // =========================================================================
    const Engine = {
        ARCHETYPES,
        PALETTES,
        FONTS,
        cache: {
            loadedAt: 0,
            combos: [],
            strategy: null,
            featured_products: [],
            can_manage: false
        },

        isAutoAiEnabled() {
            const v = localStorage.getItem(AUTO_AI_KEY);
            return v === null ? true : v === 'true';
        },

        setAutoAiEnabled(flag) {
            localStorage.setItem(AUTO_AI_KEY, flag ? 'true' : 'false');
        },

        getPreferredArchetype() {
            return localStorage.getItem(PREF_ARCH_KEY) || 'auto-ai';
        },

        setPreferredArchetype(val) {
            localStorage.setItem(PREF_ARCH_KEY, val || 'auto-ai');
        },

        async fetchData(force = false) {
            const now = Date.now();
            if (!force && this.cache.loadedAt > 0 && (now - this.cache.loadedAt < 15000)) {
                return this.cache;
            }
            try {
                const res = await fetch('/api/boq-combos?t=' + now);
                const json = await res.json();
                if (json && json.success) {
                    this.cache = {
                        loadedAt: now,
                        combos: Array.isArray(json.combos) ? json.combos : [],
                        strategy: json.strategy || {},
                        featured_products: Array.isArray(json.featured_products) ? json.featured_products : [],
                        can_manage: !!json.can_manage || isManagerUser()
                    };
                }
            } catch (e) {
                console.warn('[SungoBoqEngine] fetchData error:', e);
            }
            return this.cache;
        },

        // Điều hướng từ trang chủ BOQ hoặc trang Admin sang đúng phân hệ BOQ và nạp Combo ngay
        launchComboIntoBoq(comboOrId) {
            let combo = typeof comboOrId === 'object'
                ? comboOrId
                : (this.cache.combos || []).find(c => Number(c.id) === Number(comboOrId));
            if (!combo) return;

            const sys = String(combo.system_type || 'HYBRID').toUpperCase();
            const targetMod = SYSTEM_MODULE_MAP[sys] || 'sale-boq-hybrid';
            try {
                sessionStorage.setItem('sungo_pending_boq_combo', JSON.stringify(combo));
            } catch (_) {}

            if (typeof window.loadModule === 'function') {
                window.loadModule(targetMod);
            } else {
                window.location.hash = '#' + targetMod;
            }
        },

        // Render danh sách Combo nổi bật ngay trên trang Hub sale-boq.html
        async mountHubFeaturedCombos(containerId = 'boq-hub-combos-section') {
            const container = document.getElementById(containerId);
            if (!container) return;

            const data = await this.fetchData();
            const activeCombos = (data.combos || []).filter(c => c.is_active !== false);
            const canManage = data.can_manage || isManagerUser();

            const sysMeta = {
                ALL: { label: 'Tất cả Mẫu', icon: 'fa-layer-group', color: 'slate' },
                HYBRID: { label: '⚡ Hybrid Lưu Trữ', icon: 'fa-bolt', color: 'amber' },
                ONGRID: { label: '☀️ Hòa Lưới Bám Tải', icon: 'fa-sun', color: 'blue' },
                PUMP: { label: '💧 Bơm Nước NLMT', icon: 'fa-water', color: 'cyan' },
                OFFGRID: { label: '🔋 Độc Lập Off-Grid', icon: 'fa-car-battery', color: 'emerald' }
            };

            let currentSys = container.__activeSys || 'ALL';
            let currentTag = container.__activeTag || 'ALL';

            const filteredBySys = currentSys === 'ALL'
                ? activeCombos
                : activeCombos.filter(c => c.system_type === currentSys);

            // Trích xuất các tag nhanh (Combo 5 Năm, Combo 10 Năm, Tiền điện 3 Triệu...)
            const tagSet = new Set();
            filteredBySys.forEach(c => {
                if (c.category_tag) {
                    c.category_tag.split(/[•,|]/).map(s => s.trim()).filter(Boolean).forEach(t => tagSet.add(t));
                }
            });
            const quickTags = Array.from(tagSet).slice(0, 8);

            const finalCombos = filteredBySys.filter(c => {
                if (currentTag === 'ALL') return true;
                if (currentTag === '__STOCK__') return c.stock_ready;
                return String(c.category_tag || '').toLowerCase().includes(currentTag.toLowerCase());
            });

            container.innerHTML = `
                <div class="bg-white rounded-3xl border border-slate-200/90 shadow-sm p-4 sm:p-6 space-y-4">
                    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                        <div>
                            <div class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-black uppercase tracking-wider mb-1">
                                <i class="fas fa-fire text-orange-500"></i> 1-Click Báo Giá Chuẩn Giá Chốt Mức 2
                            </div>
                            <h3 class="text-base sm:text-lg font-black text-slate-900">
                                Mẫu Combo Báo Giá Nhanh & Thiết Bị Chủ Lực Sẵn Kho
                            </h3>
                            <p class="text-xs text-slate-500">
                                Nhân viên chỉ cần chọn mẫu bên dưới (Combo 5 năm, 10 năm, theo tiền điện, bơm nước...) để nạp tự động 100% vật tư & đơn giá chuẩn.
                            </p>
                        </div>
                        <div class="flex items-center gap-2 shrink-0">
                            ${canManage ? `
                                <button type="button" onclick="loadModule('admin-boq-combos')" class="px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-400 font-black text-xs shadow-sm transition flex items-center gap-1.5 cursor-pointer">
                                    <i class="fas fa-sliders"></i> Quản Trị Mẫu Combo & Hàng Hot
                                </button>
                            ` : ''}
                        </div>
                    </div>

                    <!-- Bộ lọc Hệ thống -->
                    <div class="flex flex-wrap items-center gap-1.5">
                        ${Object.entries(sysMeta).map(([k, m]) => `
                            <button type="button" data-hub-sys="${k}" class="px-3 py-1.5 rounded-xl text-xs font-black transition cursor-pointer border ${currentSys === k ? 'bg-slate-900 text-amber-400 border-slate-900 shadow-xs' : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'}">
                                ${m.label}
                            </button>
                        `).join('')}
                        <span class="mx-1 text-slate-300 hidden sm:inline">|</span>
                        <button type="button" data-hub-tag="__STOCK__" class="px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer border ${currentTag === '__STOCK__' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'}">
                            📦 Đủ Hàng Sẵn Kho
                        </button>
                        ${quickTags.map(t => `
                            <button type="button" data-hub-tag="${esc(t)}" class="px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer border ${currentTag === t ? 'bg-amber-500 text-slate-950 border-amber-500' : 'bg-white text-slate-600 border-slate-200 hover:bg-amber-50'}">
                                ${esc(t)}
                            </button>
                        `).join('')}
                        ${currentTag !== 'ALL' ? `
                            <button type="button" data-hub-tag="ALL" class="px-2 py-1 rounded-lg text-[11px] font-bold text-rose-600 hover:bg-rose-50 cursor-pointer">✕ Bỏ lọc</button>
                        ` : ''}
                    </div>

                    <!-- Lưới Thẻ Mẫu Combo -->
                    ${finalCombos.length === 0 ? `
                        <div class="p-8 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-slate-400 text-xs font-bold">
                            Chưa có mẫu Combo nào khớp bộ lọc này. ${canManage ? 'Bấm "Quản Trị Mẫu Combo" để tạo mẫu mới!' : ''}
                        </div>
                    ` : `
                        <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                            ${finalCombos.map(cb => {
                                const badgeBg = cb.system_type === 'PUMP' ? 'bg-cyan-50 text-cyan-700 border-cyan-200'
                                    : cb.system_type === 'ONGRID' ? 'bg-blue-50 text-blue-700 border-blue-200'
                                    : cb.system_type === 'OFFGRID' ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : 'bg-amber-50 text-amber-800 border-amber-200';
                                return `
                                    <div class="rounded-2xl border ${cb.is_priority ? 'border-amber-300 bg-gradient-to-b from-amber-50/40 to-white' : 'border-slate-200 bg-white'} p-4 shadow-2xs hover:shadow-md hover:border-amber-400 transition flex flex-col justify-between gap-3">
                                        <div class="space-y-2">
                                            <div class="flex items-center justify-between gap-1.5 flex-wrap">
                                                <span class="px-2 py-0.5 rounded-md text-[10px] font-black border ${badgeBg}">${esc(cb.system_type)} ${cb.system_kwp > 0 ? `• ${cb.system_kwp} kWp` : ''}</span>
                                                ${cb.badge_label ? `<span class="px-2 py-0.5 rounded-full bg-orange-100 text-orange-800 text-[10px] font-black">${esc(cb.badge_label)}</span>` : ''}
                                            </div>
                                            <h4 class="font-black text-slate-900 text-sm leading-snug">${esc(cb.title)}</h4>
                                            ${cb.subtitle ? `<p class="text-[11px] text-slate-500 line-clamp-2 leading-relaxed">${esc(cb.subtitle)}</p>` : ''}
                                            <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
                                                ${cb.category_tag ? `<span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-bold">${esc(cb.category_tag)}</span>` : ''}
                                                <span class="px-2 py-0.5 rounded text-[10px] font-bold ${cb.stock_ready ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}">
                                                    ${cb.stock_ready ? `✅ Sẵn kho (${cb.max_sets_in_stock} bộ)` : `⚠️ ${cb.items.length} mã vật tư`}
                                                </span>
                                            </div>
                                        </div>

                                        <div class="pt-2.5 border-t border-slate-100 space-y-2.5">
                                            <div class="flex items-baseline justify-between">
                                                <span class="text-[11px] text-slate-500 font-semibold">${cb.items.length} thiết bị ${cb.include_labor ? '+ Nhân công' : '(Vật tư)'}:</span>
                                                <span class="text-base font-black text-emerald-700 font-mono">${fmtVND(cb.computed_grand_total)}</span>
                                            </div>
                                            <div class="flex items-center gap-2">
                                                <button type="button" data-launch-combo="${cb.id}" class="flex-1 py-2 px-3 rounded-xl bg-slate-900 hover:bg-amber-500 text-white hover:text-slate-950 font-black text-xs transition flex items-center justify-center gap-1.5 cursor-pointer shadow-xs">
                                                    <i class="fas fa-bolt"></i> Chọn Mẫu Báo Giá
                                                </button>
                                                <button type="button" data-preview-combo-pdf="${cb.id}" class="py-2 px-3 rounded-xl bg-slate-100 hover:bg-emerald-50 text-slate-700 hover:text-emerald-700 border border-slate-200 font-black text-xs transition cursor-pointer" title="Xem thử & Xuất PDF Đa Phong Cách bằng AI">
                                                    ✨ AI PDF
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                `;
                            }).join('')}
                        </div>
                    `}
                </div>
            `;

            container.querySelectorAll('[data-hub-sys]').forEach(btn => {
                btn.onclick = () => {
                    container.__activeSys = btn.getAttribute('data-hub-sys');
                    container.__activeTag = 'ALL';
                    this.mountHubFeaturedCombos(containerId);
                };
            });
            container.querySelectorAll('[data-hub-tag]').forEach(btn => {
                btn.onclick = () => {
                    const t = btn.getAttribute('data-hub-tag');
                    container.__activeTag = (container.__activeTag === t) ? 'ALL' : t;
                    this.mountHubFeaturedCombos(containerId);
                };
            });
            container.querySelectorAll('[data-launch-combo]').forEach(btn => {
                btn.onclick = () => this.launchComboIntoBoq(btn.getAttribute('data-launch-combo'));
            });
            container.querySelectorAll('[data-preview-combo-pdf]').forEach(btn => {
                btn.onclick = () => {
                    const id = Number(btn.getAttribute('data-preview-combo-pdf'));
                    const cb = activeCombos.find(c => Number(c.id) === id);
                    if (cb) this.openAiPdfFromCombo(cb);
                };
            });
        },

        // Gắn Khung Chọn Nhanh Mẫu Combo + Đẩy Hàng Hot + Nút AI Xuất PDF vào cả 4 trang sale-boq-*.html
        async mountIntoBoqBuilder(modObj, systemType) {
            if (!modObj) return;
            const sys = String(systemType || 'HYBRID').toUpperCase();
            modObj.__boqSystemType = sys;

            if (!modObj.__resetWrapped && typeof modObj.resetFormToNew === 'function') {
                const origReset = modObj.resetFormToNew;
                modObj.__resetWrapped = true;
                modObj.resetFormToNew = (...args) => {
                    modObj.__activeComboId = null;
                    modObj.__activeComboTitle = null;
                    modObj.__activeComboNotes = null;
                    modObj.__comboApplied = false;
                    const r = origReset.apply(modObj, args);
                    this._renderBuilderComboPanel(modObj, sys, this.cache);
                    return r;
                };
            }

            // 1. Gắn nút "✨ AI Xuất PDF" lên thanh công cụ trên cùng & thanh Mobile
            this._injectAiPdfButtonsIntoBuilder(modObj, sys);

            // 2. Tải dữ liệu Combo & Chiến lược Hàng Hot
            const data = await this.fetchData();

            // 3. Nâng cấp Bộ chọn Thiết bị POS để ghim Hàng Hot / Sẵn Kho lên đầu danh sách
            this._enhanceBuilderProductPicker(modObj, sys, data);

            // 4. Vẽ Khung Chọn Nhanh Mẫu Combo ở đầu Cột Trái (#sale-control-panel)
            this._renderBuilderComboPanel(modObj, sys, data);

            // 4b. Thiết lập Luồng 3 Bước cho Giao diện Mobile (< 1024px)
            this._initMobileWizard(modObj, sys);

            // 5. Nếu người dùng vừa bấm "Chọn Mẫu Báo Giá" từ trang chủ / trang Admin -> tự động áp dụng ngay!
            try {
                const pendingRaw = sessionStorage.getItem('sungo_pending_boq_combo');
                if (pendingRaw) {
                    const pendingCombo = JSON.parse(pendingRaw);
                    if (!pendingCombo.system_type || String(pendingCombo.system_type).toUpperCase() === sys) {
                        sessionStorage.removeItem('sungo_pending_boq_combo');
                        // Chờ dbProducts tải xong (nếu chưa xong) để hình ảnh & giá khớp 100%
                        const waitAndApply = (tries = 0) => {
                            if ((modObj.dbProducts && modObj.dbProducts.length > 0) || tries > 15) {
                                this.applyComboToBuilder(modObj, sys, pendingCombo);
                                if (window.innerWidth < 1024) this.setMobileStep(modObj, sys, 'boq');
                            } else {
                                setTimeout(() => waitAndApply(tries + 1), 150);
                            }
                        };
                        waitAndApply();
                        return;
                    }
                }
            } catch (_) {}

            // 6. Áp dụng SKU mặc định theo chiến lược Hàng Hot (chỉ khi đang tạo mới & không sửa báo giá cũ)
            this._applyStrategyDefaultsIfFresh(modObj, sys, data.strategy);
        },

        _initMobileWizard(modObj, sys) {
            if (!document.getElementById('boq-mobile-wizard-style')) {
                const st = document.createElement('style');
                st.id = 'boq-mobile-wizard-style';
                st.textContent = `
                    @media (max-width: 1023px) {
                        .boq-mob-hidden { display: none !important; }
                    }
                `;
                document.head.appendChild(st);
            }

            const leftCol = document.getElementById('sale-control-panel');
            if (!leftCol) return;
            const gridContainer = leftCol.parentElement;
            if (!gridContainer) return;

            let stepper = document.getElementById('boq-mobile-stepper');
            if (!stepper) {
                stepper = document.createElement('div');
                stepper.id = 'boq-mobile-stepper';
                stepper.className = 'lg:hidden sticky top-1 z-30 bg-slate-950/95 backdrop-blur-xs text-white p-1.5 rounded-2xl shadow-lg border border-amber-500/40 mb-3 grid grid-cols-3 gap-1 no-print';
                stepper.innerHTML = `
                    <button type="button" data-mob-step="combo" class="py-2 px-1.5 rounded-xl text-[11px] font-black transition flex flex-col items-center justify-center gap-0.5 cursor-pointer">
                        <span class="text-xs">1. ⚡ Combo</span>
                        <span class="text-[9px] font-semibold opacity-80">Chọn gói 3–10tr</span>
                    </button>
                    <button type="button" data-mob-step="boq" class="py-2 px-1.5 rounded-xl text-[11px] font-black transition flex flex-col items-center justify-center gap-0.5 cursor-pointer">
                        <span class="text-xs">2. ✏️ Sửa Giá</span>
                        <span class="text-[9px] font-semibold opacity-80">Vật tư & SL</span>
                    </button>
                    <button type="button" data-mob-step="info" class="py-2 px-1.5 rounded-xl text-[11px] font-black transition flex flex-col items-center justify-center gap-0.5 cursor-pointer">
                        <span class="text-xs">3. 👤 Shop/Khách</span>
                        <span class="text-[9px] font-semibold opacity-80">Xuất & Lưu</span>
                    </button>
                `;
                gridContainer.parentElement.insertBefore(stepper, gridContainer);
            }

            stepper.querySelectorAll('[data-mob-step]').forEach(btn => {
                btn.onclick = () => this.setMobileStep(modObj, sys, btn.getAttribute('data-mob-step'));
            });

            // Thanh hành động nhanh dưới Bước 2 (#mobile-boq-editor)
            const mobEditor = document.getElementById('mobile-boq-editor');
            if (mobEditor && !document.getElementById('boq-mob-step2-footer')) {
                const step2Bar = document.createElement('div');
                step2Bar.id = 'boq-mob-step2-footer';
                step2Bar.className = 'bg-white p-3.5 rounded-2xl border-2 border-amber-300 shadow-sm space-y-2.5';
                step2Bar.innerHTML = `
                    <div class="flex items-center justify-between gap-3 text-xs font-bold text-slate-700">
                        <label class="flex items-center gap-2 cursor-pointer">
                            <input type="checkbox" id="mob-step2-vat" class="w-4 h-4 accent-amber-500 rounded">
                            <span>Bao gồm VAT (10%)</span>
                        </label>
                        <label class="flex items-center gap-2 cursor-pointer">
                            <input type="checkbox" id="mob-step2-labor" class="w-4 h-4 accent-amber-500 rounded">
                            <span>Chi phí thi công</span>
                        </label>
                    </div>
                    <div class="flex gap-2">
                        <button type="button" id="btn-mob-save-combo" class="py-2.5 px-3 rounded-xl bg-amber-100 text-amber-950 border border-amber-300 font-black text-xs cursor-pointer flex items-center justify-center gap-1">
                            <span>⭐ Lưu Mẫu</span>
                        </button>
                        <button type="button" id="btn-mob-to-step3" class="flex-1 py-2.5 px-3 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 text-white font-black text-xs shadow-md cursor-pointer flex items-center justify-center gap-1.5">
                            <span>Tiếp: Sửa Shop & Khách →</span>
                        </button>
                    </div>
                `;
                mobEditor.appendChild(step2Bar);

                const vatChk = document.getElementById('chk-vat');
                const mobVat = step2Bar.querySelector('#mob-step2-vat');
                const laborChk = document.getElementById('side-chk-include-labor');
                const mobLabor = step2Bar.querySelector('#mob-step2-labor');
                if (vatChk && mobVat) {
                    mobVat.checked = vatChk.checked;
                    mobVat.onchange = () => {
                        vatChk.checked = mobVat.checked;
                        if (typeof modObj.recalculateTotals === 'function') modObj.recalculateTotals();
                    };
                }
                if (laborChk && mobLabor) {
                    mobLabor.checked = laborChk.checked;
                    mobLabor.onchange = () => {
                        laborChk.checked = mobLabor.checked;
                        if (typeof modObj.toggleIncludeLabor === 'function') modObj.toggleIncludeLabor(mobLabor.checked);
                    };
                }
                step2Bar.querySelector('#btn-mob-save-combo').onclick = () => this.openQuickSaveAsComboModal(modObj, sys);
                step2Bar.querySelector('#btn-mob-to-step3').onclick = () => this.setMobileStep(modObj, sys, 'info');
            }

            // Thanh hành động nhanh dưới Bước 3 (#save-action-area)
            const saveArea = document.getElementById('save-action-area');
            if (saveArea && !document.getElementById('boq-mob-step3-nav')) {
                const nav3 = document.createElement('div');
                nav3.id = 'boq-mob-step3-nav';
                nav3.className = 'lg:hidden grid grid-cols-3 gap-2 pt-1';
                nav3.innerHTML = `
                    <button type="button" id="btn-mob-back-step2" class="py-2.5 px-2 rounded-xl bg-slate-200 text-slate-800 font-bold text-[11px] cursor-pointer">← Sửa Giá</button>
                    <button type="button" id="btn-mob-view-a4" class="py-2.5 px-2 rounded-xl bg-slate-900 text-amber-400 font-black text-[11px] cursor-pointer">📄 Xem A4</button>
                    <button type="button" id="btn-mob-ai-pdf-step3" class="py-2.5 px-2 rounded-xl bg-emerald-600 text-white font-black text-[11px] cursor-pointer">✨ AI PDF</button>
                `;
                saveArea.appendChild(nav3);
                nav3.querySelector('#btn-mob-back-step2').onclick = () => this.setMobileStep(modObj, sys, 'boq');
                nav3.querySelector('#btn-mob-view-a4').onclick = () => this.setMobileStep(modObj, sys, 'preview');
                nav3.querySelector('#btn-mob-ai-pdf-step3').onclick = () => this.openAiPdfFromBuilder(modObj, sys);
            }

            const initStep = (modObj.editingQuotationId || sessionStorage.getItem('pending_edit_quotation_id')) ? 'boq' : 'combo';
            this.setMobileStep(modObj, sys, initStep, { noScroll: true });
        },

        setMobileStep(modObj, sys, step, opts = {}) {
            const leftCol = document.getElementById('sale-control-panel');
            if (!leftCol) return;
            const gridContainer = leftCol.parentElement;
            const rightCol = gridContainer ? gridContainer.querySelector('.lg\\:col-span-8') : null;
            const comboCard = document.getElementById('boq-preset-combo-card');
            const custCard = document.getElementById('cust-card');
            const shopCard = document.getElementById('shop-card');
            const saveArea = document.getElementById('save-action-area');
            const stepper = document.getElementById('boq-mobile-stepper');

            const activeKey = step === 'preview' ? 'info' : step;
            this._mobileStep = step;

            if (stepper) {
                stepper.querySelectorAll('[data-mob-step]').forEach(btn => {
                    const isAct = btn.getAttribute('data-mob-step') === activeKey;
                    btn.className = isAct
                        ? 'py-2 px-1.5 rounded-xl text-[11px] font-black transition flex flex-col items-center justify-center gap-0.5 cursor-pointer bg-amber-500 text-slate-950 shadow-sm'
                        : 'py-2 px-1.5 rounded-xl text-[11px] font-bold transition flex flex-col items-center justify-center gap-0.5 cursor-pointer text-slate-300 hover:bg-slate-800';
                });
            }

            const mobVat = document.getElementById('mob-step2-vat');
            const vatChk = document.getElementById('chk-vat');
            if (mobVat && vatChk) mobVat.checked = vatChk.checked;
            const mobLabor = document.getElementById('mob-step2-labor');
            const laborChk = document.getElementById('side-chk-include-labor');
            if (mobLabor && laborChk) mobLabor.checked = laborChk.checked;

            const leftChildren = Array.from(leftCol.children);
            if (step === 'combo') {
                leftCol.classList.remove('boq-mob-hidden');
                if (rightCol) rightCol.classList.add('boq-mob-hidden');
                leftChildren.forEach(ch => {
                    ch.classList.toggle('boq-mob-hidden', ch.id !== 'boq-preset-combo-card');
                });
                if (comboCard) {
                    comboCard.__collapsed = false;
                    const listEl = comboCard.querySelector('.max-h-72');
                    if (listEl) listEl.classList.remove('max-h-72');
                }
            } else if (step === 'boq') {
                leftCol.classList.add('boq-mob-hidden');
                if (rightCol) rightCol.classList.remove('boq-mob-hidden');
                if (typeof modObj.setMobileViewMode === 'function') modObj.setMobileViewMode('edit');
            } else if (step === 'preview') {
                leftCol.classList.add('boq-mob-hidden');
                if (rightCol) rightCol.classList.remove('boq-mob-hidden');
                if (typeof modObj.setMobileViewMode === 'function') modObj.setMobileViewMode('preview');
            } else {
                leftCol.classList.remove('boq-mob-hidden');
                if (rightCol) rightCol.classList.add('boq-mob-hidden');
                leftChildren.forEach(ch => {
                    const keep = ch.id === 'shop-card' || ch.id === 'cust-card' || ch.id === 'save-action-area';
                    ch.classList.toggle('boq-mob-hidden', !keep);
                });
                if (shopCard && typeof modObj.toggleShopCard === 'function') modObj.toggleShopCard(true);
                if (custCard && typeof modObj.toggleCustCard === 'function') modObj.toggleCustCard(true);
                if (shopCard) shopCard.style.order = '1';
                if (custCard) custCard.style.order = '2';
                if (saveArea) saveArea.style.order = '3';
            }

            if (!opts.noScroll && window.innerWidth < 1024 && stepper) {
                stepper.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        },

        _injectAiPdfButtonsIntoBuilder(modObj, sys) {
            // Tìm nút triggerPrint trên thanh công cụ Desktop
            const printBtns = Array.from(document.querySelectorAll('button[onclick*="triggerPrint"]'));
            printBtns.forEach(pBtn => {
                if (pBtn.parentElement && !pBtn.parentElement.querySelector('.btn-sungo-ai-pdf')) {
                    const aiBtn = document.createElement('button');
                    aiBtn.type = 'button';
                    aiBtn.className = 'btn-sungo-ai-pdf bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 active:scale-95 text-white font-black px-3.5 py-2 rounded-xl text-xs shadow-md transition flex items-center gap-1.5 cursor-pointer';
                    aiBtn.innerHTML = '<span>✨ AI Xuất PDF</span>';
                    aiBtn.title = 'Xuất PDF Đa Phong Cách bằng AI (8 Bố cục • Không trùng mẫu • Giữ nguyên 100% giá & số liệu)';
                    aiBtn.onclick = () => this.openAiPdfFromBuilder(modObj, sys);
                    pBtn.parentElement.insertBefore(aiBtn, pBtn);
                }
            });

            // Gắn thêm nút ✨ AI PDF trên thanh Sticky Mobile (nếu có)
            const stickySave = document.getElementById('btn-sticky-save');
            if (stickySave && stickySave.parentElement && !stickySave.parentElement.querySelector('.btn-sungo-ai-pdf-mob')) {
                const mobAiBtn = document.createElement('button');
                mobAiBtn.type = 'button';
                mobAiBtn.className = 'btn-sungo-ai-pdf-mob px-3 py-2 bg-emerald-600 active:scale-95 text-white font-black rounded-xl text-xs shadow-md flex items-center gap-1 cursor-pointer transition';
                mobAiBtn.innerHTML = '<span>✨ PDF</span>';
                mobAiBtn.onclick = () => this.openAiPdfFromBuilder(modObj, sys);
                stickySave.parentElement.insertBefore(mobAiBtn, stickySave);
            }
        },

        _applyStrategyDefaultsIfFresh(modObj, sys, strategy) {
            if (!strategy || !strategy.default_by_system || !strategy.default_by_system[sys]) return;
            if (modObj.editingQuotationId || sessionStorage.getItem('pending_edit_quotation_id')) return;

            const def = strategy.default_by_system[sys];
            const tryApply = (tries = 0) => {
                if (!modObj.dbProducts || modObj.dbProducts.length === 0) {
                    if (tries < 15) setTimeout(() => tryApply(tries + 1), 200);
                    return;
                }
                if (modObj.editingQuotationId || modObj.__comboApplied) return;

                let changed = false;
                const selPanel = document.getElementById('select-panel');
                const selInv = document.getElementById('select-inverter');
                const selBat = document.getElementById('select-battery');

                const ensureOptionAndSelect = (selEl, sku) => {
                    if (!selEl || !sku) return false;
                    const prod = modObj.dbProducts.find(p => String(p.sku || '').toUpperCase() === String(sku).toUpperCase());
                    if (!prod) return false;
                    let opt = Array.from(selEl.options).find(o => String(o.value).toUpperCase() === String(prod.sku).toUpperCase());
                    if (!opt) {
                        const price = typeof modObj.getBoqSellPrice === 'function' ? modObj.getBoqSellPrice(prod) : (parseNum(prod.price_2) || parseNum(prod.retail_price));
                        opt = document.createElement('option');
                        opt.value = prod.sku;
                        opt.textContent = `🔥 ${prod.product_name} (${fmtVND(price)})`;
                        selEl.insertBefore(opt, selEl.firstChild);
                    }
                    if (selEl.value !== prod.sku) {
                        selEl.value = prod.sku;
                        return true;
                    }
                    return false;
                };

                if (ensureOptionAndSelect(selPanel, def.panel_sku)) changed = true;
                if (ensureOptionAndSelect(selInv, def.inverter_sku)) changed = true;
                if (ensureOptionAndSelect(selBat, def.battery_sku)) changed = true;

                if (changed && typeof modObj.calcBOQ === 'function') {
                    modObj.calcBOQ();
                }
            };
            tryApply();
        },

        _enhanceBuilderProductPicker(modObj, sys, data) {
            if (!modObj || modObj.__hotPickerEnhanced) return;
            const origRenderGrid = modObj.renderPickerGrid;
            if (typeof origRenderGrid !== 'function') return;

            modObj.__hotPickerEnhanced = true;
            modObj.renderPickerGrid = (list) => {
                const strategy = (this.cache && this.cache.strategy) || (data && data.strategy) || {};
                const featuredSet = new Set((strategy.featured_skus || []).map(s => String(s).toUpperCase()));
                const badgesMap = strategy.sku_badges || {};

                // Sắp xếp đưa các mã Hàng Hot / Chủ lực sẵn kho lên đầu danh sách
                const sorted = Array.isArray(list) ? list.slice().sort((a, b) => {
                    const aHot = featuredSet.has(String(a.sku || '').toUpperCase()) ? 1 : 0;
                    const bHot = featuredSet.has(String(b.sku || '').toUpperCase()) ? 1 : 0;
                    if (aHot !== bHot) return bHot - aHot;
                    return 0;
                }) : [];

                origRenderGrid.call(modObj, sorted);

                // Gắn nhãn Hàng Hot & Tồn kho thực tế lên từng thẻ sản phẩm trong POS Picker
                const grid = document.getElementById('pos-picker-grid');
                if (!grid) return;

                sorted.forEach((p, idx) => {
                    const card = grid.children[idx];
                    if (!card || !p) return;
                    const skuUp = String(p.sku || '').toUpperCase();
                    const isHot = featuredSet.has(skuUp);
                    const stock = parseNum(p.stock_qty);

                    if (isHot) {
                        card.style.borderColor = '#f59e0b';
                        card.style.background = 'linear-gradient(90deg, rgba(254,243,199,0.42), #ffffff)';
                    }

                    const metaRow = card.querySelector('.flex.items-center.gap-1\\.5');
                    if (metaRow && !metaRow.querySelector('.boq-hot-pill')) {
                        if (isHot) {
                            const badgeTxt = badgesMap[p.sku] || badgesMap[skuUp] || '🔥 Ưu tiên bán';
                            const sp = document.createElement('span');
                            sp.className = 'boq-hot-pill px-1.5 py-0.2 rounded bg-orange-100 text-orange-800 border border-orange-300 font-black text-[9px] truncate';
                            sp.textContent = badgeTxt;
                            metaRow.appendChild(sp);
                        }
                        const stSpan = document.createElement('span');
                        stSpan.className = `boq-hot-pill px-1.5 py-0.2 rounded text-[9px] font-bold ${stock > 0 ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-400'}`;
                        stSpan.textContent = stock > 0 ? `Kho: ${stock}` : 'Hết kho';
                        metaRow.appendChild(stSpan);
                    }
                });
            };
        },

        _renderBuilderComboPanel(modObj, sys, data) {
            const leftCol = document.getElementById('sale-control-panel');
            if (!leftCol) return;

            let panel = document.getElementById('boq-preset-combo-card');
            if (!panel) {
                panel = document.createElement('div');
                panel.id = 'boq-preset-combo-card';
                panel.className = 'bg-white rounded-2xl border-2 border-amber-300/90 shadow-sm overflow-hidden transition';
                leftCol.insertBefore(panel, leftCol.firstChild);
            }

            const sysCombos = (data.combos || []).filter(c => c.is_active !== false && c.system_type === sys);
            const canManage = data.can_manage || isManagerUser();
            const canSaveCombo = data.can_save_combo !== false;
            const activeTag = panel.__activeTag || 'ALL';
            const isCollapsed = panel.__collapsed === true;
            const selectedId = modObj.__activeComboId || null;

            const tags = new Set();
            sysCombos.forEach(c => {
                if (c.category_tag) {
                    c.category_tag.split(/[•,|]/).map(s => s.trim()).filter(Boolean).forEach(t => tags.add(t));
                }
            });

            const shownCombos = sysCombos.filter(c => {
                if (activeTag === 'ALL') return true;
                if (activeTag === '__STOCK__') return c.stock_ready;
                return String(c.category_tag || '').toLowerCase().includes(activeTag.toLowerCase());
            });

            panel.innerHTML = `
                <div id="boq-combo-card-hdr" class="px-3.5 py-3 bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 text-white flex items-center justify-between cursor-pointer select-none">
                    <div class="flex items-center gap-2 min-w-0">
                        <span class="w-7 h-7 rounded-lg bg-amber-500 text-slate-950 flex items-center justify-center font-black text-xs shrink-0">
                            <i class="fas fa-bolt"></i>
                        </span>
                        <div class="min-w-0">
                            <div class="text-xs font-black text-amber-400 uppercase tracking-wide truncate">
                                Chọn Mẫu Combo Chuẩn (${sysCombos.length})
                            </div>
                            <div class="text-[10px] text-slate-300 truncate">
                                1-Click nạp đủ vật tư + Giá chốt Mức 2 & hàng sẵn kho
                            </div>
                        </div>
                    </div>
                    <i class="fas fa-chevron-${isCollapsed ? 'down' : 'up'} text-amber-400 text-xs ml-2"></i>
                </div>

                <div class="${isCollapsed ? 'hidden' : 'p-3 space-y-2.5 bg-gradient-to-b from-amber-50/40 to-white'}">
                    <!-- Thanh đặt tên lưu Combo hiện tại cho mọi nhân sự + Cài đặt cho Quản trị -->
                    ${canSaveCombo ? `
                        <div class="flex items-center gap-1.5 pb-1 border-b border-amber-200/60">
                            <button type="button" id="btn-save-current-as-combo" class="flex-1 py-1.5 px-2.5 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 font-black text-[11px] border border-amber-300 transition flex items-center justify-center gap-1 cursor-pointer">
                                <i class="fas fa-star text-amber-600"></i> Đặt Tên & Lưu Thành Combo
                            </button>
                            ${canManage ? `
                                <button type="button" onclick="loadModule('admin-boq-combos')" class="py-1.5 px-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-400 font-bold text-[11px] transition flex items-center gap-1 cursor-pointer" title="Mở trang Quản trị Mẫu Combo & Hàng Hot">
                                    <i class="fas fa-cog"></i> Cài Đặt
                                </button>
                            ` : ''}
                        </div>
                    ` : ''}

                    <!-- Chip lọc theo Gói bảo hành / Tiền điện / Sẵn kho -->
                    <div class="flex items-center gap-1 overflow-x-auto pb-1">
                        <button type="button" data-cb-tag="ALL" class="px-2 py-1 rounded-lg text-[10px] font-black whitespace-nowrap border cursor-pointer ${activeTag === 'ALL' ? 'bg-slate-900 text-amber-400 border-slate-900' : 'bg-white text-slate-600 border-slate-200'}">
                            Tất cả (${sysCombos.length})
                        </button>
                        <button type="button" data-cb-tag="__STOCK__" class="px-2 py-1 rounded-lg text-[10px] font-black whitespace-nowrap border cursor-pointer ${activeTag === '__STOCK__' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}">
                            📦 Sẵn kho
                        </button>
                        ${Array.from(tags).map(t => `
                            <button type="button" data-cb-tag="${esc(t)}" class="px-2 py-1 rounded-lg text-[10px] font-bold whitespace-nowrap border cursor-pointer ${activeTag === t ? 'bg-amber-500 text-slate-950 border-amber-500 font-black' : 'bg-white text-slate-600 border-slate-200 hover:bg-amber-50'}">
                                ${esc(t)}
                            </button>
                        `).join('')}
                    </div>

                    <!-- Danh sách Thẻ Mẫu Combo -->
                    <div class="${this._mobileStep === 'combo' ? 'space-y-2 pr-0.5' : 'space-y-2 max-h-72 overflow-y-auto pr-0.5'}">
                        ${shownCombos.length === 0 ? `
                            <div class="p-4 text-center text-[11px] text-slate-400 font-bold bg-white rounded-xl border border-dashed border-slate-200">
                                Chưa có mẫu Combo nào trong mục này.
                            </div>
                        ` : shownCombos.map(cb => {
                            const isSel = Number(selectedId) === Number(cb.id);
                            return `
                                <div class="p-2.5 rounded-xl border transition ${isSel ? 'border-2 border-emerald-500 bg-emerald-50/40 shadow-xs' : 'border-slate-200 bg-white hover:border-amber-400'}">
                                    <div class="flex items-start justify-between gap-1.5">
                                        <div class="min-w-0">
                                            <div class="flex items-center gap-1 flex-wrap mb-0.5">
                                                ${cb.badge_label ? `<span class="px-1.5 py-0.2 rounded bg-orange-100 text-orange-800 text-[9px] font-black">${esc(cb.badge_label)}</span>` : ''}
                                                ${cb.category_tag ? `<span class="px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 text-[9px] font-bold">${esc(cb.category_tag)}</span>` : ''}
                                            </div>
                                            <div class="font-black text-slate-900 text-xs leading-snug">${esc(cb.title)}</div>
                                        </div>
                                        ${isSel ? `<span class="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[9px] font-black shrink-0">ĐANG CHỌN</span>` : ''}
                                    </div>
                                    <div class="flex items-center justify-between mt-2 pt-1.5 border-t border-slate-100 gap-2">
                                        <div>
                                            <div class="text-xs font-black text-emerald-700 font-mono">${fmtVND(cb.computed_grand_total)}</div>
                                            <div class="text-[9.5px] ${cb.stock_ready ? 'text-emerald-600' : 'text-amber-600'} font-bold">
                                                ${cb.items.length} mã • ${cb.stock_ready ? `Sẵn kho ${cb.max_sets_in_stock} bộ` : 'Kiểm kho'}
                                            </div>
                                        </div>
                                        <div class="flex items-center gap-1">
                                            <button type="button" data-apply-cb="${cb.id}" class="px-2.5 py-1.5 rounded-lg ${isSel ? 'bg-emerald-600 text-white' : 'bg-slate-900 hover:bg-amber-500 text-white hover:text-slate-950'} font-black text-[10.5px] transition cursor-pointer">
                                                ${isSel ? '✓ Nạp Lại' : '⚡ Chọn Mẫu'}
                                            </button>
                                            <button type="button" data-pdf-cb="${cb.id}" class="px-2 py-1.5 rounded-lg bg-slate-100 hover:bg-emerald-50 text-slate-700 hover:text-emerald-700 border border-slate-200 font-black text-[10.5px] transition cursor-pointer" title="Xuất thử PDF AI">
                                                ✨
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                    <button type="button" id="btn-mob-skip-combo" class="lg:hidden w-full py-2.5 px-3 rounded-xl bg-slate-900 text-white font-black text-xs cursor-pointer flex items-center justify-center gap-1.5">
                        <span>Bỏ qua chọn mẫu → Tự sửa bảng giá hiện tại</span>
                    </button>
                </div>
            `;

            const hdr = panel.querySelector('#boq-combo-card-hdr');
            if (hdr) {
                hdr.onclick = () => {
                    panel.__collapsed = !panel.__collapsed;
                    this._renderBuilderComboPanel(modObj, sys, data);
                };
            }
            panel.querySelectorAll('[data-cb-tag]').forEach(btn => {
                btn.onclick = () => {
                    panel.__activeTag = btn.getAttribute('data-cb-tag');
                    this._renderBuilderComboPanel(modObj, sys, data);
                };
            });
            panel.querySelectorAll('[data-apply-cb]').forEach(btn => {
                btn.onclick = () => {
                    const id = Number(btn.getAttribute('data-apply-cb'));
                    const cb = sysCombos.find(c => Number(c.id) === id);
                    if (cb) {
                        this.applyComboToBuilder(modObj, sys, cb);
                        if (window.innerWidth < 1024) {
                            this.setMobileStep(modObj, sys, 'boq');
                        }
                        this._renderBuilderComboPanel(modObj, sys, data);
                    }
                };
            });
            const skipBtn = panel.querySelector('#btn-mob-skip-combo');
            if (skipBtn) {
                skipBtn.onclick = () => this.setMobileStep(modObj, sys, 'boq');
            }
            panel.querySelectorAll('[data-pdf-cb]').forEach(btn => {
                btn.onclick = () => {
                    const id = Number(btn.getAttribute('data-pdf-cb'));
                    const cb = sysCombos.find(c => Number(c.id) === id);
                    if (cb) this.openAiPdfFromCombo(cb);
                };
            });

            const saveAsBtn = panel.querySelector('#btn-save-current-as-combo');
            if (saveAsBtn) {
                saveAsBtn.onclick = () => this.openQuickSaveAsComboModal(modObj, sys);
            }
        },

        // Áp dụng 1 Mẫu Combo chuẩn vào giao diện BOQ hiện hành
        applyComboToBuilder(modObj, sys, combo) {
            if (!modObj || !combo) return;

            modObj.__comboApplied = true;
            modObj.__activeComboId = combo.id;
            modObj.__activeComboTitle = combo.title;
            modObj.__activeComboNotes = combo.technical_notes || '';

            const dbProducts = modObj.dbProducts || [];

            // 1. Nạp danh sách vật tư (tự động lấy Giá chốt Mức 2 đã được API enrich)
            const mappedItems = (combo.items || []).map(it => {
                const originP = dbProducts.find(p => String(p.sku || '').toUpperCase() === String(it.sku || '').toUpperCase());
                const sellPrice = parseNum(it.unit_price) > 0
                    ? parseNum(it.unit_price)
                    : (originP && typeof modObj.getBoqSellPrice === 'function' ? modObj.getBoqSellPrice(originP) : 0);
                const costPrice = parseNum(it.wholesale_price) > 0
                    ? parseNum(it.wholesale_price)
                    : (originP && typeof modObj.getProductCostPrice === 'function' ? modObj.getProductCostPrice(originP, sellPrice) : Math.round(sellPrice * 0.85));
                const imgUrl = it.image_url
                    || (originP && typeof modObj.getProductImage === 'function' ? modObj.getProductImage(originP, 'PANEL') : '/icons/solar-product-placeholder.svg');
                const desc = it.description
                    || (originP && originP.description)
                    || (typeof modObj.getProductShortDesc === 'function' ? modObj.getProductShortDesc(originP, 'ACCESSORY') : '');

                return {
                    product_id: it.product_id || (originP && originP.id) || null,
                    sku: it.sku || (originP && originP.sku) || 'CUSTOM',
                    product_name: it.product_name || (originP && originP.product_name) || 'Thiết bị Solar',
                    unit: it.unit || (originP && originP.unit) || 'Bộ',
                    quantity: Math.max(0.01, parseNum(it.quantity || 1)),
                    unit_price: sellPrice,
                    wholesale_price: costPrice,
                    image_url: imgUrl,
                    description: desc
                };
            });

            modObj.currentCalculatedItems = mappedItems;

            // 2. Cập nhật Công suất kWp & Tiền điện gợi ý trên form
            if (combo.system_kwp > 0) {
                const kwpInput = document.getElementById('kwp');
                if (kwpInput) kwpInput.value = combo.system_kwp;
                const dispKwp = document.getElementById('display-kwp');
                if (dispKwp) dispKwp.innerText = `${combo.system_kwp} kWp`;
            }
            if (combo.monthly_bill_suggest > 0) {
                const billInput = document.getElementById('monthly-bill');
                if (billInput) billInput.value = new Intl.NumberFormat('vi-VN').format(combo.monthly_bill_suggest);
            }

            // 3. Nạp hạng mục Nhân công & Thi công
            if (Array.isArray(combo.labor_items) && combo.labor_items.length > 0) {
                modObj.laborItems = combo.labor_items.map((lb, idx) => ({
                    id: 'LCB_' + idx + '_' + Date.now(),
                    name: lb.name || 'Hạng mục thi công trọn gói',
                    unit: lb.unit || 'Trọn gói',
                    qty: Math.max(0, parseNum(lb.qty || lb.quantity || 1)),
                    price: Math.max(0, parseNum(lb.price || 0)),
                    wholesale: Math.max(0, parseNum(lb.wholesale || Math.round(parseNum(lb.price) * 0.75)))
                }));
            } else if (combo.include_labor === false) {
                modObj.laborItems = [];
            }

            const incLabor = combo.include_labor !== false;
            const laborChk = document.getElementById('side-chk-include-labor');
            if (laborChk) laborChk.checked = incLabor;
            if (typeof modObj.toggleIncludeLabor === 'function') {
                modObj.toggleIncludeLabor(incLabor);
            } else {
                modObj.isLaborIncluded = incLabor;
            }

            // 4. Render lại toàn bộ Bảng Vật tư, Nhân công & Tổng tiền
            if (typeof modObj.renderLaborTable === 'function') modObj.renderLaborTable();
            if (typeof modObj.renderBOQTable === 'function') modObj.renderBOQTable();
            if (typeof modObj.recalculateTotals === 'function') modObj.recalculateTotals();

            showToast(`✅ Đã nạp mẫu chuẩn: "${combo.title}" (Áp dụng Giá chốt Mức 2)!`, 'success');
        },

        // Modal Lưu nhanh cấu hình BOQ hiện tại thành Mẫu Combo Chuẩn (dành cho Admin / Sale Admin)
        openQuickSaveAsComboModal(modObj, sys) {
            const items = (modObj && modObj.currentCalculatedItems) || [];
            if (items.length === 0) {
                alert('⚠️ Bảng báo giá hiện chưa có thiết bị nào để lưu làm mẫu!');
                return;
            }

            const kwp = parseNum(document.getElementById('kwp')?.value || 0);
            const bill = typeof modObj.parseRawBillValue === 'function' ? modObj.parseRawBillValue() : 0;

            let modal = document.getElementById('sungo-quick-save-combo-modal');
            if (modal) modal.remove();

            modal = document.createElement('div');
            modal.id = 'sungo-quick-save-combo-modal';
            modal.className = 'fixed inset-0 z-[9999] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4';
            modal.innerHTML = `
                <div class="bg-white rounded-3xl shadow-2xl w-full max-w-lg overflow-hidden border border-slate-200">
                    <div class="bg-slate-900 text-white px-5 py-4 flex items-center justify-between">
                        <div>
                            <h3 class="font-black text-sm text-amber-400 uppercase">⭐ Lưu Cấu Hình Này Thành Mẫu Combo Chuẩn</h3>
                            <p class="text-[11px] text-slate-300 mt-0.5">Nhân viên kinh doanh sẽ thấy và chọn mẫu này chỉ với 1 cú click</p>
                        </div>
                        <button type="button" id="qsc-close" class="text-slate-400 hover:text-white text-lg cursor-pointer"><i class="fas fa-times"></i></button>
                    </div>
                    <div class="p-5 space-y-3.5 text-xs">
                        <div>
                            <label class="block font-black text-slate-700 mb-1">Đặt Tên Gói Mẫu Combo <span class="text-red-500">*</span></label>
                            <input type="text" id="qsc-title" value="${modObj.__activeComboTitle ? esc(modObj.__activeComboTitle + ' (Bản sửa)') : ('Combo ' + sys + (kwp ? ' ' + kwp + 'kWp' : ''))}" placeholder="VD: Combo Nhà Anh A 10kWp, Tiền điện 5 Triệu..." class="w-full border border-slate-300 rounded-xl p-2.5 font-bold text-slate-900 outline-none focus:border-amber-500">
                        </div>
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                                <label class="block font-bold text-slate-700 mb-1">Nhóm / Phân Loại Nhanh</label>
                                <input type="text" id="qsc-tag" list="qsc-tag-list" placeholder="VD: Tiền điện 3-5 Triệu • Combo Đã Lưu" value="Combo Đã Lưu" class="w-full border border-slate-300 rounded-xl p-2.5 font-semibold outline-none focus:border-amber-500">
                                <datalist id="qsc-tag-list">
                                    <option value="Combo Đã Lưu"></option>
                                    <option value="Tiền điện 3 Triệu"></option>
                                    <option value="Tiền điện 5 Triệu"></option>
                                    <option value="Tiền điện 7-10 Triệu"></option>
                                    <option value="Combo 5 Năm"></option>
                                    <option value="Combo 10 Năm"></option>
                                    <option value="Bơm Nước Sẵn Kho"></option>
                                </datalist>
                            </div>
                            <div>
                                <label class="block font-bold text-slate-700 mb-1">Nhãn Nổi Bật (Badge)</label>
                                <input type="text" id="qsc-badge" value="🔥 Mẫu Combo Đã Lưu" class="w-full border border-slate-300 rounded-xl p-2.5 font-semibold outline-none focus:border-amber-500">
                            </div>
                        </div>
                        <div>
                            <label class="block font-bold text-slate-700 mb-1">Mô Tả Ngắn Gợi Ý Cho Sale</label>
                            <input type="text" id="qsc-subtitle" placeholder="VD: Phù hợp hộ gia đình dùng điều hòa ban đêm, lần sau lấy ra sửa nhanh..." class="w-full border border-slate-300 rounded-xl p-2.5 outline-none focus:border-amber-500">
                        </div>
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-amber-50/70 p-3 rounded-2xl border border-amber-200">
                            <label class="flex items-center gap-2 cursor-pointer font-bold text-slate-800">
                                <input type="radio" name="qsc-price-mode" value="CUSTOM" checked class="accent-amber-600">
                                <span>Giữ đúng đơn giá bảng hiện tại (Khuyên dùng)</span>
                            </label>
                            <label class="flex items-center gap-2 cursor-pointer font-bold text-slate-800">
                                <input type="radio" name="qsc-price-mode" value="TIER_2" class="accent-amber-600">
                                <span>Tự nhảy theo Giá Mức 2</span>
                            </label>
                        </div>
                        <label class="flex items-center gap-2 cursor-pointer font-bold text-orange-800">
                            <input type="checkbox" id="qsc-priority" checked class="w-4 h-4 accent-orange-600">
                            <span>🔥 Ghim làm Mẫu Ưu Tiên Đẩy Hàng lên đầu danh sách</span>
                        </label>
                    </div>
                    <div class="bg-slate-50 px-5 py-3.5 border-t border-slate-200 flex justify-end gap-2">
                        <button type="button" id="qsc-cancel" class="px-4 py-2 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold text-xs cursor-pointer">Hủy</button>
                        <button type="button" id="qsc-submit" class="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-black text-xs shadow-md cursor-pointer flex items-center gap-1.5">
                            <i class="fas fa-save"></i> Lưu Thành Mẫu Chuẩn (${items.length} SP)
                        </button>
                    </div>
                </div>
            `;
            document.body.appendChild(modal);
            setTimeout(() => {
                const tInp = modal.querySelector('#qsc-title');
                if (tInp) { tInp.focus(); tInp.select(); }
            }, 60);

            const close = () => modal.remove();
            modal.querySelector('#qsc-close').onclick = close;
            modal.querySelector('#qsc-cancel').onclick = close;

            modal.querySelector('#qsc-submit').onclick = async () => {
                const title = modal.querySelector('#qsc-title').value.trim();
                if (!title) { alert('Vui lòng nhập tên Mẫu Combo!'); return; }
                const priceMode = modal.querySelector('input[name="qsc-price-mode"]:checked')?.value || 'TIER_2';

                const payload = {
                    title,
                    subtitle: modal.querySelector('#qsc-subtitle').value.trim(),
                    system_type: sys,
                    category_tag: modal.querySelector('#qsc-tag').value.trim(),
                    badge_label: modal.querySelector('#qsc-badge').value.trim(),
                    system_kwp: kwp,
                    monthly_bill_suggest: bill,
                    include_labor: modObj.isLaborIncluded !== false,
                    is_priority: modal.querySelector('#qsc-priority').checked,
                    is_active: true,
                    items: items.map(it => ({
                        product_id: it.product_id || null,
                        sku: it.sku || '',
                        product_name: it.product_name || '',
                        unit: it.unit || 'Bộ',
                        quantity: parseNum(it.quantity || 1),
                        price_mode: priceMode,
                        custom_price: priceMode === 'CUSTOM' ? parseNum(it.unit_price || it.price) : null,
                        wholesale_price: parseNum(it.wholesale_price || 0),
                        description: it.description || ''
                    })),
                    labor_items: (modObj.laborItems || []).map(lb => ({
                        name: lb.name,
                        unit: lb.unit || 'Trọn gói',
                        qty: parseNum(lb.qty || 1),
                        price: parseNum(lb.price || 0),
                        wholesale: parseNum(lb.wholesale || 0)
                    }))
                };

                try {
                    const btn = modal.querySelector('#qsc-submit');
                    btn.disabled = true;
                    btn.textContent = 'Đang lưu...';
                    const res = await fetch('/api/boq-combos', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload)
                    });
                    const json = await res.json();
                    if (!res.ok || !json.success) throw new Error(json.error || 'Lỗi lưu Mẫu Combo');
                    close();
                    const fresh = await this.fetchData(true);
                    modObj.__activeComboId = json.combo?.id || null;
                    this._renderBuilderComboPanel(modObj, sys, fresh);
                    showToast('✅ Đã lưu Mẫu Combo mới thành công!', 'success');
                } catch (err) {
                    alert('❌ ' + err.message);
                    const btn = modal.querySelector('#qsc-submit');
                    if (btn) { btn.disabled = false; btn.textContent = 'Lưu Thành Mẫu Chuẩn'; }
                }
            };
        },

        // =====================================================================
        // TRÍCH XUẤT DỮ LIỆU CHUẨN CỐ ĐỊNH TỪ BUILDER / COMBO / DB QUOTATION
        // =====================================================================
        openAiPdfFromBuilder(modObj, sys) {
            if (!modObj) return;
            const total = typeof modObj.recalculateTotals === 'function' ? modObj.recalculateTotals() : 0;
            const rawCust = (document.getElementById('cust-name')?.value || '').trim();
            let custName = rawCust || 'Quý Chủ Đầu Tư';
            let custAddr = 'Theo khảo sát thực tế công trình';
            if (rawCust.includes('(') && rawCust.includes(')')) {
                const m = rawCust.match(/^(.*?)\((.*?)\)/);
                if (m) {
                    custName = m[1].trim() || custName;
                    custAddr = m[2].trim() || custAddr;
                }
            }
            const phone = (document.getElementById('cust-phone')?.value || '').trim() || '---';
            const kwp = parseNum(document.getElementById('kwp')?.value || 0);
            const code = (document.getElementById('quote-code-display')?.value || document.getElementById('pdf-q-code')?.innerText || `${sys.slice(0, 3)}-${Math.floor(100000 + Math.random() * 900000)}`).trim();
            const shop = typeof modObj.getCurrentShopInfo === 'function' ? modObj.getCurrentShopInfo() : {};
            const includeLabor = modObj.isLaborIncluded !== false;
            const isVatChecked = !!document.getElementById('chk-vat')?.checked;

            const vatNote = includeLabor
                ? (isVatChecked ? '• Báo giá đã bao gồm thuế VAT (10%) và trọn gói vật tư phụ, nhân công lắp đặt hoàn thiện.' : '• Báo giá chưa bao gồm thuế VAT (10%). Đã bao gồm trọn gói vật tư phụ & nhân công lắp đặt.')
                : (isVatChecked ? '• Báo giá đã bao gồm thuế VAT (10%). Chưa bao gồm chi phí nhân công lắp đặt.' : '• Báo giá chưa bao gồm thuế VAT (10%) và chưa bao gồm chi phí nhân công lắp đặt.');

            const notes = [
                vatNote,
                modObj.__activeComboNotes || '• Thiết bị mới 100% chính hãng, kích hoạt bảo hành điện tử theo Serial Number nhà sản xuất.\n• Báo giá có hiệu lực trong vòng 15 ngày kể từ ngày lập.'
            ].filter(Boolean).join('\n');

            const sysNames = {
                HYBRID: 'Hệ Thống Điện Mặt Trời Lưu Trữ Hybrid',
                ONGRID: 'Hệ Thống Điện Mặt Trời Hòa Lưới Bám Tải',
                PUMP: 'Hệ Thống Bơm Nước Năng Lượng Mặt Trời',
                OFFGRID: 'Hệ Thống Điện Mặt Trời Độc Lập Off-Grid'
            };

            const snapshot = {
                quotation_code: code,
                system_type: sys,
                system_kwp: kwp,
                project_name: modObj.__activeComboTitle || `${sysNames[sys] || 'Dự Án Điện Mặt Trời'} ${kwp > 0 ? kwp + ' kWp' : ''}`.trim(),
                customer_name: custName,
                phone: phone,
                address: custAddr,
                include_labor: includeLabor,
                total_amount: total,
                notes: notes,
                shop_info: shop,
                signatures: modObj.activeSignatures || {},
                items: (modObj.currentCalculatedItems || []).map(i => ({
                    sku: i.sku || '',
                    product_name: i.product_name || 'Thiết bị Solar',
                    unit: i.unit || 'Bộ',
                    quantity: parseNum(i.quantity || 1),
                    unit_price: parseNum(i.unit_price || i.price || 0),
                    image_url: i.image_url || '',
                    description: i.description || ''
                })),
                labor_items: includeLabor ? (modObj.laborItems || []).map(l => ({
                    name: l.name || 'Hạng mục thi công',
                    unit: l.unit || 'Trọn gói',
                    qty: parseNum(l.qty || l.quantity || 1),
                    price: parseNum(l.price || l.unit_price || 0)
                })) : []
            };

            this.openAiPdfStudio(snapshot);
        },

        openAiPdfFromCombo(combo) {
            if (!combo) return;
            const u = getCurrentUser() || {};
            const sysKey = String(combo.system_type || 'HYBRID').toLowerCase();
            const def = (typeof window.getActiveCompanyDefaults === 'function')
                ? window.getActiveCompanyDefaults({}, sysKey)
                : {
                    brand_name: 'SUNGO SOLAR',
                    company_name: 'CÔNG TY TNHH NĂNG LƯỢNG MẶT TRỜI SUNGO',
                    phone: '0937.039.889',
                    web: 'www.sungo.vn',
                    address: '419/13 Song Hành Hà Nội, P. Trường Thọ, TP. Thủ Đức, TP.HCM',
                    sign_title: 'ĐẠI DIỆN ĐƠN VỊ LẬP BÁO GIÁ'
                };
            const activeBuilderShop = (this._mountedBuilder && typeof this._mountedBuilder.getCurrentShopInfo === 'function')
                ? this._mountedBuilder.getCurrentShopInfo()
                : null;
            const snapshot = {
                quotation_code: combo.combo_code || `CB-${combo.id}`,
                system_type: combo.system_type || 'HYBRID',
                system_kwp: parseNum(combo.system_kwp),
                project_name: combo.title,
                customer_name: 'Quý Chủ Đầu Tư',
                phone: '---',
                address: 'Theo khảo sát thực tế công trình',
                include_labor: combo.include_labor !== false,
                total_amount: parseNum(combo.computed_grand_total),
                notes: combo.technical_notes || '• Thiết bị mới 100% chính hãng, kích hoạt bảo hành điện tử theo Serial Number nhà sản xuất.\n• Báo giá có hiệu lực trong vòng 15 ngày kể từ ngày lập.',
                shop_info: {
                    brand_name: (activeBuilderShop && activeBuilderShop.brand_name) || def.brand_name,
                    company_name: (activeBuilderShop && activeBuilderShop.company_name) || def.company_name,
                    phone: (activeBuilderShop && activeBuilderShop.phone !== undefined) ? activeBuilderShop.phone : def.phone,
                    web: (activeBuilderShop && activeBuilderShop.web !== undefined) ? activeBuilderShop.web : def.web,
                    address: (activeBuilderShop && activeBuilderShop.address !== undefined) ? activeBuilderShop.address : def.address,
                    sign_title: (activeBuilderShop && activeBuilderShop.sign_title) || def.sign_title || 'ĐẠI DIỆN ĐƠN VỊ LẬP BÁO GIÁ',
                    signer_name: (activeBuilderShop && activeBuilderShop.signer_name) || u.full_name || u.name || `Phòng Kinh Doanh ${def.short_name || ''}`.trim()
                },
                items: (combo.items || []).map(i => ({
                    sku: i.sku || '',
                    product_name: i.product_name || 'Thiết bị Solar',
                    unit: i.unit || 'Bộ',
                    quantity: parseNum(i.quantity || 1),
                    unit_price: parseNum(i.unit_price || 0),
                    image_url: i.image_url || '',
                    description: i.description || ''
                })),
                labor_items: combo.include_labor !== false ? (combo.labor_items || []) : []
            };
            this.openAiPdfStudio(snapshot);
        },

        openAiPdfFromSavedQuotation(q, printCfg = {}) {
            if (!q) return;
            const shop = (q.shop_info && typeof q.shop_info === 'object') ? q.shop_info : {};
            const rawItems = Array.isArray(q.items) ? q.items : [];
            const equipItems = rawItems.filter(i => !i.is_labor).map(i => ({
                sku: i.sku || '',
                product_name: i.product_name || i.name || i.item_name || 'Thiết bị Solar',
                unit: i.unit || 'Bộ',
                quantity: parseNum(i.quantity ?? i.qty ?? 1),
                unit_price: parseNum(i.price ?? i.unit_price ?? 0),
                image_url: i.image_url || '',
                description: i.description || ''
            }));

            const includeLabor = q.include_labor !== false && shop.include_labor !== false;
            const rawLabor = Array.isArray(q.labor_items) && q.labor_items.length > 0
                ? q.labor_items
                : rawItems.filter(i => i.is_labor);

            const laborItems = includeLabor ? rawLabor.map(l => ({
                name: l.name || l.product_name || l.item_name || 'Hạng mục thi công lắp đặt',
                unit: l.unit || 'Trọn gói',
                qty: parseNum(l.qty ?? l.quantity ?? 1),
                price: parseNum(l.price ?? l.unit_price ?? 0)
            })) : [];

            const isSavedDealer = shop.shop_mode === 'DEALER' || (shop.sign_title || '').toUpperCase().includes('ĐẠI LÝ');
            const def = (typeof window.getActiveCompanyDefaults === 'function')
                ? window.getActiveCompanyDefaults(printCfg, String(q.system_type || 'HYBRID').toLowerCase())
                : {
                    brand_name: 'SUNGO SOLAR',
                    company_name: 'CÔNG TY TNHH NĂNG LƯỢNG MẶT TRỜI SUNGO',
                    phone: '0937.039.889',
                    web: 'www.sungo.vn',
                    address: '419/13 Song Hành Hà Nội, P. Trường Thọ, TP. Thủ Đức, TP.HCM',
                    sign_title: 'ĐẠI DIỆN ĐƠN VỊ LẬP BÁO GIÁ'
                };
            const snapshot = {
                quotation_code: q.quotation_code || `BOQ-${q.id || ''}`,
                system_type: String(q.system_type || 'HYBRID').toUpperCase(),
                system_kwp: parseNum(q.system_kwp),
                project_name: q.project_name || `Hệ thống Điện Mặt Trời ${q.system_kwp ? q.system_kwp + 'kWp' : ''}`.trim(),
                created_at: q.created_at,
                customer_name: q.customer_name || 'Quý Chủ Đầu Tư',
                phone: q.phone || q.customer_phone || '---',
                address: q.address || q.customer_address || 'Theo khảo sát thực tế công trình',
                include_labor: includeLabor,
                total_amount: parseNum(q.total_amount),
                notes: q.notes || printCfg.quote_notes || '• Thiết bị mới 100% chính hãng, kích hoạt bảo hành điện tử theo Serial Number nhà sản xuất.\n• Toàn bộ thiết bị đạt chứng nhận tiêu chuẩn chất lượng quốc tế (TUV, CE, IEC).\n• Báo giá có hiệu lực trong vòng 15 ngày kể từ ngày lập.',
                shop_info: {
                    shop_mode: isSavedDealer ? 'DEALER' : 'SUNGO',
                    brand_name: shop.brand_name || q.brand_name || printCfg.store_name || def.brand_name,
                    company_name: shop.company_name || printCfg.store_name || def.company_name,
                    phone: shop.phone !== undefined ? shop.phone : (printCfg.store_phone || def.phone),
                    web: shop.web !== undefined ? shop.web : (printCfg.store_website || def.web),
                    address: shop.address !== undefined ? shop.address : (printCfg.store_address || def.address),
                    sign_title: shop.sign_title || printCfg.store_sign || def.sign_title || 'ĐẠI DIỆN ĐƠN VỊ LẬP BÁO GIÁ',
                    signer_name: isSavedDealer
                        ? (shop.signer_name || '')
                        : (shop.signer_name || q.sales_signed_name || q.sale_name || q.created_by || 'Phòng Kinh Doanh')
                },
                signatures: {
                    customer_signature: q.customer_signature || null,
                    customer_signed_name: q.customer_signed_name || q.customer_name || null,
                    sales_signature: isSavedDealer ? null : (q.sales_signature || null),
                    sales_signed_name: isSavedDealer
                        ? (shop.signer_name || null)
                        : (shop.signer_name || q.sales_signed_name || q.sale_name || null)
                },
                items: equipItems,
                labor_items: laborItems
            };

            this.openAiPdfStudio(snapshot);
        },

        // =====================================================================
        // AI MULTI-STYLE PDF STUDIO (100% LOCKED NUMBERS & PRICES!)
        // =====================================================================
        buildStyledQuoteHtml(snapshot, options = {}) {
            const shop = snapshot.shop_info || {};
            const def = (typeof window.getActiveCompanyDefaults === 'function')
                ? window.getActiveCompanyDefaults({}, String(snapshot.system_type || 'HYBRID').toLowerCase())
                : { company_name: 'CÔNG TY TNHH NĂNG LƯỢNG MẶT TRỜI SUNGO', phone: '0937.039.889', sign_title: 'ĐẠI DIỆN ĐƠN VỊ LẬP BÁO GIÁ' };
            const brandTitle = (shop.company_name || shop.brand_name || def.company_name || '').trim();
            const brandShort = (shop.brand_name || brandTitle).trim();
            const brandPhone = (shop.phone !== undefined ? shop.phone : (def.phone || '')).trim();
            const brandAddr = (shop.address || '').trim();
            const brandWeb = (shop.web || '').trim();
            const signRightTitle = (shop.sign_title || def.sign_title || 'ĐẠI DIỆN ĐƠN VỊ LẬP BÁO GIÁ').trim();
            const isDealerSign = shop.shop_mode === 'DEALER' || signRightTitle.toUpperCase().includes('ĐẠI LÝ');
            const signerName = isDealerSign
                ? ((shop.signer_name || snapshot.signatures?.sales_signed_name || '').trim() || '(Đại diện Đại lý ký & ghi rõ họ tên)')
                : (shop.signer_name || snapshot.signatures?.sales_signed_name || 'Đại diện Kinh doanh').trim();

            const quoteCode = (snapshot.quotation_code || 'BG-SUNGO').trim();
            const dateStr = snapshot.created_at
                ? new Date(snapshot.created_at).toLocaleDateString('vi-VN')
                : new Date().toLocaleDateString('vi-VN');
            const sysType = String(snapshot.system_type || 'HYBRID').toUpperCase();
            const docHeading = sysType === 'PUMP'
                ? 'BẢNG BÁO GIÁ HỆ THỐNG BƠM NĂNG LƯỢNG MẶT TRỜI'
                : 'BẢNG BÁO GIÁ HỆ THỐNG ĐIỆN MẶT TRỜI';

            const clientName = (snapshot.customer_name || 'Quý Chủ Đầu Tư').trim();
            const clientPhone = (snapshot.phone || '---').trim();
            const clientAddress = (snapshot.address || 'Theo khảo sát thực tế').trim();
            const noteContent = (snapshot.notes || '• Thiết bị mới 100% chính hãng, kích hoạt bảo hành điện tử theo Serial Number nhà sản xuất.\n• Báo giá có hiệu lực trong vòng 15 ngày kể từ ngày lập.').trim();

            // Tính toán & KHÓA CỨNG số học (100% bất biến!)
            let equipSum = 0;
            const integrityParts = [];

            const equipRowsHtml = (snapshot.items || []).map((item, idx) => {
                const qty = parseNum(item.quantity || 1);
                const unitPrice = Math.round(parseNum(item.unit_price || 0));
                const lineTotal = Math.round(qty * unitPrice);
                equipSum += lineTotal;

                integrityParts.push(`E:${idx}:${item.sku || ''}:${qty}:${unitPrice}:${lineTotal}`);

                let imgSrc = (item.image_url || '').trim();
                if (imgSrc && imgSrc.startsWith('/')) {
                    imgSrc = window.location.origin + imgSrc;
                }

                return `
                    <tr class="item-row">
                        <td class="c col-idx">${idx + 1}</td>
                        <td class="c col-img">
                            ${imgSrc ? `<img src="${esc(imgSrc)}" alt="" class="pimg" onerror="this.style.display='none'"/>` : `<span class="pimg-ph">☀️</span>`}
                        </td>
                        <td class="col-desc">
                            <div class="pname">${esc(item.product_name)}</div>
                            ${item.sku ? `<div class="psku">Mã model: ${esc(item.sku)}</div>` : ''}
                            ${item.description ? `<div class="pdesc">${esc(item.description)}</div>` : ''}
                        </td>
                        <td class="c col-unit">${esc(item.unit || 'Bộ')}</td>
                        <td class="c col-qty"><strong>${esc(qty.toLocaleString('vi-VN'))}</strong></td>
                        <td class="r col-price">${unitPrice > 0 ? esc(fmtVND(unitPrice)) : 'Theo thực tế'}</td>
                        <td class="r col-total"><strong>${lineTotal > 0 ? esc(fmtVND(lineTotal)) : 'Đã gộp'}</strong></td>
                    </tr>
                `;
            }).join('');

            let laborSum = 0;
            const laborList = (snapshot.include_labor !== false && Array.isArray(snapshot.labor_items)) ? snapshot.labor_items : [];
            const laborDetailRowsHtml = laborList.map((lb, lIdx) => {
                const qty = parseNum(lb.qty || 1);
                const price = Math.round(parseNum(lb.price || 0));
                const lTot = Math.round(qty * price);
                laborSum += lTot;
                integrityParts.push(`L:${lIdx}:${qty}:${price}:${lTot}`);

                return `
                    <tr class="item-row labor-detail-row">
                        <td class="c col-idx">${(snapshot.items || []).length + lIdx + 1}</td>
                        <td class="c col-img"><span class="pimg-ph">🛠️</span></td>
                        <td class="col-desc">
                            <div class="pname">${esc(lb.name)}</div>
                            <div class="psku">Hạng mục thi công & lắp đặt</div>
                        </td>
                        <td class="c col-unit">${esc(lb.unit || 'Trọn gói')}</td>
                        <td class="c col-qty"><strong>${esc(qty.toLocaleString('vi-VN'))}</strong></td>
                        <td class="r col-price">${esc(fmtVND(price))}</td>
                        <td class="r col-total"><strong>${esc(fmtVND(lTot))}</strong></td>
                    </tr>
                `;
            }).join('');

            const laborBundledRowHtml = laborSum > 0 ? `
                <tr class="sum-row labor-bundled-row">
                    <td class="c col-idx">${(snapshot.items || []).length + 1}</td>
                    <td class="c col-img"><span class="pimg-ph">🛠️</span></td>
                    <td class="col-desc">
                        <div class="pname">Nhân công lắp đặt, vận chuyển & Vật tư phụ hoàn thiện hệ thống</div>
                    </td>
                    <td class="c col-unit">Trọn gói</td>
                    <td class="c col-qty"><strong>1</strong></td>
                    <td class="r col-price">${esc(fmtVND(laborSum))}</td>
                    <td class="r col-total"><strong>${esc(fmtVND(laborSum))}</strong></td>
                </tr>
            ` : '';

            const lineComputedTotal = equipSum + laborSum;
            const lockedGrandTotal = parseNum(snapshot.total_amount) > 0
                ? Math.round(parseNum(snapshot.total_amount))
                : lineComputedTotal;

            const adjustmentDiff = lockedGrandTotal - lineComputedTotal;
            integrityParts.push(`GRAND:${lockedGrandTotal}`);
            const integrityFingerprint = integrityParts.join('|');

            // Chọn phong cách bài trí khởi đầu (không trùng lần xuất trước)
            let lastArch = undefined;
            let lastPal = undefined;
            try {
                lastArch = localStorage.getItem(LAST_ARCH_KEY) || undefined;
                lastPal = localStorage.getItem(LAST_PAL_KEY) || undefined;
            } catch (_) {}

            const prefArch = options.preferredArchetype || this.getPreferredArchetype();
            const autoAi = options.autoAiRestyle !== undefined ? options.autoAiRestyle : this.isAutoAiEnabled();

            const initialStyle = options.initialStyle || pickVariation({
                excludeArchetype: lastArch,
                excludePaletteId: lastPal,
                preferredArchetype: (prefArch && prefArch !== 'auto-ai') ? prefArch : undefined
            });

            try {
                localStorage.setItem(LAST_ARCH_KEY, initialStyle.archetype);
                localStorage.setItem(LAST_PAL_KEY, initialStyle.paletteId);
            } catch (_) {}

            const pal = PALETTES.find(p => p.id === initialStyle.paletteId) || PALETTES[0];
            const archInfo = ARCHETYPES.find(a => a.id === initialStyle.archetype) || ARCHETYPES[0];
            const fontCfg = FONTS[initialStyle.fontId] || FONTS['clean-system'];
            const radiusPx = initialStyle.cornerStyle === 'sharp' ? '0px' : (initialStyle.cornerStyle === 'soft' ? '8px' : '14px');

            const custSig = snapshot.signatures?.customer_signature;
            const saleSig = snapshot.signatures?.sales_signature;

            const apiOrigin = window.location.origin;
            const aiContext = {
                contractorBrand: brandShort,
                quoteTitle: snapshot.project_name || docHeading,
                clientHint: clientAddress,
                systemType: sysType,
                apiEndpoint: `${apiOrigin}/api/boq-combos/ai-style`,
                autoAiOnLoad: autoAi && (!prefArch || prefArch === 'auto-ai'),
                integrityFingerprint
            };

            return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta id="pdfViewportMeta" name="viewport" content="width=device-width, initial-scale=1.0, minimum-scale=0.25, maximum-scale=5.0, user-scalable=yes" />
  <title>${esc(snapshot.project_name || docHeading)} - ${esc(quoteCode)}</title>
  <style>
    :root {
      --primary: ${pal.primary};
      --primary-dark: ${pal.primaryDark};
      --primary-soft: ${pal.primarySoft};
      --accent: ${pal.accent};
      --accent-soft: ${pal.accentSoft};
      --accent-border: ${pal.accentBorder};
      --accent-text: ${pal.accentText};
      --border: ${pal.border};
      --surface-alt: ${pal.surfaceAlt};
      --radius: ${radiusPx};
      --font-body: ${fontCfg.bodyFont};
      --font-heading: ${fontCfg.headingFont};
      --a4-width: 794px;
      --a4-height: 1123px;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #cbd5e1;
      color: #0f172a;
      font-family: var(--font-body);
      line-height: 1.46;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
      -webkit-text-size-adjust: 100%;
    }
    body {
      padding: 14px 12px 32px;
    }

    /* TOP DARK AI STUDIO TOOLBAR (HIDDEN ON PRINT) */
    .toolbar {
      max-width: 840px;
      margin: 0 auto 10px;
      background: #0f172a;
      color: #fff;
      padding: 13px 16px;
      border-radius: 16px;
      box-shadow: 0 12px 30px rgba(15, 23, 42, 0.25);
      display: flex;
      flex-direction: column;
      gap: 9px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .toolbar-top {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
    }
    .toolbar-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .toolbar-controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px 11px;
      padding-top: 9px;
      border-top: 1px solid rgba(255,255,255,0.12);
    }
    .ai-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: rgba(16, 185, 129, 0.16);
      border: 1px solid rgba(52, 211, 153, 0.45);
      color: #6ee7b7;
      padding: 5px 11px;
      border-radius: 999px;
      font-size: 11.5px;
      font-weight: 700;
    }
    .lock-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      background: rgba(245, 158, 11, 0.16);
      border: 1px solid rgba(251, 191, 36, 0.4);
      color: #fde68a;
      padding: 3.5px 9px;
      border-radius: 999px;
      font-size: 10.5px;
      font-weight: 700;
    }
    .btn-ai {
      background: linear-gradient(135deg, #f59e0b, #d97706);
      color: #0f172a;
      border: none;
      padding: 8.5px 14px;
      border-radius: 10px;
      font-weight: 800;
      cursor: pointer;
      font-size: 12px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      transition: transform 0.12s ease, opacity 0.12s ease;
    }
    .btn-ai:hover { transform: translateY(-1px); opacity: 0.95; }
    .btn-ai:disabled { opacity: 0.65; cursor: wait; }
    .btn-print {
      background: #059669;
      color: #fff;
      border: none;
      padding: 8.5px 16px;
      border-radius: 10px;
      font-weight: 800;
      cursor: pointer;
      font-size: 12.5px;
    }
    .btn-print:hover { background: #047857; }
    .btn-close-win {
      background: #334155;
      color: #e2e8f0;
      border: none;
      padding: 8.5px 12px;
      border-radius: 10px;
      font-weight: 700;
      cursor: pointer;
      font-size: 12px;
    }
    .tb-select {
      background: #1e293b;
      color: #f8fafc;
      border: 1px solid #334155;
      border-radius: 8px;
      padding: 5px 8px;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      max-width: 190px;
    }
    .tb-chk {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11.5px;
      color: #cbd5e1;
      cursor: pointer;
      user-select: none;
    }

    /* A4 STATUS & ZOOM BAR (HIDDEN ON PRINT) */
    .a4-status-bar {
      max-width: 840px;
      margin: 0 auto 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .a4-page-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: rgba(15, 23, 42, 0.82);
      color: #f8fafc;
      padding: 5px 12px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.14);
    }
    .a4-zoom-group {
      display: inline-flex;
      align-items: center;
      background: rgba(15, 23, 42, 0.82);
      padding: 3px;
      border-radius: 999px;
      gap: 3px;
    }
    .a4-zoom-btn {
      border: none;
      background: transparent;
      color: #cbd5e1;
      font-size: 11px;
      font-weight: 700;
      padding: 4px 10px;
      border-radius: 999px;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .a4-zoom-btn.active {
      background: #f59e0b;
      color: #0f172a;
      font-weight: 800;
    }

    @media (max-width: 640px) {
      body { padding: 8px 6px 24px; }
      .toolbar { padding: 11px 12px; border-radius: 14px; margin-bottom: 8px; }
      .toolbar-desc { display: none; }
      .btn-ai, .btn-print { flex: 1 1 auto; justify-content: center; text-align: center; }
      .tb-select { max-width: 155px; }
    }

    /* A4 VIEWPORT & MULTI-PAGE STAGE (IDENTICAL DESKTOP & MOBILE A4 PROPORTIONS) */
    .a4-viewport-outer {
      width: 100%;
      overflow-x: auto;
      overflow-y: visible;
      -webkit-overflow-scrolling: touch;
    }
    .a4-viewport-clip {
      margin: 0 auto;
      position: relative;
      overflow: hidden;
    }
    .a4-scale-stage {
      width: var(--a4-width);
      transform-origin: top left;
      will-change: transform;
    }
    .a4-pages-container {
      width: var(--a4-width);
      display: flex;
      flex-direction: column;
      gap: 20px;
    }

    /* EACH DISCRETE ISO A4 SHEET (794px x 1123px = 210mm x 297mm) */
    .sheet.a4-page {
      width: var(--a4-width);
      min-width: var(--a4-width);
      max-width: var(--a4-width);
      min-height: var(--a4-height);
      height: var(--a4-height);
      background: #fff;
      padding: 32px 38px 46px 38px;
      border-radius: 6px;
      box-shadow: 0 14px 34px rgba(15, 23, 42, 0.18);
      position: relative;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    .sheet.a4-page.a4-page--auto-height {
      height: auto;
      min-height: var(--a4-height);
    }
    .a4-page-body {
      flex: 0 0 auto;
      width: 100%;
    }
    .a4-end-marker {
      height: 1px;
      width: 100%;
      margin: 0;
      padding: 0;
      clear: both;
    }
    .a4-page-footer {
      position: absolute;
      left: 38px;
      right: 38px;
      bottom: 14px;
      padding-top: 6px;
      border-top: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 10px;
      color: #64748b;
      gap: 12px;
    }
    .cont-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding-bottom: 8px;
      margin-bottom: 12px;
      border-bottom: 1.5px solid var(--primary);
      font-size: 11px;
      color: #475569;
      gap: 12px;
    }

    h1, .brand, .section-label { font-family: var(--font-heading); }

    /* Toggle Thumbnails & Description purely via CSS attributes (zero text mutation!) */
    .sheet[data-show-img="false"] .col-img { display: none !important; }
    .sheet[data-show-desc="false"] .pdesc { display: none !important; }

    .top-stripe { display: none; }
    .left-rail { display: none; }
    .ornament { display: none; }

    .head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 2px solid var(--primary);
      padding-bottom: 13px;
      margin-bottom: 15px;
      gap: 16px;
    }
    .brand {
      font-size: 17px;
      font-weight: 900;
      color: var(--primary-dark);
      text-transform: uppercase;
      letter-spacing: 0.01em;
    }
    .sub { font-size: 11.8px; color: #475569; margin-top: 3px; }
    .qmeta {
      text-align: right;
      font-size: 11.8px;
      color: #334155;
      flex-shrink: 0;
    }
    .qmeta-box { display: inline-block; text-align: right; }

    .qtitle { text-align: center; margin: 14px 0 15px; }
    .qtitle h1 {
      font-size: 19px;
      margin: 0;
      font-weight: 900;
      text-transform: uppercase;
      letter-spacing: 0.025em;
      color: var(--primary-dark);
    }
    .qtitle p {
      font-size: 12.8px;
      color: #475569;
      margin: 4px 0 0;
      font-weight: 700;
    }

    .client-box {
      background: var(--surface-alt);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 11px 15px;
      margin-bottom: 14px;
      font-size: 12.2px;
      display: grid;
      grid-template-columns: 1.2fr 0.8fr;
      gap: 5px 16px;
    }
    .client-addr { grid-column: 1 / -1; }

    table.items-table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      font-size: 12px;
      margin-bottom: 14px;
    }
    table.items-table th {
      background: var(--primary-dark);
      color: #fff;
      padding: 8.5px 7px;
      text-align: left;
      font-weight: 700;
      text-transform: uppercase;
      font-size: 10.2px;
      letter-spacing: 0.02em;
    }
    table.items-table td {
      padding: 8.5px 7px;
      border-bottom: 1px solid #e2e8f0;
      vertical-align: middle;
      word-wrap: break-word;
    }
    table.items-table th.col-idx, table.items-table td.col-idx { width: 38px; }
    table.items-table th.col-img, table.items-table td.col-img { width: 48px; }
    table.items-table th.col-unit, table.items-table td.col-unit { width: 58px; }
    table.items-table th.col-qty, table.items-table td.col-qty { width: 48px; }
    table.items-table th.col-price, table.items-table td.col-price { width: 114px; }
    table.items-table th.col-total, table.items-table td.col-total { width: 126px; }

    .c { text-align: center !important; }
    .r { text-align: right !important; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .pname { font-weight: 700; color: #0f172a; line-height: 1.32; }
    .psku { font-size: 10.3px; color: #64748b; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; margin-top: 2px; }
    .pdesc { font-size: 10.3px; color: #64748b; margin-top: 2px; line-height: 1.32; }
    .pimg { width: 36px; height: 36px; object-fit: contain; border-radius: 6px; border: 1px solid #e2e8f0; background: #fff; padding: 2px; display: block; margin: 0 auto; }
    .pimg-ph { font-size: 14px; opacity: 0.65; }

    .sum-row td { background: var(--surface-alt); font-weight: 700; }
    .grand-row td {
      background: var(--primary-soft);
      font-size: 14px;
      font-weight: 900;
      color: var(--primary-dark);
      border-top: 2px solid var(--primary);
      border-bottom: 2px solid var(--primary);
      padding-top: 10px;
      padding-bottom: 10px;
    }

    /* TABLE VARIANTS */
    .sheet[data-table="striped"] table.items-table tbody tr.item-row:nth-child(even) td {
      background: var(--surface-alt);
    }
    .sheet[data-table="full-grid"] table.items-table th,
    .sheet[data-table="full-grid"] table.items-table td {
      border: 1px solid #94a3b8;
    }
    .sheet[data-table="soft-cards"] table.items-table th:first-child { border-top-left-radius: 8px; }
    .sheet[data-table="soft-cards"] table.items-table th:last-child { border-top-right-radius: 8px; }
    .sheet[data-table="soft-cards"] table.items-table tbody tr.item-row td {
      border-bottom: 2px solid #f1f5f9;
      padding-top: 9px;
      padding-bottom: 9px;
    }

    .note-box {
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      border-radius: var(--radius);
      padding: 11px 14px;
      font-size: 11.5px;
      color: var(--accent-text);
      margin-bottom: 16px;
      white-space: pre-line;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .signs {
      display: grid;
      grid-template-columns: 1fr 1fr;
      text-align: center;
      font-size: 11.8px;
      margin-top: 14px;
      padding-bottom: 6px;
      gap: 20px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .sign-sub { font-size: 10.8px; color: #64748b; margin-top: 2px; }
    .sign-space { min-height: 64px; display: flex; align-items: center; justify-content: center; margin: 5px 0; }
    .sign-img { max-height: 60px; max-width: 165px; object-fit: contain; }
    .sign-name { font-weight: 800; color: #0f172a; font-size: 11.8px; }

    /* =========================================================================
       8 DISTINCT STRUCTURAL ARCHETYPES
       ========================================================================= */
    /* 1. EXECUTIVE SPLIT */
    .sheet[data-archetype="executive-split"] .top-stripe {
      display: block; height: 7px;
      background: linear-gradient(90deg, var(--primary-dark), var(--primary), var(--accent));
      margin: -32px -38px 20px;
    }
    .sheet[data-archetype="executive-split"] .qmeta-box {
      background: var(--primary-soft); border: 1px solid var(--border);
      padding: 8px 13px; border-radius: var(--radius); color: var(--primary-dark);
    }
    .sheet[data-archetype="executive-split"] .qtitle {
      text-align: left; border-left: 5px solid var(--primary); padding-left: 14px; margin: 14px 0;
    }

    /* 2. BANNER HERO */
    .sheet[data-archetype="banner-hero"] .head {
      background: linear-gradient(135deg, var(--primary-dark) 0%, var(--primary) 100%);
      color: #fff; margin: -32px -38px 16px; padding: 22px 38px 20px;
      border-bottom: none; align-items: center;
    }
    .sheet[data-archetype="banner-hero"] .brand { color: #fff; font-size: 18.5px; }
    .sheet[data-archetype="banner-hero"] .sub { color: rgba(255,255,255,0.88); }
    .sheet[data-archetype="banner-hero"] .qmeta { color: #fff; }
    .sheet[data-archetype="banner-hero"] .qmeta-box {
      background: rgba(255,255,255,0.14); border: 1px solid rgba(255,255,255,0.28);
      padding: 8px 13px; border-radius: 10px;
    }
    .sheet[data-archetype="banner-hero"] .qtitle { text-align: left; margin: 6px 0 14px; }
    .sheet[data-archetype="banner-hero"] .client-box {
      background: #fff; border: 1.5px solid var(--primary);
    }

    /* 3. MINIMAL SWISS (Kỹ Thuật Tối Giản Bắc Âu) */
    .sheet[data-archetype="minimal-swiss"] .head {
      border-bottom: 1px solid #cbd5e1; padding-bottom: 11px;
    }
    .sheet[data-archetype="minimal-swiss"] .brand {
      font-size: 15.5px; letter-spacing: 0.04em; color: #0f172a;
    }
    .sheet[data-archetype="minimal-swiss"] .qtitle { text-align: left; margin: 15px 0 14px; }
    .sheet[data-archetype="minimal-swiss"] .qtitle h1 {
      font-size: 20px; letter-spacing: -0.01em; color: #0f172a;
    }
    .sheet[data-archetype="minimal-swiss"] .client-box {
      background: transparent; border: none;
      border-top: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0;
      border-radius: 0; padding: 10px 0; grid-template-columns: 1fr 0.8fr 1.2fr;
    }
    .sheet[data-archetype="minimal-swiss"] .client-addr { grid-column: auto; }
    .sheet[data-archetype="minimal-swiss"] table.items-table th {
      background: transparent; color: #0f172a;
      border-top: 2px solid #0f172a; border-bottom: 1.5px solid #0f172a;
    }
    .sheet[data-archetype="minimal-swiss"] .note-box {
      background: #f8fafc; border: none; border-left: 3.5px solid var(--primary);
      border-radius: 0; color: #334155;
    }

    /* 4. CLASSIC CONTRACT */
    .sheet[data-archetype="classic-contract"] { border: 1px solid #94a3b8; }
    .sheet[data-archetype="classic-contract"] .head { border-bottom: 4px double var(--primary-dark); }
    .sheet[data-archetype="classic-contract"] .qtitle h1 {
      font-size: 19.5px; text-decoration: underline; text-underline-offset: 5px;
    }
    .sheet[data-archetype="classic-contract"] .client-box {
      background: #fff; border: 1px solid #64748b; border-radius: 0;
    }
    .sheet[data-archetype="classic-contract"] .signs > div {
      border: 1px dashed #cbd5e1; padding: 10px 10px 14px;
    }

    /* 5. SIDEBAR ACCENT */
    .sheet.a4-page[data-archetype="sidebar-accent"] { padding-left: 48px; }
    .sheet[data-archetype="sidebar-accent"] .left-rail {
      display: block; position: absolute; left: 0; top: 0; bottom: 0; width: 11px;
      background: linear-gradient(180deg, var(--primary-dark), var(--primary), var(--accent));
    }
    .sheet[data-archetype="sidebar-accent"] .head { border-bottom: 1px dashed var(--border); }
    .sheet[data-archetype="sidebar-accent"] .qtitle {
      text-align: left; background: var(--primary-soft); padding: 11px 15px; border-radius: var(--radius);
    }
    .sheet[data-archetype="sidebar-accent"] .client-box {
      grid-template-columns: repeat(3, 1fr); background: #fff;
      border: 1px solid var(--border); border-left: 4px solid var(--primary);
    }
    .sheet[data-archetype="sidebar-accent"] .client-addr { grid-column: auto; }

    /* 6. INDUSTRIAL GRID */
    .sheet[data-archetype="industrial-grid"] .head {
      border: 2px solid var(--primary-dark); padding: 11px 15px;
      background: var(--surface-alt); margin-bottom: 11px;
    }
    .sheet[data-archetype="industrial-grid"] .qtitle {
      background: var(--primary-dark); color: #fff; padding: 9px 15px; margin: 0 0 11px;
      display: flex; justify-content: space-between; align-items: center; text-align: left; gap: 12px;
    }
    .sheet[data-archetype="industrial-grid"] .qtitle h1 { color: #fff; font-size: 15.5px; }
    .sheet[data-archetype="industrial-grid"] .qtitle p { color: rgba(255,255,255,0.88); margin: 0; font-size: 11.8px; }
    .sheet[data-archetype="industrial-grid"] .client-box {
      border: 1.5px solid var(--primary-dark); border-radius: 0; padding: 9px 13px; background: #fff;
    }
    .sheet[data-archetype="industrial-grid"] .note-box {
      border: 1.5px solid var(--primary-dark); border-radius: 0; background: var(--surface-alt); color: #0f172a;
    }

    /* 7. LUXURY VILLA */
    .sheet[data-archetype="luxury-villa"] .head {
      flex-direction: column; align-items: center; text-align: center; border-bottom: 1px solid var(--border);
    }
    .sheet[data-archetype="luxury-villa"] .qmeta,
    .sheet[data-archetype="luxury-villa"] .qmeta-box {
      text-align: center; display: flex; gap: 16px;
    }
    .sheet[data-archetype="luxury-villa"] .ornament {
      display: block; text-align: center; color: var(--accent);
      font-size: 13px; letter-spacing: 0.35em; margin: 2px 0 5px;
    }
    .sheet[data-archetype="luxury-villa"] .client-box {
      background: var(--primary-soft); border: 1px solid var(--primary);
    }

    /* 8. COMPACT PRO (1 TRANG A4) */
    .sheet.a4-page[data-archetype="compact-pro"] { padding: 22px 28px 38px 28px; }
    .sheet[data-archetype="compact-pro"] .a4-page-footer { left: 28px; right: 28px; bottom: 10px; }
    .sheet[data-archetype="compact-pro"] .head { padding-bottom: 8px; margin-bottom: 10px; }
    .sheet[data-archetype="compact-pro"] .qtitle {
      margin: 8px 0 10px; display: flex; justify-content: space-between; align-items: baseline;
      text-align: left; border-bottom: 1px solid var(--border); padding-bottom: 6px; gap: 10px;
    }
    .sheet[data-archetype="compact-pro"] .qtitle h1 { font-size: 16px; }
    .sheet[data-archetype="compact-pro"] .client-box {
      padding: 8px 12px; margin-bottom: 10px; grid-template-columns: 1fr 0.7fr 1.3fr; font-size: 11.4px;
    }
    .sheet[data-archetype="compact-pro"] .client-addr { grid-column: auto; }
    .sheet[data-archetype="compact-pro"] table.items-table td,
    .sheet[data-archetype="compact-pro"] table.items-table th { padding: 6px 6px; font-size: 11.3px; }
    .sheet[data-archetype="compact-pro"] .pdesc { display: none; }
    .sheet[data-archetype="compact-pro"] .note-box { margin-bottom: 11px; padding: 8px 12px; font-size: 11px; }
    .sheet[data-archetype="compact-pro"] .signs { margin-top: 10px; }

    /* =========================================================================
       TRUE MULTI-PAGE A4 PRINT ENGINE (IDENTICAL ON MOBILE & DESKTOP)
       ========================================================================= */
    @media print {
      @page {
        size: A4 portrait;
        margin: 7mm 9mm;
      }
      html, body {
        width: 100% !important;
        min-width: 718px !important;
        background: #fff !important;
        margin: 0 !important;
        padding: 0 !important;
      }
      .toolbar, .a4-status-bar, #immutableMasterVault {
        display: none !important;
      }
      .a4-viewport-outer,
      .a4-viewport-clip,
      .a4-scale-stage,
      .a4-pages-container {
        width: 100% !important;
        height: auto !important;
        min-height: 0 !important;
        margin: 0 !important;
        padding: 0 !important;
        transform: none !important;
        overflow: visible !important;
        display: block !important;
        gap: 0 !important;
      }
      .sheet.a4-page {
        width: 100% !important;
        min-width: 0 !important;
        max-width: none !important;
        min-height: 0 !important;
        height: auto !important;
        margin: 0 !important;
        padding: 1.5mm 1mm 1mm 1mm !important;
        box-shadow: none !important;
        border-radius: 0 !important;
        overflow: visible !important;
        page-break-after: always !important;
        break-after: page !important;
        page-break-inside: avoid !important;
        break-inside: avoid !important;
      }
      .sheet.a4-page[data-archetype="sidebar-accent"] {
        padding-left: 6.5mm !important;
      }
      .sheet.a4-page[data-archetype="executive-split"] .top-stripe {
        margin: -1.5mm -1mm 14px !important;
      }
      .sheet.a4-page[data-archetype="banner-hero"] .head {
        margin: -1.5mm -1mm 14px !important;
        padding: 16px 18px !important;
      }
      .sheet.a4-page:last-child {
        page-break-after: auto !important;
        break-after: auto !important;
      }
      .a4-page-footer {
        position: static !important;
        margin-top: 12px !important;
      }
      table.items-table thead {
        display: table-header-group !important;
      }
      table.items-table tr {
        break-inside: avoid !important;
        page-break-inside: avoid !important;
      }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <div class="toolbar-top">
      <div>
        <div style="font-size:13.5px;font-weight:800;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span>Bản xem trước Báo Giá PDF — Đa Phong Cách AI</span>
          <span id="integrityLockBadge" class="lock-badge">🔒 Khóa bảo toàn 100% Giá & Số liệu</span>
        </div>
        <div class="toolbar-desc" style="font-size:11.5px;color:#94a3b8;margin-top:3px;">
          Cam kết bảo toàn 100% nội dung, mã thiết bị, số lượng & đơn giá — AI chỉ thay đổi phong cách bài trí chuẩn khổ giấy A4 đa tờ.
        </div>
      </div>
      <div class="toolbar-actions">
        <button type="button" id="btnAiRestyle" class="btn-ai" onclick="window.__triggerFreeAiRestyle()">
          ✨ AI Đổi Bài Trí Khác (Miễn Phí)
        </button>
        <button type="button" class="btn-print" onclick="window.__printA4Pdf()">
          🖨️ In hoặc Lưu thành File PDF
        </button>
        <button type="button" class="btn-close-win" onclick="window.__closeStudioWin()">
          ✕ Đóng
        </button>
      </div>
    </div>

    <div class="toolbar-controls">
      <span id="aiStyleBadge" class="ai-badge">
        ✨ AI Bài Trí: ${esc(initialStyle.styleLabel || (archInfo.name + ' • ' + pal.name))}
      </span>

      <label style="font-size:11.5px;color:#cbd5e1;margin-left:auto;">
        Bố cục:
        <select id="selArchetype" class="tb-select" onchange="window.__manualSelectLayout()">
          ${ARCHETYPES.map(a => `<option value="${esc(a.id)}" ${a.id === initialStyle.archetype ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
        </select>
      </label>

      <label style="font-size:11.5px;color:#cbd5e1;">
        Tông màu:
        <select id="selPalette" class="tb-select" onchange="window.__manualSelectLayout()">
          ${PALETTES.map(p => `<option value="${esc(p.id)}" ${p.id === initialStyle.paletteId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
        </select>
      </label>

      <label style="font-size:11.5px;color:#cbd5e1;">
        Khung bảng:
        <select id="selTable" class="tb-select" onchange="window.__manualSelectLayout()">
          <option value="striped" ${initialStyle.tableVariant === 'striped' ? 'selected' : ''}>Xen kẽ màu dòng</option>
          <option value="clean-line" ${initialStyle.tableVariant === 'clean-line' ? 'selected' : ''}>Kẻ ngang thanh lịch</option>
          <option value="full-grid" ${initialStyle.tableVariant === 'full-grid' ? 'selected' : ''}>Đóng khung lưới ô</option>
          <option value="soft-cards" ${initialStyle.tableVariant === 'soft-cards' ? 'selected' : ''}>Bo góc hiện đại</option>
        </select>
      </label>

      <label class="tb-chk">
        <input type="checkbox" id="chkShowImg" onchange="window.__toggleDisplayOpts()" />
        <span>Ảnh SP</span>
      </label>
      <label class="tb-chk">
        <input type="checkbox" id="chkShowDesc" onchange="window.__toggleDisplayOpts()" />
        <span>Mô tả KT</span>
      </label>
      ${laborSum > 0 ? `
      <label class="tb-chk">
        <input type="checkbox" id="chkDetailLabor" onchange="window.__toggleDisplayOpts()" />
        <span>Tách nhân công</span>
      </label>` : ''}
    </div>
  </div>

  <!-- THANH TRẠNG THÁI TỜ GIẤY A4 & THU PHÓNG ĐỒNG NHẤT MÁY TÍNH / ĐIỆN THOẠI -->
  <div class="a4-status-bar">
    <span id="a4PageCountBadge" class="a4-page-pill">📄 Khổ chuẩn A4 (210×297mm) • 1 tờ</span>
    <div class="a4-zoom-group">
      <button type="button" id="btnZoomFit" class="a4-zoom-btn active" onclick="window.__setA4Zoom('fit')">Vừa màn hình A4</button>
      <button type="button" id="btnZoom100" class="a4-zoom-btn" onclick="window.__setA4Zoom('100')">100% Cỡ thật</button>
    </div>
  </div>

  <!-- KHO NỘI DUNG GỐC BẤT BIẾN 100% (DÙNG ĐỂ PHÂN TRANG TỰ ĐỘNG SANG CÁC TỜ A4) -->
  <div id="immutableMasterVault" style="display:none !important;" aria-hidden="true">
    <div id="masterHeadBlock">
      <div class="head">
        <div>
          <div class="brand">${esc(brandTitle)}</div>
          ${brandAddr ? `<div class="sub">Địa chỉ: ${esc(brandAddr)}</div>` : ''}
          <div class="sub">
            Hotline / Zalo tư vấn kỹ thuật: <strong>${esc(brandPhone)}</strong>
            ${brandWeb ? ` • Website: <strong>${esc(brandWeb)}</strong>` : ''}
          </div>
        </div>
        <div class="qmeta">
          <div class="qmeta-box">
            <div><strong>Số báo giá:</strong> ${esc(quoteCode)}</div>
            <div><strong>Ngày lập:</strong> ${esc(dateStr)}</div>
            ${snapshot.system_kwp > 0 ? `<div><strong>Công suất:</strong> ${esc(snapshot.system_kwp)} kWp</div>` : ''}
          </div>
        </div>
      </div>
    </div>

    <div id="masterTitleBlock">
      <div class="qtitle">
        <div>
          <div class="ornament">─── ✦ ───</div>
          <h1>${esc(docHeading)}</h1>
        </div>
        <p>${esc(snapshot.project_name || '')}</p>
      </div>
    </div>

    <div id="masterClientBlock">
      <div class="client-box">
        <div><strong>Kính gửi Khách hàng:</strong> ${esc(clientName)}</div>
        <div><strong>Số điện thoại:</strong> ${esc(clientPhone)}</div>
        <div class="client-addr"><strong>Địa điểm công trình:</strong> ${esc(clientAddress)}</div>
      </div>
    </div>

    <table>
      <thead id="masterThead">
        <tr>
          <th class="c col-idx">STT</th>
          <th class="c col-img">Ảnh</th>
          <th class="col-desc">Danh Mục Vật Tư & Thiết Bị Chính Hãng</th>
          <th class="c col-unit">ĐVT</th>
          <th class="c col-qty">SL</th>
          <th class="r col-price">Đơn Giá</th>
          <th class="r col-total">Thành Tiền</th>
        </tr>
      </thead>
      <tbody id="masterEquipBody">${equipRowsHtml}</tbody>
      <tbody id="masterLaborDetailBody">${laborDetailRowsHtml}</tbody>
      <tbody id="masterLaborBundledBody">${laborBundledRowHtml}</tbody>
      <tbody id="masterSummaryBody">
        ${Math.abs(adjustmentDiff) >= 1000 ? `
          <tr class="sum-row">
            <td colspan="6" class="r col-span-adj">${adjustmentDiff > 0 ? 'Thuế VAT / Phụ phí điều chỉnh:' : 'Chiết khấu / Ưu đãi dự án:'}</td>
            <td class="r"><strong>${adjustmentDiff > 0 ? '+' : ''}${esc(fmtVND(adjustmentDiff))}</strong></td>
          </tr>
        ` : ''}
        <tr class="grand-row">
          <td colspan="6" class="r col-span-grand">TỔNG CỘNG DỰ TOÁN:</td>
          <td class="r master-locked-grand">${esc(fmtVND(lockedGrandTotal))}</td>
        </tr>
      </tbody>
    </table>

    <div id="masterNoteBlock">
      <div class="note-box"><strong>Ghi chú kỹ thuật & Chính sách bảo hành:</strong>\n${esc(noteContent)}</div>
    </div>

    <div id="masterSignsBlock">
      <div class="signs">
        <div>
          <strong>XÁC NHẬN CỦA CHỦ ĐẦU TƯ</strong>
          <div class="sign-sub">(Ký và ghi rõ họ tên)</div>
          <div class="sign-space">
            ${custSig ? `<img src="${esc(custSig)}" alt="Chữ ký KH" class="sign-img"/>` : ''}
          </div>
          <div class="sign-name">${esc(snapshot.signatures?.customer_signed_name || (custSig ? clientName : ''))}</div>
        </div>
        <div>
          <strong>${esc(signRightTitle)}</strong>
          <div class="sign-sub">${esc(brandShort)}</div>
          <div class="sign-space">
            ${saleSig ? `<img src="${esc(saleSig)}" alt="Chữ ký Đại diện" class="sign-img"/>` : ''}
          </div>
          <div class="sign-name">${esc(signerName)}</div>
        </div>
      </div>
    </div>
  </div>

  <!-- KHUNG HIỂN THỊ TỜ BÁO GIÁ CHUẨN A4 ĐA TRANG (ĐỒNG NHẤT 100% GIỮA ĐIỆN THOẠI & MÁY TÍNH) -->
  <div id="a4ViewportOuter" class="a4-viewport-outer">
    <div id="a4ViewportClip" class="a4-viewport-clip">
      <div id="a4ScaleStage" class="a4-scale-stage">
        <div
          id="a4PagesContainer"
          class="a4-pages-container"
          data-integrity="${esc(integrityFingerprint)}"
        ></div>
      </div>
    </div>
  </div>

  <script>
    (function() {
      var PALETTES = ${JSON.stringify(PALETTES)};
      var ARCHETYPES = ${JSON.stringify(ARCHETYPES)};
      var FONTS = ${JSON.stringify(FONTS)};
      var currentStyle = ${JSON.stringify(initialStyle)};
      var ctx = ${JSON.stringify(aiContext)};
      var META_INFO = {
        brandTitle: ${JSON.stringify(brandTitle)},
        brandShort: ${JSON.stringify(brandShort)},
        brandWeb: ${JSON.stringify(brandWeb)},
        quoteCode: ${JSON.stringify(quoteCode)},
        projectLabel: ${JSON.stringify(snapshot.project_name || docHeading)}
      };

      var A4_WIDTH_PX = 794;
      var zoomMode = 'fit';
      var isPrinting = false;

      var masterGrandEl = document.querySelector('#immutableMasterVault .master-locked-grand');
      var IMMUTABLE_GRAND_TEXT = masterGrandEl ? masterGrandEl.textContent : '';
      var IMMUTABLE_EQUIP_COUNT = document.querySelectorAll('#masterEquipBody > tr').length;

      var displayOpts = {
        showImg: false,
        showDesc: false,
        laborMode: 'bundled'
      };

      function findPalette(id) {
        for (var i = 0; i < PALETTES.length; i++) if (PALETTES[i].id === id) return PALETTES[i];
        return PALETTES[0];
      }
      function findArchetype(id) {
        for (var i = 0; i < ARCHETYPES.length; i++) if (ARCHETYPES[i].id === id) return ARCHETYPES[i];
        return ARCHETYPES[0];
      }

      function verifyContentInvariance() {
        var renderedGrand = document.getElementById('lockedGrandTotalCell');
        var renderedEquipRows = document.querySelectorAll('#a4PagesContainer tr.equip-item-check').length;
        var ok = renderedGrand
          && renderedGrand.textContent === IMMUTABLE_GRAND_TEXT
          && renderedEquipRows === IMMUTABLE_EQUIP_COUNT;
        var lockEl = document.getElementById('integrityLockBadge');
        if (lockEl) {
          lockEl.textContent = ok
            ? '🔒 Khóa bảo toàn 100% Giá & Số liệu (' + IMMUTABLE_GRAND_TEXT + ')'
            : '⚠️ Phát hiện sai lệch';
        }
        return ok;
      }

      function fitA4StageToScreen() {
        if (isPrinting) return;
        var outer = document.getElementById('a4ViewportOuter');
        var clip = document.getElementById('a4ViewportClip');
        var stage = document.getElementById('a4ScaleStage');
        var container = document.getElementById('a4PagesContainer');
        if (!outer || !clip || !stage || !container) return;

        var availW = Math.max(260, (window.innerWidth || document.documentElement.clientWidth || A4_WIDTH_PX) - 16);
        var scale = 1;
        if (zoomMode === 'fit' && availW < A4_WIDTH_PX) {
          scale = availW / A4_WIDTH_PX;
        }

        stage.style.transform = scale < 0.999 ? ('scale(' + scale.toFixed(4) + ')') : 'none';
        var naturalH = container.offsetHeight || 1123;
        clip.style.width = Math.round(A4_WIDTH_PX * scale) + 'px';
        clip.style.height = Math.round(naturalH * scale) + 'px';
      }

      // Phân trang tự động toàn bộ nội dung sang các tờ A4 chuẩn 794x1123px (giữ nguyên 100% dữ liệu)
      function paginateA4Pages() {
        var container = document.getElementById('a4PagesContainer');
        if (!container) return;
        var stageEl = document.getElementById('a4ScaleStage');
        if (stageEl) stageEl.style.transform = 'none';
        container.innerHTML = '';

        var archId = currentStyle.archetype || 'minimal-swiss';
        var tabVariant = currentStyle.tableVariant || 'striped';
        var showImg = !!displayOpts.showImg;
        var showDesc = !!displayOpts.showDesc;
        var laborMode = displayOpts.laborMode || 'bundled';
        var colSpanNum = showImg ? '6' : '5';
        var MAX_END_Y = archId === 'compact-pro' ? 1008 : 982;

        var pages = [];

        function createA4Sheet(isFirst) {
          var pageIdx = pages.length + 1;
          var sheet = document.createElement('div');
          sheet.className = 'sheet a4-page ' + (isFirst ? 'a4-page--first' : 'a4-page--cont');
          sheet.setAttribute('data-archetype', archId);
          sheet.setAttribute('data-table', tabVariant);
          sheet.setAttribute('data-show-img', showImg ? 'true' : 'false');
          sheet.setAttribute('data-show-desc', showDesc ? 'true' : 'false');

          var topStripe = document.createElement('div');
          topStripe.className = 'top-stripe';
          var leftRail = document.createElement('div');
          leftRail.className = 'left-rail';
          sheet.appendChild(topStripe);
          sheet.appendChild(leftRail);

          var body = document.createElement('div');
          body.className = 'a4-page-body';

          if (isFirst) {
            body.innerHTML =
              document.getElementById('masterHeadBlock').innerHTML +
              document.getElementById('masterTitleBlock').innerHTML +
              document.getElementById('masterClientBlock').innerHTML;
          } else {
            var cont = document.createElement('div');
            cont.className = 'cont-header';
            cont.innerHTML =
              '<span><strong>' + escHtml(META_INFO.brandShort) + '</strong> — ' + escHtml(META_INFO.projectLabel) + '</span>' +
              '<span>Số BG: <strong>' + escHtml(META_INFO.quoteCode) + '</strong> (Tiếp theo)</span>';
            body.appendChild(cont);
          }

          var marker = document.createElement('div');
          marker.className = 'a4-end-marker';
          body.appendChild(marker);
          sheet.appendChild(body);

          var footer = document.createElement('div');
          footer.className = 'a4-page-footer';
          footer.innerHTML =
            '<span>' + escHtml(META_INFO.brandTitle) + (META_INFO.brandWeb ? (' • ' + escHtml(META_INFO.brandWeb)) : '') + '</span>' +
            '<span>Số báo giá: <strong>' + escHtml(META_INFO.quoteCode) + '</strong> • <strong class="f-page-num">Trang ' + pageIdx + '</strong></span>';
          sheet.appendChild(footer);

          container.appendChild(sheet);
          var pageObj = { sheet: sheet, body: body, marker: marker };
          pages.push(pageObj);
          return pageObj;
        }

        function escHtml(s) {
          return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
        }

        function createItemsTable(pageObj) {
          var tbl = document.createElement('table');
          tbl.className = 'items-table';
          var theadClone = document.getElementById('masterThead').cloneNode(true);
          var tbody = document.createElement('tbody');
          tbl.appendChild(theadClone);
          tbl.appendChild(tbody);
          pageObj.body.insertBefore(tbl, pageObj.marker);
          return { table: tbl, tbody: tbody };
        }

        var curPage = createA4Sheet(true);
        var curTblObj = createItemsTable(curPage);

        // Gom danh sách dòng vật tư + nhân công theo đúng chế độ hiển thị
        var allItemRows = [];
        var equipSrc = document.querySelectorAll('#masterEquipBody > tr');
        for (var i = 0; i < equipSrc.length; i++) {
          var cl = equipSrc[i].cloneNode(true);
          cl.classList.add('equip-item-check');
          allItemRows.push(cl);
        }
        var laborSelector = laborMode === 'detailed' ? '#masterLaborDetailBody > tr' : '#masterLaborBundledBody > tr';
        var laborSrc = document.querySelectorAll(laborSelector);
        for (var j = 0; j < laborSrc.length; j++) {
          allItemRows.push(laborSrc[j].cloneNode(true));
        }

        for (var rIdx = 0; rIdx < allItemRows.length; rIdx++) {
          var rowNode = allItemRows[rIdx];
          curTblObj.tbody.appendChild(rowNode);

          if (curPage.marker.offsetTop > MAX_END_Y) {
            if (curTblObj.tbody.children.length > 1) {
              curTblObj.tbody.removeChild(rowNode);
              curPage = createA4Sheet(false);
              curTblObj = createItemsTable(curPage);
              curTblObj.tbody.appendChild(rowNode);
            }
            if (curPage.marker.offsetTop > MAX_END_Y) {
              curPage.sheet.classList.add('a4-page--auto-height');
            }
          }
        }

        // Thêm các dòng Tổng kết & Tổng cộng dự toán (luôn giữ liền nhau)
        var sumRows = [];
        var sumSrc = document.querySelectorAll('#masterSummaryBody > tr');
        for (var sIdx = 0; sIdx < sumSrc.length; sIdx++) {
          var sClone = sumSrc[sIdx].cloneNode(true);
          var adjTd = sClone.querySelector('.col-span-adj');
          if (adjTd) adjTd.setAttribute('colspan', colSpanNum);
          var grdTd = sClone.querySelector('.col-span-grand');
          if (grdTd) grdTd.setAttribute('colspan', colSpanNum);
          var lockedTd = sClone.querySelector('.master-locked-grand');
          if (lockedTd) lockedTd.id = 'lockedGrandTotalCell';
          sumRows.push(sClone);
          curTblObj.tbody.appendChild(sClone);
        }

        if (curPage.marker.offsetTop > MAX_END_Y && curTblObj.tbody.children.length > sumRows.length) {
          for (var sr = 0; sr < sumRows.length; sr++) {
            curTblObj.tbody.removeChild(sumRows[sr]);
          }
          // Kèm theo 1 dòng vật tư cuối sang trang mới để bảng tổng cộng cân đối đẹp mắt
          var carryRow = null;
          if (curTblObj.tbody.children.length > 1) {
            carryRow = curTblObj.tbody.lastElementChild;
            curTblObj.tbody.removeChild(carryRow);
          }
          curPage = createA4Sheet(false);
          curTblObj = createItemsTable(curPage);
          if (carryRow) curTblObj.tbody.appendChild(carryRow);
          for (var sr2 = 0; sr2 < sumRows.length; sr2++) {
            curTblObj.tbody.appendChild(sumRows[sr2]);
          }
        }

        // Thêm Khung Ghi chú kỹ thuật & bảo hành
        var noteNode = document.getElementById('masterNoteBlock').firstElementChild.cloneNode(true);
        curPage.body.insertBefore(noteNode, curPage.marker);
        if (curPage.marker.offsetTop > MAX_END_Y) {
          if (curPage.body.children.length > 3) {
            curPage.body.removeChild(noteNode);
            curPage = createA4Sheet(false);
            curPage.body.insertBefore(noteNode, curPage.marker);
          }
          if (curPage.marker.offsetTop > MAX_END_Y) {
            curPage.sheet.classList.add('a4-page--auto-height');
          }
        }

        // Thêm Khung Chữ ký xác nhận 2 bên
        var signsNode = document.getElementById('masterSignsBlock').firstElementChild.cloneNode(true);
        curPage.body.insertBefore(signsNode, curPage.marker);
        if (curPage.marker.offsetTop > MAX_END_Y) {
          if (curPage.body.children.length > 3) {
            curPage.body.removeChild(signsNode);
            curPage = createA4Sheet(false);
            curPage.body.insertBefore(signsNode, curPage.marker);
          }
          if (curPage.marker.offsetTop > MAX_END_Y) {
            curPage.sheet.classList.add('a4-page--auto-height');
          }
        }

        // Đánh số tờ Trang i / N
        var totalPages = pages.length;
        for (var p = 0; p < totalPages; p++) {
          var numEl = pages[p].sheet.querySelector('.f-page-num');
          if (numEl) numEl.textContent = 'Trang ' + (p + 1) + ' / ' + totalPages;
        }
        var countBadge = document.getElementById('a4PageCountBadge');
        if (countBadge) {
          countBadge.textContent = '📄 Khổ chuẩn A4 (210×297mm) • ' + totalPages + ' tờ';
        }

        verifyContentInvariance();
        fitA4StageToScreen();
      }

      // CHỈ cập nhật biến CSS & thuộc tính layout — TUYỆT ĐỐI KHÔNG ĐỤNG TỚI NỘI DUNG BẢNG GIÁ!
      function applyVisualStyleOnly(style) {
        if (!style) return;
        currentStyle = style;
        var root = document.documentElement;
        var pal = findPalette(style.paletteId);
        var arch = findArchetype(style.archetype);
        var fontCfg = FONTS[style.fontId] || FONTS['clean-system'];
        var radius = style.cornerStyle === 'sharp' ? '0px' : (style.cornerStyle === 'soft' ? '8px' : '14px');

        root.style.setProperty('--primary', pal.primary);
        root.style.setProperty('--primary-dark', pal.primaryDark);
        root.style.setProperty('--primary-soft', pal.primarySoft);
        root.style.setProperty('--accent', pal.accent);
        root.style.setProperty('--accent-soft', pal.accentSoft);
        root.style.setProperty('--accent-border', pal.accentBorder);
        root.style.setProperty('--accent-text', pal.accentText);
        root.style.setProperty('--border', pal.border);
        root.style.setProperty('--surface-alt', pal.surfaceAlt);
        root.style.setProperty('--radius', radius);
        root.style.setProperty('--font-body', fontCfg.bodyFont);
        root.style.setProperty('--font-heading', fontCfg.headingFont);

        try {
          localStorage.setItem('${LAST_ARCH_KEY}', arch.id);
          localStorage.setItem('${LAST_PAL_KEY}', pal.id);
        } catch(e) {}

        var selArch = document.getElementById('selArchetype');
        var selPal = document.getElementById('selPalette');
        var selTab = document.getElementById('selTable');
        if (selArch) selArch.value = arch.id;
        if (selPal) selPal.value = pal.id;
        if (selTab && style.tableVariant) selTab.value = style.tableVariant;

        var badge = document.getElementById('aiStyleBadge');
        if (badge) {
          badge.textContent = '✨ AI Bài Trí: ' + (style.styleLabel || (arch.name + ' • ' + pal.name));
        }

        paginateA4Pages();
      }

      window.__setA4Zoom = function(mode) {
        zoomMode = mode === '100' ? '100' : 'fit';
        var bFit = document.getElementById('btnZoomFit');
        var b100 = document.getElementById('btnZoom100');
        if (bFit) bFit.className = 'a4-zoom-btn' + (zoomMode === 'fit' ? ' active' : '');
        if (b100) b100.className = 'a4-zoom-btn' + (zoomMode === '100' ? ' active' : '');
        fitA4StageToScreen();
      };

      window.__toggleDisplayOpts = function() {
        displayOpts.showImg = !!document.getElementById('chkShowImg')?.checked;
        displayOpts.showDesc = !!document.getElementById('chkShowDesc')?.checked;
        displayOpts.laborMode = document.getElementById('chkDetailLabor')?.checked ? 'detailed' : 'bundled';
        paginateA4Pages();
      };

      window.__manualSelectLayout = function() {
        var archId = document.getElementById('selArchetype').value;
        var palId = document.getElementById('selPalette').value;
        var tabId = document.getElementById('selTable').value;
        var arch = findArchetype(archId);
        var pal = findPalette(palId);
        var fontId = archId === 'classic-contract' ? 'classic-serif'
          : archId === 'industrial-grid' ? 'tech-grotesk'
          : archId === 'luxury-villa' ? 'editorial-mix'
          : archId === 'minimal-swiss' ? 'modern-sans'
          : 'clean-system';
        var corner = (archId === 'classic-contract' || archId === 'industrial-grid' || archId === 'minimal-swiss') ? 'sharp' : 'modern';
        applyVisualStyleOnly({
          archetype: archId,
          paletteId: palId,
          fontId: fontId,
          tableVariant: tabId,
          cornerStyle: corner,
          styleLabel: arch.name + ' • ' + pal.name
        });
      };

      var printStartedAt = 0;

      function enterPrintA4Mode() {
        isPrinting = true;
        printStartedAt = Date.now();
        var vp = document.getElementById('pdfViewportMeta');
        if (vp) vp.setAttribute('content', 'width=794');
        var stage = document.getElementById('a4ScaleStage');
        var clip = document.getElementById('a4ViewportClip');
        if (stage) stage.style.transform = 'none';
        if (clip) {
          clip.style.width = '100%';
          clip.style.height = 'auto';
        }
      }

      function exitPrintA4Mode() {
        if (!isPrinting) return;
        isPrinting = false;
        var vp = document.getElementById('pdfViewportMeta');
        if (vp) vp.setAttribute('content', 'width=device-width, initial-scale=1.0, minimum-scale=0.25, maximum-scale=5.0, user-scalable=yes');
        fitA4StageToScreen();
      }

      function maybeRecoverFromMobilePrint() {
        if (isPrinting && (Date.now() - printStartedAt > 1200)) {
          exitPrintA4Mode();
        }
      }

      window.addEventListener('beforeprint', enterPrintA4Mode);
      window.addEventListener('afterprint', exitPrintA4Mode);
      window.addEventListener('focus', maybeRecoverFromMobilePrint);
      window.addEventListener('touchstart', maybeRecoverFromMobilePrint, { passive: true });
      window.addEventListener('pointerdown', maybeRecoverFromMobilePrint, { passive: true });

      window.__printA4Pdf = function() {
        enterPrintA4Mode();
        setTimeout(function() {
          window.print();
        }, 90);
      };

      window.__closeStudioWin = function() {
        try { window.close(); } catch (e) {}
        setTimeout(function() {
          if (!window.closed && window.history.length > 1) {
            window.history.back();
          }
        }, 150);
      };

      window.__triggerFreeAiRestyle = function() {
        var btn = document.getElementById('btnAiRestyle');
        var badge = document.getElementById('aiStyleBadge');
        if (btn) {
          btn.disabled = true;
          btn.textContent = '⏳ AI đang phối bài trí mới...';
        }
        if (badge) {
          badge.textContent = '✨ AI đang thiết kế bố cục mới (giữ nguyên 100% nội dung & đơn giá)...';
        }

        fetch(ctx.apiEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contractorBrand: ctx.contractorBrand,
            quoteTitle: ctx.quoteTitle,
            clientHint: ctx.clientHint,
            systemType: ctx.systemType,
            excludeArchetype: currentStyle.archetype,
            excludePaletteId: currentStyle.paletteId
          })
        })
        .then(function(r) { return r.json(); })
        .then(function(data) {
          if (data && data.success && data.style) {
            applyVisualStyleOnly(data.style);
          } else {
            throw new Error('fallback');
          }
        })
        .catch(function() {
          var others = ARCHETYPES.filter(function(a) { return a.id !== currentStyle.archetype; });
          var nextArch = others[Math.floor(Math.random() * others.length)] || ARCHETYPES[0];
          var otherPals = PALETTES.filter(function(p) { return p.id !== currentStyle.paletteId; });
          var nextPal = otherPals[Math.floor(Math.random() * otherPals.length)] || PALETTES[0];
          var tables = ['striped', 'clean-line', 'full-grid', 'soft-cards'];
          applyVisualStyleOnly({
            archetype: nextArch.id,
            paletteId: nextPal.id,
            fontId: nextArch.id === 'classic-contract' ? 'classic-serif' : (nextArch.id === 'luxury-villa' ? 'editorial-mix' : 'clean-system'),
            tableVariant: tables[Math.floor(Math.random() * tables.length)],
            cornerStyle: (nextArch.id === 'industrial-grid' || nextArch.id === 'classic-contract' || nextArch.id === 'minimal-swiss') ? 'sharp' : 'modern',
            styleLabel: nextArch.name + ' • ' + nextPal.name
          });
        })
        .finally(function() {
          if (btn) {
            btn.disabled = false;
            btn.textContent = '✨ AI Đổi Bài Trí Khác (Miễn Phí)';
          }
        });
      };

      window.addEventListener('resize', function() {
        fitA4StageToScreen();
      });

      paginateA4Pages();
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(function() { paginateA4Pages(); });
      }

      if (ctx.autoAiOnLoad) {
        setTimeout(function() { window.__triggerFreeAiRestyle(); }, 60);
      }
    })();
  <\/script>
</body>
</html>`;
        },

        openAiPdfStudio(snapshot, options = {}) {
            const win = window.open('', '_blank', 'width=1020,height=920');
            if (!win) {
                alert('⚠️ Trình duyệt đang chặn cửa sổ bật lên (Popup). Vui lòng cho phép mở tab mới để xem & xuất Báo Giá PDF!');
                return;
            }
            const html = this.buildStyledQuoteHtml(snapshot, options);
            win.document.open();
            win.document.write(html);
            win.document.close();
            win.focus();
        }
    };

    window.SungoBoqEngine = Engine;
})();
