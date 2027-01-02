const path = require('path');
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const AdmZip = require('adm-zip');
const pool = require('../config/database.js');
const gdtInvoiceService = require('./gdtInvoice.service.js');

// =========================================================================
// DỊCH VỤ KÉO HÓA ĐƠN ĐẦU VÀO TỰ ĐỘNG TỪ HỘP THƯ ZOHO MAIL (IMAP SSL 993)
// - Hỗ trợ mặc định Zoho Mail tên miền riêng (imappro.zoho.com) & cá nhân (imap.zoho.com)
// - Tách biệt cấu hình 100% theo từng Công ty / Pháp nhân (system_settings.email_invoice_config)
// - Tự động giải nén tệp .ZIP (chống zip-bomb), bóc tách .XML chuẩn TT78 & tự ghép .PDF cùng email
// - Chống SSRF: chỉ cho phép các máy chủ IMAP công khai đã xác thực trong danh sách trắng
// =========================================================================

const ALLOWED_IMAP_HOSTS = new Map([
    ['imappro.zoho.com', 'Zoho Mail Tên Miền Riêng (Global — Khuyến nghị)'],
    ['imap.zoho.com', 'Zoho Mail Cá Nhân (@zohomail.com)'],
    ['imappro.zoho.eu', 'Zoho Mail Tên Miền Riêng (Châu Âu .eu)'],
    ['imap.zoho.eu', 'Zoho Mail Cá Nhân (.eu)'],
    ['imappro.zoho.in', 'Zoho Mail Tên Miền Riêng (Ấn Độ .in)'],
    ['imap.zoho.in', 'Zoho Mail Cá Nhân (.in)'],
    ['imappro.zoho.com.au', 'Zoho Mail Tên Miền Riêng (Úc .com.au)'],
    ['imap.zoho.com.au', 'Zoho Mail Cá Nhân (.com.au)'],
    ['imappro.zoho.jp', 'Zoho Mail Tên Miền Riêng (Nhật Bản .jp)'],
    ['imap.gmail.com', 'Gmail / Google Workspace'],
    ['outlook.office365.com', 'Microsoft 365 / Outlook']
]);

const DEFAULT_IMAP_HOST = 'imappro.zoho.com';
const DEFAULT_IMAP_PORT = 993;
const DEFAULT_AUTO_SYNC_TIMES = ['08:00', '17:30'];
const DEFAULT_AUTO_SYNC_LOOKBACK_DAYS = 7;

function normalizeAutoSyncTimes(raw) {
    let arr = [];
    if (Array.isArray(raw)) {
        arr = raw;
    } else if (typeof raw === 'string' && raw.trim()) {
        arr = raw.split(/[,;\s]+/);
    }
    const valid = [];
    const seen = new Set();
    for (const item of arr) {
        const m = String(item || '').trim().match(/^(\d{1,2}):(\d{2})$/);
        if (!m) continue;
        const hh = parseInt(m[1], 10);
        const mm = parseInt(m[2], 10);
        if (hh < 0 || hh > 23 || mm < 0 || mm > 59) continue;
        const norm = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
        if (!seen.has(norm)) {
            seen.add(norm);
            valid.push(norm);
        }
    }
    valid.sort();
    return valid.length > 0 ? valid.slice(0, 6) : [...DEFAULT_AUTO_SYNC_TIMES];
}

function normalizeLookbackDays(raw) {
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n) || n < 1) return DEFAULT_AUTO_SYNC_LOOKBACK_DAYS;
    return Math.min(30, n);
}

function computeNextAutoRun(cfg, nowDate = new Date()) {
    if (!cfg || !cfg.is_configured || !cfg.auto_sync_enabled) {
        return { next_auto_run_iso: null, next_auto_run_label: '' };
    }
    const times = normalizeAutoSyncTimes(cfg.auto_sync_times);
    const vnMs = nowDate.getTime() + 7 * 3600 * 1000;
    const vn = new Date(vnMs);
    const pad = (x) => String(x).padStart(2, '0');
    const todayYmd = `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())}`;
    const nowMin = vn.getUTCHours() * 60 + vn.getUTCMinutes();
    const lastSlot = String(cfg.auto_sync_last_slot || '').trim();

    for (const t of times) {
        const [hh, mm] = t.split(':').map(Number);
        const slotMin = hh * 60 + mm;
        const slotKey = `${todayYmd} ${t}`;
        if (slotMin > nowMin && slotKey !== lastSlot) {
            const targetUtc = new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate(), hh - 7, mm, 0));
            return {
                next_auto_run_iso: targetUtc.toISOString(),
                next_auto_run_label: `Hôm nay lúc ${t} (giờ VN)`
            };
        }
    }
    // Ngày mai tại mốc giờ đầu tiên
    const tomorrowVn = new Date(vnMs + 86400 * 1000);
    const firstTime = times[0];
    const [hh, mm] = firstTime.split(':').map(Number);
    const tomTargetUtc = new Date(Date.UTC(tomorrowVn.getUTCFullYear(), tomorrowVn.getUTCMonth(), tomorrowVn.getUTCDate(), hh - 7, mm, 0));
    const tomLabel = `${pad(tomorrowVn.getUTCDate())}/${pad(tomorrowVn.getUTCMonth() + 1)}`;
    return {
        next_auto_run_iso: tomTargetUtc.toISOString(),
        next_auto_run_label: `Ngày mai (${tomLabel}) lúc ${firstTime} (giờ VN)`
    };
}

function validateImapHost(rawHost) {
    const host = String(rawHost || DEFAULT_IMAP_HOST).trim().toLowerCase();
    if (!ALLOWED_IMAP_HOSTS.has(host)) {
        throw new Error(`Máy chủ IMAP "${host}" không nằm trong danh sách được phép (chỉ hỗ trợ Zoho Mail, Gmail, Microsoft 365).`);
    }
    return host;
}

