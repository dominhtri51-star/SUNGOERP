const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const googleDriveService = require('../services/googleDrive.service');
const pool = require('../config/database');
const rateLimit = require('express-rate-limit');

let wpPrivateFilesTableReady = null;
function ensureWpPrivateFilesTable() {
    if (!wpPrivateFilesTableReady) {
        const db = (pool && pool.hq) ? pool.hq : pool;
        wpPrivateFilesTableReady = db.query(`
            CREATE TABLE IF NOT EXISTS workplace_private_files (
                filename VARCHAR(255) PRIMARY KEY,
                gcs_path TEXT NOT NULL,
                bucket VARCHAR(120) NOT NULL DEFAULT 'sungo-erp-private',
                original_name TEXT DEFAULT '',
                mime_type VARCHAR(150) DEFAULT 'application/octet-stream',
                file_size BIGINT DEFAULT 0,
                uploader_id INTEGER,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `).catch(() => { wpPrivateFilesTableReady = null; });
    }
    return wpPrivateFilesTableReady;
}

// ---- Khách CHƯA đăng nhập (trang bảo hành công khai) chỉ được tải ẢNH vào thư mục bảo hành ----
const ANON_SUBFOLDERS = new Set(['warranties', 'warranty-claims']);
const ANON_IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'jfif']);
const ANON_MAX_BYTES = 10 * 1024 * 1024;
const anonUploadLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: '⚠️ Bạn đã tải lên quá nhiều ảnh. Vui lòng thử lại sau 15 phút.' }
});
function requireStaff(req, res, next) {
    if (req.user) return next();
    return res.status(401).json({ success: false, code: 'UNAUTHORIZED', error: 'Yêu cầu đăng nhập để tải file!' });
}
// Thư mục dành riêng cho hệ thống – không cho tải file vào qua API
function cleanSubfolderName(v) {
    const sub = String(v || 'general').replace(/[^a-zA-Z0-9_-]/g, '') || 'general';
    return sub.toLowerCase() === 'backups' ? 'general' : sub;
}

const ALLOWED_EXTENSIONS = new Set([
    'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'heic', 'heif', 'avif',
    'jfif', 'pjpeg', 'pjp', 'tif', 'tiff',
    'pdf', 'xlsx', 'xls', 'csv', 'doc', 'docx', 'txt', 'zip',
    'webm', 'mp3', 'mp4', 'm4a', 'ogg', 'wav', 'aac'
]);
const BLOCKED_EXTENSIONS = new Set([
    'html', 'htm', 'xhtml', 'svg', 'xml', 'exe', 'bat', 'cmd', 'sh', 'php', 'js', 'vbs', 'scr', 'msi', 'bin'
]);
const SAFE_IMAGE_MIMES = new Set([
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif',
    'image/bmp', 'image/heic', 'image/heif', 'image/avif', 'image/tiff'
]);

function isSafeFile(originalname, mimetype = '') {
    const mime = String(mimetype || '').toLowerCase().trim();
    if (!originalname) {
        return SAFE_IMAGE_MIMES.has(mime);
    }
    const parts = originalname.toLowerCase().split('.');
    if (parts.length < 2) {
        return SAFE_IMAGE_MIMES.has(mime);
    }
    const ext = parts.pop();
    if (BLOCKED_EXTENSIONS.has(ext)) return false;
    return ALLOWED_EXTENSIONS.has(ext);
}

// Sử dụng MemoryStorage để nhận buffer trực tiếp và chuyển tới Google Drive / Local Storage Service
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 50 * 1024 * 1024 } // Tối đa 50MB
});

// Middleware linh hoạt nhận field 'image', 'file', 'proof_file', 'signed_file' hoặc 'audio'
const uploadFlexible = upload.fields([
    { name: 'image', maxCount: 1 },
    { name: 'file', maxCount: 1 },
    { name: 'proof_file', maxCount: 1 },
    { name: 'signed_file', maxCount: 1 },
    { name: 'audio', maxCount: 1 }
]);

/**
 * GET /api/upload/drive-status
 * Kiểm tra trạng thái kết nối Google Drive API
 */
router.get('/drive-status', requireStaff, async (req, res) => {
    try {
        const status = await googleDriveService.checkStatus();
        res.json({ success: true, ...status });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * POST /api/upload
 * Upload 1 file ảnh, tài liệu hoặc file ghi âm thoại
 */
// Khách chưa đăng nhập: giới hạn tần suất + dung lượng nhỏ hơn
const anonUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: ANON_MAX_BYTES, files: 1 } }).single('image');
function uploadGate(req, res, next) {
    if (req.user) return uploadFlexible(req, res, next);
    anonUploadLimiter(req, res, () => anonUpload(req, res, (err) => {
        if (err) {
            const tooBig = err.code === 'LIMIT_FILE_SIZE';
            return res.status(tooBig ? 413 : 400).json({ success: false, error: tooBig ? 'Ảnh quá lớn (tối đa 10MB).' : 'Chỉ được tải lên 1 ảnh (trường "image").' });
        }
        const f = req.file;
        const ext = f ? String(f.originalname || '').toLowerCase().split('.').pop() : '';
        const sub = String(req.body.subfolder || '');
        if (!f || !ANON_SUBFOLDERS.has(sub) || !ANON_IMAGE_EXT.has(ext) || !/^image\//.test(String(f.mimetype || ''))) {
            return res.status(401).json({ success: false, code: 'UNAUTHORIZED', error: 'Khách chưa đăng nhập chỉ được tải ảnh bảo hành (jpg, png, webp, heic).' });
        }
        next();
    }));
}

