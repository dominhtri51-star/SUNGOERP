const express = require('express');
const crypto = require('crypto');
const https = require('https');
const path = require('path');
const router = express.Router();
const pool = require('../config/database');
const gdriveService = require('../services/googleDrive.service');
const mediaTranscoder = require('../services/mediaTranscoder.service');

// Giới hạn tối đa 10 GB mỗi file (10 * 1024^3 bytes)
const MAX_MEDIA_FILE_BYTES = 10 * 1024 * 1024 * 1024;
const DEFAULT_CHUNK_BYTES = 16 * 1024 * 1024; // 16 MB (chuẩn tối ưu GCS HTTP/3 — giảm tối đa độ trễ giữa các gói)
const PARALLEL_THRESHOLD_BYTES = 24 * 1024 * 1024; // File > 24 MB tự tách đa luồng song song
const MAX_GCS_COMPOSE_PARTS = 32; // Giới hạn ghép gốc của Google Cloud Storage combine()

const VALID_CATEGORIES = new Set([
    'CLIP_QUANG_CAO',
    'VIDEO_SAN_PHAM',
    'HINH_ANH_SP',
    'CONG_TRINH',
    'TAI_LIEU_MKT',
    'KHAC'
]);

const DEFAULT_FOLDERS = [
    { name: 'Clip Quảng Cáo (FB / TikTok / YouTube)', category: 'CLIP_QUANG_CAO' },
    { name: 'Video Sản Phẩm (Pin / Inverter / Lưu Trữ)', category: 'VIDEO_SAN_PHAM' },
    { name: 'Hình Ảnh Sản Phẩm & Banner', category: 'HINH_ANH_SP' },
    { name: 'Video & Ảnh Công Trình Thực Tế', category: 'CONG_TRINH' },
    { name: 'File Thiết Kế & Tài Liệu Marketing', category: 'TAI_LIEU_MKT' }
];

let schemaReadyPromise = null;
function ensureMediaLibrarySchema() {
    if (!schemaReadyPromise) {
        schemaReadyPromise = (async () => {
            await pool.query(`
                CREATE TABLE IF NOT EXISTS media_library_folders (
                    id SERIAL PRIMARY KEY,
                    name VARCHAR(160) NOT NULL,
                    category VARCHAR(50) NOT NULL DEFAULT 'CLIP_QUANG_CAO',
                    parent_id INTEGER REFERENCES media_library_folders(id) ON DELETE CASCADE,
                    company_code VARCHAR(32) DEFAULT 'ALL',
                    created_by INTEGER,
                    created_by_name VARCHAR(150) DEFAULT '',
                    created_at TIMESTAMPTZ DEFAULT NOW()
                );

                CREATE TABLE IF NOT EXISTS media_library_files (
                    id SERIAL PRIMARY KEY,
                    title VARCHAR(255) NOT NULL,
                    original_name VARCHAR(255) NOT NULL,
                    category VARCHAR(50) NOT NULL DEFAULT 'CLIP_QUANG_CAO',
                    folder_id INTEGER REFERENCES media_library_folders(id) ON DELETE SET NULL,
                    media_type VARCHAR(30) NOT NULL DEFAULT 'VIDEO',
                    mime_type VARCHAR(150) DEFAULT 'application/octet-stream',
                    file_size BIGINT NOT NULL DEFAULT 0,
                    duration_seconds INTEGER DEFAULT NULL,
                    width INTEGER DEFAULT NULL,
                    height INTEGER DEFAULT NULL,
                    tags TEXT DEFAULT '',
                    description TEXT DEFAULT '',
                    product_sku VARCHAR(120) DEFAULT '',
                    storage_provider VARCHAR(30) DEFAULT 'GCS',
                    gcs_path TEXT NOT NULL,
                    public_url TEXT NOT NULL,
                    thumbnail_gcs_path TEXT DEFAULT '',
                    thumbnail_url TEXT DEFAULT '',
                    company_code VARCHAR(32) DEFAULT 'ALL',
                    uploaded_by INTEGER,
                    uploaded_by_name VARCHAR(150) DEFAULT '',
                    download_count INTEGER DEFAULT 0,
                    status VARCHAR(20) DEFAULT 'ACTIVE',
                    created_at TIMESTAMPTZ DEFAULT NOW(),
                    updated_at TIMESTAMPTZ DEFAULT NOW()
                );

                CREATE INDEX IF NOT EXISTS idx_media_lib_files_cat_status ON media_library_files (status, category, created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_media_lib_files_folder ON media_library_files (folder_id);
                CREATE INDEX IF NOT EXISTS idx_media_lib_files_type ON media_library_files (media_type);

                ALTER TABLE media_library_folders ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT TRUE;
                ALTER TABLE media_library_files ADD COLUMN IF NOT EXISTS hls_url TEXT DEFAULT '';
                ALTER TABLE media_library_files ADD COLUMN IF NOT EXISTS hls_prefix TEXT DEFAULT '';
                ALTER TABLE media_library_files ADD COLUMN IF NOT EXISTS transcode_status VARCHAR(30) DEFAULT 'NONE';
                ALTER TABLE media_library_files ADD COLUMN IF NOT EXISTS transcode_job_name TEXT DEFAULT '';
                ALTER TABLE media_library_files ADD COLUMN IF NOT EXISTS transcode_error TEXT DEFAULT '';
            `);

            const cnt = await pool.query(`SELECT COUNT(*)::int AS c FROM media_library_folders`);
            if ((cnt.rows[0]?.c || 0) === 0) {
                for (const f of DEFAULT_FOLDERS) {
                    await pool.query(
                        `INSERT INTO media_library_folders (name, category, company_code, created_by_name) VALUES ($1, $2, 'ALL', 'Hệ thống')`,
                        [f.name, f.category]
                    );
                }
            }

            // Tự động gán các file đã tải trước đó (chưa có folder_id) vào đúng thư mục gốc theo phân loại
            await pool.query(`
                UPDATE media_library_files f
                SET folder_id = (
                    SELECT fld.id FROM media_library_folders fld
                    WHERE fld.parent_id IS NULL AND fld.category = f.category
                    ORDER BY fld.id ASC LIMIT 1
                )
                WHERE f.folder_id IS NULL AND f.status = 'ACTIVE'
            `).catch(() => {});
        })().catch((err) => {
            schemaReadyPromise = null;
            console.error('[MediaLibrary] ensureMediaLibrarySchema error:', err.message);
            throw err;
        });
    }
    return schemaReadyPromise;
}