function translateImapError(err, host) {
    const raw = String(err?.responseText || err?.message || err || '');
    if (/AUTH|LOGIN|credentials|Invalid|Application-specific|TFA|IMAP.*disabled|not enabled/i.test(raw)) {
        return `Đăng nhập Zoho Mail (${host}) thất bại! Hãy kiểm tra 4 điểm sau:\n` +
            `1) Dùng Mật khẩu Ứng dụng 12 ký tự (App Password) tại accounts.zoho.com → Security → App Passwords (KHÔNG dùng mật khẩu đăng nhập thường, và không để Chrome tự điền nhầm mật khẩu ERP).\n` +
            `2) Bật IMAP ở CẢ 2 nơi: Zoho Mail (Settings → Mail Accounts → IMAP Access) VÀ Zoho Mail Admin (mailadmin.zoho.com → Users → chọn user → Mail Settings → bật IMAP).\n` +
            `3) Email nhập vào phải là hộp thư chính (không phải Group Mail / Alias).\n` +
            `4) Lưu ý gói Zoho Mail Forever Free (miễn phí) không hỗ trợ IMAP — cần gói Mail Lite trở lên (hoặc tự động chuyển tiếp hóa đơn sang Gmail rồi dùng imap.gmail.com).\n` +
            `(Chi tiết máy chủ: ${raw.slice(0, 140)})`;
    }
    if (/ETIMEDOUT|ECONNREFUSED|ENOTFOUND/i.test(raw)) {
        return `Không kết nối được tới máy chủ IMAP ${host}:993 (${raw.slice(0, 120)}).`;
    }
    return raw || 'Lỗi kết nối hộp thư IMAP.';
}

/**
 * Kiểm tra xem bodyStructure của email có khả năng chứa tệp đính kèm (.xml / .zip / .pdf / multipart) hay không
 */
function bodyStructureHasPotentialAttachment(node, includePdf = false) {
    if (!node || typeof node !== 'object') return false;
    const disp = String(node.disposition || '').toLowerCase();
    const fname = String(
        node.dispositionParameters?.filename ||
        node.parameters?.name ||
        ''
    ).toLowerCase();
    const type = String(node.type || '').toLowerCase();

    const extRe = includePdf ? /\.(xml|zip|pdf)$/i : /\.(xml|zip)$/i;
    if (fname && extRe.test(fname)) return true;
    if (disp === 'attachment' && (extRe.test(fname) || (includePdf ? /xml|zip|pdf|octet-stream/i : /xml|zip|octet-stream/i).test(type))) return true;
    if (/application\/(xml|zip|x-zip-compressed|x-zip)/i.test(type) || type === 'text/xml') return true;
    if (includePdf && type === 'application/pdf') return true;
    if (Array.isArray(node.childNodes)) {
        return node.childNodes.some(child => bodyStructureHasPotentialAttachment(child, includePdf));
    }
    return false;
}

/**
 * Kiểm tra nội dung XML có đúng cấu trúc Hóa đơn điện tử Việt Nam (TT78 / TT32)
 * Loại bỏ các tệp Thông báo hóa đơn sai sót (Mẫu 04/SS-HĐĐT: <TBao>/<DLTBao>) không phải hóa đơn.
 */
function looksLikeVietnamInvoiceXml(xmlText) {
    const s = String(xmlText || '');
    if (s.length < 80) return false;
    if (/<(TBao|DLTBao|TDiep)\b/i.test(s) && !/<DLHDon\b/i.test(s)) return false;
    const hasInvoiceRoot = /<(HDon|DLHDon|NDHDon|Invoice|InvoiceData)\b/i.test(s);
    const hasSellerBlock = /<(NBan|SellerLegalName|SellerTaxCode|ComName|ComTaxCode)\b/i.test(s);
    return hasInvoiceRoot && hasSellerBlock;
}

function getFileStem(filename) {
    const base = path.basename(String(filename || '')).toLowerCase();
    return base.replace(/\.[^.]+$/, '').replace(/[^a-z0-9]/g, '');
}

/**
 * Trích xuất toàn bộ cặp hóa đơn { xmlName, xmlBuffer, parsed, pdfFile } và danh sách PDF lẻ
 * Hỗ trợ:
 * - Tệp .xml & .pdf trực tiếp
 * - Tệp nén .zip chứa hàng trăm .xml + .pdf (kể cả phân thư mục con)
 * - Tệp nén .zip lồng nhau 2 cấp (chuẩn kết xuất hàng loạt từ Tổng cục Thuế / MISA / VNPT / Bkav)
 * - Bảo vệ chống zip-bomb (tối đa 600 mục, 150MB giải nén, tối đa 2 cấp lồng nhau)
 */
