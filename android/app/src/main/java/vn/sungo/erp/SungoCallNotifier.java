package vn.sungo.erp;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import androidx.core.app.NotificationCompat;
import androidx.core.app.Person;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

public final class SungoCallNotifier {

    public static final String CHANNEL_CALLS = "sungo_calls_v3";
    private static final String LEGACY_CHANNEL_CALLS = "sungo_calls_v2";
    public static final String CHANNEL_MESSAGES = "sungo_messages_v2";

    public static final String ACTION_DISMISS_CALL_UI = "vn.sungo.erp.ACTION_DISMISS_CALL_UI";
    public static final String ACTION_REJECT_CALL = "vn.sungo.erp.ACTION_REJECT_CALL";
    public static final String ACTION_ANSWER_CALL = "vn.sungo.erp.ACTION_ANSWER_CALL";
    public static final String ACTION_OPEN_DEEP_LINK = "vn.sungo.erp.ACTION_OPEN_DEEP_LINK";

    public static final String EXTRA_CALL_ID = "extra_call_id";
    public static final String EXTRA_CALLER_ID = "extra_caller_id";
    public static final String EXTRA_CALLER_NAME = "extra_caller_name";
    public static final String EXTRA_CALLER_ROLE = "extra_caller_role";
    public static final String EXTRA_CALL_TYPE = "extra_call_type";
    public static final String EXTRA_CALL_SOURCE = "extra_call_source";
    public static final String EXTRA_CONVERSATION_ID = "extra_conversation_id";
    public static final String EXTRA_TARGET_URL = "extra_target_url";
    public static final String EXTRA_AUTO_ANSWER = "extra_auto_answer";

    private static final int CALL_NOTIFICATION_ID = 88001;
    private static final Object RING_LOCK = new Object();

    private static MediaPlayer activeRingPlayer;
    private static Vibrator activeVibrator;
    private static PowerManager.WakeLock activeWakeLock;
    private static String activeRingingCallId;
    private static final Handler mainHandler = new Handler(Looper.getMainLooper());
    private static Runnable autoStopRunnable;

    private SungoCallNotifier() {}

    public static void ensureChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        // Xóa kênh cũ vốn đặt setSound(null,null) khiến Samsung One UI ẩn thông báo nổi Heads-Up
        try { nm.deleteNotificationChannel(LEGACY_CHANNEL_CALLS); } catch (Exception ignored) {}

        Uri ringUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        if (ringUri == null) {
            ringUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        }
        AudioAttributes ringAttrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();

        NotificationChannel callChannel = new NotificationChannel(
            CHANNEL_CALLS,
            "Cuộc gọi đến SUNGO ERP",
            NotificationManager.IMPORTANCE_HIGH
        );
        callChannel.setDescription("Bung màn hình cuộc gọi đến & đổ chuông như Zalo / Điện thoại");
        callChannel.enableVibration(true);
        callChannel.enableLights(true);
        callChannel.setBypassDnd(true);
        callChannel.setVibrationPattern(new long[] { 0, 750, 350, 750, 450 });
        callChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        // BẮT BUỘC gắn âm thanh Ringtone vào kênh để Android / Samsung One UI kích hoạt Heads-Up & Full-Screen Intent
        callChannel.setSound(ringUri, ringAttrs);
        nm.createNotificationChannel(callChannel);