ensureMediaLibrarySchema().catch(() => {});

function detectMediaType(mimeType = '', fileName = '') {
    const m = String(mimeType || '').toLowerCase();
    const ext = path.extname(String(fileName || '')).toLowerCase();
    if (m.startsWith('video/') || ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.wmv', '.flv', '.ts', '.3gp'].includes(ext)) {
        return 'VIDEO';
    }
    if (m.startsWith('image/') || ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.heif', '.svg', '.bmp'].includes(ext)) {
        return 'IMAGE';
    }
    if (m.startsWith('audio/') || ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac'].includes(ext)) {
        return 'AUDIO';
    }
    if (['.psd', '.ai', '.fig', '.sketch', '.prproj', '.aep', '.pdf', '.cdr', '.eps', '.zip', '.rar', '.7z'].includes(ext)) {
        return 'DESIGN';
    }
    return 'OTHER';
}

function sanitizeFileName(rawName = 'media_file') {
    const base = path.basename(String(rawName || 'media_file')).trim();
    const ext = path.extname(base).toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 12);
    const stem = base.slice(0, base.length - path.extname(base).length)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/gi, 'd')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 80) || 'media';
    return `${stem}${ext}`;
}

function isPrivilegedUser(user) {
    const role = String(user?.role || '').toUpperCase();
    return ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'DIRECTOR', 'TONG_GIAM_DOC'].includes(role);
}

function resolveAllowedOrigin(req) {
    const rawOrigin = String(req.headers.origin || '').trim();
    const allowed = new Set([
        'https://app.sungo.vn',
        'https://gialai.sungo.vn',
        'https://bmt.sungo.vn',
        'https://shop.sungo.vn',
        'http://localhost:3000',
        'capacitor://localhost'
    ]);
    if (allowed.has(rawOrigin)) return rawOrigin;
    return 'https://app.sungo.vn';
}

/**
 * 1. GET /api/media-library/list
 * Danh sách file media + thư mục + thống kê dung lượng
 */
