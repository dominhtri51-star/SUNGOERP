const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { GoogleAuth } = require('google-auth-library');
const pool = require('../config/database');
const gdriveService = require('./googleDrive.service');

const KEY_FILE_PATH = process.env.GOOGLE_DRIVE_KEY_PATH || path.join(__dirname, '../config/google-service-account.json');
const GCP_PROJECT_ID = process.env.GOOGLE_PROJECT_ID || 'sungo-erp';
const TRANSCODER_LOCATION = process.env.GCP_TRANSCODER_LOCATION || 'asia-southeast1';
const TRANSCODER_BASE = `https://transcoder.googleapis.com/v1/projects/${GCP_PROJECT_ID}/locations/${TRANSCODER_LOCATION}`;

let authClientPromise = null;

async function getAccessToken() {
    if (!authClientPromise) {
        const opts = { scopes: ['https://www.googleapis.com/auth/cloud-platform'] };
        if (fs.existsSync(KEY_FILE_PATH)) {
            opts.keyFilename = KEY_FILE_PATH;
        } else if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
            const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON.trim();
            opts.credentials = raw.startsWith('{') ? JSON.parse(raw) : JSON.parse(Buffer.from(raw, 'base64').toString('utf-8'));
        }
        const auth = new GoogleAuth(opts);
        authClientPromise = auth.getClient();
    }
    const client = await authClientPromise;
    const tok = await client.getAccessToken();
    return typeof tok === 'string' ? tok : tok?.token;
}

function buildHlsJobConfig({ inputUri, outputUri, width, height, mimeType, originalName, includeAudio = true }) {
    const isMov = String(mimeType || '').toLowerCase().includes('quicktime')
        || /\.mov$/i.test(String(originalName || ''));
    // iPhone .mov lưu cảm biến ngang 1920x1080 + metadata xoay 90° -> Transcoder tính theo cạnh trước khi xoay,
    // nên truyền heightPixels: 720 sẽ cho ra đúng 720x1280 (thay vì 720x404). Còn .mp4 dọc thực thụ truyền widthPixels: 720.
    const isPortrait = !isMov && Number(height) > Number(width) && Number(width) > 0;
    const hdDim = isPortrait ? { widthPixels: 720 } : { heightPixels: 720 };
    const sdDim = isPortrait ? { widthPixels: 480 } : { heightPixels: 480 };

    const elementaryStreams = [
        {
            key: 'video-hd',
            videoStream: {
                h264: {
                    ...hdDim,
                    frameRate: 30,
                    bitrateBps: 2400000,
                    rateControlMode: 'vbr',
                    crfLevel: 22,
                    profile: 'high',
                    gopDuration: '4s',
                    pixelFormat: 'yuv420p'
                }
            }
        },
        {
            key: 'video-sd',
            videoStream: {
                h264: {
                    ...sdDim,
                    frameRate: 30,
                    bitrateBps: 950000,
                    rateControlMode: 'vbr',
                    crfLevel: 24,
                    profile: 'main',
                    gopDuration: '4s',
                    pixelFormat: 'yuv420p'
                }
            }
        }
    ];

    if (includeAudio) {
        elementaryStreams.push({
            key: 'audio-aac',
            audioStream: {
                codec: 'aac',
                bitrateBps: 128000,
                channelCount: 2,
                sampleRateHertz: 48000
            }
        });
    }

    const hdStreams = includeAudio ? ['video-hd', 'audio-aac'] : ['video-hd'];
    const sdStreams = includeAudio ? ['video-sd', 'audio-aac'] : ['video-sd'];

    return {
        inputUri,
        outputUri,
        config: {
            elementaryStreams,
            muxStreams: [
                {
                    key: 'hd',
                    container: 'ts',
                    elementaryStreams: hdStreams,
                    segmentSettings: { segmentDuration: '4s' }
                },
                {
                    key: 'sd',
                    container: 'ts',
                    elementaryStreams: sdStreams,
                    segmentSettings: { segmentDuration: '4s' }
                }
            ],
            manifests: [
                {
                    fileName: 'master.m3u8',
                    type: 'HLS',
                    muxStreams: ['hd', 'sd']
                }
            ]
        }
    };
}

