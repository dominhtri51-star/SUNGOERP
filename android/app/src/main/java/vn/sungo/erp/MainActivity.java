package vn.sungo.erp;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.AlertDialog;
import android.app.NotificationManager;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.OnBackPressedCallback;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.File;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    public static volatile boolean isAppInForeground = false;
    private static final int REQ_POST_NOTIFICATIONS = 9102;
    private static final int DARK_BG_COLOR = Color.parseColor("#090E1A");
    // Retain reference during active PrintManager job so GC does not collect off-screen print WebView
    private WebView activePrintWebView;
    private Intent pendingDeepLinkIntent;
    private volatile boolean isCurrentUrlTrustedErp = false;
    private volatile String activePendingCallUrl = null;
    private volatile long activePendingCallSetAt = 0L;

    public boolean hasActivePendingCallRedirect() {
        return activePendingCallUrl != null && (System.currentTimeMillis() - activePendingCallSetAt) < 15000L;
    }

    public String getActivePendingCallUrl() {
        return activePendingCallUrl;
    }

    @Override
    @SuppressLint("SetJavaScriptEnabled")
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(SungoNativePlugin.class);
        super.onCreate(savedInstanceState);

        SungoCallNotifier.ensureChannels(this);
        styleDarkSystemBars();
        configureEnterpriseWebView();
        installSmartBackNavigation();
        initFirebaseMessagingToken();
        requestNotificationPermissionIfNeeded();
        boolean handledNotif = handleIncomingNotificationIntent(getIntent());
        if (!handledNotif) {
            autoResumeStoredSessionOnLaunch();
        }
    }

    private void autoResumeStoredSessionOnLaunch() {
        if (hasActivePendingCallRedirect()) {
            return;
        }
        try {
            SharedPreferences prefs = getSharedPreferences(SungoNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
            String activeToken = prefs.getString(SungoNativePlugin.KEY_ACTIVE_TOKEN, "");
            if (activeToken == null || activeToken.trim().isEmpty()) {
                return;
            }
            String activeCompany = prefs.getString(SungoNativePlugin.KEY_ACTIVE_COMPANY, "HQ");
            final String origin = SungoNativePlugin.LOCKED_ERP_ORIGIN;
            prefs.edit().putString(SungoNativePlugin.KEY_ACTIVE_ORIGIN, origin).apply();
            SungoNativePlugin.applyErpCookies(origin, activeToken, activeCompany);
            SungoCallNotifier.syncFcmTokenWithBackend(this);

            if (getBridge() != null && getBridge().getWebView() != null) {
                final WebView webView = getBridge().getWebView();
                webView.post(() -> webView.loadUrl(origin + "/dashboard.html"));
            }
        } catch (Exception ignored) {}
    }

    @Override
    public void onResume() {
        super.onResume();
        isAppInForeground = true;
    }

    @Override
    public void onPause() {
        isAppInForeground = false;
        super.onPause();
    }

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingNotificationIntent(intent);
    }

    public void requestNotificationPermissionIfNeeded() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    ActivityCompat.requestPermissions(this, new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_POST_NOTIFICATIONS);
                }
            }
            // Android 14+ (API 34+): Kiểm tra quyền bung màn hình cuộc gọi toàn màn hình (USE_FULL_SCREEN_INTENT)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                SharedPreferences prefs = getSharedPreferences(SungoNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
                boolean hasToken = !prefs.getString(SungoNativePlugin.KEY_ACTIVE_TOKEN, "").trim().isEmpty();
                boolean prompted = prefs.getBoolean("prompted_full_screen_call_v1", false);
                if (nm != null && hasToken && !prompted && !nm.canUseFullScreenIntent()) {
                    prefs.edit().putBoolean("prompted_full_screen_call_v1", true).apply();
                    runOnUiThread(() -> {
                        if (isFinishing() || isDestroyed()) return;
                        new AlertDialog.Builder(MainActivity.this)
                            .setTitle("Bật cuộc gọi đến toàn màn hình")
                            .setMessage("Để cuộc gọi nội bộ & Zalo CRM tự bung ra màn hình như Zalo/Điện thoại ngay cả khi khóa máy, hãy bật quyền Thông báo toàn màn hình cho SUNGO ERP.")
                            .setPositiveButton("Mở Cài đặt", (d, w) -> {
                                try {
                                    Intent i = new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT);
                                    i.setData(Uri.parse("package:" + getPackageName()));
                                    startActivity(i);
                                } catch (Exception ignored) {}
                            })
                            .setNegativeButton("Để sau", null)
                            .show();
                    });
                }
            }
        } catch (Exception ignored) {}
    }

    private void initFirebaseMessagingToken() {
        try {
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
                if (!task.isSuccessful() || task.getResult() == null) return;
                String token = task.getResult();
                SharedPreferences prefs = getSharedPreferences(SungoNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
                prefs.edit().putString(SungoNativePlugin.KEY_FCM_TOKEN, token).apply();
                SungoCallNotifier.syncFcmTokenWithBackend(MainActivity.this);

                runOnUiThread(() -> {
                    if (getBridge() != null && getBridge().getWebView() != null &&
                        SungoNativePlugin.isTrustedSungoOrigin(getBridge().getWebView().getUrl())) {
                        getBridge().getWebView().evaluateJavascript(
                            "window.dispatchEvent(new CustomEvent('sungo:native-fcm-token',{detail:{token:" + JSONObject.quote(token) + "}}));",
                            null
                        );
                    }
                });
            });
        } catch (Exception ignored) {}
    }

    private boolean handleIncomingNotificationIntent(Intent intent) {
        if (intent == null) return false;
        String action = intent.getAction();
        boolean isAnswerAction = SungoCallNotifier.ACTION_ANSWER_CALL.equals(action);
        boolean isDeepLinkAction = SungoCallNotifier.ACTION_OPEN_DEEP_LINK.equals(action);
        if (!isAnswerAction && !isDeepLinkAction) return false;

        String callId = intent.getStringExtra(SungoCallNotifier.EXTRA_CALL_ID);
        String source = intent.getStringExtra(SungoCallNotifier.EXTRA_CALL_SOURCE);
        String convId = intent.getStringExtra(SungoCallNotifier.EXTRA_CONVERSATION_ID);
        String targetUrl = intent.getStringExtra(SungoCallNotifier.EXTRA_TARGET_URL);
        boolean autoAnswer = intent.getBooleanExtra(SungoCallNotifier.EXTRA_AUTO_ANSWER, false);

        if (callId != null && !callId.isEmpty()) {
            SungoCallNotifier.stopIncomingCallAlert(this, callId);
        }

        SharedPreferences prefs = getSharedPreferences(SungoNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
        String activeToken = prefs.getString(SungoNativePlugin.KEY_ACTIVE_TOKEN, "");
        String activeCompany = prefs.getString(SungoNativePlugin.KEY_ACTIVE_COMPANY, "HQ");
        if (activeToken == null || activeToken.isEmpty()) {
            return false;
        }

        final String cleanOrigin = SungoNativePlugin.LOCKED_ERP_ORIGIN;
        SungoNativePlugin.applyErpCookies(cleanOrigin, activeToken, activeCompany);

        final String destCallUrl = isAnswerAction
            ? ("zalo_crm".equalsIgnoreCase(source)
                ? (cleanOrigin + "/dashboard.html?source=zalo_crm&conv_id=" + Uri.encode(convId != null ? convId : "") + "#zalo-crm")
                : (cleanOrigin + "/workplace-call.html?call_id=" + Uri.encode(callId != null ? callId : "") + "&auto_answer=" + (autoAnswer ? "1" : "0")))
            : null;
        if (destCallUrl != null) {
            activePendingCallUrl = destCallUrl;
            activePendingCallSetAt = System.currentTimeMillis();
        }

        if (getBridge() == null || getBridge().getWebView() == null) {
            pendingDeepLinkIntent = intent;
            return true;
        }

        final WebView webView = getBridge().getWebView();
        String currentUrl = webView.getUrl() != null ? webView.getUrl() : "";

        if (isAnswerAction) {
            if (currentUrl.startsWith(cleanOrigin + "/dashboard.html")) {
                activePendingCallUrl = null;
                try {
                    JSONObject detail = new JSONObject();
                    detail.put("call_id", callId != null ? callId : "");
                    detail.put("auto_answer", autoAnswer);
                    detail.put("source", source != null ? source : "workplace");
                    detail.put("conversation_id", convId != null ? convId : "");
                    webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('sungo:native-open-call',{detail:" + detail.toString() + "}));",
                        null
                    );
                    intent.setAction(Intent.ACTION_MAIN);
                    return true;
                } catch (Exception ignored) {}
            }
            webView.post(() -> {
                webView.stopLoading();
                webView.loadUrl(destCallUrl);
            });
        } else if (targetUrl != null && !targetUrl.isEmpty()) {
            final String fullDest = targetUrl.startsWith("http")
                ? targetUrl
                : (cleanOrigin + (targetUrl.startsWith("/") ? targetUrl : ("/" + targetUrl)));
            if (SungoNativePlugin.isTrustedErpOrigin(fullDest)) {
                webView.post(() -> webView.loadUrl(fullDest));
            }
        }

        // Tránh chạy lại cùng một Intent khi xoay màn hình
        intent.setAction(Intent.ACTION_MAIN);
        return true;
    }

    private void styleDarkSystemBars() {
        try {
            Window window = getWindow();
            if (window == null) return;
            window.setStatusBarColor(DARK_BG_COLOR);
            window.setNavigationBarColor(DARK_BG_COLOR);
            window.getDecorView().setBackgroundColor(DARK_BG_COLOR);
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
            if (controller != null) {
                controller.setAppearanceLightStatusBars(false);
                controller.setAppearanceLightNavigationBars(false);
            }
        } catch (Exception ignored) {}
    }

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    private void configureEnterpriseWebView() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        final WebView webView = getBridge().getWebView();
        webView.setBackgroundColor(DARK_BG_COLOR);

        WebView.setWebContentsDebuggingEnabled(false);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setGeolocationEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportMultipleWindows(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webView, true);

        webView.addJavascriptInterface(new SungoAndroidHost(), "SungoAndroidHost");

        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView view) {
                injectNativeEnterpriseBridge(view);
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                injectNativeEnterpriseBridge(view);
            }

            @Override
            public void onPageLoaded(WebView view) {
                injectNativeEnterpriseBridge(view);
                if (pendingDeepLinkIntent != null) {
                    Intent pending = pendingDeepLinkIntent;
                    pendingDeepLinkIntent = null;
                    handleIncomingNotificationIntent(pending);
                }
            }
        });
    }

    private void installSmartBackNavigation() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (getBridge() == null || getBridge().getWebView() == null) {
                    moveTaskToBack(true);
                    return;
                }
                final WebView webView = getBridge().getWebView();
                webView.evaluateJavascript(
                    "(function(){var p=document.getElementById('sungo-android-print-overlay');if(p){if(window.__sungoAndroidClosePrint)window.__sungoAndroidClosePrint();else p.remove();return 'CLOSED_MODAL';}var m=document.getElementById('sungo-lg-scanner-modal');if(m){m.remove();return 'CLOSED_MODAL';}return '';})()",
                    result -> {
                        if (result != null && result.contains("CLOSED_MODAL")) {
                            return;
                        }
                        String url = webView.getUrl() != null ? webView.getUrl() : "";
                        boolean atShellRoot = url.startsWith("https://localhost") && (url.endsWith("/") || url.contains("/index.html"));
                        if (!atShellRoot && webView.canGoBack()) {
                            webView.goBack();
                        } else {
                            moveTaskToBack(true);
                        }
                    }
                );
            }
        });
    }

    private void injectNativeEnterpriseBridge(WebView webView) {
        if (webView == null) return;
        String currentUrl = webView.getUrl();
        isCurrentUrlTrustedErp = SungoNativePlugin.isTrustedErpOrigin(currentUrl);
        // CHỈ kích hoạt cầu nối native (Camera/In ấn/Xem tệp/Session) trên máy chủ nội bộ https://app.sungo.vn sau khi đăng nhập
        if (!isCurrentUrlTrustedErp) return;

        SharedPreferences prefs = getSharedPreferences(SungoNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
        String activeToken = prefs.getString(SungoNativePlugin.KEY_ACTIVE_TOKEN, "");
        String activeCompany = prefs.getString(SungoNativePlugin.KEY_ACTIVE_COMPANY, "HQ");
        String activeSessionJson = prefs.getString(SungoNativePlugin.KEY_ACTIVE_SESSION_JSON, "");

        boolean hasActiveToken = activeToken != null && !activeToken.isEmpty();
        String sessionBootstrapJs =
            "try {" +
            "  var p = window.location.pathname || '';" +
            "  var __rd = parseInt(sessionStorage.getItem('sg_auto_resume_ts') || '0', 10);" +
            "  var __hasNativeToken = " + (hasActiveToken ? "true" : "false") + ";" +
            "  if (__hasNativeToken) {" +
            "    if (!localStorage.getItem('sungo_token')) {" +
            "      localStorage.setItem('sungo_token', " + JSONObject.quote(activeToken != null ? activeToken : "") + ");" +
            "      localStorage.setItem('sungo_user', " + JSONObject.quote(activeSessionJson != null ? activeSessionJson : "") + ");" +
            "      localStorage.setItem('user', " + JSONObject.quote(activeSessionJson != null ? activeSessionJson : "") + ");" +
            "      if (!localStorage.getItem('sungo_active_company')) {" +
            "        localStorage.setItem('sungo_active_company', " + JSONObject.quote(activeCompany != null ? activeCompany : "HQ") + ");" +
            "      }" +
            "      document.cookie = 'sungo_company=' + encodeURIComponent(" + JSONObject.quote(activeCompany != null ? activeCompany : "HQ") + ") + '; path=/; SameSite=Lax; max-age=2592000';" +
            "    } else {" +
            "      var curComp = localStorage.getItem('sungo_active_company');" +
            "      if (curComp && window.SungoAndroidHost && window.SungoAndroidHost.syncActiveCompany) {" +
            "        window.SungoAndroidHost.syncActiveCompany(curComp);" +
            "      }" +
            "    }" +
            "    if ((p === '/' || p === '/index.html') && (Date.now() - __rd) > 20000) {" +
            "      sessionStorage.setItem('sg_auto_resume_ts', String(Date.now()));" +
            "      window.location.replace('/dashboard.html');" +
            "      return;" +
            "    }" +
            "  } else {" +
            "    if (p === '/' || p === '/index.html') {" +
            "      localStorage.removeItem('sungo_token');" +
            "      localStorage.removeItem('sungo_user');" +
            "      localStorage.removeItem('user');" +
            "    }" +
            "    if (window.SungoAndroidHost && window.SungoAndroidHost.returnToShell) {" +
            "      window.SungoAndroidHost.returnToShell();" +
            "      return;" +
            "    }" +
            "  }" +
            "} catch(_e) {}";

        String bridgeJs =
            "(function(){" +
            sessionBootstrapJs +
            "if (window.__sungoAndroidShimsInstalled) return;" +
            "window.__sungoAndroidShimsInstalled = true;" +
            "try {" +
            "  var st = document.createElement('style');" +
            "  st.textContent = '#pwa-install-banner,#sidebar-install-pwa-btn,.pwa-install-trigger{display:none!important;}';" +
            "  (document.head || document.documentElement).appendChild(st);" +
            "} catch(_s) {}" +
            "function extFromMime(mime){" +
            "  var m = String(mime || '').toLowerCase();" +
            "  if (m.indexOf('pdf') > -1) return '.pdf';" +
            "  if (m.indexOf('png') > -1) return '.png';" +
            "  if (m.indexOf('jpeg') > -1 || m.indexOf('jpg') > -1) return '.jpg';" +
            "  if (m.indexOf('spreadsheet') > -1 || m.indexOf('excel') > -1) return '.xlsx';" +
            "  if (m.indexOf('csv') > -1) return '.csv';" +
            "  return '.pdf';" +
            "}" +
            "function deliverBase64ToNative(b64, mime, suggestedName){" +
            "  if (!window.SungoAndroidHost || !window.SungoAndroidHost.previewBase64File) return false;" +
            "  var ext = extFromMime(mime);" +
            "  var fname = suggestedName || ('SUNGO_ChungTu_' + Date.now() + ext);" +
            "  if (fname.indexOf('.') === -1) fname += ext;" +
            "  window.SungoAndroidHost.previewBase64File(b64, fname, mime || 'application/pdf');" +
            "  return true;" +
            "}" +
            "function openBlobOrDataNatively(targetUrl, suggestedName){" +
            "  if (!targetUrl) return false;" +
            "  if (targetUrl.indexOf('data:') === 0) {" +
            "    var commaIdx = targetUrl.indexOf(',');" +
            "    if (commaIdx > -1) {" +
            "      var mime = targetUrl.slice(5, commaIdx).split(';')[0] || 'application/pdf';" +
            "      return deliverBase64ToNative(targetUrl.slice(commaIdx + 1), mime, suggestedName);" +
            "    }" +
            "  } else if (targetUrl.indexOf('blob:') === 0) {" +
            "    fetch(targetUrl).then(function(r){ return r.blob(); }).then(function(blob){" +
            "      var reader = new FileReader();" +
            "      reader.onloadend = function(){" +
            "        var res = String(reader.result || '');" +
            "        var idx = res.indexOf(',');" +
            "        if (idx > -1) deliverBase64ToNative(res.slice(idx + 1), blob.type || 'application/pdf', suggestedName);" +
            "      };" +
            "      reader.readAsDataURL(blob);" +
            "    }).catch(function(){});" +
            "    return true;" +
            "  }" +
            "  return false;" +
            "}" +
            "window.print = function(){" +
            "  if (window.SungoAndroidHost && window.SungoAndroidHost.printCurrentPage) {" +
            "    window.SungoAndroidHost.printCurrentPage();" +
            "  }" +
            "};" +
            "var origOpen = window.open;" +
            "window.open = function(url, target, features){" +
            "  var cleanUrl = String(url || '').trim();" +
            "  if (!cleanUrl || cleanUrl === 'about:blank') {" +
            "    var buffer = ''; var flushed = false;" +
            "    function flushPrint(){" +
            "      if (flushed || !buffer.trim()) return;" +
            "      flushed = true;" +
            "      if (window.SungoAndroidHost && window.SungoAndroidHost.printHtmlDocument) {" +
            "        window.SungoAndroidHost.printHtmlDocument(buffer, window.location.origin);" +
            "      }" +
            "    }" +
            "    var fakeDoc = {" +
            "      open: function(){ buffer = ''; return fakeDoc; }," +
            "      write: function(h){ buffer += String(h || ''); clearTimeout(fakeDoc._t); fakeDoc._t = setTimeout(flushPrint, 250); }," +
            "      writeln: function(h){ fakeDoc.write(String(h || '') + '\\n'); }," +
            "      close: function(){ clearTimeout(fakeDoc._t); setTimeout(flushPrint, 80); }," +
            "      body: { innerHTML: '' }" +
            "    };" +
            "    return { document: fakeDoc, focus: function(){}, print: function(){ flushPrint(); }, close: function(){}, closed: false };" +
            "  }" +
            "  if (cleanUrl.indexOf('blob:') === 0 || cleanUrl.indexOf('data:') === 0) {" +
            "    if (openBlobOrDataNatively(cleanUrl)) {" +
            "      return { focus: function(){}, print: function(){}, close: function(){}, closed: false };" +
            "    }" +
            "  }" +
            "  return origOpen ? origOpen.call(window, url, target, features) : null;" +
            "};" +
            "document.addEventListener('click', function(ev){" +
            "  var a = ev.target && ev.target.closest ? ev.target.closest('a[download]') : null;" +
            "  if (!a) return;" +
            "  var href = String(a.getAttribute('href') || '');" +
            "  if (href.indexOf('blob:') === 0 || href.indexOf('data:') === 0) {" +
            "    ev.preventDefault();" +
            "    openBlobOrDataNatively(href, a.getAttribute('download') || '');" +
            "  }" +
            "}, true);" +
            "function patchXlsx(){" +
            "  if (window.XLSX && !window.XLSX.__sungoAndroidPatched && typeof window.XLSX.write === 'function') {" +
            "    window.XLSX.__sungoAndroidPatched = true;" +
            "    window.XLSX.writeFile = function(wb, filename, opts){" +
            "      var bookType = (opts && opts.bookType) || 'xlsx';" +
            "      var b64 = window.XLSX.write(wb, Object.assign({}, opts || {}, { bookType: bookType, type: 'base64' }));" +
            "      deliverBase64ToNative(b64, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename || ('SUNGO_Export.' + bookType));" +
            "    };" +
            "  }" +
            "}" +
            "patchXlsx(); setTimeout(patchXlsx, 2000);" +
            "function openLiquidGlassScanner(){" +
            "  return new Promise(function(resolve, reject){" +
            "    var old = document.getElementById('sungo-lg-scanner-modal');" +
            "    if (old) old.remove();" +
            "    var modal = document.createElement('div');" +
            "    modal.id = 'sungo-lg-scanner-modal';" +
            "    modal.style.cssText = 'position:fixed;inset:0;z-index:2147483646;background:#050914;display:flex;flex-direction:column;justify-content:space-between;padding:env(safe-area-inset-top,20px) 18px env(safe-area-inset-bottom,24px);font-family:Roboto,sans-serif;color:#f8fafc;';" +
            "    modal.innerHTML = '" +
            "      <video id=\"sungo-lg-video\" autoplay playsinline muted style=\"position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:0;\"></video>" +
            "      <div style=\"position:relative;z-index:2;display:flex;justify-content:space-between;align-items:center;margin-top:12px;\">" +
            "        <button type=\"button\" id=\"sungo-lg-close\" style=\"padding:10px 18px;border-radius:999px;border:1px solid rgba(255,255,255,0.26);background:rgba(15,23,42,0.68);backdrop-filter:blur(20px);color:#fff;font-weight:700;font-size:14px;\">Đóng</button>" +
            "        <button type=\"button\" id=\"sungo-lg-torch\" style=\"padding:10px 18px;border-radius:999px;border:1px solid rgba(251,191,36,0.45);background:rgba(15,23,42,0.68);backdrop-filter:blur(20px);color:#fbbf24;font-weight:700;font-size:14px;\">Đèn Flash</button>" +
            "      </div>" +
            "      <div style=\"position:relative;z-index:2;display:flex;flex-direction:column;align-items:center;gap:16px;\">" +
            "        <div style=\"width:256px;height:256px;border-radius:32px;border:2.5px solid #fbbf24;box-shadow:0 0 0 4000px rgba(5,9,20,0.52),inset 0 0 24px rgba(251,191,36,0.28);\"></div>" +
            "        <div style=\"padding:10px 20px;border-radius:999px;background:rgba(15,23,42,0.75);backdrop-filter:blur(20px);border:1px solid rgba(255,255,255,0.2);font-size:13px;font-weight:600;text-align:center;\">Đưa mã QR / Barcode Serial thiết bị vào khung kính</div>" +
            "      </div>" +
            "      <div style=\"position:relative;z-index:2;display:flex;justify-content:center;margin-bottom:10px;\">" +
            "        <button type=\"button\" id=\"sungo-lg-manual\" style=\"padding:11px 22px;border-radius:999px;border:1px solid rgba(255,255,255,0.24);background:rgba(15,23,42,0.75);backdrop-filter:blur(20px);color:#e2e8f0;font-weight:700;font-size:13px;\">Nhập mã Serial thủ công</button>" +
            "      </div>';" +
            "    document.body.appendChild(modal);" +
            "    var streamRef = null; var active = true; var torchOn = false;" +
            "    function cleanup(){ active = false; if (streamRef) { streamRef.getTracks().forEach(function(t){t.stop();}); } if (modal.parentNode) modal.remove(); }" +
            "    document.getElementById('sungo-lg-close').onclick = function(){ cleanup(); reject(new Error('cancelled')); };" +
            "    document.getElementById('sungo-lg-manual').onclick = function(){" +
            "      var code = window.prompt('Nhập mã Serial / Barcode thiết bị:');" +
            "      cleanup();" +
            "      if (code && code.trim()) resolve({ code: code.trim(), format: 'manual' }); else reject(new Error('cancelled'));" +
            "    };" +
            "    document.getElementById('sungo-lg-torch').onclick = function(){" +
            "      if (!streamRef) return;" +
            "      var track = streamRef.getVideoTracks()[0];" +
            "      if (track && track.applyConstraints) { torchOn = !torchOn; track.applyConstraints({ advanced: [{ torch: torchOn }] }).catch(function(){}); }" +
            "    };" +
            "    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { return; }" +
            "    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }).then(function(stream){" +
            "      if (!active) { stream.getTracks().forEach(function(t){t.stop();}); return; }" +
            "      streamRef = stream;" +
            "      var video = document.getElementById('sungo-lg-video');" +
            "      if (!video) return;" +
            "      video.srcObject = stream; video.play().catch(function(){});" +
            "      if ('BarcodeDetector' in window) {" +
            "        var detector = new window.BarcodeDetector({ formats: ['qr_code','code_128','code_39','ean_13','ean_8','upc_a','itf','data_matrix'] });" +
            "        (function loop(){" +
            "          if (!active) return;" +
            "          detector.detect(video).then(function(codes){" +
            "            if (active && codes && codes.length > 0 && codes[0].rawValue) {" +
            "              if (navigator.vibrate) navigator.vibrate(40);" +
            "              var val = codes[0].rawValue; var fmt = codes[0].format || 'qr_code';" +
            "              cleanup(); resolve({ code: val, format: fmt }); return;" +
            "            }" +
            "            if (active) setTimeout(loop, 140);" +
            "          }).catch(function(){ if (active) setTimeout(loop, 220); });" +
            "        })();" +
            "      }" +
            "    }).catch(function(err){ cleanup(); reject(err); });" +
            "  });" +
            "}" +
            "window.SungoIOS = Object.assign(window.SungoIOS || {}, {" +
            "  isNativeApp: true," +
            "  platform: 'android'," +
            "  scanBarcode: openLiquidGlassScanner," +
            "  triggerQuickScan: function(){" +
            "    openLiquidGlassScanner().then(function(r){" +
            "      if (!r || !r.code) return;" +
            "      var el = document.activeElement;" +
            "      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {" +
            "        el.value = r.code; el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true}));" +
            "      }" +
            "    }).catch(function(){});" +
            "  }," +
            "  printCurrentPage: function(){ window.print(); return Promise.resolve({printed:true}); }," +
            "  previewBase64File: function(b64, name, mime){" +
            "    deliverBase64ToNative(b64 || '', mime || 'application/pdf', name || 'SUNGO-Document.pdf');" +
            "    return Promise.resolve({opened:true});" +
            "  }," +
            "  clearActiveSession: function(){" +
            "    if (window.SungoAndroidHost && window.SungoAndroidHost.clearActiveSession) window.SungoAndroidHost.clearActiveSession();" +
            "    return Promise.resolve({cleared:true});" +
            "  }," +
            "  returnToShell: function(){" +
            "    if (window.SungoAndroidHost && window.SungoAndroidHost.returnToShell) window.SungoAndroidHost.returnToShell();" +
            "    return Promise.resolve({ok:true});" +
            "  }" +
            "});" +
            "if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SungoNative && !window.Capacitor.Plugins.SungoNative.scanBarcode) {" +
            "  window.Capacitor.Plugins.SungoNative.scanBarcode = openLiquidGlassScanner;" +
            "}" +
            "})();";

        webView.evaluateJavascript(bridgeJs, null);
    }

    public void navigateBackToShell() {
        isCurrentUrlTrustedErp = false;
        runOnUiThread(() -> {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().loadUrl("https://localhost/index.html?logged_out=1");
            }
        });
    }

    private void cleanupActivePrintWebView() {
        if (activePrintWebView != null) {
            try {
                if (activePrintWebView.getParent() instanceof ViewGroup) {
                    ((ViewGroup) activePrintWebView.getParent()).removeView(activePrintWebView);
                }
                activePrintWebView.stopLoading();
                activePrintWebView.destroy();
            } catch (Exception ignored) {}
            activePrintWebView = null;
        }
    }

    public void triggerNativePrint() {
        runOnUiThread(() -> {
            if (getBridge() == null || getBridge().getWebView() == null) return;
            WebView webView = getBridge().getWebView();
            PrintManager printManager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
            if (printManager == null) return;
            String rawTitle = webView.getTitle();
            String safeTitle = (rawTitle != null && !rawTitle.trim().isEmpty())
                ? rawTitle.trim().replaceAll("[\\\\/:*?\"<>|]", "_")
                : ("SUNGO_ERP_" + System.currentTimeMillis());
            PrintDocumentAdapter adapter = webView.createPrintDocumentAdapter(safeTitle);
            PrintAttributes attrs = new PrintAttributes.Builder()
                .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
                .build();
            printManager.print(safeTitle, adapter, attrs);
        });
    }

    public void triggerNativeHtmlPrint(final String html, final String baseUrl) {
        runOnUiThread(() -> {
            if (html == null || html.trim().isEmpty()) return;
            cleanupActivePrintWebView();

            final WebView printView = new WebView(MainActivity.this);
            activePrintWebView = printView;
            WebSettings ps = printView.getSettings();
            ps.setLoadsImagesAutomatically(true);
            ps.setDomStorageEnabled(true);
            ps.setJavaScriptEnabled(false);
            ps.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);

            // Attach off-screen into window hierarchy with real A4 pixel bounds so Samsung Print Spooler renders reliably
            printView.setVisibility(View.INVISIBLE);
            printView.setFocusable(false);
            printView.setClickable(false);
            ViewGroup root = findViewById(android.R.id.content);
            if (root != null) {
                root.addView(printView, new ViewGroup.LayoutParams(1080, 1920));
            }

            final AtomicBoolean printDispatched = new AtomicBoolean(false);
            printView.setWebViewClient(new WebViewClient() {
                @Override
                public void onPageFinished(WebView view, String url) {
                    if (!printDispatched.compareAndSet(false, true)) return;
                    // Wait 350ms for images (logo, VietQR) to finish decoding before Samsung Print Spooler snapshots
                    view.postDelayed(() -> {
                        if (isFinishing() || isDestroyed() || activePrintWebView != view) return;
                        PrintManager printManager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                        if (printManager != null) {
                            String rawTitle = view.getTitle();
                            String jobName = (rawTitle != null && !rawTitle.trim().isEmpty() && !"about:blank".equals(rawTitle.trim()))
                                ? rawTitle.trim().replaceAll("[\\\\/:*?\"<>|]", "_")
                                : ("SUNGO_ChungTu_" + System.currentTimeMillis());
                            PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(jobName);
                            PrintAttributes attrs = new PrintAttributes.Builder()
                                .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                                .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
                                .build();
                            printManager.print(jobName, adapter, attrs);
                        }
                        // NOTE: Do NOT null out activePrintWebView here — PrintManager reads it asynchronously!
                    }, 350);
                }
            });
            String safeBase = SungoNativePlugin.LOCKED_ERP_ORIGIN;
            printView.loadDataWithBaseURL(safeBase, html, "text/html", "UTF-8", null);
        });
    }

    public boolean openBase64Attachment(String b64, String fileName, String mimeType) {
        try {
            File file = SungoNativePlugin.writeTempAttachment(this, b64, fileName);
            Uri uri = SungoNativePlugin.getFileProviderUri(this, file);
            String resolvedMime = (mimeType == null || mimeType.trim().isEmpty()) ? "application/pdf" : mimeType;

            runOnUiThread(() -> {
                try {
                    Intent viewIntent = new Intent(Intent.ACTION_VIEW);
                    viewIntent.setDataAndType(uri, resolvedMime);
                    viewIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(Intent.createChooser(viewIntent, fileName));
                } catch (Exception fallbackEx) {
                    Intent sendIntent = new Intent(Intent.ACTION_SEND);
                    sendIntent.setType(resolvedMime);
                    sendIntent.putExtra(Intent.EXTRA_STREAM, uri);
                    sendIntent.setClipData(ClipData.newRawUri(fileName, uri));
                    sendIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivity(Intent.createChooser(sendIntent, fileName));
                }
            });
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    public boolean shareBase64Attachment(String b64, String fileName, String mimeType) {
        try {
            File file = SungoNativePlugin.writeTempAttachment(this, b64, fileName);
            Uri uri = SungoNativePlugin.getFileProviderUri(this, file);
            String resolvedMime = (mimeType == null || mimeType.trim().isEmpty()) ? "image/png" : mimeType;

            runOnUiThread(() -> {
                try {
                    Intent sendIntent = new Intent(Intent.ACTION_SEND);
                    sendIntent.setType(resolvedMime);
                    sendIntent.putExtra(Intent.EXTRA_STREAM, uri);
                    sendIntent.putExtra(Intent.EXTRA_SUBJECT, fileName);
                    sendIntent.setClipData(ClipData.newRawUri(fileName, uri));
                    sendIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivity(Intent.createChooser(sendIntent, "Chia sẻ / In qua ứng dụng khác"));
                } catch (Exception ignored) {}
            });
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    public class SungoAndroidHost {

        private boolean hasAuthenticatedErpSession() {
            if (getBridge() == null || getBridge().getWebView() == null) return false;
            String url = getBridge().getWebView().getUrl();
            if (!SungoNativePlugin.isTrustedErpOrigin(url)) return false;
            SharedPreferences prefs = getSharedPreferences(SungoNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
            String token = prefs.getString(SungoNativePlugin.KEY_ACTIVE_TOKEN, null);
            if (token != null && !token.isEmpty()) return true;
            try {
                String cookies = CookieManager.getInstance().getCookie(SungoNativePlugin.LOCKED_ERP_ORIGIN);
                return cookies != null && cookies.contains("sungo_token=");
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public void printCurrentPage() {
            runOnUiThread(() -> {
                if (hasAuthenticatedErpSession()) {
                    triggerNativePrint();
                }
            });
        }

        @JavascriptInterface
        public void printHtmlDocument(String html, String baseUrl) {
            runOnUiThread(() -> {
                if (hasAuthenticatedErpSession()) {
                    triggerNativeHtmlPrint(html, SungoNativePlugin.LOCKED_ERP_ORIGIN);
                }
            });
        }

        @JavascriptInterface
        public void shareBase64File(String b64, String fileName, String mimeType) {
            runOnUiThread(() -> {
                if (hasAuthenticatedErpSession()) {
                    shareBase64Attachment(b64, fileName, mimeType);
                }
            });
        }

        @JavascriptInterface
        public void clearActiveSession() {
            runOnUiThread(() -> {
                if (getBridge() != null && getBridge().getWebView() != null &&
                    SungoNativePlugin.isTrustedSungoOrigin(getBridge().getWebView().getUrl())) {
                    SungoNativePlugin.clearStoredSession(MainActivity.this);
                }
            });
        }

        @JavascriptInterface
        public void returnToShell() {
            runOnUiThread(() -> {
                if (getBridge() != null && getBridge().getWebView() != null &&
                    SungoNativePlugin.isTrustedSungoOrigin(getBridge().getWebView().getUrl())) {
                    SungoNativePlugin.clearStoredSession(MainActivity.this);
                    navigateBackToShell();
                }
            });
        }

        @JavascriptInterface
        public void syncActiveCompany(String companyCode) {
            if (companyCode == null || companyCode.trim().isEmpty()) return;
            final String cleanComp = companyCode.trim().toUpperCase();
            runOnUiThread(() -> {
                if (!hasAuthenticatedErpSession()) return;
                SharedPreferences prefs = getSharedPreferences(SungoNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
                String token = prefs.getString(SungoNativePlugin.KEY_ACTIVE_TOKEN, null);
                prefs.edit().putString(SungoNativePlugin.KEY_ACTIVE_COMPANY, cleanComp).apply();
                if (token != null) {
                    SungoNativePlugin.applyErpCookies(SungoNativePlugin.LOCKED_ERP_ORIGIN, token, cleanComp);
                }
            });
        }

        private boolean hasAuthenticatedErpSessionOnBridgeThread() {
            if (!isCurrentUrlTrustedErp) return false;
            SharedPreferences prefs = getSharedPreferences(SungoNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
            String token = prefs.getString(SungoNativePlugin.KEY_ACTIVE_TOKEN, null);
            return token != null && !token.isEmpty();
        }

        @JavascriptInterface
        public String getFcmToken() {
            if (!hasAuthenticatedErpSessionOnBridgeThread()) return "";
            SharedPreferences prefs = getSharedPreferences(SungoNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
            return prefs.getString(SungoNativePlugin.KEY_FCM_TOKEN, "");
        }

        @JavascriptInterface
        public void setZaloPushEnabled(boolean enabled) {
            runOnUiThread(() -> {
                if (!hasAuthenticatedErpSession()) return;
                SharedPreferences prefs = getSharedPreferences(SungoNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
                prefs.edit().putBoolean(SungoNativePlugin.KEY_ZALO_PUSH_ENABLED, enabled).apply();
                if (!enabled) {
                    SungoCallNotifier.stopIncomingCallAlert(MainActivity.this, null);
                }
            });
        }

        @JavascriptInterface
        public boolean isZaloPushEnabled() {
            if (!hasAuthenticatedErpSessionOnBridgeThread()) return false;
            SharedPreferences prefs = getSharedPreferences(SungoNativePlugin.PREFS_NAME, Context.MODE_PRIVATE);
            return prefs.getBoolean(SungoNativePlugin.KEY_ZALO_PUSH_ENABLED, true);
        }

        @JavascriptInterface
        public void finishCallScreen() {
            runOnUiThread(() -> moveTaskToBack(true));
        }

        @JavascriptInterface
        public void previewBase64File(String base64, String fileName, String mimeType) {
            runOnUiThread(() -> {
                if (hasAuthenticatedErpSession()) {
                    new Thread(() -> openBase64Attachment(base64, fileName, mimeType)).start();
                }
            });
        }
    }
}