router.get('/list', async (req, res) => {
    try {
        await ensureMediaLibrarySchema();
        mediaTranscoder.syncPendingTranscodesInBackground().catch(() => {});

        const category = String(req.query.category || '').trim().toUpperCase();
        const rawFolderId = String(req.query.folder_id || '').trim().toLowerCase();
        const folderId = parseInt(rawFolderId, 10);
        const mediaType = String(req.query.media_type || '').trim().toUpperCase();
        const publicOnly = String(req.query.public_only || '').trim() === '1';
        const q = String(req.query.q || '').trim();
        const sort = String(req.query.sort || 'newest').trim().toLowerCase();
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 36, 1), 100);
        const offset = (page - 1) * limit;

        const where = [`f.status = 'ACTIVE'`];
        const params = [];

        if (category && category !== 'ALL' && VALID_CATEGORIES.has(category)) {
            params.push(category);
            where.push(`f.category = $${params.length}`);
        }
        if (rawFolderId === 'root') {
            where.push(`f.folder_id IS NULL`);
        } else if (Number.isFinite(folderId) && folderId > 0) {
            params.push(folderId);
            where.push(`f.folder_id = $${params.length}`);
        }
        if (mediaType && mediaType !== 'ALL' && ['VIDEO', 'IMAGE', 'AUDIO', 'DESIGN', 'OTHER'].includes(mediaType)) {
            params.push(mediaType);
            where.push(`f.media_type = $${params.length}`);
        }
        if (q) {
            params.push(`%${q}%`);
            const idx = params.length;
            where.push(`(
                f.title ILIKE $${idx}
                OR f.original_name ILIKE $${idx}
                OR COALESCE(f.tags, '') ILIKE $${idx}
                OR COALESCE(f.product_sku, '') ILIKE $${idx}
                OR COALESCE(f.description, '') ILIKE $${idx}
                OR COALESCE(f.uploaded_by_name, '') ILIKE $${idx}
            )`);
        }

        if (publicOnly) {
            where.push(`(
                f.folder_id IS NULL OR NOT EXISTS (
                    WITH RECURSIVE anc AS (
                        SELECT id, parent_id, is_public FROM media_library_folders WHERE id = f.folder_id
                        UNION ALL
                        SELECT p.id, p.parent_id, p.is_public FROM media_library_folders p JOIN anc a ON a.parent_id = p.id
                    )
                    SELECT 1 FROM anc WHERE COALESCE(is_public, TRUE) = FALSE
                )
            )`);
        }

        let orderBy = 'f.created_at DESC, f.id DESC';
        if (sort === 'largest') orderBy = 'f.file_size DESC, f.created_at DESC';
        else if (sort === 'most_downloaded') orderBy = 'f.download_count DESC, f.created_at DESC';
        else if (sort === 'name') orderBy = 'f.title ASC, f.created_at DESC';

        const whereSql = where.join(' AND ');

        const [countRes, itemsRes, statsRes, foldersRes] = await Promise.all([
            pool.query(`SELECT COUNT(*)::int AS total FROM media_library_files f WHERE ${whereSql}`, params),
            pool.query(`
                SELECT f.*, fld.name AS folder_name
                FROM media_library_files f
                LEFT JOIN media_library_folders fld ON fld.id = f.folder_id
                WHERE ${whereSql}
                ORDER BY ${orderBy}
                LIMIT $${params.length + 1} OFFSET $${params.length + 2}
            `, [...params, limit, offset]),
            pool.query(`
                SELECT
                    COUNT(*)::int AS total_files,
                    COALESCE(SUM(file_size), 0)::bigint AS total_bytes,
                    COUNT(*) FILTER (WHERE media_type = 'VIDEO')::int AS video_count,
                    COUNT(*) FILTER (WHERE media_type = 'IMAGE')::int AS image_count,
                    COUNT(*) FILTER (WHERE category = 'CLIP_QUANG_CAO')::int AS ads_count,
                    COUNT(*) FILTER (WHERE category = 'VIDEO_SAN_PHAM')::int AS product_video_count
                FROM media_library_files
                WHERE status = 'ACTIVE'
            `),
            pool.query(`
                SELECT fld.*,
                       COUNT(f.id) FILTER (WHERE f.status = 'ACTIVE')::int AS file_count,
                       COALESCE(SUM(f.file_size) FILTER (WHERE f.status = 'ACTIVE'), 0)::bigint AS folder_bytes
                FROM media_library_folders fld
                LEFT JOIN media_library_files f ON f.folder_id = fld.id
                GROUP BY fld.id
                ORDER BY fld.id ASC
            `)
        ]);

        // Tính đệ quy tổng số file + dung lượng + số thư mục con + trạng thái Mở/Đóng kế thừa từ thư mục cha
        const rawFolders = foldersRes.rows.map((f) => ({
            ...f,
            is_public: f.is_public !== false,
            effective_is_public: f.is_public !== false,
            inherited_closed: false,
            direct_file_count: Number(f.file_count || 0),
            direct_bytes: Number(f.folder_bytes || 0),
            file_count: Number(f.file_count || 0),
            folder_bytes: Number(f.folder_bytes || 0),
            subfolder_count: 0
        }));
        const byId = new Map(rawFolders.map((f) => [f.id, f]));
        const childrenMap = new Map();
        for (const f of rawFolders) {
            if (f.parent_id && byId.has(f.parent_id)) {
                if (!childrenMap.has(f.parent_id)) childrenMap.set(f.parent_id, []);
                childrenMap.get(f.parent_id).push(f);
                byId.get(f.parent_id).subfolder_count += 1;
            }
        }
        function aggregateFolder(folder, parentPublic = true, visited = new Set()) {
            if (visited.has(folder.id)) return { files: 0, bytes: 0 };
            visited.add(folder.id);
            folder.inherited_closed = !parentPublic;
            folder.effective_is_public = Boolean(parentPublic && folder.is_public);
            let files = folder.direct_file_count;
            let bytes = folder.direct_bytes;
            for (const ch of (childrenMap.get(folder.id) || [])) {
                const sub = aggregateFolder(ch, folder.effective_is_public, visited);
                files += sub.files;
                bytes += sub.bytes;
            }
            folder.file_count = files;
            folder.folder_bytes = bytes;
            return { files, bytes };
        }
        for (const f of rawFolders) {
            if (!f.parent_id) aggregateFolder(f, true);
        }

        const st = statsRes.rows[0] || {};
        res.json({
            success: true,
            items: itemsRes.rows.map((r) => {
                const fld = r.folder_id ? byId.get(Number(r.folder_id)) : null;
                return {
                    ...r,
                    file_size: Number(r.file_size || 0),
                    effective_is_public: fld ? fld.effective_is_public : true
                };
            }),
            total: countRes.rows[0]?.total || 0,
            page,
            limit,
            folders: publicOnly ? rawFolders.filter(f => f.effective_is_public) : rawFolders,
            stats: {
                total_files: Number(st.total_files || 0),
                total_bytes: Number(st.total_bytes || 0),
                video_count: Number(st.video_count || 0),
                image_count: Number(st.image_count || 0),
                ads_count: Number(st.ads_count || 0),
                product_video_count: Number(st.product_video_count || 0),
                max_file_bytes: MAX_MEDIA_FILE_BYTES,
                storage_provider: gdriveService.gcsBucket ? 'Google Cloud Storage (ASIA-SOUTHEAST1)' : 'Chưa cấu hình GCS'
            }
        });
    } catch (err) {
        console.error('[MediaLibrary] GET /list error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 2. POST /api/media-library/folders
 * Tạo thư mục mới
 */
router.post('/folders', async (req, res) => {
    try {
        await ensureMediaLibrarySchema();
        const name = String(req.body?.name || '').trim().slice(0, 160);
        const rawCat = String(req.body?.category || 'CLIP_QUANG_CAO').trim().toUpperCase();
        let category = VALID_CATEGORIES.has(rawCat) ? rawCat : 'KHAC';
        const parentIdRaw = parseInt(req.body?.parent_id, 10);
        const parentId = Number.isFinite(parentIdRaw) && parentIdRaw > 0 ? parentIdRaw : null;
        let isPublic = req.body?.is_public !== undefined ? Boolean(req.body.is_public) : true;

        if (!name) {
            return res.status(400).json({ success: false, error: 'Vui lòng nhập tên thư mục!' });
        }
        if (parentId) {
            const pRes = await pool.query(`SELECT category, is_public FROM media_library_folders WHERE id = $1`, [parentId]);
            if (pRes.rows.length) {
                if (VALID_CATEGORIES.has(pRes.rows[0].category)) category = pRes.rows[0].category;
                if (pRes.rows[0].is_public === false && req.body?.is_public === undefined) isPublic = false;
            }
        }

        const user = req.user || {};
        const ins = await pool.query(`
            INSERT INTO media_library_folders (name, category, parent_id, is_public, company_code, created_by, created_by_name)
            VALUES ($1, $2, $3, $4, 'ALL', $5, $6)
            RETURNING *
        `, [name, category, parentId, isPublic, user.id || null, user.full_name || user.username || 'Nhân viên']);

        res.json({ success: true, folder: ins.rows[0] });
    } catch (err) {
        console.error('[MediaLibrary] POST /folders error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 2.5 PATCH /api/media-library/folders/:id
 * Đổi tên hoặc chuyển chế độ Mở (công khai) / Đóng (nội bộ bắt buộc đăng nhập)
 */
router.patch('/folders/:id', async (req, res) => {
    try {
        await ensureMediaLibrarySchema();
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'ID thư mục không hợp lệ' });
        }
        const existing = await pool.query(`SELECT * FROM media_library_folders WHERE id = $1`, [id]);
        if (!existing.rows.length) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy thư mục' });
        }
        const folder = existing.rows[0];
        if (!isPrivilegedUser(req.user) && Number(folder.created_by) !== Number(req.user?.id)) {
            return res.status(403).json({ success: false, error: 'Chỉ Quản trị/Giám đốc hoặc người tạo mới được chỉnh sửa thư mục này' });
        }
        const nextName = req.body?.name !== undefined ? String(req.body.name || '').trim().slice(0, 160) : folder.name;
        if (!nextName) {
            return res.status(400).json({ success: false, error: 'Tên thư mục không được để trống' });
        }
        const nextPublic = req.body?.is_public !== undefined ? Boolean(req.body.is_public) : (folder.is_public !== false);
        const upd = await pool.query(
            `UPDATE media_library_folders SET name = $1, is_public = $2 WHERE id = $3 RETURNING *`,
            [nextName, nextPublic, id]
        );
        res.json({ success: true, folder: upd.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 3. DELETE /api/media-library/folders/:id
 * Xóa thư mục (chỉ Admin/Giám đốc hoặc người tạo; các file bên trong vẫn giữ nguyên, chuyển về chưa phân thư mục)
 */
router.delete('/folders/:id', async (req, res) => {
    try {
        await ensureMediaLibrarySchema();
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'ID thư mục không hợp lệ' });
        }
        const existing = await pool.query(`SELECT * FROM media_library_folders WHERE id = $1`, [id]);
        if (!existing.rows.length) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy thư mục' });
        }
        const folder = existing.rows[0];
        if (!isPrivilegedUser(req.user) && Number(folder.created_by) !== Number(req.user?.id)) {
            return res.status(403).json({ success: false, error: 'Bạn không có quyền xóa thư mục này' });
        }
        await pool.query(`DELETE FROM media_library_folders WHERE id = $1`, [id]);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 4. POST /api/media-library/uploads/init
 * Khởi tạo phiên Resumable Upload trực tiếp từ trình duyệt lên Google Cloud Storage (tối đa 10 GB / file, 0 MB đi qua ổ cứng VPS)
 */
router.post('/uploads/init', async (req, res) => {
    try {
        await ensureMediaLibrarySchema();
        if (!gdriveService.gcsBucket) {
            return res.status(503).json({ success: false, error: 'Chưa cấu hình Google Cloud Storage trên máy chủ.' });
        }

        const originalName = String(req.body?.file_name || '').trim();
        const fileSize = Number(req.body?.file_size || 0);
        const mimeType = String(req.body?.mime_type || 'application/octet-stream').trim().slice(0, 150) || 'application/octet-stream';
        const hasThumb = Boolean(req.body?.has_thumbnail);

        if (!originalName) {
            return res.status(400).json({ success: false, error: 'Thiếu tên file tải lên.' });
        }
        if (!Number.isFinite(fileSize) || fileSize <= 0) {
            return res.status(400).json({ success: false, error: 'Dung lượng file không hợp lệ.' });
        }
        if (fileSize > MAX_MEDIA_FILE_BYTES) {
            return res.status(413).json({
                success: false,
                error: `File vượt quá giới hạn tối đa 10 GB (file của bạn: ${(fileSize / (1024 ** 3)).toFixed(2)} GB).`
            });
        }

        const now = new Date();
        const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        const rand = crypto.randomBytes(5).toString('hex');
        const uploadSessionId = `${Date.now()}_${rand}`;
        const safeName = sanitizeFileName(originalName);
        const gcsPath = `media-library/${ym}/${uploadSessionId}_${safeName}`;
        const origin = resolveAllowedOrigin(req);

        let thumbUploadUrl = null;
        let thumbGcsPath = null;
        if (hasThumb) {
            thumbGcsPath = `media-library/${ym}/thumbs/${uploadSessionId}_thumb.jpg`;
            const thumbFile = gdriveService.gcsBucket.file(thumbGcsPath);
            const [tUri] = await thumbFile.createResumableUpload({
                origin,
                metadata: {
                    contentType: 'image/jpeg',
                    cacheControl: 'public, max-age=31536000'
                }
            });
            thumbUploadUrl = tUri;
        }

        // File > 24 MB: bật Parallel Composite Upload (tối đa 32 phần, tải song song 3 luồng lên GCS -> nhanh & ổn định trên cả iPhone)
        if (fileSize > PARALLEL_THRESHOLD_BYTES) {
            const minPartSize = 16 * 1024 * 1024;
            const rawPartSize = Math.max(minPartSize, Math.ceil(fileSize / MAX_GCS_COMPOSE_PARTS));
            // Làm tròn lên bội số 1 MB (bội số của 256 KB)
            const partSize = Math.ceil(rawPartSize / (1024 * 1024)) * (1024 * 1024);
            const partSpecs = [];
            let cursor = 0;
            let idx = 0;
            while (cursor < fileSize) {
                const end = Math.min(cursor + partSize, fileSize) - 1;
                partSpecs.push({
                    index: idx,
                    start: cursor,
                    end,
                    size: end - cursor + 1,
                    gcs_path: `media-library/.parts/${uploadSessionId}/part_${String(idx).padStart(2, '0')}`
                });
                cursor = end + 1;
                idx++;
            }

            const parts = await Promise.all(partSpecs.map(async (p) => {
                const pf = gdriveService.gcsBucket.file(p.gcs_path);
                const [u] = await pf.createResumableUpload({
                    origin,
                    metadata: { contentType: 'application/octet-stream' }
                });
                return { ...p, upload_url: u };
            }));

            return res.json({
                success: true,
                mode: 'parallel',
                concurrency: 4,
                parts,
                gcs_path: gcsPath,
                thumb_upload_url: thumbUploadUrl,
                thumb_gcs_path: thumbGcsPath,
                chunk_size: DEFAULT_CHUNK_BYTES,
                max_file_bytes: MAX_MEDIA_FILE_BYTES
            });
        }

        const gcsFile = gdriveService.gcsBucket.file(gcsPath);
        const [uploadUrl] = await gcsFile.createResumableUpload({
            origin,
            metadata: {
                contentType: mimeType,
                cacheControl: 'public, max-age=31536000'
            }
        });

        res.json({
            success: true,
            mode: 'single',
            upload_url: uploadUrl,
            gcs_path: gcsPath,
            thumb_upload_url: thumbUploadUrl,
            thumb_gcs_path: thumbGcsPath,
            chunk_size: DEFAULT_CHUNK_BYTES,
            max_file_bytes: MAX_MEDIA_FILE_BYTES
        });
    } catch (err) {
        console.error('[MediaLibrary] POST /uploads/init error:', err.message);
        res.status(500).json({ success: false, error: 'Không thể khởi tạo phiên tải lên GCS: ' + err.message });
    }
});

function isAllowedGcsUploadUrl(rawUrl) {
    if (!rawUrl || !gdriveService.gcsBucketName) return false;
    const prefix = `https://storage.googleapis.com/upload/storage/v1/b/${gdriveService.gcsBucketName}/o?`;
    return String(rawUrl).startsWith(prefix);
}

/**
 * 4.5 PUT /api/media-library/uploads/relay
 * Chuyển tiếp luồng nhị phân 8MB trực tiếp (0 MB ghi ổ cứng VPS) qua tuyến Datacenter VN -> GCS Singapore
 * Giúp vượt hoàn toàn tình trạng nhà mạng VN bóp băng thông quốc tế giờ cao điểm trên 4G/Wi-Fi cá nhân!
 */
router.put('/uploads/relay', (req, res) => {
    const uploadUrl = String(req.headers['x-gcs-upload-url'] || '').trim();
    const contentRange = String(req.headers['x-content-range'] || '').trim();
    const mimeType = String(req.headers['x-mime-type'] || 'application/octet-stream').trim();
    const contentLength = req.headers['content-length'];

    if (!isAllowedGcsUploadUrl(uploadUrl) || !contentRange) {
        return res.status(400).json({ success: false, error: 'Tham số phiên relay GCS không hợp lệ.' });
    }

    let parsedUrl;
    try {
        parsedUrl = new URL(uploadUrl);
    } catch (_) {
        return res.status(400).json({ success: false, error: 'URL upload không hợp lệ.' });
    }

    const outHeaders = {
        'Content-Type': mimeType,
        'Content-Range': contentRange
    };
    if (contentLength !== undefined) outHeaders['Content-Length'] = contentLength;

    let responded = false;
    const finish = (httpCode, payload) => {
        if (responded || res.headersSent) return;
        responded = true;
        res.status(httpCode).json(payload);
    };

    const gcsReq = https.request({
        hostname: parsedUrl.hostname,
        port: 443,
        path: parsedUrl.pathname + parsedUrl.search,
        method: 'PUT',
        headers: outHeaders,
        timeout: 120000
    }, (gcsRes) => {
        let body = '';
        gcsRes.setEncoding('utf8');
        gcsRes.on('data', (c) => { if (body.length < 2048) body += c; });
        gcsRes.on('end', () => {
            const st = gcsRes.statusCode || 500;
            if (st === 200 || st === 201 || st === 308) {
                finish(200, { success: true, gcs_status: st, range: gcsRes.headers.range || '' });
            } else {
                finish(502, { success: false, gcs_status: st, error: `GCS HTTP ${st}`, detail: body.slice(0, 300) });
            }
        });
    });

    gcsReq.on('timeout', () => {
        try { gcsReq.destroy(); } catch (_) {}
        finish(504, { success: false, error: 'Timeout kết nối tới Google Cloud Storage' });
    });
    gcsReq.on('error', (err) => {
        finish(502, { success: false, error: err.message });
    });
    req.on('aborted', () => {
        try { gcsReq.destroy(); } catch (_) {}
    });

    req.pipe(gcsReq);
});

/**
 * 4.6 POST /api/media-library/uploads/relay-status
 * Kiểm tra offset thực tế đã nhận trên GCS qua server VN khi cần nối lại (Resume)
 */
router.post('/uploads/relay-status', async (req, res) => {
    const uploadUrl = String(req.body?.upload_url || '').trim();
    const totalBytes = Number(req.body?.total_bytes || 0);
    if (!isAllowedGcsUploadUrl(uploadUrl) || !Number.isFinite(totalBytes) || totalBytes <= 0) {
        return res.status(400).json({ success: false, error: 'Tham số không hợp lệ' });
    }
    try {
        const gcsRes = await fetch(uploadUrl, {
            method: 'PUT',
            headers: { 'Content-Range': `bytes */${totalBytes}`, 'Content-Length': '0' }
        });
        if (gcsRes.status === 200 || gcsRes.status === 201) {
            return res.json({ success: true, offset: totalBytes });
        }
        if (gcsRes.status === 308) {
            const range = gcsRes.headers.get('range') || '';
            const m = range.match(/bytes=0-(\d+)/);
            return res.json({ success: true, offset: m ? Number(m[1]) + 1 : 0 });
        }
        return res.json({ success: false, offset: null });
    } catch (e) {
        return res.json({ success: false, offset: null, error: e.message });
    }
});

/**
 * 5. POST /api/media-library/uploads/complete
 * Xác thực file đã tải xong trên GCS, bật quyền đọc CDN và lưu metadata vào PostgreSQL
 */
router.post('/uploads/complete', async (req, res) => {
    try {
        await ensureMediaLibrarySchema();
        if (!gdriveService.gcsBucket) {
            return res.status(503).json({ success: false, error: 'Chưa cấu hình Google Cloud Storage.' });
        }

        const gcsPath = String(req.body?.gcs_path || '').trim();
        const thumbGcsPath = String(req.body?.thumb_gcs_path || '').trim();
        const partPaths = Array.isArray(req.body?.part_paths)
            ? req.body.part_paths.map(p => String(p || '').trim()).filter(Boolean)
            : [];
        if (!gcsPath || !gcsPath.startsWith('media-library/')) {
            return res.status(400).json({ success: false, error: 'Đường dẫn GCS không hợp lệ.' });
        }

        const gcsFile = gdriveService.gcsBucket.file(gcsPath);
        const requestedMime = String(req.body?.mime_type || 'application/octet-stream').trim().slice(0, 150) || 'application/octet-stream';

        // Nếu tải lên đa luồng song song -> ghép các mảnh trực tiếp trong Google Cloud (<1s, 0 MB đi qua VPS) rồi xóa mảnh tạm
        if (partPaths.length > 0) {
            if (partPaths.length > MAX_GCS_COMPOSE_PARTS || partPaths.some(p => !p.startsWith('media-library/.parts/'))) {
                return res.status(400).json({ success: false, error: 'Danh sách mảnh ghép GCS không hợp lệ.' });
            }
            const partFiles = partPaths.map(p => gdriveService.gcsBucket.file(p));
            await gdriveService.gcsBucket.combine(partFiles, gcsFile);
            await gcsFile.setMetadata({
                contentType: requestedMime,
                cacheControl: 'public, max-age=31536000'
            }).catch(() => {});
            await Promise.all(partFiles.map(pf => pf.delete({ ignoreNotFound: true }).catch(() => {})));
        }

        const [exists] = await gcsFile.exists();
        if (!exists) {
            return res.status(400).json({ success: false, error: 'File chưa hoàn tất tải lên máy chủ đám mây.' });
        }

        const [meta] = await gcsFile.getMetadata();
        const realSize = Number(meta.size || req.body?.file_size || 0);
        if (realSize > MAX_MEDIA_FILE_BYTES) {
            await gcsFile.delete({ ignoreNotFound: true }).catch(() => {});
            return res.status(413).json({ success: false, error: 'File vượt quá giới hạn 10 GB và đã được tự động gỡ bỏ.' });
        }

        await gcsFile.makePublic().catch((e) => {
            console.warn('[MediaLibrary] makePublic warning:', e.message);
        });
        const publicUrl = `https://storage.googleapis.com/${gdriveService.gcsBucketName}/${gcsPath.split('/').map(encodeURIComponent).join('/')}`;

        let thumbUrl = '';
        if (thumbGcsPath && thumbGcsPath.startsWith('media-library/')) {
            const tFile = gdriveService.gcsBucket.file(thumbGcsPath);
            const [tExists] = await tFile.exists().catch(() => [false]);
            if (tExists) {
                await tFile.makePublic().catch(() => {});
                thumbUrl = `https://storage.googleapis.com/${gdriveService.gcsBucketName}/${thumbGcsPath.split('/').map(encodeURIComponent).join('/')}`;
            }
        }

        const originalName = String(req.body?.original_name || path.basename(gcsPath)).trim().slice(0, 255);
        const title = String(req.body?.title || originalName.replace(/\.[^/.]+$/, '')).trim().slice(0, 255) || originalName;
        const rawCat = String(req.body?.category || 'CLIP_QUANG_CAO').trim().toUpperCase();
        let category = VALID_CATEGORIES.has(rawCat) ? rawCat : 'KHAC';
        let folderId = parseInt(req.body?.folder_id, 10);
        if (Number.isFinite(folderId) && folderId > 0) {
            const fRes = await pool.query(`SELECT category FROM media_library_folders WHERE id = $1`, [folderId]);
            if (fRes.rows.length && VALID_CATEGORIES.has(fRes.rows[0].category)) {
                category = fRes.rows[0].category;
            }
        } else {
            // Tự động lưu vào thư mục gốc tương ứng theo phân loại để hiển thị gọn trong Explorer
            const defFld = await pool.query(
                `SELECT id FROM media_library_folders WHERE parent_id IS NULL AND category = $1 ORDER BY id ASC LIMIT 1`,
                [category]
            );
            folderId = defFld.rows[0]?.id || null;
        }
        const mimeType = String(meta.contentType || req.body?.mime_type || 'application/octet-stream').slice(0, 150);
        const mediaType = detectMediaType(mimeType, originalName);
        const durationSec = Number.isFinite(Number(req.body?.duration_seconds)) && Number(req.body?.duration_seconds) > 0
            ? Math.round(Number(req.body.duration_seconds))
            : null;
        const width = Number.isFinite(Number(req.body?.width)) && Number(req.body?.width) > 0 ? Math.round(Number(req.body.width)) : null;
        const height = Number.isFinite(Number(req.body?.height)) && Number(req.body?.height) > 0 ? Math.round(Number(req.body.height)) : null;
        const tags = String(req.body?.tags || '').trim().slice(0, 500);
        const description = String(req.body?.description || '').trim().slice(0, 2000);
        const productSku = String(req.body?.product_sku || '').trim().slice(0, 120);
        const user = req.user || {};

        const ins = await pool.query(`
            INSERT INTO media_library_files (
                title, original_name, category, folder_id, media_type, mime_type,
                file_size, duration_seconds, width, height, tags, description, product_sku,
                storage_provider, gcs_path, public_url, thumbnail_gcs_path, thumbnail_url,
                company_code, uploaded_by, uploaded_by_name
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'GCS',$14,$15,$16,$17,'ALL',$18,$19)
            RETURNING *
        `, [
            title,
            originalName,
            category,
            Number.isFinite(folderId) && folderId > 0 ? folderId : null,
            mediaType,
            mimeType,
            realSize,
            durationSec,
            width,
            height,
            tags,
            description,
            productSku,
            gcsPath,
            publicUrl,
            thumbGcsPath || '',
            thumbUrl,
            user.id || null,
            user.full_name || user.username || 'Nhân viên'
        ]);

        const saved = ins.rows[0];

        // Tự động tạo bản xem mượt HLS (720p + 480p) trên Google Cloud Transcoder API (0% tải VPS)
        if (saved && saved.media_type === 'VIDEO') {
            saved.transcode_status = 'PROCESSING';
            mediaTranscoder.startHlsTranscodeForFile(saved).catch((e) => {
                console.warn(`[MediaLibrary] Auto HLS transcode skipped for #${saved.id}:`, e.message);
            });
        }

        res.json({
            success: true,
            item: { ...saved, file_size: Number(saved.file_size || 0) }
        });
    } catch (err) {
        console.error('[MediaLibrary] POST /uploads/complete error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 5.5 POST /api/media-library/uploads/abort
 * Dọn các mảnh tạm nếu người dùng hủy ngang phiên tải lên song song
 */
router.post('/uploads/abort', async (req, res) => {
    try {
        const partPaths = Array.isArray(req.body?.part_paths)
            ? req.body.part_paths.map(p => String(p || '').trim()).filter(p => p.startsWith('media-library/.parts/'))
            : [];
        if (gdriveService.gcsBucket && partPaths.length > 0) {
            await Promise.all(partPaths.map(p => gdriveService.gcsBucket.file(p).delete({ ignoreNotFound: true }).catch(() => {})));
        }
        res.json({ success: true });
    } catch (err) {
        res.json({ success: false });
    }
});

/**
 * 6. GET /api/media-library/files/:id/download-url
 * Tạo Signed URL tải file gốc (giữ đúng tên file) & tăng bộ đếm lượt tải
 */
router.get('/files/:id/download-url', async (req, res) => {
    try {
        await ensureMediaLibrarySchema();
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'ID file không hợp lệ' });
        }
        const r = await pool.query(`SELECT * FROM media_library_files WHERE id = $1 AND status = 'ACTIVE'`, [id]);
        if (!r.rows.length) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy file media' });
        }
        const item = r.rows[0];
        await pool.query(`UPDATE media_library_files SET download_count = COALESCE(download_count, 0) + 1 WHERE id = $1`, [id]);

        let downloadUrl = item.public_url;
        if (gdriveService.gcsBucket && item.gcs_path) {
            try {
                const rawName = String(item.original_name || 'media_file').replace(/["\\/\r\n]/g, '_');
                const asciiName = rawName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7E]/g, '_') || 'media_file';
                const encodedName = encodeURIComponent(rawName);
                const [signed] = await gdriveService.gcsBucket.file(item.gcs_path).getSignedUrl({
                    version: 'v4',
                    action: 'read',
                    expires: Date.now() + 6 * 60 * 60 * 1000, // 6 tiếng cho file 10 GB
                    responseDisposition: `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`
                });
                downloadUrl = signed;
            } catch (e) {
                console.warn('[MediaLibrary] getSignedUrl fallback to public_url:', e.message);
            }
        }

        res.json({
            success: true,
            download_url: downloadUrl,
            stream_url: item.public_url,
            original_name: item.original_name
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 6.5 POST /api/media-library/files/:id/transcode
 * Kích hoạt tạo bản phát HLS mượt (720p + 480p) trên Google Cloud Transcoder API
 */
router.post('/files/:id/transcode', async (req, res) => {
    try {
        await ensureMediaLibrarySchema();
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'ID file không hợp lệ' });
        }
        const r = await pool.query(`SELECT * FROM media_library_files WHERE id = $1 AND status = 'ACTIVE'`, [id]);
        if (!r.rows.length) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy file media' });
        }
        const item = r.rows[0];
        if (item.media_type !== 'VIDEO') {
            return res.status(400).json({ success: false, error: 'Chỉ hỗ trợ tối ưu phát mượt cho file Video' });
        }
        if (item.transcode_status === 'READY' && item.hls_url && !req.body?.force) {
            return res.json({ success: true, status: 'READY', hls_url: item.hls_url });
        }
        if (item.transcode_status === 'PROCESSING' && item.transcode_job_name && !req.body?.force) {
            const synced = await mediaTranscoder.syncTranscodeStatusForFile(item);
            return res.json({ success: true, status: synced.transcode_status, hls_url: synced.hls_url || '' });
        }
        const started = await mediaTranscoder.startHlsTranscodeForFile(item);
        res.json({ success: true, status: 'PROCESSING', ...started });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 6.6 GET /api/media-library/files/:id/transcode-status
 * Kiểm tra tiến độ tạo bản HLS mượt trên Google Cloud Transcoder
 */
router.get('/files/:id/transcode-status', async (req, res) => {
    try {
        await ensureMediaLibrarySchema();
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'ID file không hợp lệ' });
        }
        const r = await pool.query(`SELECT * FROM media_library_files WHERE id = $1 AND status = 'ACTIVE'`, [id]);
        if (!r.rows.length) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy file media' });
        }
        const synced = await mediaTranscoder.syncTranscodeStatusForFile(r.rows[0]);
        res.json({
            success: true,
            transcode_status: synced.transcode_status || 'NONE',
            hls_url: synced.hls_url || '',
            transcode_error: synced.transcode_error || ''
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 6.7 GET /api/media-library/files/:id/watch-meta
 * Dùng bởi trang /v/:id khi thư mục ĐÓNG (Nội bộ) để mở khóa xem sau khi đã đăng nhập SUNGO ERP
 */
router.get('/files/:id/watch-meta', async (req, res) => {
    try {
        await ensureMediaLibrarySchema();
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'ID file không hợp lệ' });
        }
        const r = await pool.query(
            `SELECT id, title, original_name, media_type, file_size, duration_seconds, product_sku, description,
                    public_url, thumbnail_url, hls_url, transcode_status
             FROM media_library_files WHERE id = $1 AND status = 'ACTIVE'`,
            [id]
        );
        if (!r.rows.length) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy file media' });
        }
        const item = r.rows[0];
        res.json({
            success: true,
            item: {
                ...item,
                file_size: Number(item.file_size || 0),
                has_hls: Boolean(item.hls_url && item.transcode_status === 'READY')
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 7. PATCH /api/media-library/files/:id
 * Cập nhật tiêu đề, phân loại, thư mục, tag, mã sản phẩm, mô tả
 */
router.patch('/files/:id', async (req, res) => {
    try {
        await ensureMediaLibrarySchema();
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'ID file không hợp lệ' });
        }
        const existing = await pool.query(`SELECT * FROM media_library_files WHERE id = $1 AND status = 'ACTIVE'`, [id]);
        if (!existing.rows.length) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy file media' });
        }
        const item = existing.rows[0];
        if (!isPrivilegedUser(req.user) && Number(item.uploaded_by) !== Number(req.user?.id)) {
            return res.status(403).json({ success: false, error: 'Chỉ người tải lên hoặc Quản trị/Giám đốc mới được sửa thông tin file này.' });
        }

        const title = req.body?.title !== undefined ? String(req.body.title).trim().slice(0, 255) : item.title;
        const rawCat = req.body?.category !== undefined ? String(req.body.category).trim().toUpperCase() : item.category;
        const category = VALID_CATEGORIES.has(rawCat) ? rawCat : item.category;
        const folderId = req.body?.folder_id !== undefined
            ? (parseInt(req.body.folder_id, 10) > 0 ? parseInt(req.body.folder_id, 10) : null)
            : item.folder_id;
        const tags = req.body?.tags !== undefined ? String(req.body.tags).trim().slice(0, 500) : item.tags;
        const description = req.body?.description !== undefined ? String(req.body.description).trim().slice(0, 2000) : item.description;
        const productSku = req.body?.product_sku !== undefined ? String(req.body.product_sku).trim().slice(0, 120) : item.product_sku;

        const upd = await pool.query(`
            UPDATE media_library_files
            SET title = $1, category = $2, folder_id = $3, tags = $4, description = $5, product_sku = $6, updated_at = NOW()
            WHERE id = $7
            RETURNING *
        `, [title || item.title, category, folderId, tags, description, productSku, id]);

        const updated = upd.rows[0];
        res.json({ success: true, item: { ...updated, file_size: Number(updated.file_size || 0) } });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * 8. DELETE /api/media-library/files/:id
 * Xóa file media trên GCS (giải phóng dung lượng ngay) và trong CSDL
 */
router.delete('/files/:id', async (req, res) => {
    try {
        await ensureMediaLibrarySchema();
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'ID file không hợp lệ' });
        }
        const existing = await pool.query(`SELECT * FROM media_library_files WHERE id = $1 AND status = 'ACTIVE'`, [id]);
        if (!existing.rows.length) {
            return res.status(404).json({ success: false, error: 'Không tìm thấy file media' });
        }
        const item = existing.rows[0];
        if (!isPrivilegedUser(req.user) && Number(item.uploaded_by) !== Number(req.user?.id)) {
            return res.status(403).json({ success: false, error: 'Chỉ người tải lên hoặc Quản trị/Giám đốc mới có quyền xóa file này.' });
        }

        if (gdriveService.gcsBucket) {
            if (item.gcs_path) {
                await gdriveService.gcsBucket.file(item.gcs_path).delete({ ignoreNotFound: true }).catch(() => {});
            }
            if (item.thumbnail_gcs_path) {
                await gdriveService.gcsBucket.file(item.thumbnail_gcs_path).delete({ ignoreNotFound: true }).catch(() => {});
            }
            if (item.hls_prefix && String(item.hls_prefix).startsWith('media-library/.hls/')) {
                await gdriveService.gcsBucket.deleteFiles({ prefix: item.hls_prefix, force: true }).catch(() => {});
            }
        }

        await pool.query(`DELETE FROM media_library_files WHERE id = $1`, [id]);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