function extractAllMediaFromAttachments(attachments = []) {
    const xmlEntries = [];
    const pdfEntries = [];
    const state = { totalUncompressed: 0, totalFiles: 0 };
    const MAX_FILES = 5000;
    const MAX_UNCOMPRESSED = 1500 * 1024 * 1024;

    const unpackZipBuffer = (zipBuf, parentGroup = '', depth = 0) => {
        if (!zipBuf || zipBuf.length > 300 * 1024 * 1024 || depth > 2) return;
        try {
            const zip = new AdmZip(zipBuf);
            const entries = zip.getEntries();
            for (const entry of entries) {
                if (entry.isDirectory) continue;
                const rawEntryPath = String(entry.entryName || '').replace(/\\/g, '/');
                if (rawEntryPath.startsWith('__MACOSX/') || path.basename(rawEntryPath).startsWith('._')) continue;
                if (++state.totalFiles > MAX_FILES) break;

                const declaredSize = Number(entry.header?.size || 0);
                if (declaredSize > 40 * 1024 * 1024) continue;
                state.totalUncompressed += declaredSize;
                if (state.totalUncompressed > MAX_UNCOMPRESSED) break;

                const innerName = path.basename(rawEntryPath);
                const innerDir = path.dirname(rawEntryPath);
                const groupKey = `${parentGroup}/${innerDir === '.' ? '' : innerDir}`.replace(/\/+/g, '/');
                const innerExt = path.extname(innerName).toLowerCase();

                if (innerExt === '.xml') {
                    const buf = entry.getData();
                    if (buf && buf.length <= 15 * 1024 * 1024) {
                        xmlEntries.push({ name: innerName, buffer: buf, group: groupKey });
                    }
                } else if (innerExt === '.pdf') {
                    const buf = entry.getData();
                    if (buf && buf.length <= 25 * 1024 * 1024) {
                        pdfEntries.push({ name: innerName, buffer: buf, group: groupKey });
                    }
                } else if (innerExt === '.zip' && depth < 2) {
                    const nestedBuf = entry.getData();
                    if (nestedBuf && nestedBuf.length <= 40 * 1024 * 1024) {
                        const nestedGroup = `${groupKey}/${getFileStem(innerName)}`;
                        unpackZipBuffer(nestedBuf, nestedGroup, depth + 1);
                    }
                }
            }
        } catch (_) {
            // Bỏ qua tệp zip hỏng / có mật khẩu
        }
    };

    for (const att of attachments) {
        if (!att || !att.content || !Buffer.isBuffer(att.content)) continue;
        const rawName = String(att.filename || 'attachment').trim();
        const ext = path.extname(rawName).toLowerCase();
        const ctype = String(att.contentType || '').toLowerCase();

        if (ext === '.xml' || ctype.includes('xml')) {
            if (att.content.length <= 15 * 1024 * 1024) {
                xmlEntries.push({ name: rawName, buffer: att.content, group: '/' });
            }
        } else if (ext === '.pdf' || ctype === 'application/pdf') {
            if (att.content.length <= 25 * 1024 * 1024) {
                pdfEntries.push({ name: rawName, buffer: att.content, group: '/' });
            }
        } else if (ext === '.zip' || ctype.includes('zip')) {
            unpackZipBuffer(att.content, `/${getFileStem(rawName)}`, 0);
        }
    }

    const usedPdfSet = new Set();
    const results = [];
    for (const xmlItem of xmlEntries) {
        const xmlText = xmlItem.buffer.toString('utf8');
        if (!looksLikeVietnamInvoiceXml(xmlText)) continue;
        try {
            const parsed = gdtInvoiceService.parseVietnamEInvoiceXmlDetailed(xmlText);
            // Bỏ qua XML không bóc được giá trị và không có MST người bán (thường là thông báo CQT)
            if ((parsed.total_amount || 0) <= 0 && (parsed.amount_before_tax || 0) <= 0 && !parsed.vendor_tax_code) {
                continue;
            }
            if (!parsed.invoice_no && !parsed.vendor_tax_code && !(parsed.total_amount > 0)) continue;

            // Tìm file PDF khớp nhất: ưu tiên cùng thư mục/zip con -> cùng tên gốc -> chứa số HĐ -> 1-1 duy nhất
            let matchedPdf = null;
            const availPdfs = pdfEntries.filter(p => !usedPdfSet.has(p));
            if (availPdfs.length > 0) {
                const xmlStem = getFileStem(xmlItem.name);
                const invNoClean = String(parsed.invoice_no || '').replace(/^0+/, '');
                const sameGroupPdfs = availPdfs.filter(p => p.group === xmlItem.group);

                matchedPdf =
                    sameGroupPdfs.find(p => getFileStem(p.name) === xmlStem) ||
                    (sameGroupPdfs.length === 1 && xmlItem.group !== '/' ? sameGroupPdfs[0] : null) ||
                    availPdfs.find(p => getFileStem(p.name) === xmlStem) ||
                    (invNoClean && invNoClean.length >= 2
                        ? availPdfs.find(p => new RegExp(`(^|[^0-9])0*${invNoClean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^0-9]|$)`).test(p.name))
                        : null) ||
                    (xmlEntries.length === 1 && availPdfs.length === 1 ? availPdfs[0] : null);
            }
            if (matchedPdf) usedPdfSet.add(matchedPdf);

            results.push({
                xmlName: xmlItem.name,
                xmlBuffer: xmlItem.buffer,
                pdfFile: matchedPdf,
                parsed
            });
        } catch (_) {
            // Bỏ qua XML không đúng định dạng hóa đơn
        }
    }

    const unmatchedPdfs = pdfEntries.filter(p => !usedPdfSet.has(p));
    return { pairs: results, unmatchedPdfs };
}

function extractInvoicesFromAttachments(attachments = []) {
    return extractAllMediaFromAttachments(attachments).pairs;
}

/**
 * Đếm nhanh tổng số tệp hợp lệ (.xml / .pdf / .zip con) bên trong 1 tệp .ZIP trên ổ đĩa (chỉ đọc mục lục, gần như 0 MB RAM)
 */
