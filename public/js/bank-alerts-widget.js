/**
 * SUNGO ERP — Cross-Module Bank Cashflow Alert Widget
 * Liên kết cảnh báo sai sót trực tiếp từ So Khớp Sổ Phụ Ngân Hàng sang:
 *   - Báo Cáo Thuế & HTKK (mode = 'TAX')
 *   - Quản Lý Hóa Đơn Điện Tử Bán Ra VAT (mode = 'VAT')
 *   - Công Nợ Phải Trả Nhà Cung Cấp TK 331 (mode = 'PAYABLES')
 */
(function () {
    const fmt = (n) => new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0));
    const esc = (s) => String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    window.openBankReconAt = function (tabKey, subFilter) {
        window.__pendingBankReconTab = tabKey || 'IN_SALES';
        window.__pendingBankReconSubFilter = subFilter || null;
        if (typeof window.loadModule === 'function') {
            window.loadModule('accounting-bank-recon', 'So Khớp Dòng Tiền Ngân Hàng');
        }
    };

    window.renderBankCrossAlerts = async function (containerId, mode) {
        const el = document.getElementById(containerId);
        if (!el) return;
        try {
            const res = await fetch(`/api/bank-reconciliation/cross-module-alerts?mode=${encodeURIComponent(mode || 'ALL')}&t=${Date.now()}`);
            if (!res.ok) return;
            const json = await res.json();
            if (!json || !json.success || !json.data || !json.data.has_data) {
                el.innerHTML = '';
                el.classList.add('hidden');
                return;
            }
            const d = json.data;
            const b = d.latest_batch || {};
            const mv = d.missing_vat || {};
            const ap = d.supplier_ap || {};
            const ow = d.owner_3388 || {};
            const periodLabel = b.date_from ? `${b.bank_name} (${b.date_from} → ${b.date_to})` : 'Sổ phụ ngân hàng';

            // 1. MODULE QUẢN LÝ HÓA ĐƠN BÁN RA VAT
            if (mode === 'VAT') {
                const totalIssues = (mv.count || 0) + (mv.diff_count || 0);
                if (totalIssues === 0 && (mv.deposit_count || 0) === 0) {
                    el.innerHTML = `
                        <div class="bg-emerald-50 border border-emerald-200 rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span class="font-bold text-emerald-800"><i class="fas fa-shield-check mr-1.5"></i>Đối chiếu ${esc(periodLabel)}: 100% tiền khách chuyển vào TK Công ty đã khớp Hóa đơn bán ra VAT.</span>
                            <button type="button" onclick="window.openBankReconAt('IN_SALES')" class="px-2.5 py-1 rounded-lg bg-white border border-emerald-300 text-emerald-800 font-bold text-[11px] cursor-pointer hover:bg-emerald-100">Xem sổ phụ NH</button>
                        </div>
                    `;
                    el.classList.remove('hidden');
                    return;
                }
                el.innerHTML = `
                    <div class="bg-gradient-to-r from-rose-50 via-amber-50/70 to-white border-2 border-rose-300 rounded-2xl p-3.5 shadow-2xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div class="flex items-start gap-3 min-w-0">
                            <div class="w-10 h-10 rounded-xl bg-rose-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                                <i class="fas fa-building-columns text-base"></i>
                            </div>
                            <div class="min-w-0">
                                <div class="flex flex-wrap items-center gap-1.5">
                                    <span class="text-xs sm:text-sm font-black text-rose-900">🚨 Cảnh Báo Sao Kê Ngân Hàng ↔ Hóa Đơn Bán Ra (${esc(periodLabel)})</span>
                                    <span class="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-black">Tuân thủ VAT: ${mv.compliance_rate_pct ?? 100}%</span>
                                </div>
                                <p class="text-[11.5px] text-slate-700 mt-0.5">
                                    Phát hiện <b class="text-rose-700">${mv.count || 0} khoản tiền vào TK Công ty (${fmt(mv.total_amount)} đ)</b> chưa khớp Hóa đơn đã ký số
                                    ${mv.ai_suggested_count ? ` · <b class="text-indigo-700">🤖 ${mv.ai_suggested_count} khoản AI tìm thấy HĐ ứng viên</b>` : ''}
                                    ${mv.draft_count ? ` · <b class="text-orange-700">📝 ${mv.draft_count} HĐ nháp chưa ký số</b>` : ''}
                                    ${mv.diff_count ? ` · <b class="text-amber-700">⚠️ ${mv.diff_count} khoản lệch tiền/trễ ngày</b>` : ''}
                                    ${mv.deposit_count ? ` · <span class="text-slate-600">⏳ ${mv.deposit_count} khoản cọc (${fmt(mv.deposit_amount)}đ) chờ giao hàng</span>` : ''}.
                                </p>
                            </div>
                        </div>
                        <div class="flex flex-wrap items-center gap-2 shrink-0">
                            <button type="button" onclick="window.openBankReconAt('MISSING_VAT')" class="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-black text-xs shadow-sm cursor-pointer whitespace-nowrap">
                                <i class="fas fa-radar mr-1"></i>Mở Radar &amp; Chốt Khớp Ngay
                            </button>
                            <button type="button" onclick="window.openBankReconAt('IN_SALES', 'AI_SUGGESTED_INV')" class="px-3 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-bold text-xs cursor-pointer whitespace-nowrap">
                                <i class="fas fa-robot mr-1"></i>Lọc AI Gợi Ý
                            </button>
                        </div>
                    </div>
                `;
                el.classList.remove('hidden');
                return;
            }

            // 2. MODULE CÔNG NỢ PHẢI TRẢ NCC (TK 331)
            if (mode === 'PAYABLES') {
                const items = [];
                if (ap.missing_erp_count > 0) items.push(`<span class="px-2 py-0.5 rounded-lg bg-rose-100 text-rose-800 font-black">🔴 ${ap.missing_erp_count} CK thiếu phiếu ERP (+${fmt(ap.missing_erp_amount)}đ nợ ảo)</span>`);
                if (ap.erp_not_in_bank_count > 0) items.push(`<span class="px-2 py-0.5 rounded-lg bg-orange-100 text-orange-900 font-black">🟠 ${ap.erp_not_in_bank_count} UNC ERP không thấy ở NH (${fmt(ap.erp_not_in_bank_amount)}đ)</span>`);
                if (ap.duplicate_sp_count > 0) items.push(`<span class="px-2 py-0.5 rounded-lg bg-rose-100 text-rose-900 font-black">🔴 Nghi trùng ${ap.duplicate_sp_count} cặp phiếu chi</span>`);
                if (ap.suspicious_po_count > 0) items.push(`<span class="px-2 py-0.5 rounded-lg bg-amber-100 text-amber-900 font-black">🟡 ${ap.suspicious_po_count} PO trả vay/âm (${fmt(ap.suspicious_po_amount)}đ)</span>`);
                if (ap.unregistered_count > 0) items.push(`<span class="px-2 py-0.5 rounded-lg bg-sky-100 text-sky-900 font-black">🏢 ${ap.unregistered_count} NCC đã CK chưa có trên ERP (${fmt(ap.unregistered_amount)}đ)</span>`);
                if (ap.bank_pay_no_vat_count > 0) items.push(`<span class="px-2 py-0.5 rounded-lg bg-indigo-100 text-indigo-900 font-bold">🧾 ${ap.bank_pay_no_vat_count} CK ≥20tr chưa gắn HĐ đầu vào</span>`);

                if (!items.length) {
                    el.innerHTML = `
                        <div class="bg-emerald-50 border border-emerald-200 rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span class="font-bold text-emerald-800"><i class="fas fa-check-double mr-1.5"></i>Kiểm toán Sao kê ${esc(periodLabel)} ↔ Công nợ NCC 331: Sạch 100%, không phát hiện sai lệch.</span>
                            <button type="button" onclick="window.openBankReconAt('OUT_SUPPLIERS')" class="px-2.5 py-1 rounded-lg bg-white border border-emerald-300 text-emerald-800 font-bold text-[11px] cursor-pointer">Xem đối chiếu NH</button>
                        </div>
                    `;
                    el.classList.remove('hidden');
                    return;
                }
                el.innerHTML = `
                    <div class="bg-gradient-to-r from-amber-50 via-rose-50/60 to-white border-2 border-amber-300 rounded-2xl p-3.5 shadow-2xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div class="min-w-0 space-y-1.5">
                            <p class="text-xs sm:text-sm font-black text-slate-900"><i class="fas fa-stethoscope text-rose-600 mr-1.5"></i>Kiểm Toán Tự Động Công Nợ NCC (TK 331) ↔ Sao Kê ${esc(periodLabel)}</p>
                            <div class="flex flex-wrap gap-1.5 text-[11px]">${items.join('')}</div>
                        </div>
                        <button type="button" onclick="window.openBankReconAt('OUT_SUPPLIERS')" class="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-black text-xs shadow-sm cursor-pointer whitespace-nowrap shrink-0">
                            <i class="fas fa-scale-balanced mr-1"></i>Soi &amp; Xử Lý Sai Sót Công Nợ
                        </button>
                    </div>
                `;
                el.classList.remove('hidden');
                return;
            }

            // 3. MODULE BÁO CÁO THUẾ & HTKK (TỔNG HỢP 3 TRỤ RỦI RO TỪ NGÂN HÀNG)
            if (mode === 'TAX') {
                const needLoanContract = (ow.net_balance || 0) > 0 && !ow.has_saved_contract;
                const apIssueCount = (ap.missing_erp_count || 0) + (ap.erp_not_in_bank_count || 0) + (ap.suspicious_po_count || 0) + (ap.unregistered_count || 0);
                el.innerHTML = `
                    <div class="bg-white rounded-2xl border border-indigo-200 shadow-2xs p-3 space-y-2">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <p class="text-[11.5px] font-black text-slate-800 flex items-center gap-1.5">
                                <i class="fas fa-building-columns text-indigo-600"></i>
                                Đối Chiếu Chéo Sổ Phụ Ngân Hàng ↔ Báo Cáo Thuế (${esc(periodLabel)})
                            </p>
                            <button type="button" onclick="window.openBankReconAt('IN_SALES')" class="text-[11px] font-bold text-indigo-700 hover:underline cursor-pointer">Mở So Khớp Ngân Hàng →</button>
                        </div>
                        <div class="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px]">
                            <button type="button" onclick="window.openBankReconAt('MISSING_VAT')" class="text-left p-2.5 rounded-xl border ${(mv.count || 0) > 0 ? 'bg-rose-50 border-rose-300 hover:bg-rose-100/70' : 'bg-emerald-50/70 border-emerald-200'} transition cursor-pointer">
                                <p class="font-black ${(mv.count || 0) > 0 ? 'text-rose-800' : 'text-emerald-800'}">1. Tiền Vào TK ↔ HĐ Bán Ra VAT</p>
                                <p class="text-slate-700 mt-0.5">${(mv.count || 0) > 0
                                    ? `🚨 <b>${mv.count} khoản (${fmt(mv.total_amount)}đ)</b> chưa có HĐ ký số${mv.ai_suggested_count ? ` · AI tìm thấy ${mv.ai_suggested_count} HĐ` : ''}`
                                    : '✅ 100% tiền khách vào đã khớp HĐ VAT'}</p>
                            </button>
                            <button type="button" onclick="window.openBankReconAt('OWNER_3388')" class="text-left p-2.5 rounded-xl border ${needLoanContract ? 'bg-violet-50 border-violet-300 hover:bg-violet-100/70' : 'bg-slate-50 border-slate-200'} transition cursor-pointer">
                                <p class="font-black text-violet-900">2. Hồ Sơ Chủ DN Nạp/Rút (TK 3388)</p>
                                <p class="text-slate-700 mt-0.5">${(ow.tx_count || 0) > 0
                                    ? `Dư mượn ròng: <b>${fmt(ow.net_balance)}đ</b> · ${ow.has_saved_contract ? '<span class="text-emerald-700 font-bold">✅ Đã lưu HĐ 0% Két Sắt</span>' : '<span class="text-rose-700 font-black">⚠️ Chưa lưu HĐ mượn tiền 0%!</span>'}`
                                    : 'Chưa có phát sinh TK 3388 trong kỳ'}</p>
                            </button>
                            <button type="button" onclick="window.openBankReconAt('OUT_SUPPLIERS')" class="text-left p-2.5 rounded-xl border ${apIssueCount > 0 ? 'bg-amber-50 border-amber-300 hover:bg-amber-100/70' : 'bg-emerald-50/70 border-emerald-200'} transition cursor-pointer">
                                <p class="font-black ${apIssueCount > 0 ? 'text-amber-900' : 'text-emerald-800'}">3. Thực Chi NCC (331) &amp; Chứng Từ Đầu Vào</p>
                                <p class="text-slate-700 mt-0.5">${apIssueCount > 0
                                    ? `⚠️ ${ap.missing_erp_count || 0} CK thiếu phiếu · ${ap.erp_not_in_bank_count || 0} UNC lệch · ${ap.suspicious_po_count || 0} PO nghi vấn · ${ap.bank_pay_no_vat_count || 0} CK ≥20tr thiếu HĐ`
                                    : '✅ Công nợ NCC 331 khớp sạch sao kê'}</p>
                            </button>
                        </div>
                    </div>
                `;
                el.classList.remove('hidden');
            }
        } catch (_) {
            // Không ảnh hưởng luồng chính nếu mất kết nối hoặc không đủ quyền
        }
    };
})();
