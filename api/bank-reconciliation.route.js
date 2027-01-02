const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const AdmZip = require('adm-zip');
const XLSX = require('xlsx');
const router = express.Router();
const pool = require('../config/database');
const companyContext = require('../services/companyContext.service');
const bankParser = require('../services/bankStatementParser.service');
const bankRecon = require('../services/bankCashflowRecon.service');
const customerDebt = require('../services/customerDebt.service');

const vaultUploadDir = path.join(__dirname, '../public/uploads/vault');
if (!fs.existsSync(vaultUploadDir)) {
    fs.mkdirSync(vaultUploadDir, { recursive: true });
}

function escHtml(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function fmtVnd(n) {
    return new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0));
}

function fmtDateVn(ymd) {
    const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : (ymd || '..../..../202...');
}

function renderOwnerLoanContractHtml(data) {
    const c = data.contract || {};
    const l = data.lender || {};
    const b = data.borrower || {};
    const rows = data.ledger_rows || [];
    const signParts = String(c.sign_date || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    const signDay = signParts ? signParts[3] : '...';
    const signMonth = signParts ? signParts[2] : '...';
    const signYear = signParts ? signParts[1] : '202...';

    const lenderAccountsHtml = (l.accounts && l.accounts.length)
        ? l.accounts.map(a => `<div style="margin-top:2px;">• STK: <b>${escHtml(a.account_no || '—')}</b> tại <b>${escHtml(a.bank_name || 'Ngân hàng')}</b> (Chủ TK: ${escHtml(a.holder)})</div>`).join('')
        : '<div>• Theo sổ phụ ngân hàng đính kèm Phụ lục 01</div>';

    const ledgerRowsHtml = rows.length
        ? rows.map(r => `
            <tr>
                <td style="text-align:center;">${r.stt}</td>
                <td style="text-align:center; white-space:nowrap;">${escHtml(fmtDateVn(r.tx_date))}</td>
                <td style="font-family:monospace; font-size:10.5px;">${escHtml(r.tx_no)}</td>
                <td style="font-family:monospace; font-size:10.5px;">${escHtml(r.remitter_account || '—')}</td>
                <td>${escHtml(r.details)}</td>
                <td style="text-align:right; color:#047857; font-weight:700; white-space:nowrap;">${r.amount_in > 0 ? fmtVnd(r.amount_in) : '—'}</td>
                <td style="text-align:right; color:#be123c; font-weight:700; white-space:nowrap;">${r.amount_out > 0 ? fmtVnd(r.amount_out) : '—'}</td>
                <td style="text-align:right; font-weight:700; white-space:nowrap;">${fmtVnd(r.running_balance)}</td>
            </tr>
        `).join('')
        : '<tr><td colspan="8" style="text-align:center; padding:14px; color:#64748b;">Chưa có phát sinh nạp/rút Chủ DN trong kỳ này.</td></tr>';

    return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escHtml(c.contract_no || 'Hợp đồng mượn tiền 0%')} — ${escHtml(b.company_name)}</title>
<style>
    @page { size: A4; margin: 16mm 18mm; }
    body { font-family: "Times New Roman", Times, Georgia, serif; font-size: 13px; line-height: 1.5; color: #0f172a; background: #f1f5f9; margin: 0; padding: 0; }
    .no-print-bar { position: sticky; top: 0; z-index: 99; background: #0f172a; color: #fff; padding: 10px 16px; display: flex; align-items: center; justify-content: space-between; gap: 10px; font-family: system-ui, -apple-system, sans-serif; box-shadow: 0 2px 10px rgba(0,0,0,.2); }
    .no-print-bar button { border: none; border-radius: 8px; padding: 8px 14px; font-weight: 700; font-size: 12px; cursor: pointer; }
    .btn-print { background: #10b981; color: #fff; }
    .btn-close { background: #334155; color: #fff; }
    .sheet { max-width: 210mm; margin: 16px auto; background: #fff; padding: 20mm 20mm; box-shadow: 0 6px 24px rgba(15,23,42,.12); box-sizing: border-box; }
    .page-break { page-break-before: always; break-before: page; margin-top: 24px; padding-top: 16px; border-top: 2px dashed #cbd5e1; }
    .center { text-align: center; }
    .bold { font-weight: 700; }
    .italic { font-style: italic; }
    h1 { font-size: 17px; margin: 14px 0 4px; text-transform: uppercase; letter-spacing: .3px; }
    h2 { font-size: 14px; margin: 14px 0 6px; text-transform: uppercase; }
    .article-title { font-weight: 700; margin-top: 10px; margin-bottom: 4px; }
    .party-box { border: 1px solid #cbd5e1; border-radius: 6px; padding: 10px 12px; margin: 8px 0; background: #fafafa; }
    table.ledger { width: 100%; border-collapse: collapse; font-size: 11.5px; margin-top: 10px; }
    table.ledger th, table.ledger td { border: 1px solid #334155; padding: 5px 6px; vertical-align: top; }
    table.ledger th { background: #e2e8f0; font-weight: 700; text-align: center; }
    .sig-grid { display: flex; justify-content: space-between; margin-top: 22px; gap: 24px; }
    .sig-col { flex: 1; text-align: center; }
    .sig-space { height: 74px; }
    .legal-note { margin-top: 14px; padding: 8px 10px; background: #fffbeb; border: 1px solid #fcd34d; border-radius: 6px; font-size: 11.5px; color: #78350f; }
    @media print {
        body { background: #fff; }
        .no-print-bar { display: none !important; }
        .sheet { margin: 0; padding: 0; box-shadow: none; max-width: none; }
        .page-break { border-top: none; margin-top: 0; padding-top: 0; }
    }
</style>
</head>
<body>
    <div class="no-print-bar">
        <div style="font-size:13px; font-weight:800;">📄 ${escHtml(c.contract_no)} · Hợp Đồng Mượn Tiền 0% &amp; Phụ Lục TK 3388</div>
        <div style="display:flex; gap:8px;">
            <button type="button" class="btn-print" onclick="window.print()">🖨️ In / Lưu PDF A4</button>
            <button type="button" class="btn-close" onclick="window.close(); history.back();">✕ Đóng / Quay Lại</button>
        </div>
    </div>

    <div class="sheet">
        <div class="center">
            <div class="bold" style="font-size:13.5px;">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
            <div class="bold" style="font-size:13px; text-decoration:underline; text-underline-offset:4px;">Độc lập - Tự do - Hạnh phúc</div>
            <div class="italic" style="text-align:right; margin-top:8px;">TP. Hồ Chí Minh, ngày ${escHtml(signDay)} tháng ${escHtml(signMonth)} năm ${escHtml(signYear)}</div>
            <h1>HỢP ĐỒNG MƯỢN TIỀN KHÔNG LÃI SUẤT</h1>
            <div class="bold">Số: ${escHtml(c.contract_no)}</div>
            <div class="italic" style="font-size:12px;">(V/v: Bổ sung vốn lưu động cho hoạt động kinh doanh — Hạch toán TK 3388)</div>
        </div>

        <p style="margin-top:12px;">
            <i>- Căn cứ Bộ luật Dân sự số 91/2015/QH13 ngày 24/11/2015 của Quốc hội nước Cộng hòa XHCN Việt Nam (Điều 463 đến Điều 470);</i><br>
            <i>- Căn cứ Luật Doanh nghiệp số 59/2020/QH14 và Điều lệ hoạt động của ${escHtml(b.company_name)};</i><br>
            <i>- Căn cứ Luật Quản lý thuế số 38/2019/QH14 và nhu cầu vốn lưu động thực tế của Công ty.</i>
        </p>

        <p>Hôm nay, ngày ${escHtml(signDay)} tháng ${escHtml(signMonth)} năm ${escHtml(signYear)}, chúng tôi gồm có:</p>

        <div class="party-box">
            <div class="bold">BÊN CHO MƯỢN (BÊN A — CÁ NHÂN):</div>
            <div>• Ông/Bà: <b>${escHtml(l.full_name)}</b> — Chức vụ tại Công ty: ${escHtml(l.position || 'Giám đốc / Chủ sở hữu')}</div>
            <div>• CCCD số: <b>${escHtml(l.cccd || '........................................')}</b> &nbsp; Ngày cấp: ${escHtml(l.cccd_date ? fmtDateVn(l.cccd_date) : '..../..../......')} &nbsp; Nơi cấp: ${escHtml(l.cccd_place || 'Cục Cảnh sát QLHC về TTXH')}</div>
            <div>• Địa chỉ thường trú: ${escHtml(l.address || '....................................................................................................')}</div>
            <div>• Điện thoại: ${escHtml(l.phone || '..............................')}</div>
            <div>• Tài khoản ngân hàng cá nhân thực hiện chuyển/nhận tiền:</div>
            ${lenderAccountsHtml}
        </div>

        <div class="party-box">
            <div class="bold">BÊN MƯỢN TIỀN (BÊN B — DOANH NGHIỆP):</div>
            <div>• Tên doanh nghiệp: <b>${escHtml(b.company_name)}</b></div>
            <div>• Mã số thuế: <b>${escHtml(b.tax_code)}</b></div>
            <div>• Địa chỉ trụ sở: ${escHtml(b.address || '....................................................................................................')}</div>
            <div>• Đại diện theo pháp luật / Ủy quyền ký nhận: Ông/Bà <b>${escHtml(b.representative)}</b> — Chức vụ: ${escHtml(b.representative_title || 'Giám đốc')}</div>
            <div>• Tài khoản ngân hàng Công ty nhận tiền: STK <b>${escHtml(b.bank_account || '....................')}</b> tại <b>${escHtml(b.bank_name)}</b></div>
        </div>

        <p>Hai bên thống nhất ký kết Hợp đồng mượn tiền không lãi suất với các điều khoản cụ thể sau đây:</p>

        <div class="article-title">Điều 1. Mục đích mượn tiền</div>
        <div>Bên A đồng ý cho Bên B mượn tiền mặt/chuyển khoản để bổ sung nguồn vốn lưu động kịp thời phục vụ hoạt động sản xuất kinh doanh hợp pháp của Công ty (thanh toán tiền mua hàng hóa, thiết bị năng lượng mặt trời cho Nhà cung cấp, nộp thuế NSNN và chi phí vận hành).</div>

        <div class="article-title">Điều 2. Hạn mức luân chuyển và Số tiền mượn thực tế</div>
        <div>1. Hạn mức mượn luân chuyển tối đa theo Hợp đồng này là: <b>${fmtVnd(c.max_limit)} VNĐ</b> <i>(Bằng chữ: ${escHtml(c.max_limit_words)})</i>.</div>
        <div>2. Bên A chuyển tiền cho Bên B thành một hoặc nhiều đợt tùy theo nhu cầu thanh toán thực tế của Công ty. Tổng số tiền thực tế Bên A đã chuyển cho Bên B mượn, số tiền Bên B đã hoàn trả và số dư nợ cuối kỳ được đối chiếu chi tiết theo chứng từ chuyển khoản ngân hàng tại <b>Phụ lục 01</b> đính kèm (là một bộ phận không thể tách rời của Hợp đồng này).</div>

        <div class="article-title">Điều 3. Lãi suất mượn tiền (0% / năm)</div>
        <div>1. Hai bên thống nhất khoản tiền mượn theo Hợp đồng này có <b>lãi suất là 0%/năm (không tính lãi dưới bất kỳ hình thức nào)</b> nhằm hỗ trợ vốn lưu động cho doanh nghiệp.</div>
        <div>2. Do không phát sinh tiền lãi, Bên B không hạch toán chi phí lãi vay vào chi phí được trừ khi tính thuế TNDN và Bên A không phát sinh thu nhập chịu thuế TNCN từ đầu tư vốn (0%).</div>

        <div class="article-title">Điều 4. Phương thức giao nhận, hoàn trả và chứng từ hạch toán</div>
        <div>1. Toàn bộ giao dịch giải ngân (nạp tiền cho mượn) và hoàn trả tiền mượn giữa Bên A và Bên B được thực hiện <b>100% bằng hình thức chuyển khoản ngân hàng</b> giữa các số tài khoản nêu trên.</div>
        <div>2. Sổ phụ ngân hàng và Ủy nhiệm chi chuyển khoản là chứng từ pháp lý xác nhận thời điểm, số tiền mượn và số tiền đã hoàn trả, được kế toán Bên B hạch toán minh bạch vào <b>Tài khoản 3388 (Phải trả, phải nộp khác — Mượn tiền cá nhân không lãi suất)</b>, tách biệt hoàn toàn với doanh thu bán hàng chịu thuế GTGT/TNDN.</div>

        <div class="article-title">Điều 5. Thời hạn mượn tiền</div>
        <div>1. Thời hạn mượn là <b>${escHtml(c.term_months || 12)} tháng</b> kể từ ngày ký Hợp đồng. Khi đến hạn, nếu Bên B vẫn còn nhu cầu sử dụng vốn và Bên A chưa yêu cầu hoàn trả, Hợp đồng tự động gia hạn thêm từng kỳ 12 tháng hoặc theo phụ lục đối chiếu công nợ định kỳ hàng Quý/Năm.</div>
        <div>2. Bên B được quyền hoàn trả một phần hoặc toàn bộ số tiền mượn bất cứ lúc nào khi dòng tiền bán hàng về tài khoản Công ty mà không chịu bất kỳ khoản phí phạt nào.</div>

        <div class="article-title">Điều 6. Cam kết chung và Hiệu lực thi hành</div>
        <div>1. Hai bên cam kết các giao dịch chuyển tiền nêu trong Phụ lục 01 là hoàn toàn trung thực, có thật, đúng mục đích kinh doanh và chịu trách nhiệm trước pháp luật.</div>
        <div>2. Hợp đồng được lập thành 02 (hai) bản có giá trị pháp lý như nhau, mỗi bên giữ 01 bản (kèm Phụ lục 01 lưu tại Hồ sơ kế toán thuế của Công ty).</div>

        <div class="sig-grid">
            <div class="sig-col">
                <div class="bold">ĐẠI DIỆN BÊN CHO MƯỢN (BÊN A)</div>
                <div class="italic">(Ký và ghi rõ họ tên)</div>
                <div class="sig-space"></div>
                <div class="bold">${escHtml(l.full_name)}</div>
            </div>
            <div class="sig-col">
                <div class="bold">ĐẠI DIỆN BÊN MƯỢN (BÊN B)</div>
                <div class="italic">(Ký, ghi rõ họ tên và đóng dấu)</div>
                <div class="sig-space"></div>
                <div class="bold">${escHtml(b.representative)}</div>
            </div>
        </div>

        <div class="legal-note">
            <b>📌 Lưu ý quản trị thuế &amp; pháp lý (SUNGO ERP):</b> Nếu Công ty là loại hình TNHH 2 thành viên trở lên, nên đính kèm Biên bản họp/Nghị quyết Hội đồng thành viên thông qua giao dịch mượn vốn 0% với Giám đốc (Điều 67 Luật Doanh nghiệp 2020) và đảm bảo đã góp đủ vốn điều lệ trước khi ký (nếu có vay chịu lãi bên ngoài).
        </div>

        <!-- PHỤ LỤC 01: BẢNG KÊ ĐỐI CHIẾU CÔNG NỢ TK 3388 -->
        <div class="page-break">
            <div class="center">
                <div class="bold" style="font-size:13px;">PHỤ LỤC 01 — KÈM THEO HỢP ĐỒNG SỐ ${escHtml(c.contract_no)}</div>
                <h1 style="margin-top:6px;">BIÊN BẢN ĐỐI CHIẾU &amp; BẢNG KÊ GIAO DỊCH MƯỢN TIỀN (TK 3388)</h1>
                <div class="italic">Kỳ đối chiếu: Từ ngày <b>${escHtml(fmtDateVn(c.period_from))}</b> đến ngày <b>${escHtml(fmtDateVn(c.period_to))}</b> (Kỳ ${escHtml(c.period_tag)})</div>
            </div>

            <div style="margin-top:10px; font-size:12.5px;">
                Căn cứ Sổ phụ tài khoản <b>${escHtml(b.bank_account || '—')}</b> (${escHtml(b.bank_name)}) của <b>${escHtml(b.company_name)}</b> (MST: ${escHtml(b.tax_code)}), hai bên xác nhận chi tiết toàn bộ các đợt chuyển tiền mượn và hoàn trả như sau:
            </div>

            <table class="ledger">
                <thead>
                    <tr>
                        <th style="width:32px;">STT</th>
                        <th style="width:74px;">Ngày GD</th>
                        <th style="width:115px;">Số Bút Toán</th>
                        <th style="width:92px;">STK Bên A</th>
                        <th>Diễn Giải Sổ Phụ Ngân Hàng</th>
                        <th style="width:94px;">Bên A Chuyển Mượn (+3388)</th>
                        <th style="width:94px;">Bên B Hoàn Trả (-3388)</th>
                        <th style="width:98px;">Dư Nợ Lũy Kế TK 3388</th>
                    </tr>
                </thead>
                <tbody>
                    ${ledgerRowsHtml}
                </tbody>
                <tfoot>
                    <tr style="background:#f8fafc; font-weight:700;">
                        <td colspan="5" style="text-align:right;">TỔNG CỘNG PHÁT SINH TRONG KỲ (${c.tx_count || 0} bút toán):</td>
                        <td style="text-align:right; color:#047857;">+${fmtVnd(c.total_in)}</td>
                        <td style="text-align:right; color:#be123c;">-${fmtVnd(c.total_out)}</td>
                        <td style="text-align:right; color:#1e1b4b;">${fmtVnd(c.net_balance)}</td>
                    </tr>
                </tfoot>
            </table>

            <div class="party-box" style="margin-top:12px;">
                <div class="bold" style="margin-bottom:4px;">KẾT LUẬN CHỐT SỐ DƯ ĐỐI CHIẾU TẠI NGÀY ${escHtml(fmtDateVn(c.reconcile_date))}:</div>
                <div>1. Tổng số tiền Bên A đã chuyển cho Bên B mượn trong kỳ: <b style="color:#047857;">${fmtVnd(c.total_in)} VNĐ</b> <i>(${escHtml(c.total_in_words)})</i>.</div>
                <div>2. Tổng số tiền Bên B đã hoàn trả lại cho Bên A trong kỳ: <b style="color:#be123c;">${fmtVnd(c.total_out)} VNĐ</b> <i>(${escHtml(c.total_out_words)})</i>.</div>
                <div>3. ${c.net_balance >= 0
                    ? `<b>Số dư Bên B (Công ty) còn phải hoàn trả Bên A (TK 3388): <span style="font-size:14px; color:#1e1b4b;">${fmtVnd(c.net_balance)} VNĐ</span></b> <i>(Bằng chữ: ${escHtml(c.net_balance_words)})</i>.`
                    : `<b>Số dư Bên A đã rút vượt (Phải thu lại TK 141): <span style="font-size:14px; color:#be123c;">${fmtVnd(Math.abs(c.net_balance))} VNĐ</span></b> <i>(Bằng chữ: ${escHtml(c.net_balance_words)})</i>.`}</div>
            </div>

            <div class="sig-grid">
                <div class="sig-col">
                    <div class="bold">KẾ TOÁN LẬP BIỂU</div>
                    <div class="italic">(Ký và ghi rõ họ tên)</div>
                    <div class="sig-space"></div>
                    <div>...........................</div>
                </div>
                <div class="sig-col">
                    <div class="bold">BÊN CHO MƯỢN (BÊN A)</div>
                    <div class="italic">(Xác nhận số dư)</div>
                    <div class="sig-space"></div>
                    <div class="bold">${escHtml(l.full_name)}</div>
                </div>
                <div class="sig-col">
                    <div class="bold">ĐẠI DIỆN CÔNG TY (BÊN B)</div>
                    <div class="italic">(Ký tên, đóng dấu)</div>
                    <div class="sig-space"></div>
                    <div class="bold">${escHtml(b.representative)}</div>
                </div>
            </div>
        </div>
    </div>
</body>
</html>`;
}

const uploadStatement = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 80 * 1024 * 1024, files: 60 }
});

async function loadFallbackPdfPasswords(db) {
    const fallbackPasswords = [];
    try {
        const setRes = await db.query(`
            SELECT setting_key, setting_value
            FROM system_settings
            WHERE setting_key IN ('bank_pdf_password', 'tax_code', 'quote_store_tax', 'company_tax_code', 'vininvoice_tax_code')
        `);
        const byKey = new Map((setRes.rows || []).map(r => [r.setting_key, String(r.setting_value || '').trim()]));
        for (const k of ['bank_pdf_password', 'tax_code', 'company_tax_code', 'quote_store_tax', 'vininvoice_tax_code']) {
            const v = byKey.get(k);
            if (v) {
                if (!fallbackPasswords.includes(v)) fallbackPasswords.push(v);
                const cleanDigits = v.replace(/[^0-9]/g, '');
                if (cleanDigits && !fallbackPasswords.includes(cleanDigits)) fallbackPasswords.push(cleanDigits);
            }
        }
    } catch (_) {}
    return fallbackPasswords;
}

function expandUploadedStatementFiles(uploadedFiles = []) {
    const out = [];
    const allowedExts = new Set(['.pdf', '.xlsx', '.xls', '.csv']);
    const MAX_EXPANDED = 120;

    for (const f of uploadedFiles) {
        if (!f || !f.buffer) continue;
        const origName = fixUploadFilename(f.originalname);
        const ext = path.extname(origName).toLowerCase();

        if (ext === '.zip' || String(f.mimetype || '').toLowerCase().includes('zip')) {
            try {
                const zip = new AdmZip(f.buffer);
                const entries = zip.getEntries() || [];
                for (const ent of entries) {
                    if (ent.isDirectory) continue;
                    const entryName = fixUploadFilename(ent.entryName || '');
                    const baseName = path.basename(entryName);
                    if (!baseName || baseName.startsWith('.') || entryName.includes('__MACOSX/')) continue;
                    const eExt = path.extname(baseName).toLowerCase();
                    if (!allowedExts.has(eExt)) continue;
                    if (out.length >= MAX_EXPANDED) break;
                    out.push({
                        fileName: baseName,
                        buffer: ent.getData(),
                        mimeType: eExt === '.pdf' ? 'application/pdf' : (eExt === '.csv' ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
                        fromZip: origName
                    });
                }
            } catch (zipErr) {
                out.push({ fileName: origName, error: `Không giải nén được tệp ZIP "${origName}": ${zipErr.message}` });
            }
        } else {
            if (out.length >= MAX_EXPANDED) break;
            out.push({
                fileName: origName,
                buffer: f.buffer,
                mimeType: f.mimetype || '',
                fromZip: null
            });
        }
    }
    return out;
}

async function ingestOneStatementFile(db, {
    buffer, fileName, mimeType, explicitPassword, savePdfPassword, fallbackPasswords, actor
}) {
    const parsed = await bankParser.parseAnyBankStatement(buffer, fileName, mimeType, {
        explicitPassword,
        fallbackPasswords
    });

    // Nếu người dùng nhập mật khẩu mới & mở khóa thành công + chọn ghi nhớ -> lưu vào system_settings của pháp nhân
    if (explicitPassword && savePdfPassword && parsed.unlocked_with_password) {
        await db.query(`
            INSERT INTO system_settings (setting_key, setting_value)
            VALUES ('bank_pdf_password', $1)
            ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value
        `, [explicitPassword]).catch(() => {});
        if (!fallbackPasswords.includes(explicitPassword)) fallbackPasswords.unshift(explicitPassword);
    }

    const periodLabel = parsed.date_from
        ? (parsed.date_from.slice(0, 7) === (parsed.date_to || '').slice(0, 7)
            ? parsed.date_from.slice(0, 7)
            : `${parsed.date_from.slice(0, 7)} → ${(parsed.date_to || '').slice(0, 7)}`)
        : new Date().toISOString().slice(0, 7);

    const batchCode = `SK-${(parsed.bank_name || 'BANK').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 6)}-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;
    const safeFormat = String(parsed.source_format || 'PDF').slice(0, 20);

    const batchIns = await db.query(`
        INSERT INTO bank_statement_batches (
            batch_code, bank_name, account_no, period_label, date_from, date_to,
            source_format, file_name, opening_balance, closing_balance,
            total_credit, total_debit, total_fee_tax, tx_count,
            balance_verified, uploaded_by
        ) VALUES (
            $1, $2, $3, $4, NULLIF($5, '')::date, NULLIF($6, '')::date,
            $7, $8, $9, $10,
            $11, $12, $13, $14,
            $15, $16
        ) RETURNING *
    `, [
        batchCode,
        parsed.bank_name || 'Ngân hàng',
        parsed.account_no || '',
        periodLabel,
        parsed.date_from || '',
        parsed.date_to || '',
        safeFormat,
        fileName,
        parsed.opening_balance,
        parsed.closing_balance,
        parsed.total_credit || 0,
        parsed.total_debit || 0,
        parsed.total_fee_tax || 0,
        parsed.transactions.length,
        Boolean(parsed.balance_verified),
        actor
    ]);

    const batch = batchIns.rows[0];
    let insertedCount = 0;
    let duplicateCount = 0;

    for (const tx of parsed.transactions) {
        const ins = await db.query(`
            INSERT INTO bank_transactions (
                batch_id, bank_name, account_no, tx_date, tx_timestamp, tx_no, direction,
                amount, fee_amount, tax_amount, balance_after, balance_ok,
                remitter, remitter_account, remitter_bank, details, row_index
            ) VALUES (
                $1, $2, $3, $4::date, $5, $6, $7,
                $8, $9, $10, $11, $12,
                $13, $14, $15, $16, $17
            )
            ON CONFLICT (tx_no, tx_date, direction, amount) DO NOTHING
            RETURNING id
        `, [
            batch.id,
            parsed.bank_name || 'Ngân hàng',
            parsed.account_no || '',
            tx.tx_date,
            tx.tx_timestamp || tx.tx_date,
            tx.tx_no,
            tx.direction,
            tx.amount,
            tx.fee_amount || 0,
            tx.tax_amount || 0,
            tx.balance_after,
            tx.balance_ok,
            tx.remitter || '',
            tx.remitter_account || '',
            tx.remitter_bank || '',
            tx.details || '',
            tx.row_index || 0
        ]);
        if (ins.rows.length > 0) insertedCount++;
        else duplicateCount++;
    }

    // Nếu 100% giao dịch trong tệp đã tồn tại từ đợt nạp trước -> xóa vỏ batch rỗng để không làm rác danh sách đợt sao kê!
    if (insertedCount === 0 && duplicateCount > 0) {
        await db.query(`DELETE FROM bank_statement_batches WHERE id = $1`, [batch.id]).catch(() => {});
        return {
            batch: null,
            already_imported: true,
            insertedCount: 0,
            duplicateCount,
            parsed,
            reconSummary: null,
            periodLabel
        };
    }

    await db.query(`
        UPDATE bank_statement_batches
        SET inserted_count = $1, duplicate_count = $2
        WHERE id = $3
    `, [insertedCount, duplicateCount, batch.id]);

    // Chạy ngay AI so khớp 2 chiều (NCC 331 + Đơn hàng & Hóa đơn bán ra VAT)
    const reconSummary = await bankRecon.runAutoReconciliation(db, { batchId: batch.id });

    return {
        batch: { ...batch, inserted_count: insertedCount, duplicate_count: duplicateCount },
        already_imported: false,
        insertedCount,
        duplicateCount,
        parsed,
        reconSummary,
        periodLabel
    };
}

function fixUploadFilename(raw) {
    if (!raw) return 'so_phu_ngan_hang';
    const str = String(raw);
    try {
        if (/[^\x00-\x7F]/.test(str)) {
            const decoded = Buffer.from(str, 'latin1').toString('utf8');
            if (decoded && !decoded.includes('\uFFFD')) return decoded;
        }
    } catch (_) {}
    return str;
}

function fmtDateYmd(raw) {
    if (!raw) return '';
    if (raw instanceof Date && !isNaN(raw.getTime())) {
        return new Date(raw.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    }
    const m = String(raw).match(/(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : String(raw).slice(0, 10);
}

// =========================================================================
// 1. TẢI 1 HOẶC NHIỀU SỔ PHỤ NGÂN HÀNG (PDF SỔ PHỤ TCB BUSINESS / T24 / EXCEL / CSV / .ZIP) & TỰ SO KHỚP AI
// =========================================================================
router.post('/upload', uploadStatement.any(), async (req, res) => {
    try {
        await bankRecon.ensureBankReconSchema(pool);
        const rawFiles = Array.isArray(req.files) && req.files.length ? req.files : (req.file ? [req.file] : []);
        if (!rawFiles.length) {
            return res.status(400).json({ success: false, error: 'Vui lòng chọn 1 hoặc nhiều tệp Sổ phụ Ngân hàng (.PDF, .XLSX, .XLS, .CSV hoặc .ZIP)!' });
        }

        const expanded = expandUploadedStatementFiles(rawFiles);
        if (!expanded.length) {
            return res.status(400).json({ success: false, error: 'Không tìm thấy tệp sổ phụ hợp lệ (.PDF, .XLSX, .XLS, .CSV) nào trong danh sách tải lên!' });
        }

        const explicitPassword = String(req.body?.pdf_password || '').trim();
        const savePdfPassword = req.body?.save_pdf_password === 'true' || req.body?.save_pdf_password === true || req.body?.save_pdf_password === '1';
        const fallbackPasswords = await loadFallbackPdfPasswords(pool);
        const actor = req.user?.full_name || req.user?.username || 'KeToan';

        // Trường hợp tải 1 tệp đơn lẻ -> giữ nguyên response tương thích ngược 100% + bổ sung results[]
        if (expanded.length === 1 && !expanded[0].error) {
            const item = expanded[0];
            const out = await ingestOneStatementFile(pool, {
                buffer: item.buffer,
                fileName: item.fileName,
                mimeType: item.mimeType,
                explicitPassword,
                savePdfPassword,
                fallbackPasswords,
                actor
            });
            const p = out.parsed;
            const verifyTag = p.cover_verified === true
                ? ' · Khớp 100% bảng tổng hợp bìa & số dư!'
                : (p.balance_verified ? ' · Khớp 100% số dư ngân hàng!' : '');
            const msg = out.already_imported
                ? `ℹ️ Tệp ${item.fileName} (${out.periodLabel}) đã được nạp trước đó (trùng ${out.duplicateCount}/${p.transactions.length} bút toán — đã tự bỏ qua chống trùng).`
                : `✅ Đã nạp ${out.insertedCount} giao dịch từ ${item.fileName} (${p.bank_name} · ${out.periodLabel}${p.unlocked_with_password ? ' · 🔓 Đã mở khóa PDF' : ''}${out.duplicateCount > 0 ? ` · bỏ qua ${out.duplicateCount} dòng trùng` : ''})${verifyTag}`;

            return res.json({
                success: true,
                batch: out.batch,
                batch_id: out.batch?.id || null,
                already_imported: out.already_imported,
                recon_summary: out.reconSummary,
                unlocked_with_password: Boolean(p.unlocked_with_password),
                password_saved: Boolean(explicitPassword && savePdfPassword && p.unlocked_with_password),
                total_files: 1,
                success_files: 1,
                failed_files: 0,
                total_inserted: out.insertedCount,
                total_duplicates: out.duplicateCount,
                results: [{
                    file_name: item.fileName,
                    status: out.already_imported ? 'DUPLICATE_SKIPPED' : 'OK',
                    batch_id: out.batch?.id || null,
                    period_label: out.periodLabel,
                    bank_name: p.bank_name,
                    account_no: p.account_no,
                    tx_count: p.transactions.length,
                    inserted_count: out.insertedCount,
                    duplicate_count: out.duplicateCount,
                    total_credit: p.total_credit || 0,
                    total_debit: p.total_debit || 0,
                    total_fee_tax: p.total_fee_tax || 0,
                    balance_verified: Boolean(p.balance_verified),
                    cover_verified: p.cover_verified
                }],
                message: msg
            });
        }

        // Trường hợp nạp ĐỒNG LOẠT NHIỀU SỔ PHỤ (hoặc file .ZIP chứa nhiều tháng!)
        const results = [];
        const batches = [];
        let successFiles = 0;
        let duplicateFiles = 0;
        let failedFiles = 0;
        let pwdFailedFiles = 0;
        let lastPwdCode = 'PDF_PASSWORD_REQUIRED';
        let lastPwdErr = '';
        let totalInserted = 0;
        let totalDuplicates = 0;
        let totalCredit = 0;
        let totalDebit = 0;
        let totalFeeTax = 0;
        let anyUnlocked = false;

        for (const item of expanded) {
            if (item.error) {
                failedFiles++;
                results.push({ file_name: item.fileName, status: 'ERROR', error: item.error });
                continue;
            }
            try {
                const out = await ingestOneStatementFile(pool, {
                    buffer: item.buffer,
                    fileName: item.fileName,
                    mimeType: item.mimeType,
                    explicitPassword,
                    savePdfPassword,
                    fallbackPasswords,
                    actor
                });
                const p = out.parsed;
                if (p.unlocked_with_password) anyUnlocked = true;
                if (out.batch) batches.push(out.batch);
                totalInserted += out.insertedCount;
                totalDuplicates += out.duplicateCount;
                totalCredit += (p.total_credit || 0);
                totalDebit += (p.total_debit || 0);
                totalFeeTax += (p.total_fee_tax || 0);
                if (out.already_imported) duplicateFiles++;
                else successFiles++;

                results.push({
                    file_name: item.fileName,
                    from_zip: item.fromZip || null,
                    status: out.already_imported ? 'DUPLICATE_SKIPPED' : 'OK',
                    batch_id: out.batch?.id || null,
                    period_label: out.periodLabel,
                    bank_name: p.bank_name,
                    account_no: p.account_no,
                    tx_count: p.transactions.length,
                    inserted_count: out.insertedCount,
                    duplicate_count: out.duplicateCount,
                    total_credit: p.total_credit || 0,
                    total_debit: p.total_debit || 0,
                    total_fee_tax: p.total_fee_tax || 0,
                    balance_verified: Boolean(p.balance_verified),
                    cover_verified: p.cover_verified
                });
            } catch (fileErr) {
                if (fileErr && (fileErr.code === 'PDF_PASSWORD_REQUIRED' || fileErr.code === 'PDF_PASSWORD_INCORRECT')) {
                    pwdFailedFiles++;
                    lastPwdCode = fileErr.code;
                    lastPwdErr = fileErr.message;
                    results.push({ file_name: item.fileName, from_zip: item.fromZip || null, status: fileErr.code, error: fileErr.message });
                } else {
                    failedFiles++;
                    results.push({ file_name: item.fileName, from_zip: item.fromZip || null, status: 'ERROR', error: fileErr.message });
                }
            }
        }

        // Nếu TẤT CẢ file đều bị khóa mật khẩu PDF -> trả 422 để UI bật khung nhập 1 mật khẩu chung mở cả lô!
        if (successFiles === 0 && duplicateFiles === 0 && pwdFailedFiles > 0 && failedFiles === 0) {
            return res.status(422).json({
                success: false,
                code: lastPwdCode,
                error: `${pwdFailedFiles} tệp PDF sổ phụ có đặt mật khẩu bảo vệ. Nhập 1 lần mật khẩu để mở khóa đồng loạt cả ${pwdFailedFiles} tệp!`,
                results
            });
        }

        const allBalOk = results.filter(r => r.status === 'OK').every(r => r.balance_verified);
        const parts = [`✅ Đã xử lý ${expanded.length} tệp sổ phụ: nạp mới ${totalInserted} giao dịch (${successFiles} tệp mới`];
        if (duplicateFiles > 0) parts.push(`${duplicateFiles} tệp đã nạp trước đó`);
        if (totalDuplicates > 0) parts.push(`bỏ qua ${totalDuplicates} dòng trùng`);
        if (pwdFailedFiles > 0) parts.push(`${pwdFailedFiles} PDF cần mật khẩu`);
        if (failedFiles > 0) parts.push(`${failedFiles} tệp lỗi`);
        const summaryMsg = `${parts.join(' · ')})${allBalOk && successFiles > 0 ? ' · Khớp 100% số dư ngân hàng!' : ''}`;

        return res.json({
            success: (successFiles + duplicateFiles) > 0,
            batch: batches[0] || null,
            batch_id: batches[0]?.id || null,
            batches,
            total_files: expanded.length,
            success_files: successFiles,
            duplicate_files: duplicateFiles,
            password_failed_files: pwdFailedFiles,
            failed_files: failedFiles,
            total_inserted: totalInserted,
            total_duplicates: totalDuplicates,
            total_credit: totalCredit,
            total_debit: totalDebit,
            total_fee_tax: totalFeeTax,
            all_balance_verified: allBalOk,
            unlocked_with_password: anyUnlocked,
            password_saved: Boolean(explicitPassword && savePdfPassword && anyUnlocked),
            results,
            message: summaryMsg
        });
    } catch (err) {
        if (err && (err.code === 'PDF_PASSWORD_REQUIRED' || err.code === 'PDF_PASSWORD_INCORRECT')) {
            return res.status(422).json({
                success: false,
                code: err.code,
                error: err.message
            });
        }
        console.error('[BankRecon POST /upload] Error:', err);
        res.status(400).json({ success: false, error: err.message });
    }
});

// Alias tường minh cho batch upload (tương thích mọi client)
router.post('/upload-batch', (req, res, next) => {
    req.url = '/upload';
    router.handle(req, res, next);
});

// Xóa mật khẩu PDF sổ phụ đã lưu (nếu người dùng muốn đổi mật khẩu mặc định)
router.delete('/pdf-password', async (req, res) => {
    try {
        await pool.query(`DELETE FROM system_settings WHERE setting_key = 'bank_pdf_password'`).catch(() => {});
        res.json({ success: true, message: '✅ Đã xóa mật khẩu mở sổ phụ PDF đã lưu!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 2. DASHBOARD TỔNG HỢP: SỔ PHỤ + SO KHỚP THU/HĐ VAT + ĐỐI CHIẾU CÔNG NỢ NCC 331
// =========================================================================
router.get('/dashboard', async (req, res) => {
    try {
        await bankRecon.ensureBankReconSchema(pool);
        const batchId = req.query.batch_id ? parseInt(req.query.batch_id, 10) : null;
        const dateFrom = String(req.query.date_from || '').trim();
        const dateTo = String(req.query.date_to || '').trim();
        const direction = String(req.query.direction || 'ALL').toUpperCase();
        const search = String(req.query.search || '').trim();

        const where = [];
        const params = [];
        if (batchId) { params.push(batchId); where.push(`bt.batch_id = $${params.length}`); }
        if (dateFrom) { params.push(dateFrom); where.push(`bt.tx_date >= $${params.length}::date`); }
        if (dateTo) { params.push(dateTo); where.push(`bt.tx_date <= $${params.length}::date`); }
        if (direction === 'IN' || direction === 'OUT') { params.push(direction); where.push(`bt.direction = $${params.length}`); }

        const [batchesRes, txRes, supRecon, savedPwdRes] = await Promise.all([
            pool.query(`SELECT * FROM bank_statement_batches ORDER BY created_at DESC, id DESC LIMIT 50`),
            pool.query(`
                SELECT bt.*,
                       o.order_code AS ord_code,
                       o.customer_name AS ord_customer_name,
                       o.total_amount AS ord_total_amount,
                       o.paid_amount AS ord_paid_amount,
                       o.status AS ord_status,
                       o.created_at AS ord_created_at,
                       inv.invoice_symbol AS inv_symbol,
                       inv.invoice_no AS inv_no,
                       inv.company_name AS inv_company_name,
                       inv.customer_name AS inv_customer_name,
                       inv.total_amount AS inv_total_amount,
                       inv.status AS inv_status,
                       inv.issued_at AS inv_issued_at,
                       sp.payment_code AS sp_code,
                       sp.amount AS sp_amount,
                       sp.created_at AS sp_date,
                       exp.invoice_symbol AS exp_symbol,
                       exp.invoice_no AS exp_no,
                       exp.vendor_name AS exp_vendor_name,
                       exp.total_amount AS exp_total_amount,
                       exp.has_unc AS exp_has_unc
                FROM bank_transactions bt
                LEFT JOIN orders o ON o.id = bt.matched_order_id
                LEFT JOIN invoices inv ON inv.id = bt.matched_invoice_id
                LEFT JOIN supplier_payments sp ON sp.id = bt.matched_supplier_payment_id
                LEFT JOIN expenses exp ON exp.id = bt.matched_expense_id
                ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                ORDER BY bt.tx_date DESC, bt.row_index ASC, bt.id DESC
                LIMIT 2000
            `, params),
            bankRecon.buildSupplierDebtReconciliation(pool, { batchId, dateFrom, dateTo }),
            pool.query(`SELECT setting_value FROM system_settings WHERE setting_key = 'bank_pdf_password' LIMIT 1`).catch(() => ({ rows: [] }))
        ]);
        const hasSavedPdfPassword = Boolean(savedPwdRes.rows?.[0]?.setting_value);

        const allTxs = (txRes.rows || []).map(r => {
            const amt = Math.round(parseFloat(r.amount) || 0);
            const ordTotal = Math.round(parseFloat(r.ord_total_amount) || 0);
            const ordPaid = Math.round(parseFloat(r.ord_paid_amount) || 0);
            const orderPaidGap = (r.direction === 'IN' && r.matched_order_id && ordTotal > 0 && (ordTotal - ordPaid) >= 1000 && !r.matched_cash_tx_id)
                ? Math.max(0, ordTotal - ordPaid)
                : 0;

            return {
                id: Number(r.id),
                batch_id: Number(r.batch_id),
                bank_name: r.bank_name || '',
                account_no: r.account_no || '',
                tx_date: fmtDateYmd(r.tx_date),
                tx_timestamp: r.tx_timestamp || '',
                tx_no: r.tx_no || '',
                direction: r.direction,
                amount: amt,
                fee_amount: Math.round(parseFloat(r.fee_amount) || 0),
                tax_amount: Math.round(parseFloat(r.tax_amount) || 0),
                balance_after: r.balance_after !== null && r.balance_after !== undefined ? Math.round(parseFloat(r.balance_after)) : null,
                balance_ok: r.balance_ok,
                remitter: r.remitter || '',
                remitter_account: r.remitter_account || '',
                remitter_bank: r.remitter_bank || '',
                details: r.details || '',
                category: r.category || 'UNCLASSIFIED',
                recon_status: r.recon_status || 'UNMATCHED',
                vat_status: r.vat_status || 'UNKNOWN',
                match_confidence: Number(r.match_confidence) || 0,
                match_reason: r.match_reason || '',
                is_manual_override: Boolean(r.is_manual_override),
                notes: r.notes || '',
                matched_supplier_id: r.matched_supplier_id ? Number(r.matched_supplier_id) : null,
                matched_supplier_name: r.matched_supplier_name || '',
                matched_supplier_payment_id: r.matched_supplier_payment_id ? Number(r.matched_supplier_payment_id) : null,
                sp_code: r.sp_code || '',
                sp_amount: Math.round(parseFloat(r.sp_amount) || 0),
                matched_expense_id: r.matched_expense_id ? Number(r.matched_expense_id) : null,
                exp_label: r.matched_expense_id ? `${r.exp_symbol || ''}#${r.exp_no || r.matched_expense_id}` : '',
                exp_vendor_name: r.exp_vendor_name || '',
                exp_total_amount: Math.round(parseFloat(r.exp_total_amount) || 0),
                exp_has_unc: Boolean(r.exp_has_unc),
                matched_order_id: r.matched_order_id ? Number(r.matched_order_id) : null,
                matched_order_code: r.ord_code || r.matched_order_code || '',
                ord_customer_name: r.ord_customer_name || '',
                ord_total_amount: ordTotal,
                ord_paid_amount: ordPaid,
                ord_status: r.ord_status || '',
                order_paid_gap: orderPaidGap,
                matched_invoice_id: r.matched_invoice_id ? Number(r.matched_invoice_id) : null,
                matched_invoice_no: r.inv_no ? `${r.inv_symbol || ''}#${r.inv_no}` : (r.matched_invoice_no || ''),
                inv_customer_name: r.inv_company_name || r.inv_customer_name || '',
                inv_total_amount: Math.round(parseFloat(r.inv_total_amount) || 0),
                inv_status: r.inv_status || '',
                inv_date: fmtDateYmd(r.inv_issued_at),
                matched_cash_tx_id: r.matched_cash_tx_id ? Number(r.matched_cash_tx_id) : null
            };
        });

        // Summary KPIs tính trên toàn bộ kỳ đang chọn (trước khi lọc từ khóa tìm kiếm)
        const summary = {
            total_tx_count: allTxs.length,
            total_in_count: 0,
            total_in_amount: 0,
            total_out_count: 0,
            total_out_amount: 0,
            total_fee_tax: 0,
            in_invoiced_count: 0,
            in_invoiced_amount: 0,
            in_missing_vat_count: 0,
            in_missing_vat_amount: 0,
            in_deposit_count: 0,
            in_deposit_amount: 0,
            in_non_revenue_count: 0,
            in_non_revenue_amount: 0,
            in_order_paid_gap_count: 0,
            in_order_paid_gap_amount: 0,
            out_supplier_matched_count: 0,
            out_supplier_matched_amount: 0,
            out_supplier_missing_erp_count: 0,
            out_supplier_missing_erp_amount: 0,
            out_opex_count: 0,
            out_opex_amount: 0,
            out_internal_count: 0,
            out_internal_amount: 0
        };

        for (const t of allTxs) {
            summary.total_fee_tax += t.fee_amount + t.tax_amount;
            if (t.direction === 'IN') {
                summary.total_in_count++;
                summary.total_in_amount += t.amount;
                if (t.vat_status === 'INVOICED_OK') {
                    summary.in_invoiced_count++;
                    summary.in_invoiced_amount += t.amount;
                } else if (t.vat_status === 'MISSING_INVOICE') {
                    summary.in_missing_vat_count++;
                    summary.in_missing_vat_amount += t.amount;
                } else if (t.vat_status === 'DEPOSIT_NO_INVOICE') {
                    summary.in_deposit_count++;
                    summary.in_deposit_amount += t.amount;
                } else if (t.vat_status === 'NON_REVENUE') {
                    summary.in_non_revenue_count++;
                    summary.in_non_revenue_amount += t.amount;
                }
                if (t.order_paid_gap > 0) {
                    summary.in_order_paid_gap_count++;
                    summary.in_order_paid_gap_amount += Math.min(t.amount, t.order_paid_gap);
                }
            } else {
                summary.total_out_count++;
                summary.total_out_amount += t.amount;
                if (t.category === 'SUPPLIER_PAYMENT') {
                    if (t.matched_supplier_payment_id) {
                        summary.out_supplier_matched_count++;
                        summary.out_supplier_matched_amount += t.amount;
                    } else {
                        summary.out_supplier_missing_erp_count++;
                        summary.out_supplier_missing_erp_amount += t.amount;
                    }
                } else if (t.category === 'INTERNAL_TRANSFER' || t.category === 'TAX_LOAN_PAYROLL') {
                    summary.out_internal_count++;
                    summary.out_internal_amount += t.amount;
                } else {
                    summary.out_opex_count++;
                    summary.out_opex_amount += t.amount;
                }
            }
        }

        let filteredTxs = allTxs;
        if (search) {
            const kw = bankParser.normVn(search);
            filteredTxs = allTxs.filter(t =>
                bankParser.normVn(`${t.tx_no} ${t.remitter} ${t.remitter_account} ${t.details} ${t.matched_order_code} ${t.ord_customer_name} ${t.matched_invoice_no} ${t.matched_supplier_name} ${t.exp_vendor_name} ${t.amount}`).includes(kw)
            );
        }

        const [cfoReport, aiInvReport] = await Promise.all([
            bankRecon.buildOwnerAndFiveStreamReport(pool, allTxs),
            bankRecon.analyzeIncomingInvoiceMatches(pool, allTxs)
        ]);

        const enrichedFilteredTxs = filteredTxs.map(t => ({
            ...t,
            ai_invoice: aiInvReport.by_tx_id[t.id] || null
        }));

        res.json({
            success: true,
            data: {
                has_saved_pdf_password: hasSavedPdfPassword,
                batches: batchesRes.rows || [],
                summary,
                five_streams: cfoReport.five_streams,
                owner_ledger: cfoReport.owner_ledger,
                unregistered_suppliers: cfoReport.unregistered_suppliers,
                counterparty_rules: cfoReport.counterparty_rules,
                ai_invoice_analysis: aiInvReport.summary,
                transactions: enrichedFilteredTxs,
                supplier_reconciliation: supRecon
            }
        });
    } catch (err) {
        console.error('[BankRecon GET /dashboard] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 3. QUÉT & SO KHỚP LẠI AI
// =========================================================================
router.post('/rescan', async (req, res) => {
    try {
        await bankRecon.ensureBankReconSchema(pool);
        const b = req.body || {};
        const result = await bankRecon.runAutoReconciliation(pool, {
            batchId: b.batch_id ? parseInt(b.batch_id, 10) : null,
            forceRescan: Boolean(b.force_rescan)
        });
        res.json({
            success: true,
            data: result,
            message: `🤖 Đã quét so khớp ${result.scanned} giao dịch ngân hàng (Khớp thu: ${result.matched_in} · Chưa xuất HĐ VAT: ${result.missing_vat_in} · Chi NCC thiếu phiếu ERP: ${result.missing_erp_out})!`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 4. TRA CỨU NHANH ĐƠN HÀNG / HÓA ĐƠN BÁN RA / NCC / HĐ ĐẦU VÀO ĐỂ GHÉP TAY
// =========================================================================
router.get('/lookup', async (req, res) => {
    try {
        const type = String(req.query.type || 'ORDER').toUpperCase();
        const q = String(req.query.q || '').trim();
        const amount = parseInt(req.query.amount || '0', 10) || 0;
        const like = `%${q}%`;

        if (type === 'ORDER') {
            const r = await pool.query(`
                SELECT id, order_code, customer_name, total_amount, paid_amount, status, created_at
                FROM orders
                WHERE UPPER(COALESCE(status, '')) NOT IN ('CANCELLED', 'ĐÃ HỦY', 'HỦY')
                  AND ($1 = '' OR order_code ILIKE $2 OR customer_name ILIKE $2 OR recipient_name ILIKE $2 OR customer_phone ILIKE $2)
                ORDER BY
                  CASE WHEN $3 > 0 AND ABS(COALESCE(total_amount, 0) - $3) <= 5000 THEN 0 ELSE 1 END,
                  created_at DESC
                LIMIT 40
            `, [q, like, amount]);
            return res.json({ success: true, items: r.rows });
        }

        if (type === 'INVOICE') {
            const r = await pool.query(`
                SELECT id, invoice_symbol, invoice_no, company_name, customer_name, tax_code, total_amount, vat_amount, status, issued_at, ref_id
                FROM invoices
                WHERE UPPER(COALESCE(status, '')) IN ('ISSUED', 'ĐÃ PHÁT HÀNH', 'DA PHAT HANH', 'SIGNED')
                  AND ($1 = '' OR invoice_no ILIKE $2 OR company_name ILIKE $2 OR customer_name ILIKE $2 OR tax_code ILIKE $2 OR ref_id ILIKE $2)
                ORDER BY
                  CASE WHEN $3 > 0 AND ABS(COALESCE(total_amount, 0) - $3) <= 5000 THEN 0 ELSE 1 END,
                  COALESCE(issued_at, created_at) DESC
                LIMIT 40
            `, [q, like, amount]);
            return res.json({ success: true, items: r.rows });
        }

        if (type === 'SUPPLIER') {
            const r = await pool.query(`
                SELECT id, supplier_code, name, tax_code, phone, opening_debt
                FROM suppliers
                WHERE ($1 = '' OR name ILIKE $2 OR tax_code ILIKE $2 OR supplier_code ILIKE $2)
                ORDER BY name ASC
                LIMIT 50
            `, [q, like]);
            return res.json({ success: true, items: r.rows });
        }

        if (type === 'EXPENSE') {
            const r = await pool.query(`
                SELECT id, expense_date, invoice_symbol, invoice_no, vendor_name, vendor_tax_code, total_amount, has_unc, unc_ref
                FROM expenses
                WHERE has_invoice = true
                  AND ($1 = '' OR invoice_no ILIKE $2 OR vendor_name ILIKE $2 OR vendor_tax_code ILIKE $2)
                ORDER BY
                  CASE WHEN $3 > 0 AND ABS(COALESCE(total_amount, 0) - $3) <= 5000 THEN 0 ELSE 1 END,
                  expense_date DESC
                LIMIT 40
            `, [q, like, amount]);
            return res.json({ success: true, items: r.rows });
        }

        res.json({ success: true, items: [] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Helper: Ghi nhận 1 giao dịch ngân hàng OUT thành Phiếu Chi NCC (supplier_payments) + Sổ Quỹ (cash_transactions) không trùng lặp
async function recordSupplierPaymentFromBankTx(db, tx, supplierId, expenseId, actor) {
    const sid = parseInt(supplierId || tx.matched_supplier_id, 10);
    if (!sid) throw new Error('Vui lòng chọn Nhà Cung Cấp trước khi lập phiếu chi!');

    const supRes = await db.query(`SELECT id, name FROM suppliers WHERE id = $1`, [sid]);
    if (!supRes.rows.length) throw new Error('Không tìm thấy Nhà Cung Cấp đã chọn!');
    const sup = supRes.rows[0];

    const amt = Math.round(parseFloat(tx.amount) || 0);
    const txDate = fmtDateYmd(tx.tx_date) || new Date().toISOString().slice(0, 10);
    const payCode = `UNC-${String(tx.tx_no || tx.id).replace(/[^A-Z0-9]/gi, '').slice(-16).toUpperCase()}`;

    // Chống tạo trùng nếu đã tồn tại payment_code này
    let spRow = null;
    const existSp = await db.query(`SELECT * FROM supplier_payments WHERE payment_code = $1 LIMIT 1`, [payCode]);
    if (existSp.rows.length > 0) {
        spRow = existSp.rows[0];
    } else {
        const noteText = `[So khớp Sổ phụ ${tx.bank_name || 'NH'} · ${tx.tx_no}] ${tx.details || ''}`.trim().slice(0, 500);
        const insSp = await db.query(`
            INSERT INTO supplier_payments (
                payment_code, supplier_id, supplier_name, amount, payment_method,
                bank_account, bank_name, account_holder, note, status, created_at, updated_at
            ) VALUES (
                $1, $2, $3, $4, 'Chuyển Khoản (UNC)',
                $5, $6, $3, $7, 'Đã Thanh Toán', $8::timestamp, NOW()
            ) RETURNING *
        `, [payCode, sup.id, sup.name, amt, tx.account_no || '', tx.bank_name || 'Techcombank', noteText, `${txDate} 12:00:00`]);
        spRow = insSp.rows[0];
    }

    // Đồng bộ Sổ Quỹ (cash_transactions) chống trùng theo code
    let cashId = null;
    const existCt = await db.query(`SELECT id FROM cash_transactions WHERE code = $1 LIMIT 1`, [payCode]);
    if (existCt.rows.length > 0) {
        cashId = Number(existCt.rows[0].id);
    } else {
        const insCt = await db.query(`
            INSERT INTO cash_transactions (
                code, type, target_name, amount, payment_method, category,
                tax_status, source_fund, cost_type, notes, created_at
            ) VALUES (
                $1, 'CHI', $2, $3, 'Chuyển Khoản (UNC)', 'Thanh toán Nhà Cung Cấp',
                'CO_HOA_DON', 'TK_CONG_TY', 'COGS', $4, $5::timestamp
            ) RETURNING id
        `, [payCode, sup.name, amt, `[Sổ phụ ${tx.tx_no}] ${tx.details || ''}`.slice(0, 500), `${txDate} 12:00:00`]);
        cashId = Number(insCt.rows[0].id);
    }

    // Nếu có Hóa đơn đầu vào khớp -> đánh dấu đã có UNC
    const targetExpId = parseInt(expenseId || tx.matched_expense_id || 0, 10) || null;
    if (targetExpId) {
        await db.query(`
            UPDATE expenses
            SET has_unc = true,
                unc_ref = CASE WHEN COALESCE(unc_ref, '') = '' THEN $1 ELSE unc_ref END
            WHERE id = $2
        `, [`${tx.tx_no} (${txDate})`, targetExpId]).catch(() => {});
    }

    await db.query(`
        UPDATE bank_transactions
        SET category = 'SUPPLIER_PAYMENT',
            recon_status = 'MATCHED',
            matched_supplier_id = $1,
            matched_supplier_name = $2,
            matched_supplier_payment_id = $3,
            matched_expense_id = COALESCE($4, matched_expense_id),
            matched_cash_tx_id = COALESCE($5, matched_cash_tx_id),
            match_confidence = 100,
            match_reason = $6,
            is_manual_override = true,
            matched_by = $7,
            matched_at = NOW()
        WHERE id = $8
    `, [
        sup.id, sup.name, Number(spRow.id), targetExpId, cashId,
        `Đã đồng bộ Phiếu Chi NCC ${payCode} & Sổ Quỹ`, actor, tx.id
    ]);

    return { payment_code: payCode, supplier_payment_id: Number(spRow.id), cash_tx_id: cashId, supplier_name: sup.name, amount: amt };
}

// =========================================================================
// 5. THAO TÁC 1 CHẠM TRÊN TỪNG GIAO DỊCH SỔ PHỤ
// =========================================================================
router.post('/tx/:id/action', async (req, res) => {
    try {
        await bankRecon.ensureBankReconSchema(pool);
        const txId = parseInt(req.params.id, 10);
        const txRes = await pool.query(`SELECT * FROM bank_transactions WHERE id = $1`, [txId]);
        if (!txRes.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy dòng giao dịch sao kê!' });

        const tx = txRes.rows[0];
        const b = req.body || {};
        const action = String(b.action || '').toUpperCase();
        const actor = req.user?.full_name || req.user?.username || 'KeToan';

        // 5A. Ghép giao dịch THU vào Đơn Hàng và/hoặc Hóa Đơn bán ra VAT
        if (action === 'LINK_IN' || action === 'LINK_IN_MANUAL') {
            const orderId = b.order_id ? parseInt(b.order_id, 10) : (b.clear_order ? null : tx.matched_order_id);
            const invoiceId = b.invoice_id ? parseInt(b.invoice_id, 10) : (b.clear_invoice ? null : tx.matched_invoice_id);

            let orderCode = '';
            let ordRow = null;
            if (orderId) {
                const oR = await pool.query(`SELECT id, order_code, status, total_amount FROM orders WHERE id = $1`, [orderId]);
                ordRow = oR.rows[0] || null;
                orderCode = ordRow ? ordRow.order_code : '';
            }

            let invNoLabel = '';
            if (invoiceId) {
                const iR = await pool.query(`SELECT id, invoice_symbol, invoice_no FROM invoices WHERE id = $1`, [invoiceId]);
                if (iR.rows.length) invNoLabel = `${iR.rows[0].invoice_symbol || ''}#${iR.rows[0].invoice_no || iR.rows[0].id}`;
            }

            // Nếu có cả Đơn hàng & Hóa đơn -> đồng bộ luôn bảng order_invoice_links để Báo cáo Thuế nhận diện!
            if (orderId && invoiceId) {
                await pool.query(`
                    INSERT INTO order_invoice_links (order_id, order_code, invoice_id, allocated_amount, match_method, notes, linked_by)
                    VALUES ($1, $2, $3, $4, 'BANK_RECON', $5, $6)
                    ON CONFLICT DO NOTHING
                `, [orderId, orderCode, invoiceId, Math.round(parseFloat(tx.amount) || 0), `Khớp qua sổ phụ ${tx.tx_no}`, actor]).catch(() => {});
            }

            const vatStatus = invoiceId
                ? 'INVOICED_OK'
                : (tx.category === 'CUSTOMER_DEPOSIT' ? 'DEPOSIT_NO_INVOICE' : 'MISSING_INVOICE');
            const reconStatus = (invoiceId || orderId) ? 'MATCHED' : 'UNMATCHED';

            await pool.query(`
                UPDATE bank_transactions
                SET category = 'SALES_ORDER',
                    recon_status = $1,
                    vat_status = $2,
                    matched_order_id = $3,
                    matched_order_code = $4,
                    matched_invoice_id = $5,
                    matched_invoice_no = $6,
                    match_confidence = 100,
                    match_reason = $7,
                    notes = COALESCE($8, notes),
                    is_manual_override = true,
                    matched_by = $9,
                    matched_at = NOW()
                WHERE id = $10
            `, [
                reconStatus, vatStatus, orderId || null, orderCode, invoiceId || null, invNoLabel,
                `Kế toán đã xác nhận liên kết${orderCode ? ` · Đơn ${orderCode}` : ''}${invNoLabel ? ` · HĐ ${invNoLabel}` : ' · ⚠️ Chưa có HĐ VAT'}`,
                b.notes !== undefined ? String(b.notes) : null, actor, txId
            ]);

            return res.json({ success: true, message: `✅ Đã cập nhật liên kết cho bút toán ${tx.tx_no}!` });
        }

        // 5B. Cập nhật tiền ĐÃ THU từ sao kê vào Đơn hàng (`orders.paid_amount`) + lập Phiếu Thu Sổ Quỹ chống trùng
        if (action === 'SYNC_ORDER_PAID') {
            const orderId = parseInt(b.order_id || tx.matched_order_id, 10);
            if (!orderId) return res.status(400).json({ success: false, error: 'Bút toán này chưa gắn Đơn hàng để cập nhật đã thu!' });

            const oRes = await pool.query(`SELECT id, order_code, customer_id, customer_name, total_amount, paid_amount FROM orders WHERE id = $1`, [orderId]);
            if (!oRes.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy đơn hàng!' });
            const ord = oRes.rows[0];

            const ptCode = `PT-NH-${String(tx.tx_no || tx.id).replace(/[^A-Z0-9]/gi, '').slice(-14).toUpperCase()}`;
            const existCt = await pool.query(`SELECT id FROM cash_transactions WHERE code = $1 LIMIT 1`, [ptCode]);
            if (existCt.rows.length > 0) {
                await pool.query(`UPDATE bank_transactions SET matched_cash_tx_id = $1 WHERE id = $2`, [existCt.rows[0].id, txId]);
                return res.json({ success: true, message: `ℹ️ Bút toán ${tx.tx_no} đã được đồng bộ thu vào đơn ${ord.order_code} trước đó (${ptCode}).` });
            }

            const txAmt = Math.round(parseFloat(tx.amount) || 0);
            const txDate = fmtDateYmd(tx.tx_date) || new Date().toISOString().slice(0, 10);
            const curPaid = Math.round(parseFloat(ord.paid_amount) || 0);
            const totalAmt = Math.round(parseFloat(ord.total_amount) || 0);
            const addAmt = Math.min(txAmt, Math.max(0, totalAmt - curPaid)) || txAmt;
            const newPaid = curPaid + addAmt;

            await pool.query(`UPDATE orders SET paid_amount = $1 WHERE id = $2`, [newPaid, ord.id]);
            const insCt = await pool.query(`
                INSERT INTO cash_transactions (
                    code, type, target_name, amount, payment_method, category,
                    tax_status, source_fund, order_id, order_code, customer_id, notes, created_at
                ) VALUES (
                    $1, 'THU', $2, $3, 'Chuyển Khoản', 'Thu tiền bán hàng',
                    'CO_HOA_DON', 'TK_CONG_TY', $4, $5, $6, $7, $8::timestamp
                ) RETURNING id
            `, [
                ptCode, ord.customer_name || tx.remitter || 'Khách hàng', addAmt,
                ord.id, ord.order_code, ord.customer_id || null,
                `[So khớp Sổ phụ ${tx.tx_no}] ${tx.details || ''}`.slice(0, 500),
                `${txDate} 12:00:00`
            ]);

            if (ord.customer_id) {
                await customerDebt.syncCustomerBalance(pool, ord.customer_id).catch(() => {});
            }

            await pool.query(`UPDATE bank_transactions SET matched_cash_tx_id = $1, matched_order_id = $2, matched_order_code = $3 WHERE id = $4`, [
                insCt.rows[0].id, ord.id, ord.order_code, txId
            ]);

            return res.json({
                success: true,
                message: `✅ Đã bổ sung +${addAmt.toLocaleString('vi-VN')} đ vào Đã Thu của đơn ${ord.order_code} (Tổng đã thu: ${newPaid.toLocaleString('vi-VN')} đ) & ghi Sổ Quỹ ${ptCode}!`
            });
        }

        // 5C. Lập Nháp Hóa Đơn Điện Tử Bán Ra (PENDING_DRAFT) từ giao dịch Thu tiền chưa xuất HĐ!
        if (action === 'CREATE_DRAFT_INVOICE') {
            if (tx.direction !== 'IN') return res.status(400).json({ success: false, error: 'Chỉ lập hóa đơn bán ra cho giao dịch THU VÀO!' });
            const vatRate = [0, 5, 8, 10].includes(parseInt(b.vat_rate, 10)) ? parseInt(b.vat_rate, 10) : 10;
            let totalAmt = Math.round(parseFloat(tx.amount) || 0);
            let custName = tx.remitter || 'Khách lẻ chuyển khoản';
            let companyName = custName;
            let taxCode = '';
            let address = '';
            let vatEmail = '';
            let refType = 'MANUAL';
            let refId = `BANK-${tx.tx_no}`;
            let itemsSnapshot = [];

            if (tx.matched_order_id) {
                const oRes = await pool.query(`
                    SELECT o.*, c.vat_company, c.vat_taxcode, c.vat_address, c.vat_email
                    FROM orders o
                    LEFT JOIN customers c ON c.id = o.customer_id
                    WHERE o.id = $1
                `, [tx.matched_order_id]);
                if (oRes.rows.length) {
                    const ord = oRes.rows[0];
                    refType = 'ORDER';
                    refId = ord.order_code;
                    custName = ord.customer_name || custName;
                    companyName = ord.vat_company || ord.customer_name || companyName;
                    taxCode = ord.vat_taxcode || '';
                    address = ord.vat_address || ord.customer_address || '';
                    vatEmail = ord.vat_email || '';
                    totalAmt = Math.round(parseFloat(ord.total_amount) || totalAmt);

                    const oiRes = await pool.query(`SELECT product_id, product_name, unit, quantity, price, total FROM order_items WHERE order_id = $1`, [ord.id]).catch(() => ({ rows: [] }));
                    itemsSnapshot = (oiRes.rows || []).map(it => {
                        const t = Math.round(parseFloat(it.total) || ((parseFloat(it.quantity) || 1) * (parseFloat(it.price) || 0)));
                        const pre = Math.round(t / (1 + vatRate / 100));
                        return {
                            product_id: it.product_id || null,
                            commercial_name: it.product_name || 'Thiết bị điện mặt trời',
                            accounting_name: it.product_name || 'Thiết bị điện mặt trời',
                            unit: it.unit || 'Cái',
                            quantity: parseFloat(it.quantity) || 1,
                            unit_price: Math.round(pre / Math.max(1, parseFloat(it.quantity) || 1)),
                            vat_rate: vatRate,
                            vat_amount: t - pre,
                            total_amount: t
                        };
                    });
                }
            }

            const amountBeforeTax = Math.round(totalAmt / (1 + vatRate / 100));
            const vatAmount = totalAmt - amountBeforeTax;
            if (!itemsSnapshot.length) {
                itemsSnapshot = [{
                    product_id: null,
                    commercial_name: `Hàng hóa / Thiết bị năng lượng mặt trời (${tx.details ? tx.details.slice(0, 80) : tx.tx_no})`,
                    accounting_name: 'Thiết bị điện năng lượng mặt trời',
                    unit: 'Lô',
                    quantity: 1,
                    unit_price: amountBeforeTax,
                    vat_rate: vatRate,
                    vat_amount: vatAmount,
                    total_amount: totalAmt
                }];
            }

            const draftCode = `DRAFT-NH-${String(tx.tx_no || tx.id).slice(-10)}`;
            const insInv = await pool.query(`
                INSERT INTO invoices (
                    ref_type, ref_id, customer_name, tax_code, company_name, company_address, vat_email,
                    total_amount, amount_before_tax, vat_rate, vat_amount,
                    draft_code, status, provider, items_snapshot, notes
                ) VALUES (
                    $1, $2, $3, $4, $5, $6, $7,
                    $8, $9, $10, $11,
                    $12, 'PENDING_DRAFT', 'VinInvoice', $13::jsonb, $14
                ) RETURNING id, draft_code
            `, [
                refType, refId, custName, taxCode, companyName, address, vatEmail,
                totalAmt, amountBeforeTax, vatRate, vatAmount,
                draftCode, JSON.stringify(itemsSnapshot),
                `Lập nháp từ So khớp Sổ phụ ${tx.tx_no} (${fmtDateYmd(tx.tx_date)}) bởi ${actor}`
            ]);

            const createdInv = insInv.rows[0];
            await pool.query(`
                UPDATE bank_transactions
                SET matched_invoice_id = $1,
                    matched_invoice_no = $2,
                    notes = $3
                WHERE id = $4
            `, [createdInv.id, `NHÁP ${createdInv.draft_code}`, `Đã lập nháp HĐĐT bán ra ${createdInv.draft_code} — vào mục Hóa Đơn Điện Tử Bán Hàng để ký phát hành!`, txId]);

            return res.json({
                success: true,
                invoice_id: createdInv.id,
                draft_code: createdInv.draft_code,
                message: `✅ Đã tạo Hóa đơn nháp ${createdInv.draft_code} (${totalAmt.toLocaleString('vi-VN')} đ) trong Quản Lý Hóa Đơn Điện Tử Bán Hàng để kế toán kiểm tra & ký phát hành!`
            });
        }

        // 5D. Ghi nhận Thanh toán NCC (supplier_payments + cash_transactions + expenses.has_unc) từ dòng Chi sao kê
        if (action === 'RECORD_SUPPLIER_PAYMENT') {
            if (tx.direction !== 'OUT') return res.status(400).json({ success: false, error: 'Chỉ ghi nhận thanh toán NCC cho giao dịch CHI RA!' });
            const recorded = await recordSupplierPaymentFromBankTx(pool, tx, b.supplier_id, b.expense_id, actor);
            if (b.remember_account && tx.remitter_account) {
                await bankRecon.saveCounterpartyRule(pool, {
                    account_number: tx.remitter_account,
                    account_name: tx.remitter || '',
                    role_type: 'SUPPLIER_331',
                    linked_entity_id: parseInt(b.supplier_id || tx.matched_supplier_id, 10),
                    linked_entity_name: recorded.supplier_name,
                    notes: 'Tự động lưu khi lập Phiếu Chi NCC từ sao kê',
                    created_by: actor
                }).catch(() => {});
            }
            return res.json({
                success: true,
                data: recorded,
                message: `✅ Đã lập Phiếu Chi NCC ${recorded.payment_code} (${recorded.amount.toLocaleString('vi-VN')} đ cho ${recorded.supplier_name}) & đồng bộ Sổ Quỹ + Công nợ 331!`
            });
        }

        // 5E. Ghép tay giao dịch CHI vào NCC / Phiếu Chi NCC đã có / Hóa đơn đầu vào (gắn UNC)
        if (action === 'LINK_OUT_SUPPLIER') {
            const supId = b.supplier_id ? parseInt(b.supplier_id, 10) : tx.matched_supplier_id;
            const expId = b.expense_id ? parseInt(b.expense_id, 10) : tx.matched_expense_id;
            const spId = b.supplier_payment_id ? parseInt(b.supplier_payment_id, 10) : tx.matched_supplier_payment_id;
            let supName = tx.matched_supplier_name || '';
            if (supId) {
                const sR = await pool.query(`SELECT name FROM suppliers WHERE id = $1`, [supId]);
                if (sR.rows.length) supName = sR.rows[0].name;
            }
            if (b.remember_account && tx.remitter_account && supId) {
                await bankRecon.saveCounterpartyRule(pool, {
                    account_number: tx.remitter_account,
                    account_name: tx.remitter || '',
                    role_type: 'SUPPLIER_331',
                    linked_entity_id: supId,
                    linked_entity_name: supName,
                    notes: 'Lưu STK NCC từ modal ghép tay',
                    created_by: actor
                }).catch(() => {});
            }
            if (expId) {
                await pool.query(`
                    UPDATE expenses
                    SET has_unc = true,
                        unc_ref = CASE WHEN COALESCE(unc_ref, '') = '' THEN $1 ELSE unc_ref END
                    WHERE id = $2
                `, [`${tx.tx_no} (${fmtDateYmd(tx.tx_date)})`, expId]).catch(() => {});
            }
            const cat = supId ? 'SUPPLIER_PAYMENT' : (expId ? 'OPEX_EXPENSE' : tx.category);
            const rStatus = (spId || expId) ? 'MATCHED' : 'SUGGESTED';
            await pool.query(`
                UPDATE bank_transactions
                SET category = $1, recon_status = $2,
                    matched_supplier_id = $3, matched_supplier_name = $4,
                    matched_supplier_payment_id = $5, matched_expense_id = $6,
                    match_confidence = 100, is_manual_override = true,
                    match_reason = $7, matched_by = $8, matched_at = NOW()
                WHERE id = $9
            `, [cat, rStatus, supId || null, supName, spId || null, expId || null, `Kế toán đã gắn ${supName || 'chứng từ chi'}`, actor, txId]);

            return res.json({ success: true, message: `✅ Đã cập nhật liên kết dòng chi ${tx.tx_no}!` });
        }

        // 5F. Phân loại nhanh (Không phải doanh thu / Cọc tạm ứng / Chuyển khoản nội bộ / OPEX)
        if (action === 'MARK_CATEGORY') {
            const nextCat = String(b.category || tx.category || 'UNCLASSIFIED').toUpperCase();
            let nextVat = b.vat_status ? String(b.vat_status).toUpperCase() : tx.vat_status;
            let nextRecon = b.recon_status ? String(b.recon_status).toUpperCase() : tx.recon_status;

            if (nextCat === 'INTERNAL_IN' || nextCat === 'BANK_INTEREST' || nextCat === 'REFUND_IN' || nextCat === 'OTHER_IN') {
                nextVat = 'NON_REVENUE';
                nextRecon = 'IGNORED_INTERNAL';
            } else if (nextCat === 'OWNER_CAPITAL_IN' || nextCat === 'OWNER_DRAW_OUT') {
                nextVat = 'NON_REVENUE';
                nextRecon = 'MATCHED';
            } else if (nextCat === 'CUSTOMER_DEPOSIT') {
                nextVat = 'DEPOSIT_NO_INVOICE';
                nextRecon = 'MATCHED';
            } else if (nextCat === 'INTERNAL_TRANSFER' || nextCat === 'BANK_FEE' || nextCat === 'TAX_LOAN_PAYROLL' || nextCat === 'OPEX_CARD_ADS') {
                nextVat = 'N_A';
                nextRecon = 'IGNORED_INTERNAL';
            }

            await pool.query(`
                UPDATE bank_transactions
                SET category = $1, vat_status = $2, recon_status = $3,
                    notes = COALESCE($4, notes),
                    match_reason = $5,
                    is_manual_override = true,
                    matched_by = $6,
                    matched_at = NOW()
                WHERE id = $7
            `, [nextCat, nextVat, nextRecon, b.notes !== undefined ? String(b.notes) : null, b.reason || `Phân loại thủ công: ${nextCat}`, actor, txId]);

            return res.json({ success: true, message: `✅ Đã phân loại bút toán ${tx.tx_no} → ${nextCat}!` });
        }

        return res.status(400).json({ success: false, error: 'Thao tác không hợp lệ!' });
    } catch (err) {
        console.error('[BankRecon POST /tx/:id/action] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 6. ĐỒNG BỘ HÀNG LOẠT PHIẾU CHI NCC CÒN THIẾU TỪ SAO KÊ -> ERP (1 CHẠM)
// =========================================================================
router.post('/bulk-sync-supplier-payments', async (req, res) => {
    try {
        await bankRecon.ensureBankReconSchema(pool);
        const b = req.body || {};
        const actor = req.user?.full_name || req.user?.username || 'KeToan';

        const where = [`direction = 'OUT'`, `category = 'SUPPLIER_PAYMENT'`, `matched_supplier_id IS NOT NULL`, `matched_supplier_payment_id IS NULL`];
        const params = [];
        if (b.supplier_id) {
            params.push(parseInt(b.supplier_id, 10));
            where.push(`matched_supplier_id = $${params.length}`);
        }
        if (Array.isArray(b.tx_ids) && b.tx_ids.length > 0) {
            const ids = b.tx_ids.map(x => parseInt(x, 10)).filter(n => Number.isFinite(n) && n > 0);
            if (ids.length) {
                params.push(ids);
                where.push(`id = ANY($${params.length}::int[])`);
            }
        }
        if (b.batch_id) {
            params.push(parseInt(b.batch_id, 10));
            where.push(`batch_id = $${params.length}`);
        }

        const r = await pool.query(`SELECT * FROM bank_transactions WHERE ${where.join(' AND ')} ORDER BY tx_date ASC, id ASC`, params);
        let syncedCount = 0;
        let syncedTotal = 0;
        for (const tx of (r.rows || [])) {
            const rec = await recordSupplierPaymentFromBankTx(pool, tx, tx.matched_supplier_id, tx.matched_expense_id, actor);
            syncedCount++;
            syncedTotal += rec.amount;
        }

        res.json({
            success: true,
            synced_count: syncedCount,
            synced_total: syncedTotal,
            message: syncedCount > 0
                ? `✅ Đã đồng bộ ${syncedCount} khoản chuyển khoản NCC (tổng ${syncedTotal.toLocaleString('vi-VN')} đ) thành Phiếu Chi NCC & Sổ Quỹ!`
                : 'ℹ️ Không còn khoản chi NCC nào bị thiếu phiếu chi ERP.'
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 7. DUYỆT HÀNG LOẠT GỢI Ý THU VÀO TIN CẬY CAO (>= 90%)
// =========================================================================
router.post('/bulk-approve-in', async (req, res) => {
    try {
        await bankRecon.ensureBankReconSchema(pool);
        const b = req.body || {};
        const minConf = Math.max(80, parseInt(b.min_confidence || '90', 10));
        const actor = req.user?.full_name || req.user?.username || 'KeToan';

        const where = [`direction = 'IN'`, `recon_status = 'SUGGESTED'`, `match_confidence >= $1`, `(matched_order_id IS NOT NULL OR matched_invoice_id IS NOT NULL)`];
        const params = [minConf];
        if (b.batch_id) {
            params.push(parseInt(b.batch_id, 10));
            where.push(`batch_id = $${params.length}`);
        }

        const r = await pool.query(`SELECT * FROM bank_transactions WHERE ${where.join(' AND ')}`, params);
        let approved = 0;
        for (const tx of (r.rows || [])) {
            if (tx.matched_order_id && tx.matched_invoice_id) {
                await pool.query(`
                    INSERT INTO order_invoice_links (order_id, order_code, invoice_id, allocated_amount, match_method, notes, linked_by)
                    VALUES ($1, $2, $3, $4, 'BANK_RECON_AI', $5, $6)
                    ON CONFLICT DO NOTHING
                `, [tx.matched_order_id, tx.matched_order_code || '', tx.matched_invoice_id, Math.round(parseFloat(tx.amount) || 0), `Tự duyệt từ sổ phụ ${tx.tx_no}`, actor]).catch(() => {});
            }
            await pool.query(`
                UPDATE bank_transactions
                SET recon_status = 'MATCHED', is_manual_override = true, matched_by = $1, matched_at = NOW()
                WHERE id = $2
            `, [actor, tx.id]);
            approved++;
        }

        res.json({
            success: true,
            approved_count: approved,
            message: approved > 0
                ? `✅ Đã duyệt chốt ${approved} giao dịch thu vào tin cậy ≥ ${minConf}%!`
                : `ℹ️ Không có giao dịch thu gợi ý nào đạt độ tin cậy ≥ ${minConf}%.`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 8. XÓA 1 ĐỢT SỔ PHỤ ĐÃ TẢI
// =========================================================================
router.delete('/batch/:id', async (req, res) => {
    try {
        await bankRecon.ensureBankReconSchema(pool);
        const batchId = parseInt(req.params.id, 10);
        const del = await pool.query(`DELETE FROM bank_statement_batches WHERE id = $1 RETURNING batch_code, file_name`, [batchId]);
        if (!del.rows.length) return res.status(404).json({ success: false, error: 'Không tìm thấy sổ phụ cần xóa!' });
        res.json({ success: true, message: `🗑️ Đã xóa đợt sổ phụ ${del.rows[0].file_name || del.rows[0].batch_code}!` });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 8B. QUẢN LÝ BỘ NHỚ STK ĐỐI ỨNG (NHẬN DIỆN TỰ ĐỘNG 100% CHỦ DN / NCC / THUẾ CHO CÁC THÁNG SAU)
// =========================================================================
router.post('/counterparty-rules', async (req, res) => {
    try {
        await bankRecon.ensureBankReconSchema(pool);
        const b = req.body || {};
        const actor = req.user?.full_name || req.user?.username || 'KeToan';
        const saved = await bankRecon.saveCounterpartyRule(pool, {
            account_number: b.account_number,
            account_name: b.account_name,
            role_type: b.role_type,
            linked_entity_id: b.linked_entity_id,
            linked_entity_name: b.linked_entity_name,
            notes: b.notes,
            created_by: actor
        });
        // Tự động áp dụng ngay quy tắc STK vừa lưu cho các giao dịch chưa khóa tay
        const recon = await bankRecon.runAutoReconciliation(pool, { forceRescan: false });
        res.json({
            success: true,
            rule: saved,
            recon,
            message: `✅ Đã ghi nhớ STK ${saved.account_number} (${saved.role_type} · ${saved.linked_entity_name || saved.account_name}) và tự áp dụng cho toàn bộ sao kê!`
        });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.delete('/counterparty-rules/:id', async (req, res) => {
    try {
        await bankRecon.ensureBankReconSchema(pool);
        await pool.query(`DELETE FROM bank_counterparty_rules WHERE id = $1`, [parseInt(req.params.id, 10)]);
        res.json({ success: true, message: '🗑️ Đã xóa quy tắc STK!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 8C. CẢNH BÁO SAI SÓT XUYÊN MODULE (THUẾ, HÓA ĐƠN VAT, CÔNG NỢ NCC 331, KÉT SẮT)
// =========================================================================
router.get('/cross-module-alerts', async (req, res) => {
    try {
        const mode = String(req.query.mode || 'ALL').toUpperCase();
        const force = req.query.force === '1';
        const alerts = await bankRecon.buildCrossModuleAlerts(pool, { mode, force });
        res.json({ success: true, data: alerts });
    } catch (err) {
        console.error('[BankRecon GET /cross-module-alerts] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 8D. HỢP ĐỒNG MƯỢN TIỀN 0% (GIÁM ĐỐC <-> CÔNG TY) & PHỤ LỤC ĐỐI CHIẾU SỔ TK 3388
// =========================================================================
async function resolveCompanyMeta(req) {
    let comp = req.company || null;
    if (!comp) {
        const reqCode = String(req.headers['x-company-code'] || req.query.company_code || 'HQ').toUpperCase().trim();
        comp = await companyContext.getCompanyByCode(reqCode).catch(() => null);
    }
    if (!comp) comp = await companyContext.getCompanyByCode('HQ').catch(() => null);
    return comp || { code: 'HQ', name: 'CÔNG TY TNHH ĐIỆN MẶT TRỜI SUNGO', tax_code: '0315614349', address: '', phone: '' };
}

router.get('/owner-loan-contract', async (req, res) => {
    try {
        const batchId = req.query.batch_id ? parseInt(req.query.batch_id, 10) : null;
        const dateFrom = String(req.query.date_from || '').trim();
        const dateTo = String(req.query.date_to || '').trim();
        const comp = await resolveCompanyMeta(req);
        const data = await bankRecon.buildOwnerLoanContractData(pool, { batchId, dateFrom, dateTo }, comp);
        const html = renderOwnerLoanContractHtml(data);
        res.json({ success: true, data, html });
    } catch (err) {
        console.error('[BankRecon GET /owner-loan-contract] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/owner-loan-contract/profile', async (req, res) => {
    try {
        const b = req.body || {};
        const profile = {
            full_name: String(b.full_name || '').trim(),
            position: String(b.position || 'Giám đốc / Chủ sở hữu').trim(),
            cccd: String(b.cccd || '').trim(),
            cccd_date: String(b.cccd_date || '').trim(),
            cccd_place: String(b.cccd_place || 'Cục Cảnh sát QLHC về TTXH').trim(),
            address: String(b.address || '').trim(),
            phone: String(b.phone || '').trim(),
            contract_no: String(b.contract_no || '').trim(),
            sign_date: String(b.sign_date || '').trim(),
            term_months: parseInt(b.term_months, 10) || 12,
            max_limit: Math.round(parseFloat(b.max_limit) || 0) || undefined,
            company_representative: String(b.company_representative || '').trim(),
            company_rep_title: String(b.company_rep_title || 'Giám đốc').trim()
        };
        await pool.query(`
            CREATE TABLE IF NOT EXISTS system_settings (
                setting_key VARCHAR(120) PRIMARY KEY,
                setting_value TEXT,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `).catch(() => {});
        await pool.query(`
            INSERT INTO system_settings (setting_key, setting_value)
            VALUES ('owner_loan_lender_profile', $1)
            ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value
        `, [JSON.stringify(profile)]);
        res.json({ success: true, profile, message: '✅ Đã lưu thông tin Hợp đồng mượn tiền 0% cho các kỳ sau!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/owner-loan-contract/save-vault', async (req, res) => {
    try {
        const b = req.body || {};
        const batchId = b.batch_id ? parseInt(b.batch_id, 10) : null;
        const dateFrom = String(b.date_from || '').trim();
        const dateTo = String(b.date_to || '').trim();
        const comp = await resolveCompanyMeta(req);
        const data = await bankRecon.buildOwnerLoanContractData(pool, { batchId, dateFrom, dateTo }, comp);

        // Cho phép ghi đè nhanh các trường vừa sửa trên modal trước khi lưu Két Sắt
        if (b.contract_no) data.contract.contract_no = String(b.contract_no).trim();
        if (b.sign_date) data.contract.sign_date = String(b.sign_date).trim();
        if (b.max_limit && Number(b.max_limit) > 0) {
            data.contract.max_limit = Math.round(Number(b.max_limit));
            data.contract.max_limit_words = bankRecon.numberToVietnameseWords(data.contract.max_limit);
        }
        if (b.lender_name) data.lender.full_name = String(b.lender_name).trim();
        if (b.cccd !== undefined) data.lender.cccd = String(b.cccd).trim();
        if (b.cccd_date !== undefined) data.lender.cccd_date = String(b.cccd_date).trim();
        if (b.cccd_place !== undefined) data.lender.cccd_place = String(b.cccd_place).trim();
        if (b.address !== undefined) data.lender.address = String(b.address).trim();
        if (b.phone !== undefined) data.lender.phone = String(b.phone).trim();

        const html = renderOwnerLoanContractHtml(data);
        const safeNo = String(data.contract.contract_no || 'HDMT_3388').replace(/[^A-Za-z0-9_-]/g, '_');
        const fileName = `HDMT_3388_${comp.code || 'HQ'}_${safeNo}_${Date.now()}.html`;
        const absPath = path.join(vaultUploadDir, fileName);
        fs.writeFileSync(absPath, html, 'utf8');
        const fileUrl = `/uploads/vault/${fileName}`;

        await pool.query(`
            CREATE TABLE IF NOT EXISTS tax_vault_documents (
                id SERIAL PRIMARY KEY,
                vault_code VARCHAR(100),
                category VARCHAR(100) NOT NULL,
                sub_category VARCHAR(100),
                title VARCHAR(255) NOT NULL,
                doc_number VARCHAR(100),
                doc_date DATE,
                partner_name VARCHAR(255),
                partner_tax_code VARCHAR(50),
                amount NUMERIC DEFAULT 0,
                vat_amount NUMERIC DEFAULT 0,
                file_url TEXT,
                file_name VARCHAR(255),
                file_type VARCHAR(50),
                note TEXT,
                period_tag VARCHAR(20),
                is_verified BOOLEAN DEFAULT true,
                is_locked BOOLEAN DEFAULT false,
                source_module VARCHAR(100) DEFAULT 'MANUAL_DEPOSIT',
                ref_id VARCHAR(100),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                created_by VARCHAR(100) DEFAULT 'ADMIN'
            )
        `);

        const vaultCode = `HDMT3388-${Date.now().toString().slice(-6)}`;
        const title = `Hợp Đồng Mượn Tiền 0% & Phụ Lục TK 3388 (${data.contract.period_tag} · ${data.lender.full_name})`;
        const note = `Nạp: +${fmtVnd(data.contract.total_in)}đ · Rút: -${fmtVnd(data.contract.total_out)}đ · Dư nợ ròng TK 3388: ${fmtVnd(data.contract.net_balance)}đ (${data.contract.tx_count} bút toán sao kê NH)`;
        const actor = req.user?.full_name || req.user?.username || 'KeToan';

        const ins = await pool.query(`
            INSERT INTO tax_vault_documents (
                vault_code, category, sub_category, title, doc_number, doc_date,
                partner_name, partner_tax_code, amount, vat_amount,
                file_url, file_name, file_type, note, period_tag,
                is_verified, source_module, ref_id, created_by
            ) VALUES (
                $1, 'CONTRACT_BOQ', 'HD_MUON_TIEN_3388', $2, $3, $4::date,
                $5, '', $6, 0,
                $7, $8, 'text/html', $9, $10,
                true, 'BANK_RECON_LOAN_3388', $11, $12
            ) RETURNING *
        `, [
            vaultCode, title, data.contract.contract_no, data.contract.reconcile_date || new Date().toISOString().slice(0, 10),
            data.lender.full_name, Math.abs(data.contract.net_balance || 0),
            fileUrl, fileName, note, data.contract.period_tag,
            String(batchId || data.contract.period_tag), actor
        ]);

        res.json({
            success: true,
            document: ins.rows[0],
            file_url: fileUrl,
            message: `✅ Đã lưu Hợp đồng mượn tiền 0% (${data.contract.contract_no}) & Phụ lục TK 3388 vào Két Sắt Hồ Sơ Thuế!`
        });
    } catch (err) {
        console.error('[BankRecon POST /owner-loan-contract/save-vault] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 8E. TẠO NHANH NCC CHƯA CÓ TRONG ERP & GHI NHỚ STK ĐỂ TỰ KHỚP 100%
// =========================================================================
router.post('/quick-create-supplier', async (req, res) => {
    try {
        await bankRecon.ensureBankReconSchema(pool);
        const b = req.body || {};
        const name = String(b.supplier_name || '').trim();
        const accountNo = String(b.account_no || '').trim();
        const bankName = String(b.bank_name || '').trim();
        const taxCode = String(b.tax_code || '').trim();
        if (!name || name.length < 2) return res.status(400).json({ success: false, error: 'Vui lòng nhập tên Nhà Cung Cấp!' });

        // Kiểm tra trùng tên trong suppliers
        const existing = await pool.query(`SELECT id, supplier_code, name FROM suppliers`);
        const normTarget = bankParser.normVn(name);
        let sup = (existing.rows || []).find(s => bankParser.normVn(s.name) === normTarget);

        let created = false;
        if (!sup) {
            const supCode = `NCC${String(Date.now()).slice(-4)}`;
            const note = `Tạo nhanh từ So khớp Sao kê NH${accountNo ? ` · STK ${accountNo} (${bankName})` : ''}`;
            const ins = await pool.query(`
                INSERT INTO suppliers (supplier_code, name, tax_code, note)
                VALUES ($1, $2, $3, $4)
                RETURNING id, supplier_code, name
            `, [supCode, name, taxCode, note]);
            sup = ins.rows[0];
            created = true;
        }

        const actor = req.user?.full_name || req.user?.username || 'KeToan';
        if (accountNo && accountNo.replace(/[^A-Za-z0-9]/g, '').length >= 5) {
            await bankRecon.saveCounterpartyRule(pool, {
                account_number: accountNo,
                account_name: name,
                role_type: 'SUPPLIER_331',
                linked_entity_id: sup.id,
                linked_entity_name: sup.name,
                notes: `Tự ghi nhớ khi tạo nhanh NCC (${bankName})`,
                created_by: actor
            });
        }

        const recon = await bankRecon.runAutoReconciliation(pool, { forceRescan: false });
        res.json({
            success: true,
            supplier: sup,
            created,
            recon,
            message: created
                ? `✅ Đã thêm NCC "${sup.name}" (${sup.supplier_code})${accountNo ? ` & ghi nhớ STK ${accountNo}` : ''}. Toàn bộ giao dịch sao kê đã tự động khớp về NCC này!`
                : `✅ Đã liên kết STK ${accountNo} với NCC có sẵn "${sup.name}" và quét khớp lại sao kê!`
        });
    } catch (err) {
        console.error('[BankRecon POST /quick-create-supplier] Error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// =========================================================================
// 9. XUẤT BÁO CÁO ĐỐI CHIẾU DÒNG TIỀN EXCEL (5 SHEET: THU & HĐ VAT | CÔNG NỢ NCC 331 | CHI TIẾT CHI | SỔ CHỦ DN 3388 | KIỂM TOÁN SAI SÓT NCC)
// =========================================================================
router.get('/export-excel', async (req, res) => {
    try {
        await bankRecon.ensureBankReconSchema(pool);
        const batchId = req.query.batch_id ? parseInt(req.query.batch_id, 10) : null;
        const dateFrom = String(req.query.date_from || '').trim();
        const dateTo = String(req.query.date_to || '').trim();

        const where = [];
        const params = [];
        if (batchId) { params.push(batchId); where.push(`bt.batch_id = $${params.length}`); }
        if (dateFrom) { params.push(dateFrom); where.push(`bt.tx_date >= $${params.length}::date`); }
        if (dateTo) { params.push(dateTo); where.push(`bt.tx_date <= $${params.length}::date`); }

        const [txRes, supRecon] = await Promise.all([
            pool.query(`
                SELECT bt.*, o.order_code AS ord_code, o.customer_name AS ord_customer, o.total_amount AS ord_total, o.paid_amount AS ord_paid,
                       inv.invoice_symbol, inv.invoice_no, inv.total_amount AS inv_total,
                       sp.payment_code AS sp_code
                FROM bank_transactions bt
                LEFT JOIN orders o ON o.id = bt.matched_order_id
                LEFT JOIN invoices inv ON inv.id = bt.matched_invoice_id
                LEFT JOIN supplier_payments sp ON sp.id = bt.matched_supplier_payment_id
                ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                ORDER BY bt.tx_date ASC, bt.row_index ASC, bt.id ASC
            `, params),
            bankRecon.buildSupplierDebtReconciliation(pool, { batchId, dateFrom, dateTo })
        ]);

        const vatLabel = (v) => v === 'INVOICED_OK' ? 'Đã xuất HĐ VAT'
            : (v === 'MISSING_INVOICE' ? 'CHƯA XUẤT HĐ VAT'
            : (v === 'DEPOSIT_NO_INVOICE' ? 'Cọc / Tạm ứng chưa xuất HĐ'
            : (v === 'NON_REVENUE' ? 'Nội bộ / Không thuộc DT' : v)));

        const inRows = (txRes.rows || []).filter(r => r.direction === 'IN').map((r, i) => ({
            'STT': i + 1,
            'Ngày GD': fmtDateYmd(r.tx_date),
            'Số bút toán': r.tx_no,
            'Đối tác': r.remitter || '',
            'NH đối tác': r.remitter_bank || '',
            'Diễn giải': r.details || '',
            'Số tiền THU (VNĐ)': Math.round(parseFloat(r.amount) || 0),
            'Đơn hàng khớp': r.ord_code || r.matched_order_code || '',
            'Khách hàng (ERP)': r.ord_customer || '',
            'Hóa đơn bán ra': r.invoice_no ? `${r.invoice_symbol || ''}#${r.invoice_no}` : (r.matched_invoice_no || ''),
            'Trạng thái HĐ VAT': vatLabel(r.vat_status),
            'Độ tin cậy (%)': Number(r.match_confidence) || 0,
            'Ghi chú / Lý do khớp': r.match_reason || ''
        }));

        const supRows = (supRecon.suppliers || []).map((s, i) => ({
            'STT': i + 1,
            'Mã NCC': s.supplier_code,
            'Nhà Cung Cấp': s.supplier_name,
            'MST': s.tax_code,
            'Nợ đầu kỳ': s.opening_debt,
            'Tổng mua PO đã nhập kho': s.total_purchased,
            'Đã chi ghi trên ERP': s.erp_paid,
            'Thực chi theo Sao kê NH': s.bank_paid_total,
            'Đã CK nhưng thiếu phiếu ERP': s.bank_missing_in_erp,
            'Tổng đã trả thực tế (ước tính)': s.true_paid_total,
            'Còn thiếu thực tế NCC': s.true_remaining_debt
        }));

        const outRows = (txRes.rows || []).filter(r => r.direction === 'OUT').map((r, i) => ({
            'STT': i + 1,
            'Ngày GD': fmtDateYmd(r.tx_date),
            'Số bút toán': r.tx_no,
            'Đối tác': r.remitter || '',
            'NH đối tác': r.remitter_bank || '',
            'Diễn giải': r.details || '',
            'Số tiền CHI (VNĐ)': Math.round(parseFloat(r.amount) || 0),
            'Phí + Thuế NH': Math.round((parseFloat(r.fee_amount) || 0) + (parseFloat(r.tax_amount) || 0)),
            'Phân loại': r.category,
            'NCC / Đối tượng khớp': r.matched_supplier_name || '',
            'Phiếu chi ERP (UNC)': r.sp_code || (r.category === 'SUPPLIER_PAYMENT' ? 'CHƯA LẬP PHIẾU CHI ERP' : ''),
            'Lý do / Ghi chú': r.match_reason || ''
        }));

        const ownerRows = (txRes.rows || [])
            .filter(r => r.category === 'OWNER_CAPITAL_IN' || r.category === 'OWNER_DRAW_OUT')
            .map((r, i) => ({
                'STT': i + 1,
                'Ngày GD': fmtDateYmd(r.tx_date),
                'Số bút toán': r.tx_no,
                'STK Chủ DN': r.remitter_account || '',
                'Tên Chủ DN': r.remitter || '',
                'Diễn giải': r.details || '',
                'Chủ DN Nạp Vào (+TK 3388)': r.direction === 'IN' ? Math.round(parseFloat(r.amount) || 0) : 0,
                'Chủ DN Rút Ra (-TK 3388)': r.direction === 'OUT' ? Math.round(parseFloat(r.amount) || 0) : 0
            }));

        const anomalyRows = [];
        for (const s of (supRecon.suppliers || [])) {
            for (const an of (s.anomalies || [])) {
                anomalyRows.push({
                    'Mức Độ': an.severity === 'HIGH' ? 'NGHIÊM TRỌNG' : 'CẦN KIỂM TRA',
                    'Mã NCC': s.supplier_code,
                    'Nhà Cung Cấp': s.supplier_name,
                    'Loại Sai Sót': an.code,
                    'Tóm Tắt': an.label,
                    'Giá Trị Ảnh Hưởng (VNĐ)': Math.round(an.amount || 0),
                    'Chi Tiết Phát Hiện': an.detail
                });
            }
        }

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(inRows.length ? inRows : [{ 'Thông báo': 'Chưa có giao dịch thu' }]), '1_Thu_Va_HD_VAT');
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(supRows.length ? supRows : [{ 'Thông báo': 'Chưa có NCC' }]), '2_CongNo_NCC_331');
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(outRows.length ? outRows : [{ 'Thông báo': 'Chưa có giao dịch chi' }]), '3_Chi_Tiet_Chi_Ra');
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(ownerRows.length ? ownerRows : [{ 'Thông báo': 'Chưa có giao dịch Chủ DN' }]), '4_So_Chu_DN_3388');
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(anomalyRows.length ? anomalyRows : [{ 'Thông báo': 'Không phát hiện sai sót công nợ NCC' }]), '5_KiemToan_SaiSot_NCC');

        const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
        const fn = `SoKhop_DongTien_NganHang_${new Date().toISOString().slice(0, 10)}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${fn}"`);
        res.send(buf);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
