package vn.sungo.erp;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.CookieManager;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

@CapacitorPlugin(name = "SungoNative")
public class SungoNativePlugin extends Plugin {

    static final String LOCKED_ERP_ORIGIN = "https://app.sungo.vn";
    static final String PREFS_NAME = "sungo_erp_secure_store";
    private static final String KEYSTORE_ALIAS = "sungo_erp_aes_master_v1";

    private static final String KEY_SAVED_ORIGIN = "saved_origin";
    private static final String KEY_SAVED_USER = "saved_username";
    private static final String KEY_ENC_CRED_IV = "enc_cred_iv";
    private static final String KEY_ENC_CRED_DATA = "enc_cred_data";

    static final String KEY_ACTIVE_ORIGIN = "active_origin";
    static final String KEY_ACTIVE_TOKEN = "active_token";
    static final String KEY_ACTIVE_COMPANY = "active_company";
    static final String KEY_ACTIVE_SESSION_JSON = "active_session_json";
    static final String KEY_FCM_TOKEN = "fcm_token";
    static final String KEY_ZALO_PUSH_ENABLED = "zalo_push_enabled";

    static boolean isTrustedErpOrigin(String rawOrigin) {
        if (rawOrigin == null || rawOrigin.trim().isEmpty()) return false;
        try {
            Uri u = Uri.parse(rawOrigin.trim());
            String scheme = u.getScheme();
            String host = u.getHost();
            int port = u.getPort();
            if (scheme == null || host == null) return false;
            if (!"https".equalsIgnoreCase(scheme)) return false;
            if (port != -1 && port != 443) return false;
            return "app.sungo.vn".equals(host.toLowerCase());
        } catch (Exception e) {
            return false;
        }
    }