function inspectZipFileStats(zipPath, maxFiles = 5000) {
    const zip = new AdmZip(zipPath);
    const entries = zip.getEntries();
    let usableCount = 0;
    let xmlCount = 0;
    let pdfCount = 0;
    let nestedZipCount = 0;
    let truncated = false;
    for (const entry of entries) {
        if (entry.isDirectory) continue;
        const p = String(entry.entryName || '').replace(/\\/g, '/');
        if (p.startsWith('__MACOSX/') || path.basename(p).startsWith('._')) continue;
        const ext = path.extname(p).toLowerCase();
        if (!['.xml', '.pdf', '.zip'].includes(ext)) continue;
        usableCount++;
        if (usableCount > maxFiles) { truncated = true; break; }
        if (ext === '.xml') xmlCount++;
        else if (ext === '.pdf') pdfCount++;
        else if (ext === '.zip') nestedZipCount++;
    }
    return { total_entries: Math.min(usableCount, maxFiles), xml_count: xmlCount, pdf_count: pdfCount, nested_zip_count: nestedZipCount, truncated };
}

/**
 * Xử lý TỪNG HÓA ĐƠN MỘT từ tệp .ZIP lớn theo năm (tối đa 5.000 tệp bên trong, tối đa 300MB)
 * Tiêu thụ RAM cực thấp (~20–30MB): chỉ giải nén từng XML + PDF ghép cặp ngay khi tới lượt, không nạp toàn bộ vào RAM!
 * Hỗ trợ đầy đủ tệp .ZIP lồng 2 cấp (ZIP năm chứa hàng nghìn .ZIP từng hóa đơn từ TCT / MISA / VNPT / Bkav).
 */
async function processZipFileStreaming(zipPath, {
    maxFiles = 5000,
    onInvoicePair = async () => {},
    onUnmatchedPdf = async () => {},
    onProgress = () => {}
} = {}) {
    const MAX_SINGLE_FILE = 30 * 1024 * 1024;
    const MAX_CUMULATIVE_UNCOMPRESSED = 1500 * 1024 * 1024; // 1.5 GB luồng giải nén cộng dồn
    const state = { processed: 0, total: 0, totalEntriesSeen: 0, totalUncompressed: 0, truncated: false };

    const processZipInstance = async (zip, parentGroup = '', depth = 0) => {
        const entries = zip.getEntries();
        const xmlMetas = [];
        const pdfMetas = [];
        const nestedZipMetas = [];

        for (const entry of entries) {
            if (entry.isDirectory) continue;
            const rawPath = String(entry.entryName || '').replace(/\\/g, '/');
            if (rawPath.startsWith('__MACOSX/') || path.basename(rawPath).startsWith('._')) continue;
            const innerName = path.basename(rawPath);
            const ext = path.extname(innerName).toLowerCase();
            if (!['.xml', '.pdf', '.zip'].includes(ext)) continue;

            if (state.totalEntriesSeen >= maxFiles) {
                state.truncated = true;
                break;
            }
            const declaredSize = Number(entry.header?.size || 0);
            if (declaredSize > MAX_SINGLE_FILE) continue;
            state.totalEntriesSeen++;

            const innerDir = path.dirname(rawPath);
            const groupKey = `${parentGroup}/${innerDir === '.' ? '' : innerDir}`.replace(/\/+/g, '/');
            if (ext === '.xml') {
                xmlMetas.push({ entry, name: innerName, group: groupKey, stem: getFileStem(innerName), size: declaredSize });
            } else if (ext === '.pdf') {
                pdfMetas.push({ entry, name: innerName, group: groupKey, stem: getFileStem(innerName), size: declaredSize });
            } else if (ext === '.zip' && depth < 2) {
                nestedZipMetas.push({ entry, name: innerName, group: groupKey, stem: getFileStem(innerName), size: declaredSize });
            }
        }

        if (depth === 0) {
            state.total = Math.max(1, xmlMetas.length + nestedZipMetas.length + (xmlMetas.length === 0 ? pdfMetas.length : 0));
            onProgress({ ...state });
        }

        const usedPdfIdx = new Set();

        // 1. Xử lý lần lượt từng tệp XML (chỉ giải nén đúng 1 XML + 1 PDF ghép cặp mỗi bước!)
        for (const xm of xmlMetas) {
            if (state.totalUncompressed > MAX_CUMULATIVE_UNCOMPRESSED) {
                state.truncated = true;
                break;
            }
            let xmlBuf = null;
            try {
                xmlBuf = xm.entry.getData();
                state.totalUncompressed += (xmlBuf ? xmlBuf.length : 0);
                if (xmlBuf && xmlBuf.length <= MAX_SINGLE_FILE) {
                    const xmlText = xmlBuf.toString('utf8');
                    if (looksLikeVietnamInvoiceXml(xmlText)) {
                        const parsed = gdtInvoiceService.parseVietnamEInvoiceXmlDetailed(xmlText);
                        if ((parsed.total_amount > 0 || parsed.amount_before_tax > 0 || parsed.vendor_tax_code) &&
                            (parsed.invoice_no || parsed.vendor_tax_code || parsed.total_amount > 0)) {
                            // Tìm PDF ghép cặp trong metadata (chưa giải nén PDF cho đến khi tìm thấy!)
                            const invNoClean = String(parsed.invoice_no || '').replace(/^0+/, '');
                            const noRx = (invNoClean && invNoClean.length >= 2)
                                ? new RegExp(`(^|[^0-9])0*${invNoClean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^0-9]|$)`)
                                : null;

                            let matchedIdx = -1;
                            // Ưu tiên 1: cùng thư mục + cùng stem
                            matchedIdx = pdfMetas.findIndex((p, i) => !usedPdfIdx.has(i) && p.group === xm.group && p.stem === xm.stem);
                            // Ưu tiên 2: duy nhất 1 PDF trong cùng thư mục/zip con
                            if (matchedIdx === -1 && xm.group !== '/') {
                                const sameGrpIdxs = pdfMetas.map((p, i) => (!usedPdfIdx.has(i) && p.group === xm.group) ? i : -1).filter(i => i >= 0);
                                if (sameGrpIdxs.length === 1) matchedIdx = sameGrpIdxs[0];
                            }
                            // Ưu tiên 3: cùng stem toàn bộ zip
                            if (matchedIdx === -1) {
                                matchedIdx = pdfMetas.findIndex((p, i) => !usedPdfIdx.has(i) && p.stem === xm.stem);
                            }
                            // Ưu tiên 4: tên PDF chứa đúng số hóa đơn
                            if (matchedIdx === -1 && noRx) {
                                matchedIdx = pdfMetas.findIndex((p, i) => !usedPdfIdx.has(i) && noRx.test(p.name));
                            }
                            // Ưu tiên 5: chỉ có đúng 1 XML và 1 PDF trong cùng cấp
                            if (matchedIdx === -1 && xmlMetas.length === 1 && pdfMetas.length === 1 && !usedPdfIdx.has(0)) {
                                matchedIdx = 0;
                            }

                            let pdfFile = null;
                            if (matchedIdx >= 0) {
                                usedPdfIdx.add(matchedIdx);
                                const pm = pdfMetas[matchedIdx];
                                try {
                                    const pBuf = pm.entry.getData();
                                    state.totalUncompressed += (pBuf ? pBuf.length : 0);
                                    if (pBuf && pBuf.length <= MAX_SINGLE_FILE) {
                                        pdfFile = { name: pm.name, buffer: pBuf };
                                    }
                                } catch (_) {}
                            }

                            await onInvoicePair({ xmlName: xm.name, xmlBuffer: xmlBuf, pdfFile, parsed });
                        }
                    }
                }
            } catch (_) {}
            xmlBuf = null;
            if (depth === 0) {
                state.processed++;
                onProgress({ ...state });
            }
        }

        // 2. Xử lý lần lượt từng tệp .ZIP con lồng bên trong (giải phóng RAM ngay sau mỗi .zip con)
        for (const nz of nestedZipMetas) {
            if (state.totalUncompressed > MAX_CUMULATIVE_UNCOMPRESSED || state.totalEntriesSeen >= maxFiles) {
                state.truncated = true;
                break;
            }
            try {
                const subBuf = nz.entry.getData();
                if (subBuf && subBuf.length <= 50 * 1024 * 1024) {
                    const subZip = new AdmZip(subBuf);
                    await processZipInstance(subZip, `${nz.group}/${nz.stem}`, depth + 1);
                }
            } catch (_) {}
            if (depth === 0) {
                state.processed++;
                onProgress({ ...state });
            }
        }

        // 3. Các tệp PDF lẻ (không có XML đi kèm trong zip) -> gọi callback ghép theo số HĐ
        for (let i = 0; i < pdfMetas.length; i++) {
            if (usedPdfIdx.has(i)) continue;
            if (state.totalUncompressed > MAX_CUMULATIVE_UNCOMPRESSED) break;
            const pm = pdfMetas[i];
            try {
                const pBuf = pm.entry.getData();
                state.totalUncompressed += (pBuf ? pBuf.length : 0);
                if (pBuf && pBuf.length <= MAX_SINGLE_FILE) {
                    await onUnmatchedPdf({ originalname: pm.name, buffer: pBuf });
                }
            } catch (_) {}
            if (depth === 0 && xmlMetas.length === 0) {
                state.processed++;
                onProgress({ ...state });
            }
        }
    };

    const rootZip = new AdmZip(zipPath);
    await processZipInstance(rootZip, '', 0);
    return state;
}