        NotificationChannel msgChannel = new NotificationChannel(
            CHANNEL_MESSAGES,
            "Tin nhắn & Thông báo công việc",
            NotificationManager.IMPORTANCE_HIGH
        );
        msgChannel.setDescription("Tin nhắn Workplace, Đơn hàng, Báo giá BOQ & Zalo CRM");
        msgChannel.enableVibration(true);
        msgChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(msgChannel);
    }

    public static boolean shouldAllowPush(Context ctx, String source) {
        SharedPreferences prefs = ctx.getSharedPreferences(SungoNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
        String activeToken = prefs.getString(SungoNativePlugin.KEY_ACTIVE_TOKEN, "");
        if (activeToken == null || activeToken.trim().isEmpty()) {
            return false;
        }
        if ("zalo_crm".equalsIgnoreCase(source)) {
            return prefs.getBoolean(SungoNativePlugin.KEY_ZALO_PUSH_ENABLED, true);
        }
        return true;
    }

    public static void startIncomingCallAlert(
        Context ctx,
        String callId,
        String callerId,
        String callerName,
        String callerRole,
        String callType,
        String source,
        String conversationId,
        String targetUrl
    ) {
        final Context appCtx = ctx.getApplicationContext();
        if (!shouldAllowPush(appCtx, source)) return;
        ensureChannels(appCtx);

        final String safeCallId = (callId == null || callId.isEmpty()) ? ("call-" + System.currentTimeMillis()) : callId;
        final String safeName = (callerName == null || callerName.isEmpty()) ? "Đồng nghiệp SUNGO" : callerName;
        final String safeSource = (source == null || source.isEmpty()) ? "workplace" : source;
        final boolean isZalo = "zalo_crm".equalsIgnoreCase(safeSource);
        final String safeRole = (callerRole == null || callerRole.isEmpty())
            ? (isZalo ? "Khách gọi qua Zalo CRM" : "Cuộc gọi thoại nội bộ SUNGO")
            : callerRole;

        synchronized (RING_LOCK) {
            stopRingHardwareLocked();
            activeRingingCallId = safeCallId;
            acquireCallWakeLockLocked(appCtx);
            startRingtoneAndVibrationLocked(appCtx);

            if (autoStopRunnable != null) {
                mainHandler.removeCallbacks(autoStopRunnable);
            }
            autoStopRunnable = () -> stopIncomingCallAlert(appCtx, safeCallId);
            mainHandler.postDelayed(autoStopRunnable, 45000L);
        }

        // Intent mở màn hình đổ chuông toàn màn hình (dùng cho cả chạm vào thông báo & Full-Screen Intent)
        Intent uiIntent = new Intent(appCtx, IncomingCallActivity.class);
        uiIntent.addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK |
            Intent.FLAG_ACTIVITY_SINGLE_TOP |
            Intent.FLAG_ACTIVITY_CLEAR_TOP |
            Intent.FLAG_ACTIVITY_NO_USER_ACTION
        );
        uiIntent.putExtra(EXTRA_CALL_ID, safeCallId);
        uiIntent.putExtra(EXTRA_CALLER_ID, callerId != null ? callerId : "");
        uiIntent.putExtra(EXTRA_CALLER_NAME, safeName);
        uiIntent.putExtra(EXTRA_CALLER_ROLE, safeRole);
        uiIntent.putExtra(EXTRA_CALL_TYPE, callType != null ? callType : "DIRECT");
        uiIntent.putExtra(EXTRA_CALL_SOURCE, safeSource);
        uiIntent.putExtra(EXTRA_CONVERSATION_ID, conversationId != null ? conversationId : "");
        uiIntent.putExtra(EXTRA_TARGET_URL, targetUrl != null ? targetUrl : "/dashboard.html#workplace");

        PendingIntent contentPi = PendingIntent.getActivity(
            appCtx,
            101,
            uiIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        PendingIntent fullScreenPi = PendingIntent.getActivity(
            appCtx,
            104,
            uiIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        // Nút Trả lời ngay trên màn hình khóa / thông báo nổi
        Intent answerIntent = new Intent(appCtx, MainActivity.class);
        answerIntent.setAction(ACTION_ANSWER_CALL);
        answerIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        answerIntent.putExtra(EXTRA_CALL_ID, safeCallId);
        answerIntent.putExtra(EXTRA_CALLER_ID, callerId != null ? callerId : "");
        answerIntent.putExtra(EXTRA_CALL_SOURCE, safeSource);
        answerIntent.putExtra(EXTRA_CONVERSATION_ID, conversationId != null ? conversationId : "");
        answerIntent.putExtra(EXTRA_TARGET_URL, targetUrl != null ? targetUrl : "/dashboard.html#workplace");
        answerIntent.putExtra(EXTRA_AUTO_ANSWER, true);

        PendingIntent answerPi = PendingIntent.getActivity(
            appCtx,
            102,
            answerIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        // Nút Từ chối ngay trên màn hình khóa (chạy ngầm không cần mở khóa máy)
        Intent rejectIntent = new Intent(appCtx, SungoCallActionReceiver.class);
        rejectIntent.setAction(ACTION_REJECT_CALL);
        rejectIntent.putExtra(EXTRA_CALL_ID, safeCallId);
        rejectIntent.putExtra(EXTRA_CALLER_ID, callerId != null ? callerId : "");
        rejectIntent.putExtra(EXTRA_CALL_SOURCE, safeSource);

        PendingIntent rejectPi = PendingIntent.getBroadcast(
            appCtx,
            103,
            rejectIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        String titleText = isZalo ? ("Khách gọi Zalo: " + safeName) : (safeName + " đang gọi");
        String acceptBtnLabel = isZalo ? "Mở Chat Zalo" : "Trả lời ngay";
        String rejectBtnLabel = isZalo ? "Tắt chuông" : "Từ chối";

        Notification callNotification;
        try {
            NotificationCompat.Builder callStyleBuilder = new NotificationCompat.Builder(appCtx, CHANNEL_CALLS)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(titleText)
                .setContentText(safeRole)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setTimeoutAfter(45000L)
                .setContentIntent(contentPi)
                // BẮT BUỘC gọi setFullScreenIntent(highPriority=true) để tự bung toàn màn hình khi khóa máy & bung Heads-Up khi đang mở máy!
                .setFullScreenIntent(fullScreenPi, true);

            Person callerPerson = new Person.Builder()
                .setName(safeName)
                .setImportant(true)
                .build();
            callStyleBuilder.setStyle(NotificationCompat.CallStyle.forIncomingCall(callerPerson, rejectPi, answerPi));
            callNotification = callStyleBuilder.build();
        } catch (Throwable t) {
            NotificationCompat.Builder fallbackBuilder = new NotificationCompat.Builder(appCtx, CHANNEL_CALLS)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(titleText)
                .setContentText(safeRole)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setTimeoutAfter(45000L)
                .setContentIntent(contentPi)
                .setFullScreenIntent(fullScreenPi, true)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, rejectBtnLabel, rejectPi)
                .addAction(android.R.drawable.ic_menu_call, acceptBtnLabel, answerPi);
            callNotification = fallbackBuilder.build();
        }
        // Lặp chuông + rung liên tục chuẩn cuộc gọi đến cho đến khi Trả lời / Từ chối / Hết 45 giây
        callNotification.flags |= Notification.FLAG_INSISTENT | Notification.FLAG_NO_CLEAR;

        NotificationManager nm = (NotificationManager) appCtx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            try {
                nm.notify(CALL_NOTIFICATION_ID, callNotification);
            } catch (SecurityException ignored) {}
        }

        // Mở ngay giao diện toàn màn hình khi App đang mở, trên Android < 10 hoặc khi thiết bị cho phép hiển thị trên ứng dụng khác
        boolean canDirectLaunch = MainActivity.isAppInForeground
            || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
            || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && Settings.canDrawOverlays(appCtx));
        if (canDirectLaunch) {
            try {
                appCtx.startActivity(uiIntent);
            } catch (Exception ignored) {}
        }
    }

    public static void stopIncomingCallAlert(Context ctx, String matchingCallId) {
        final Context appCtx = ctx.getApplicationContext();
        synchronized (RING_LOCK) {
            if (matchingCallId != null && !matchingCallId.isEmpty() && activeRingingCallId != null && !activeRingingCallId.equals(matchingCallId)) {
                return;
            }
            activeRingingCallId = null;
            if (autoStopRunnable != null) {
                mainHandler.removeCallbacks(autoStopRunnable);
                autoStopRunnable = null;
            }
            stopRingHardwareLocked();
        }

        NotificationManager nm = (NotificationManager) appCtx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(CALL_NOTIFICATION_ID);
        }

        Intent closeUi = new Intent(ACTION_DISMISS_CALL_UI);
        closeUi.setPackage(appCtx.getPackageName());
        appCtx.sendBroadcast(closeUi);
    }

    @SuppressWarnings("deprecation")
    private static void acquireCallWakeLockLocked(Context ctx) {
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                try {
                    // Đánh thức sáng màn hình ngay lập tức khi có cuộc gọi đến lúc máy đang khóa/tắt màn hình
                    activeWakeLock = pm.newWakeLock(
                        PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP | PowerManager.ON_AFTER_RELEASE,
                        "sungo:incoming_call_screen_wake"
                    );
                } catch (Exception fallback) {
                    activeWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "sungo:incoming_call_wake");
                }
                activeWakeLock.acquire(46000L);
            }
        } catch (Exception ignored) {}
    }

    @SuppressWarnings("deprecation")
    private static void startRingtoneAndVibrationLocked(Context ctx) {
        // Trên Android 8+, kênh sungo_calls_v3 + FLAG_INSISTENT tự phát nhạc chuông lặp chuẩn hệ thống (không phát đè 2 tiếng chuông)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            try {
                Uri ringUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
                if (ringUri == null) {
                    ringUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                }
                MediaPlayer mp = new MediaPlayer();
                mp.setDataSource(ctx, ringUri);
                mp.setAudioAttributes(
                    new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                );
                mp.setLooping(true);
                mp.prepare();
                mp.start();
                activeRingPlayer = mp;
            } catch (Exception ignored) {}
        }

        try {
            Vibrator vib = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
            if (vib != null && vib.hasVibrator()) {
                long[] pattern = new long[] { 0, 750, 350, 750, 450 };
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vib.vibrate(VibrationEffect.createWaveform(pattern, 0));
                } else {
                    vib.vibrate(pattern, 0);
                }
                activeVibrator = vib;
            }
        } catch (Exception ignored) {}
    }

    private static void stopRingHardwareLocked() {
        if (activeRingPlayer != null) {
            try {
                if (activeRingPlayer.isPlaying()) activeRingPlayer.stop();
            } catch (Exception ignored) {}
            try {
                activeRingPlayer.release();
            } catch (Exception ignored) {}
            activeRingPlayer = null;
        }
        if (activeVibrator != null) {
            try {
                activeVibrator.cancel();
            } catch (Exception ignored) {}
            activeVibrator = null;
        }
        if (activeWakeLock != null) {
            try {
                if (activeWakeLock.isHeld()) activeWakeLock.release();
            } catch (Exception ignored) {}
            activeWakeLock = null;
        }
    }

    public static void showStandardNotification(
        Context ctx,
        String title,
        String body,
        String targetUrl,
        String tag,
        String source
    ) {
        final Context appCtx = ctx.getApplicationContext();
        if (!shouldAllowPush(appCtx, source)) return;
        ensureChannels(appCtx);

        Intent openIntent = new Intent(appCtx, MainActivity.class);
        openIntent.setAction(ACTION_OPEN_DEEP_LINK);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        openIntent.putExtra(EXTRA_TARGET_URL, (targetUrl == null || targetUrl.isEmpty()) ? "/dashboard.html" : targetUrl);
        openIntent.putExtra(EXTRA_CALL_SOURCE, source != null ? source : "workplace");

        int notifId = (tag != null && !tag.isEmpty()) ? Math.abs(tag.hashCode()) : (int) (System.currentTimeMillis() & 0x7fffffff);
        if (notifId == CALL_NOTIFICATION_ID) notifId += 7;

        PendingIntent pi = PendingIntent.getActivity(
            appCtx,
            notifId,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(appCtx, CHANNEL_MESSAGES)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle((title == null || title.isEmpty()) ? "SUNGO ERP" : title)
            .setContentText((body == null || body.isEmpty()) ? "Bạn có thông báo mới" : body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body != null ? body : ""))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setContentIntent(pi);

        NotificationManager nm = (NotificationManager) appCtx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            try {
                nm.notify(notifId, builder.build());
            } catch (SecurityException ignored) {}
        }
    }

    public static void sendRejectCallToBackend(Context ctx, final String callId, final String callerId, final String source) {
        if (callId == null || callId.isEmpty() || "zalo_crm".equalsIgnoreCase(source)) return;
        final SharedPreferences prefs = ctx.getSharedPreferences(SungoNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
        final String origin = prefs.getString(SungoNativePlugin.KEY_ACTIVE_ORIGIN, "https://app.sungo.vn");
        final String jwt = prefs.getString(SungoNativePlugin.KEY_ACTIVE_TOKEN, "");
        if (jwt == null || jwt.isEmpty() || !SungoNativePlugin.isTrustedSungoOrigin(origin)) return;

        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(origin.replaceAll("/+$", "") + "/api/workplace/calls/respond");
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(6000);
                conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                conn.setRequestProperty("Authorization", "Bearer " + jwt);
                conn.setDoOutput(true);

                JSONObject payload = new JSONObject();
                payload.put("call_id", callId);
                payload.put("action", "REJECT");
                if (callerId != null && !callerId.isEmpty()) {
                    try {
                        payload.put("caller_id", Integer.parseInt(callerId));
                    } catch (NumberFormatException ignored) {}
                }
                byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }
                conn.getResponseCode();
            } catch (Exception ignored) {
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    public static void syncFcmTokenWithBackend(Context ctx) {
        final SharedPreferences prefs = ctx.getSharedPreferences(SungoNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
        final String fcmToken = prefs.getString(SungoNativePlugin.KEY_FCM_TOKEN, "");
        final String origin = prefs.getString(SungoNativePlugin.KEY_ACTIVE_ORIGIN, "");
        final String jwt = prefs.getString(SungoNativePlugin.KEY_ACTIVE_TOKEN, "");
        final boolean zaloEnabled = prefs.getBoolean(SungoNativePlugin.KEY_ZALO_PUSH_ENABLED, true);

        if (fcmToken == null || fcmToken.length() < 20 || jwt == null || jwt.isEmpty() || !SungoNativePlugin.isTrustedSungoOrigin(origin)) {
            return;
        }

        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(origin.replaceAll("/+$", "") + "/api/notifications/fcm-register");
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(7000);
                conn.setReadTimeout(7000);
                conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                conn.setRequestProperty("Authorization", "Bearer " + jwt);
                conn.setDoOutput(true);

                JSONObject body = new JSONObject();
                body.put("token", fcmToken);
                body.put("platform", "android");
                body.put("device_name", Build.MANUFACTURER + " " + Build.MODEL);
                body.put("zalo_push_enabled", zaloEnabled);

                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }
                conn.getResponseCode();
            } catch (Exception ignored) {
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    public static void unregisterFcmTokenWithBackend(final String origin, final String fcmToken) {
        if (fcmToken == null || fcmToken.length() < 20 || !SungoNativePlugin.isTrustedSungoOrigin(origin)) return;
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(origin.replaceAll("/+$", "") + "/api/notifications/fcm-unregister");
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(6000);
                conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                conn.setDoOutput(true);

                JSONObject body = new JSONObject();
                body.put("token", fcmToken);
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }
                conn.getResponseCode();
            } catch (Exception ignored) {
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }
}