    static boolean isTrustedSungoOrigin(String rawOrigin) {
        if (isTrustedErpOrigin(rawOrigin)) return true;
        if (rawOrigin == null || rawOrigin.trim().isEmpty()) return false;
        try {
            Uri u = Uri.parse(rawOrigin.trim());
            String scheme = u.getScheme();
            String host = u.getHost();
            return "https".equalsIgnoreCase(scheme) && "localhost".equalsIgnoreCase(host);
        } catch (Exception e) {
            return false;
        }
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private SecretKey getOrCreateSecretKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEYSTORE_ALIAS)) {
            KeyStore.SecretKeyEntry entry = (KeyStore.SecretKeyEntry) ks.getEntry(KEYSTORE_ALIAS, null);
            if (entry != null) return entry.getSecretKey();
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEYSTORE_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        kg.init(spec);
        return kg.generateKey();
    }

    private void saveEncryptedCredentials(String origin, String username, String password) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("origin", origin);
            payload.put("username", username);
            payload.put("password", password);

            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateSecretKey());
            byte[] iv = cipher.getIV();
            byte[] encrypted = cipher.doFinal(payload.toString().getBytes(StandardCharsets.UTF_8));

            prefs()
                .edit()
                .putString(KEY_SAVED_ORIGIN, origin)
                .putString(KEY_SAVED_USER, username)
                .putString(KEY_ENC_CRED_IV, Base64.encodeToString(iv, Base64.NO_WRAP))
                .putString(KEY_ENC_CRED_DATA, Base64.encodeToString(encrypted, Base64.NO_WRAP))
                .apply();
        } catch (Exception ignored) {}
    }

    private JSONObject readEncryptedCredentials() {
        try {
            String ivB64 = prefs().getString(KEY_ENC_CRED_IV, null);
            String dataB64 = prefs().getString(KEY_ENC_CRED_DATA, null);
            if (ivB64 == null || dataB64 == null) return null;

            byte[] iv = Base64.decode(ivB64, Base64.NO_WRAP);
            byte[] encrypted = Base64.decode(dataB64, Base64.NO_WRAP);

            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateSecretKey(), new GCMParameterSpec(128, iv));
            byte[] plain = cipher.doFinal(encrypted);
            return new JSONObject(new String(plain, StandardCharsets.UTF_8));
        } catch (Exception e) {
            return null;
        }
    }

    @PluginMethod
    public void getBiometricStatus(PluginCall call) {
        KeyguardManager km = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
        boolean deviceSecure = km != null && km.isDeviceSecure();
        SharedPreferences p = prefs();
        boolean hasCreds = p.getString(KEY_ENC_CRED_DATA, null) != null;
        String activeTok = p.getString(KEY_ACTIVE_TOKEN, null);
        boolean hasActive = activeTok != null && !activeTok.trim().isEmpty();

        JSObject ret = new JSObject();
        ret.put("available", deviceSecure);
        ret.put("biometryType", "androidBiometric");
        ret.put("hasSavedCredentials", deviceSecure && hasCreds);
        ret.put("savedOrigin", LOCKED_ERP_ORIGIN);
        ret.put("savedUsername", p.getString(KEY_SAVED_USER, ""));
        ret.put("hasActiveSession", hasActive);
        call.resolve(ret);
    }

    @PluginMethod
    @SuppressWarnings("deprecation")
    public void biometricLogin(PluginCall call) {
        KeyguardManager km = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
        if (km == null || !km.isDeviceSecure()) {
            JSObject err = new JSObject();
            err.put("success", false);
            err.put("error", "Thiết bị chưa bật khóa màn hình hoặc vân tay.");
            call.resolve(err);
            return;
        }
        Intent intent = km.createConfirmDeviceCredentialIntent(
            "Mở khóa SUNGO ERP",
            "Xác thực vân tay hoặc mã khóa thiết bị để đăng nhập hệ thống"
        );
        if (intent == null) {
            JSObject err = new JSObject();
            err.put("success", false);
            err.put("error", "Không thể khởi tạo xác thực sinh trắc học.");
            call.resolve(err);
            return;
        }
        startActivityForResult(call, intent, "handleDeviceCredentialResult");
    }

    @ActivityCallback
    private void handleDeviceCredentialResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK) {
            call.reject("user_cancelled");
            return;
        }
        JSONObject creds = readEncryptedCredentials();
        if (creds == null) {
            JSObject ret = new JSObject();
            ret.put("success", false);
            ret.put("error", "Phiên đăng nhập đã hết hạn. Vui lòng nhập mật khẩu một lần để lưu lại.");
            call.resolve(ret);
            return;
        }
        String origin = LOCKED_ERP_ORIGIN;
        String username = creds.optString("username", "");
        String password = creds.optString("password", "");
        performHttpLogin(call, origin, username, password, false);
    }

    @PluginMethod
    public void checkServerReachable(PluginCall call) {
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(LOCKED_ERP_ORIGIN + "/manifest.json");
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("HEAD");
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(6000);
                int code = conn.getResponseCode();
                JSObject ret = new JSObject();
                ret.put("reachable", code >= 200 && code < 500);
                call.resolve(ret);
            } catch (Exception e) {
                JSObject ret = new JSObject();
                ret.put("reachable", false);
                call.resolve(ret);
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    @PluginMethod
    public void loginToServer(PluginCall call) {
        String username = call.getString("username", "");
        String password = call.getString("password", "");
        boolean saveBio = Boolean.TRUE.equals(call.getBoolean("saveBiometric", false));
        performHttpLogin(call, LOCKED_ERP_ORIGIN, username, password, saveBio);
    }

    private void performHttpLogin(PluginCall call, String origin, String username, String password, boolean saveBio) {
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(origin + "/api/users/login");
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(12000);
                conn.setReadTimeout(12000);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                conn.setRequestProperty("Accept", "application/json");

                JSONObject reqBody = new JSONObject();
                reqBody.put("username", username);
                reqBody.put("password", password);
                byte[] bytes = reqBody.toString().getBytes(StandardCharsets.UTF_8);

                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }

                int code = conn.getResponseCode();
                InputStream is = (code >= 200 && code < 400) ? conn.getInputStream() : conn.getErrorStream();
                String respText = readStream(is);
                JSObject respJson = new JSObject(respText);
                respJson.put("origin", origin);

                if (respJson.optBoolean("success", false) && saveBio) {
                    saveEncryptedCredentials(origin, username, password);
                }
                call.resolve(respJson);
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("success", false);
                err.put("error", "Không thể kết nối máy chủ SUNGO ERP: " + e.getMessage());
                call.resolve(err);
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    @PluginMethod
    public void openErpSession(PluginCall call) {
        String token = call.getString("token", "");
        String companyCode = call.getString("companyCode", "HQ");
        String sessionJson = call.getString("sessionJson", "{}");

        if (token == null || token.isEmpty()) {
            call.reject("Thông tin phiên làm việc không hợp lệ");
            return;
        }
        final String cleanOrigin = LOCKED_ERP_ORIGIN;
        prefs()
            .edit()
            .putString(KEY_ACTIVE_ORIGIN, cleanOrigin)
            .putString(KEY_ACTIVE_TOKEN, token)
            .putString(KEY_ACTIVE_COMPANY, companyCode)
            .putString(KEY_ACTIVE_SESSION_JSON, sessionJson)
            .apply();

        applyErpCookies(cleanOrigin, token, companyCode);
        SungoCallNotifier.syncFcmTokenWithBackend(getContext());

        Activity act = getActivity();
        if (act != null) {
            if (act instanceof MainActivity) {
                ((MainActivity) act).requestNotificationPermissionIfNeeded();
            }
            act.runOnUiThread(() -> {
                if (getBridge() != null && getBridge().getWebView() != null) {
                    getBridge().getWebView().loadUrl(cleanOrigin + "/dashboard.html");
                }
            });
        }
        JSObject ret = new JSObject();
        ret.put("opened", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void resumeActiveSession(PluginCall call) {
        SharedPreferences p = prefs();
        String token = p.getString(KEY_ACTIVE_TOKEN, null);
        String company = p.getString(KEY_ACTIVE_COMPANY, "HQ");
        if (token == null || token.isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("resumed", false);
            call.resolve(ret);
            return;
        }
        final String origin = LOCKED_ERP_ORIGIN;
        p.edit().putString(KEY_ACTIVE_ORIGIN, origin).apply();
        applyErpCookies(origin, token, company);
        SungoCallNotifier.syncFcmTokenWithBackend(getContext());
        Activity act = getActivity();
        if (act != null) {
            if (act instanceof MainActivity) {
                ((MainActivity) act).requestNotificationPermissionIfNeeded();
            }
            if (act instanceof MainActivity && ((MainActivity) act).hasActivePendingCallRedirect()) {
                final String callUrl = ((MainActivity) act).getActivePendingCallUrl();
                act.runOnUiThread(() -> {
                    if (getBridge() != null && getBridge().getWebView() != null && callUrl != null) {
                        String cur = getBridge().getWebView().getUrl();
                        if (cur == null || !cur.contains("/workplace-call.html")) {
                            getBridge().getWebView().loadUrl(callUrl);
                        }
                    }
                });
            } else {
                act.runOnUiThread(() -> {
                    if (getBridge() != null && getBridge().getWebView() != null) {
                        getBridge().getWebView().loadUrl(origin + "/dashboard.html");
                    }
                });
            }
        }
        JSObject ret = new JSObject();
        ret.put("resumed", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearActiveSession(PluginCall call) {
        clearStoredSession(getContext());
        JSObject ret = new JSObject();
        ret.put("cleared", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void returnToShell(PluginCall call) {
        clearStoredSession(getContext());
        Activity act = getActivity();
        if (act instanceof MainActivity) {
            ((MainActivity) act).navigateBackToShell();
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void printCurrentPage(PluginCall call) {
        Activity act = getActivity();
        if (act instanceof MainActivity) {
            ((MainActivity) act).triggerNativePrint();
        }
        JSObject ret = new JSObject();
        ret.put("printed", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void previewBase64File(PluginCall call) {
        String b64 = call.getString("base64", "");
        String fileName = call.getString("fileName", "SUNGO-Document.pdf");
        String mimeType = call.getString("mimeType", "application/pdf");
        Activity act = getActivity();
        if (act instanceof MainActivity) {
            boolean ok = ((MainActivity) act).openBase64Attachment(b64, fileName, mimeType);
            JSObject ret = new JSObject();
            ret.put("opened", ok);
            call.resolve(ret);
            return;
        }
        call.reject("Activity unavailable");
    }

    @PluginMethod
    public void shareBase64File(PluginCall call) {
        String b64 = call.getString("base64", "");
        String fileName = call.getString("fileName", "SUNGO-Phieu.png");
        String mimeType = call.getString("mimeType", "image/png");
        Activity act = getActivity();
        if (act instanceof MainActivity) {
            boolean ok = ((MainActivity) act).shareBase64Attachment(b64, fileName, mimeType);
            JSObject ret = new JSObject();
            ret.put("shared", ok);
            call.resolve(ret);
            return;
        }
        call.reject("Activity unavailable");
    }

    static void applyErpCookies(String origin, String token, String companyCode) {
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            cm.setCookie(origin, "sungo_token=" + token + "; Path=/; Secure; SameSite=Lax");
            cm.setCookie(origin, "sungo_company=" + (companyCode != null ? companyCode : "HQ") + "; Path=/; Secure; SameSite=Lax");
            cm.flush();
        } catch (Exception ignored) {}
    }

    static void clearStoredSession(Context ctx) {
        try {
            SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String oldOrigin = prefs.getString(KEY_ACTIVE_ORIGIN, null);
            String fcmToken = prefs.getString(KEY_FCM_TOKEN, null);
            SungoCallNotifier.stopIncomingCallAlert(ctx, null);
            if (oldOrigin != null && fcmToken != null) {
                SungoCallNotifier.unregisterFcmTokenWithBackend(oldOrigin, fcmToken);
            }
            prefs
                .edit()
                .remove(KEY_ACTIVE_TOKEN)
                .remove(KEY_ACTIVE_SESSION_JSON)
                .apply();
            CookieManager cm = CookieManager.getInstance();
            cm.removeAllCookies(null);
            cm.flush();
        } catch (Exception ignored) {}
    }

    static File writeTempAttachment(Context ctx, String base64Raw, String fileName) throws Exception {
        String cleanB64 = base64Raw;
        int commaIdx = cleanB64.indexOf(',');
        if (cleanB64.startsWith("data:") && commaIdx > 0) {
            cleanB64 = cleanB64.substring(commaIdx + 1);
        }
        byte[] bytes = Base64.decode(cleanB64, Base64.DEFAULT);
        String safeName = (fileName == null || fileName.trim().isEmpty())
            ? "SUNGO-Document.pdf"
            : fileName.replaceAll("[^a-zA-Z0-9._-]", "_");
        File dir = new File(ctx.getCacheDir(), "exports");
        if (!dir.exists()) dir.mkdirs();
        File outFile = new File(dir, safeName);
        try (FileOutputStream fos = new FileOutputStream(outFile)) {
            fos.write(bytes);
        }
        return outFile;
    }

    static Uri getFileProviderUri(Context ctx, File file) {
        return FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", file);
    }

    private static String readStream(InputStream is) throws Exception {
        if (is == null) return "{}";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line);
            }
        }
        return sb.length() > 0 ? sb.toString() : "{}";
    }
}