router.post('/', uploadGate, async (req, res) => {
    try {
        const file = req.files?.audio?.[0] || req.files?.image?.[0] || req.files?.file?.[0] || req.files?.proof_file?.[0] || req.files?.signed_file?.[0] || req.file;

        if (!file) {
            return res.status(400).json({ success: false, error: 'Chưa nhận được file upload!' });
        }

        if (!isSafeFile(file.originalname, file.mimetype)) {
            return res.status(400).json({
                success: false,
                error: '⛔ Định dạng file không được phép tải lên! Hệ thống chỉ hỗ trợ ảnh, tài liệu và file ghi âm thoại (.webm, .mp3, .m4a, .ogg, .wav).'
            });
        }

        const subfolder = cleanSubfolderName(req.body.subfolder);
        const isWorkplacePrivate = (subfolder.toLowerCase() === 'workplace' || req.body.private === '1' || req.body.private === 'true');
        if (isWorkplacePrivate) {
            if (!req.user) {
                return res.status(401).json({ success: false, code: 'UNAUTHORIZED', error: 'Yêu cầu đăng nhập nhân viên để tải tài liệu nội bộ!' });
            }
            const result = await googleDriveService.uploadFile({
                buffer: file.buffer,
                originalname: file.originalname,
                mimetype: file.mimetype,
                subfolder: 'workplace',
                isPrivate: true
            });
            if (!result || !result.success) {
                return res.status(500).json({ success: false, error: (result && result.error) || 'Không thể lưu tài liệu bảo mật!' });
            }
            try {
                await ensureWpPrivateFilesTable();
                const db = (pool && pool.hq) ? pool.hq : pool;
                await db.query(`
                    INSERT INTO workplace_private_files (filename, gcs_path, bucket, original_name, mime_type, file_size, uploader_id)
                    VALUES ($1, $2, $3, $4, $5, $6, $7)
                    ON CONFLICT (filename) DO UPDATE
                    SET gcs_path = EXCLUDED.gcs_path, bucket = EXCLUDED.bucket, original_name = EXCLUDED.original_name,
                        mime_type = EXCLUDED.mime_type, file_size = EXCLUDED.file_size
                `, [
                    result.fileName,
                    result.gcsPath || `workplace/${result.fileName}`,
                    result.bucket || googleDriveService.gcsPrivateBucketName || 'sungo-erp-private',
                    file.originalname || result.fileName,
                    result.mimeType || file.mimetype || 'application/octet-stream',
                    result.size || file.size || 0,
                    req.user.id || null
                ]);
            } catch (dbErr) {
                console.warn('⚠️ [Upload] Không ghi được metadata workplace_private_files:', dbErr.message);
            }

            const protectedUrl = `/api/workplace/files/${encodeURIComponent(result.fileName)}`;
            return res.json({
                success: true,
                url: protectedUrl,
                downloadUrl: `${protectedUrl}?download=1`,
                storage: result.storage,
                isPrivate: true,
                fileName: result.fileName,
                originalName: file.originalname || result.fileName
            });
        }

        const result = await googleDriveService.uploadFile({
            buffer: file.buffer,
            originalname: file.originalname,
            mimetype: file.mimetype,
            subfolder: subfolder
        });

        res.json({
            success: true,
            url: result.url,
            storage: result.storage,
            fileId: result.fileId || null,
            webViewLink: result.webViewLink || null,
            downloadUrl: result.downloadUrl || null,
            fileName: result.fileName
        });
    } catch (error) {
        console.error('LỖI UPLOAD FILE:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

function isBlockedHost(host) {
    if (!host) return true;
    host = host.toLowerCase().trim();
    if (host === 'localhost' || host === 'metadata.google.internal' || host === 'metadata') return true;
    if (host.endsWith('.internal') || host.endsWith('.local') || host.endsWith('.lan')) return true;
    
    const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4Match) {
        const [, a, b, c, d] = ipv4Match.map(Number);
        if (a === 0 || a === 127) return true; // 0.0.0.0/8, 127.0.0.0/8
        if (a === 10) return true; // 10.0.0.0/8
        if (a === 172 && (b >= 16 && b <= 31)) return true; // 172.16.0.0/12
        if (a === 192 && b === 168) return true; // 192.168.0.0/16
        if (a === 169 && b === 254) return true; // 169.254.0.0/16 (Cloud Metadata, Link-Local)
    }
    
    if (host === '::1' || host === '::' || host.startsWith('fe80:') || host.startsWith('fc00:') || host.startsWith('fd00:')) return true;
    return false;
}

/**
 * POST /api/upload/from-url
 * Tải ảnh từ URL (Google Drive, CDN ngoài, web) và lưu trữ vĩnh viễn trên Cloud Storage
 */
router.post('/from-url', async (req, res) => {
    try {
        if (!req.user) {
            return res.status(401).json({ success: false, error: 'Yêu cầu đăng nhập tài khoản nội bộ!' });
        }

        let { url, subfolder = 'products' } = req.body;
        subfolder = cleanSubfolderName(subfolder);
        if (!url || typeof url !== 'string') {
            return res.status(400).json({ success: false, error: 'Thiếu đường dẫn URL ảnh!' });
        }

        url = url.trim();

        // Chống SSRF: Kiểm tra giao thức và hostname
        let parsedUrl;
        try {
            parsedUrl = new URL(url);
        } catch (e) {
            return res.status(400).json({ success: false, error: 'URL không đúng định dạng!' });
        }

        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
            return res.status(400).json({ success: false, error: 'Chỉ chấp nhận liên kết http:// hoặc https://!' });
        }

        if (isBlockedHost(parsedUrl.hostname)) {
            return res.status(403).json({ success: false, error: '⛔ Không cho phép tải từ IP nội bộ hoặc Cloud Metadata (SSRF Protection)!' });
        }

        // Chuyển đổi nếu là link Google Drive
        const driveMatch1 = url.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i);
        const driveMatch2 = url.match(/drive\.google\.com\/(?:open|uc)\?(?:.*&)?id=([a-zA-Z0-9_-]+)/i);
        const fileId = (driveMatch1 && driveMatch1[1]) || (driveMatch2 && driveMatch2[1]);
        
        let fetchUrl = url;
        if (fileId) {
            // Dùng direct download link của Google Drive
            fetchUrl = `https://lh3.googleusercontent.com/d/${fileId}`;
        }

        const response = await fetch(fetchUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
            }
        });

        if (!response.ok) {
            // Thử fallback link download dự phòng của Drive
            if (fileId) {
                const fallbackRes = await fetch(`https://drive.google.com/uc?export=download&id=${fileId}`);
                if (fallbackRes.ok) {
                    const arrayBuf = await fallbackRes.arrayBuffer();
                    const buffer = Buffer.from(arrayBuf);
                    const mime = fallbackRes.headers.get('content-type') || 'image/jpeg';
                    if (!mime.startsWith('image/')) {
                        return res.status(400).json({ success: false, error: 'Tệp tải về không phải là hình ảnh hợp lệ!' });
                    }
                    const result = await googleDriveService.uploadFile({
                        buffer,
                        originalname: `drive_${fileId}.jpg`,
                        mimetype: mime,
                        subfolder: subfolder
                    });
                    return res.json({ success: true, ...result });
                }
            }
            return res.status(400).json({ success: false, error: `Không thể tải ảnh từ URL (Mã lỗi: ${response.status})` });
        }

        const arrayBuf = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuf);
        const contentType = response.headers.get('content-type') || 'image/jpeg';

        if (!contentType.startsWith('image/')) {
            return res.status(400).json({ success: false, error: 'Tệp tải về không phải là hình ảnh hợp lệ!' });
        }
        
        let ext = '.jpg';
        if (contentType.includes('png')) ext = '.png';
        else if (contentType.includes('webp')) ext = '.webp';
        else if (contentType.includes('gif')) ext = '.gif';

        const fileName = fileId ? `drive_${fileId}${ext}` : `imported_${Date.now()}${ext}`;

        const result = await googleDriveService.uploadFile({
            buffer,
            originalname: fileName,
            mimetype: contentType,
            subfolder: subfolder
        });

        res.json({
            success: true,
            url: result.url,
            storage: result.storage,
            fileName: result.fileName,
            downloadUrl: result.downloadUrl
        });
    } catch (error) {
        console.error('LỖI UPLOAD TỪ URL:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/upload/multiple
 * Upload nhiều file cùng lúc
 */
router.post('/multiple', requireStaff, upload.array('files', 20), async (req, res) => {
    try {
        if (!req.files || req.files.length === 0) {
            return res.status(400).json({ success: false, error: 'Chưa nhận được file nào!' });
        }

        const unsafeFile = req.files.find(f => !isSafeFile(f.originalname, f.mimetype));
        if (unsafeFile) {
            return res.status(400).json({
                success: false,
                error: `⛔ File "${unsafeFile.originalname}" không được phép tải lên!`
            });
        }

        const subfolder = cleanSubfolderName(req.body.subfolder);
        const uploadPromises = req.files.map(file =>
            googleDriveService.uploadFile({
                buffer: file.buffer,
                originalname: file.originalname,
                mimetype: file.mimetype,
                subfolder: subfolder
            })
        );

        const results = await Promise.all(uploadPromises);
        res.json({
            success: true,
            files: results
        });
    } catch (error) {
        console.error('LỖI UPLOAD MULTIPLE:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

module.exports = router;