function extractPdfAttachmentsOnly(attachments = []) {
    const pdfs = [];
    for (const att of attachments) {
        if (!att || !att.content || !Buffer.isBuffer(att.content)) continue;
        const rawName = String(att.filename || 'invoice.pdf').trim();
        const ext = path.extname(rawName).toLowerCase();
        const ctype = String(att.contentType || '').toLowerCase();
        if (ext === '.pdf' || ctype === 'application/pdf') {
            if (att.content.length <= 20 * 1024 * 1024) {
                pdfs.push({ name: rawName, buffer: att.content });
            }
        } else if (ext === '.zip' || ctype.includes('zip')) {
            if (att.content.length > 25 * 1024 * 1024) continue;
            try {
                const zip = new AdmZip(att.content);
                for (const entry of zip.getEntries().slice(0, 40)) {
                    if (entry.isDirectory) continue;
                    const innerName = path.basename(entry.entryName || '');
                    if (path.extname(innerName).toLowerCase() === '.pdf') {
                        const buf = entry.getData();
                        if (buf && buf.length <= 20 * 1024 * 1024) {
                            pdfs.push({ name: innerName, buffer: buf });
                        }
                    }
                }
            } catch (_) {}
        }
    }
    return pdfs;
}

const emailInvoiceService = {
    ALLOWED_IMAP_HOSTS,
    DEFAULT_AUTO_SYNC_TIMES,
    DEFAULT_AUTO_SYNC_LOOKBACK_DAYS,
    normalizeAutoSyncTimes,
    normalizeLookbackDays,
    computeNextAutoRun,
    validateImapHost,
    extractAllMediaFromAttachments,
    extractInvoicesFromAttachments,
    extractPdfAttachmentsOnly,
    inspectZipFileStats,
    processZipFileStreaming,
    looksLikeVietnamInvoiceXml,
    bodyStructureHasPotentialAttachment,

    getPresetHosts: function () {
        return Array.from(ALLOWED_IMAP_HOSTS.entries()).map(([host, label]) => ({ host, label }));
    },

    getConfig: async function (dbOverride = null) {
        const db = dbOverride || pool;
        let saved = {};
        try {
            const r = await db.query("SELECT setting_value FROM system_settings WHERE setting_key = 'email_invoice_config'");
            if (r.rows.length > 0 && r.rows[0].setting_value) {
                saved = typeof r.rows[0].setting_value === 'string'
                    ? JSON.parse(r.rows[0].setting_value)
                    : r.rows[0].setting_value;
            }
        } catch (e) {
            console.warn('[EmailInvoice] Lỗi đọc cấu hình:', e.message);
        }

        const host = ALLOWED_IMAP_HOSTS.has(String(saved.host || '').toLowerCase())
            ? String(saved.host).toLowerCase()
            : DEFAULT_IMAP_HOST;
        const email = String(saved.email || '').trim();
        const password = String(saved.password || '');
        const folder = String(saved.folder || 'INBOX').trim() || 'INBOX';
        const isConfigured = Boolean(email && password);
        // Mặc định TỰ ĐỘNG BẬT lịch kéo hàng ngày khi đã cấu hình email + password (trừ khi người dùng chủ động tắt)
        const autoSyncEnabled = saved.auto_sync_enabled !== undefined
            ? Boolean(saved.auto_sync_enabled)
            : isConfigured;
        const autoSyncTimes = normalizeAutoSyncTimes(saved.auto_sync_times);
        const autoSyncLookbackDays = normalizeLookbackDays(saved.auto_sync_lookback_days);
        const autoSyncHistory = Array.isArray(saved.auto_sync_history) ? saved.auto_sync_history.slice(0, 10) : [];

        return {
            host,
            port: DEFAULT_IMAP_PORT,
            email,
            _password: password,
            has_password: Boolean(password),
            folder,
            last_sync_at: saved.last_sync_at || null,
            is_configured: isConfigured,
            auto_sync_enabled: autoSyncEnabled,
            auto_sync_times: autoSyncTimes,
            auto_sync_lookback_days: autoSyncLookbackDays,
            auto_sync_last_run_at: saved.auto_sync_last_run_at || null,
            auto_sync_last_slot: saved.auto_sync_last_slot || null,
            auto_sync_last_status: saved.auto_sync_last_status || null,
            auto_sync_last_summary: saved.auto_sync_last_summary || '',
            auto_sync_history: autoSyncHistory
        };
    },

    getPublicConfig: async function (dbOverride = null) {
        const cfg = await this.getConfig(dbOverride);
        const nextInfo = computeNextAutoRun(cfg);
        return {
            host: cfg.host,
            port: cfg.port,
            email: cfg.email,
            has_password: cfg.has_password,
            folder: cfg.folder,
            last_sync_at: cfg.last_sync_at,
            is_configured: cfg.is_configured,
            auto_sync_enabled: cfg.auto_sync_enabled,
            auto_sync_times: cfg.auto_sync_times,
            auto_sync_lookback_days: cfg.auto_sync_lookback_days,
            auto_sync_last_run_at: cfg.auto_sync_last_run_at,
            auto_sync_last_slot: cfg.auto_sync_last_slot,
            auto_sync_last_status: cfg.auto_sync_last_status,
            auto_sync_last_summary: cfg.auto_sync_last_summary,
            auto_sync_history: cfg.auto_sync_history,
            next_auto_run_iso: nextInfo.next_auto_run_iso,
            next_auto_run_label: nextInfo.next_auto_run_label,
            preset_hosts: this.getPresetHosts()
        };
    },

    saveConfig: async function (patch = {}) {
        const cur = await this.getConfig();
        const nextHost = patch.host !== undefined ? validateImapHost(patch.host) : cur.host;
        const nextEmail = patch.email !== undefined ? String(patch.email || '').trim() : cur.email;
        const incomingPass = patch.password !== undefined ? String(patch.password || '') : '';
        const nextPassword = (incomingPass && !incomingPass.includes('•')) ? incomingPass : cur._password;
        const nextFolder = patch.folder !== undefined ? (String(patch.folder || 'INBOX').trim() || 'INBOX') : cur.folder;
        const nextConfigured = Boolean(nextEmail && nextPassword);
        const nextAutoEnabled = patch.auto_sync_enabled !== undefined
            ? Boolean(patch.auto_sync_enabled)
            : (cur.is_configured ? cur.auto_sync_enabled : nextConfigured);
        const nextAutoTimes = patch.auto_sync_times !== undefined
            ? normalizeAutoSyncTimes(patch.auto_sync_times)
            : cur.auto_sync_times;
        const nextLookback = patch.auto_sync_lookback_days !== undefined
            ? normalizeLookbackDays(patch.auto_sync_lookback_days)
            : cur.auto_sync_lookback_days;
        const nextHistory = Array.isArray(patch.auto_sync_history)
            ? patch.auto_sync_history.slice(0, 10)
            : cur.auto_sync_history;

        const updated = {
            host: nextHost,
            port: DEFAULT_IMAP_PORT,
            email: nextEmail,
            password: nextPassword,
            folder: nextFolder,
            last_sync_at: patch.last_sync_at !== undefined ? patch.last_sync_at : cur.last_sync_at,
            auto_sync_enabled: nextAutoEnabled,
            auto_sync_times: nextAutoTimes,
            auto_sync_lookback_days: nextLookback,
            auto_sync_last_run_at: patch.auto_sync_last_run_at !== undefined ? patch.auto_sync_last_run_at : cur.auto_sync_last_run_at,
            auto_sync_last_slot: patch.auto_sync_last_slot !== undefined ? patch.auto_sync_last_slot : cur.auto_sync_last_slot,
            auto_sync_last_status: patch.auto_sync_last_status !== undefined ? patch.auto_sync_last_status : cur.auto_sync_last_status,
            auto_sync_last_summary: patch.auto_sync_last_summary !== undefined ? patch.auto_sync_last_summary : cur.auto_sync_last_summary,
            auto_sync_history: nextHistory
        };

        await pool.query(`
            INSERT INTO system_settings (setting_key, setting_value)
            VALUES ('email_invoice_config', $1)
            ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value
        `, [JSON.stringify(updated)]);

        return this.getPublicConfig();
    },

    _createClient: function ({ host, email, password }) {
        const validHost = validateImapHost(host);
        if (!email || !password) {
            throw new Error('Vui lòng nhập đầy đủ Địa chỉ Email Zoho và Mật khẩu ứng dụng (App Password)!');
        }
        return new ImapFlow({
            host: validHost,
            port: DEFAULT_IMAP_PORT,
            secure: true,
            auth: { user: email, pass: password },
            logger: false,
            connectionTimeout: 15000,
            greetingTimeout: 12000,
            socketTimeout: 35000
        });
    },

    /**
     * Kiểm tra kết nối Zoho Mail IMAP & trả về danh sách thư mục có sẵn
     */
    testConnection: async function (override = {}) {
        const cur = await this.getConfig();
        const primaryHost = validateImapHost(override.host || cur.host);
        const email = String(override.email !== undefined ? override.email : cur.email).trim();
        const rawPass = override.password !== undefined ? String(override.password) : '';
        const basePassword = (rawPass && !rawPass.includes('•')) ? rawPass.trim() : cur._password;
        const folder = String(override.folder || cur.folder || 'INBOX').trim() || 'INBOX';

        if (!email || !basePassword) {
            throw new Error('Vui lòng nhập đầy đủ Địa chỉ Email Zoho và Mật khẩu ứng dụng (App Password)!');
        }

        // Xây dựng danh sách thử thông minh:
        // 1) Host & password gốc (đã trim đầu/cuối)
        // 2) Nếu App Password copy từ Zoho/Gmail có dấu cách ở giữa -> thử bản xóa khoảng trắng
        // 3) Nếu dùng imappro.zoho.com thất bại -> thử fallback sang imap.zoho.com (và ngược lại)
        const passCandidates = [basePassword];
        const compactPass = basePassword.replace(/\s+/g, '');
        if (compactPass && compactPass !== basePassword) passCandidates.push(compactPass);

        const hostCandidates = [primaryHost];
        if (primaryHost === 'imappro.zoho.com') hostCandidates.push('imap.zoho.com');
        else if (primaryHost === 'imap.zoho.com') hostCandidates.push('imappro.zoho.com');

        let lastErr = null;
        let lastHost = primaryHost;

        for (const tryHost of hostCandidates) {
            for (const tryPass of passCandidates) {
                const client = this._createClient({ host: tryHost, email, password: tryPass });
                try {
                    await client.connect();
                    const mailboxes = await client.list();
                    const folders = (mailboxes || []).map(m => m.path).filter(Boolean).slice(0, 40);
                    let totalMessages = 0;
                    try {
                        const st = await client.status(folder, { messages: true, unseen: true });
                        totalMessages = Number(st?.messages || 0);
                    } catch (_) {}
                    await client.logout().catch(() => {});

                    if (override.save_credentials !== false) {
                        await this.saveConfig({ host: tryHost, email, password: tryPass, folder });
                    }

                    return {
                        connected: true,
                        host: tryHost,
                        email,
                        folder,
                        total_messages: totalMessages,
                        folders,
                        message: `✅ Kết nối Zoho Mail thành công (${email} @ ${tryHost})! Thư mục "${folder}" có ${totalMessages} email.`
                    };
                } catch (err) {
                    try { client.close(); } catch (_) {}
                    lastErr = err;
                    lastHost = tryHost;
                }
            }
        }

        throw new Error(translateImapError(lastErr, lastHost));
    },

    /**
     * Quét hộp thư Zoho Mail theo khoảng ngày và bóc tách toàn bộ hóa đơn XML/ZIP + PDF đính kèm
     */
    pullInvoicesFromMailbox: async function ({
        fromDate,
        toDate,
        folder,
        maxEmails = 350,
        includePdfOnly = true
    } = {}) {
        const cfg = await this.getConfig();
        if (!cfg.is_configured) {
            throw new Error('Chưa cấu hình tài khoản Zoho Mail cho công ty này! Hãy nhập Email & Mật khẩu ứng dụng Zoho trước.');
        }

        const targetFolder = String(folder || cfg.folder || 'INBOX').trim() || 'INBOX';
        const todayVn = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
        const startYmd = fromDate || (todayVn.slice(0, 8) + '01');
        const endYmd = toDate || todayVn;

        const sinceDate = new Date(`${startYmd}T00:00:00Z`);
        const beforeDate = new Date(new Date(`${endYmd}T00:00:00Z`).getTime() + 2 * 86400 * 1000); // +2 ngày để không lệch múi giờ VN
        if (isNaN(sinceDate.getTime()) || isNaN(beforeDate.getTime())) {
            throw new Error('Khoảng ngày quét email không hợp lệ.');
        }

        const client = this._createClient({ host: cfg.host, email: cfg.email, password: cfg._password });
        let lock = null;
        try {
            await client.connect();
            lock = await client.getMailboxLock(targetFolder);

            const uids = await client.search({ since: sinceDate, before: beforeDate }, { uid: true });
            const sortedUids = (Array.isArray(uids) ? uids : []).sort((a, b) => b - a); // Mới nhất trước

            // Bước 1: Quét nhanh cấu trúc bodyStructure để lọc các email có tệp đính kèm XML/ZIP (và PDF hóa đơn nếu bật)
            const candidateUids = [];
            const scanLimit = Math.min(sortedUids.length, 2000);
            const sliceUids = sortedUids.slice(0, scanLimit);

            if (sliceUids.length > 0) {
                for await (const msg of client.fetch(sliceUids, { uid: true, bodyStructure: true, envelope: true }, { uid: true })) {
                    const hasXmlZip = bodyStructureHasPotentialAttachment(msg.bodyStructure, false);
                    const hasPdf = includePdfOnly && !hasXmlZip && bodyStructureHasPotentialAttachment(msg.bodyStructure, true);
                    if (hasXmlZip || hasPdf) {
                        candidateUids.push(msg.uid);
                    }
                    if (candidateUids.length >= maxEmails) break;
                }
            }

            // Bước 2: Tải & bóc tách nội dung các email ứng viên
            const extractedInvoices = [];
            const pdfOnlyEntries = [];
            let emailsParsed = 0;

            if (candidateUids.length > 0) {
                for await (const msg of client.fetch(candidateUids, { uid: true, source: true, envelope: true }, { uid: true })) {
                    emailsParsed++;
                    try {
                        const mail = await simpleParser(msg.source);
                        const found = extractInvoicesFromAttachments(mail.attachments || []);
                        const mailSubject = String(mail.subject || '').trim();
                        const mailFrom = String(mail.from?.text || '').trim();
                        const mailDate = mail.date ? mail.date.toISOString().slice(0, 10) : '';
                        if (found.length > 0) {
                            for (const item of found) {
                                extractedInvoices.push({
                                    ...item,
                                    mailSubject,
                                    mailFrom,
                                    mailDate,
                                    uid: msg.uid
                                });
                            }
                        } else if (includePdfOnly) {
                            const pdfs = extractPdfAttachmentsOnly(mail.attachments || []);
                            for (const pdfFile of pdfs) {
                                pdfOnlyEntries.push({
                                    pdfFile,
                                    mailSubject,
                                    mailFrom,
                                    mailDate,
                                    uid: msg.uid
                                });
                            }
                        }
                    } catch (_) {}
                }
            }

            lock.release();
            lock = null;
            await client.logout().catch(() => {});

            await this.saveConfig({ last_sync_at: new Date().toISOString() }).catch(() => {});

            return {
                folder: targetFolder,
                email: cfg.email,
                total_in_range: sortedUids.length,
                scanned_headers: sliceUids.length,
                matched_attachment_emails: emailsParsed,
                invoices: extractedInvoices,
                pdf_only: pdfOnlyEntries
            };
        } catch (err) {
            if (lock) { try { lock.release(); } catch (_) {} }
            try { client.close(); } catch (_) {}
            throw new Error(translateImapError(err, cfg.host));
        }
    },

    /**
     * Tìm nhanh XML + PDF của ĐÚNG 1 hóa đơn trong Zoho Mail theo khung ngày ±21 ngày quanh ngày lập HĐ
     */
    searchSingleInvoiceInMailbox: async function ({
        invoiceNo,
        invoiceSymbol,
        vendorTaxCode,
        vendorName,
        expenseDate,
        folder
    } = {}) {
        const cleanNo = String(invoiceNo || '').trim().replace(/^0+/, '');
        const cleanMst = String(vendorTaxCode || '').replace(/[^0-9-]/g, '').trim();
        const cleanSym = String(invoiceSymbol || '').trim().toUpperCase().replace(/^1/, '');
        if (!cleanNo) throw new Error('Hóa đơn chưa có Số hóa đơn để tìm trong Zoho Mail.');

        const baseMs = expenseDate ? new Date(`${String(expenseDate).slice(0, 10)}T00:00:00Z`).getTime() : Date.now();
        const safeBaseMs = isNaN(baseMs) ? Date.now() : baseMs;
        const fromYmd = new Date(safeBaseMs - 3 * 86400 * 1000).toISOString().slice(0, 10);
        const toYmd = new Date(safeBaseMs + 25 * 86400 * 1000).toISOString().slice(0, 10);

        const pulled = await this.pullInvoicesFromMailbox({
            fromDate: fromYmd,
            toDate: toYmd,
            folder,
            maxEmails: 120,
            includePdfOnly: true
        });

        // 1. Ưu tiên khớp chính xác XML theo (MST + Số HĐ bỏ số 0 đầu)
        const xmlMatch = pulled.invoices.find(entry => {
            const p = entry.parsed || {};
            const pNo = String(p.invoice_no || '').trim().replace(/^0+/, '');
            const pMst = String(p.vendor_tax_code || '').replace(/[^0-9-]/g, '').trim();
            const pSym = String(p.invoice_symbol || '').trim().toUpperCase().replace(/^1/, '');
            if (pNo !== cleanNo) return false;
            if (cleanMst && pMst && pMst !== cleanMst) return false;
            if (cleanSym && pSym && pSym !== cleanSym) return false;
            return true;
        });
        if (xmlMatch) {
            return { found: true, kind: 'XML_PAIR', entry: xmlMatch, scanned: pulled.total_in_range };
        }

        // 2. Fallback: tìm PDF-only có số hóa đơn khớp trong tên file hoặc tiêu đề email
        const noRx = new RegExp(`(^|[^0-9])0*${cleanNo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^0-9]|$)`);
        const pdfMatch = (pulled.pdf_only || []).find(entry => {
            const hay = `${entry.pdfFile?.name || ''} ${entry.mailSubject || ''}`;
            return noRx.test(hay);
        });
        if (pdfMatch) {
            return { found: true, kind: 'PDF_ONLY', entry: pdfMatch, scanned: pulled.total_in_range };
        }

        return { found: false, kind: 'NONE', scanned: pulled.total_in_range, fromYmd, toYmd };
    }
};

module.exports = emailInvoiceService;