async function startHlsTranscodeForFile(fileRow, options = {}) {
    if (!fileRow || fileRow.media_type !== 'VIDEO' || !fileRow.gcs_path || !gdriveService.gcsBucketName) {
        return { started: false, reason: 'not_video_or_no_gcs' };
    }
    const includeAudio = options.includeAudio !== false;
    const bucket = gdriveService.gcsBucketName;
    const inputUri = `gs://${bucket}/${fileRow.gcs_path}`;
    const hash = crypto.randomBytes(4).toString('hex');
    const hlsPrefix = fileRow.hls_prefix && options.reusePrefix
        ? fileRow.hls_prefix
        : `media-library/.hls/f_${fileRow.id}_${Date.now()}_${hash}/`;
    const outputUri = `gs://${bucket}/${hlsPrefix}`;

    const token = await getAccessToken();
    const payload = buildHlsJobConfig({
        inputUri,
        outputUri,
        width: fileRow.width,
        height: fileRow.height,
        mimeType: fileRow.mime_type,
        originalName: fileRow.original_name,
        includeAudio
    });

    const res = await fetch(`${TRANSCODER_BASE}/jobs`, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) {
        const msg = data?.error?.message || `Transcoder HTTP ${res.status}`;
        await pool.query(
            `UPDATE media_library_files SET transcode_status = 'FAILED', transcode_error = $1, updated_at = NOW() WHERE id = $2`,
            [String(msg).slice(0, 500), fileRow.id]
        ).catch(() => {});
        throw new Error(msg);
    }

    const jobName = data.name || '';
    await pool.query(
        `UPDATE media_library_files
         SET hls_prefix = $1, transcode_status = 'PROCESSING', transcode_job_name = $2, transcode_error = '', updated_at = NOW()
         WHERE id = $3`,
        [hlsPrefix, jobName, fileRow.id]
    );
    console.log(`🎬 [MediaTranscoder] Started HLS job for file #${fileRow.id} (${fileRow.title}): ${jobName}`);
    return { started: true, jobName, hlsPrefix };
}

async function syncTranscodeStatusForFile(fileRow) {
    if (!fileRow || !fileRow.transcode_job_name) return fileRow;
    if (fileRow.transcode_status === 'READY' && fileRow.hls_url) return fileRow;

    const token = await getAccessToken();
    const res = await fetch(`https://transcoder.googleapis.com/v1/${fileRow.transcode_job_name}`, {
        headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) return fileRow;
    const job = await res.json();
    const state = job.state || '';

    if (state === 'SUCCEEDED') {
        const bucket = gdriveService.gcsBucketName;
        const hlsUrl = `https://storage.googleapis.com/${bucket}/${fileRow.hls_prefix}master.m3u8`;
        const upd = await pool.query(
            `UPDATE media_library_files
             SET hls_url = $1, transcode_status = 'READY', transcode_error = '', updated_at = NOW()
             WHERE id = $2 RETURNING *`,
            [hlsUrl, fileRow.id]
        );
        console.log(`✅ [MediaTranscoder] HLS READY for file #${fileRow.id}: ${hlsUrl}`);
        return upd.rows[0] || { ...fileRow, hls_url: hlsUrl, transcode_status: 'READY' };
    }

    if (state === 'FAILED') {
        const errMsg = job?.error?.message || 'Transcoder job failed';
        // Nếu video không có track âm thanh -> tự động chạy lại 1 lần không cần audio
        const isNoAudio = /audio/i.test(errMsg) && !fileRow.transcode_error?.includes('[NO_AUDIO_RETRY]');
        if (isNoAudio) {
            console.warn(`⚠️ [MediaTranscoder] File #${fileRow.id} has no audio stream -> retrying video-only HLS...`);
            await pool.query(
                `UPDATE media_library_files SET transcode_error = '[NO_AUDIO_RETRY]' WHERE id = $1`,
                [fileRow.id]
            ).catch(() => {});
            try {
                await startHlsTranscodeForFile({ ...fileRow, transcode_error: '[NO_AUDIO_RETRY]' }, { includeAudio: false, reusePrefix: true });
                return { ...fileRow, transcode_status: 'PROCESSING' };
            } catch (_) {}
        }
        const upd = await pool.query(
            `UPDATE media_library_files
             SET transcode_status = 'FAILED', transcode_error = $1, updated_at = NOW()
             WHERE id = $2 RETURNING *`,
            [String(errMsg).slice(0, 500), fileRow.id]
        );
        return upd.rows[0] || { ...fileRow, transcode_status: 'FAILED', transcode_error: errMsg };
    }

    return fileRow;
}

let lastBgSyncAt = 0;
async function syncPendingTranscodesInBackground() {
    const now = Date.now();
    if (now - lastBgSyncAt < 8000) return;
    lastBgSyncAt = now;
    try {
        const r = await pool.query(
            `SELECT * FROM media_library_files
             WHERE status = 'ACTIVE' AND media_type = 'VIDEO'
               AND transcode_status = 'PROCESSING' AND COALESCE(transcode_job_name, '') <> ''
             ORDER BY id DESC LIMIT 10`
        );
        for (const row of r.rows) {
            await syncTranscodeStatusForFile(row).catch(() => {});
        }
    } catch (_) {}
}

module.exports = {
    startHlsTranscodeForFile,
    syncTranscodeStatusForFile,
    syncPendingTranscodesInBackground
};
